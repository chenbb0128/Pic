package vagaga

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"image/png"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"
)

const webTemplatesPath = "/api/v1/shared-templates"
const webTemplateFileLimit = 25 << 20

// The browser uses the library session. This handler must sit behind that middleware.
func WebTemplatesFromEnvironment(db *sql.DB, logger func(error)) (http.Handler, *sql.DB) {
	workspace := env("PIC_SHARED_TEMPLATE_WORKSPACE")
	if env("PIC_SHARED_TEMPLATE_MINIO_ENDPOINT") != "" {
		minio, storage, err := templateMinIOFromEnvironment()
		if err != nil {
			logger(err)
			return unavailableWebTemplates(), nil
		}
		var opened *sql.DB
		if db == nil {
			opened, err = OpenDatabase(env("PAIDAN_MYSQL_DSN"))
			if err != nil {
				logger(err)
				return unavailableWebTemplates(), nil
			}
			db = opened
		}
		h := webTemplateHandler{db: db, storage: storage, minio: minio, client: newTemplateImageClient(), logger: logger}
		return h.routes(), opened
	}
	if workspace == "" {
		return nil, nil
	}
	apiURL := strings.TrimRight(env("PIC_SHARED_TEMPLATE_PAIDAN_URL"), "/")
	if apiURL == "" {
		apiURL = strings.TrimRight(env("PIC_ORIGIN"), "/")
	}
	parsed, err := url.Parse(apiURL)
	if !opaqueID.MatchString(workspace) || err != nil || parsed.Hostname() == "" ||
		(parsed.Scheme != "https" && parsed.Scheme != "http") || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		logger(errors.New("invalid PIC_SHARED_TEMPLATE_WORKSPACE or PIC_SHARED_TEMPLATE_PAIDAN_URL"))
		return unavailableWebTemplates(), nil
	}
	if db == nil {
		logger(errors.New("shared web templates require the paidan database"))
		return unavailableWebTemplates(), nil
	}
	objects, err := qiniuFromEnvironment()
	if err != nil {
		logger(err)
		return unavailableWebTemplates(), nil
	}
	h := webTemplateHandler{db: db, workspace: workspace, storage: "qiniu:" + apiURL + "#" + workspace,
		objects: objects, client: newTemplateImageClient(), logger: logger}
	return h.routes(), nil
}

func newTemplateImageClient() *http.Client {
	return &http.Client{Timeout: 45 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}}
}

func (h webTemplateHandler) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+webTemplatesPath, h.list)
	mux.HandleFunc("POST "+webTemplatesPath, h.save)
	mux.HandleFunc("GET "+webTemplatesPath+"/{id}", h.detail)
	mux.HandleFunc("PUT "+webTemplatesPath+"/{id}", h.save)
	mux.HandleFunc("GET "+webTemplatesPath+"/{id}/{name}", h.image)
	return mux
}

func unavailableWebTemplates() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		fail(w, 503, "template_unavailable", "共用模板库暂不可用，请检查服务端的共享配置。")
	})
}

type webTemplateHandler struct {
	db                 *sql.DB
	workspace, storage string
	objects            objectStore
	minio              *templateMinIO
	client             *http.Client
	logger             func(error)
}

const webTemplateColumns = "id,code,name,width,height,dpi,enabled,updated_at"

func (h webTemplateHandler) failure(w http.ResponseWriter, err error) {
	if errors.Is(err, sql.ErrNoRows) || errors.Is(err, errObjectMissing) {
		fail(w, 404, "template_missing", "找不到这个共用模板。")
		return
	}
	var duplicate *mysql.MySQLError
	if errors.Is(err, errConflict) || (errors.As(err, &duplicate) && duplicate.Number == 1062) {
		fail(w, 409, "template_conflict", "编号已被使用，或模板已更新。请刷新后重试，当前排版仍保留。")
		return
	}
	h.logger(err)
	fail(w, 503, "template_unavailable", "共用模板保存或读取失败，请稍后重试。")
}

func templateReply(w http.ResponseWriter, status int, value any) {
	writeJSON(w, status, map[string]any{"data": value})
}

func (h webTemplateHandler) list(w http.ResponseWriter, r *http.Request) {
	rows, err := h.db.QueryContext(r.Context(), "SELECT "+webTemplateColumns+" FROM templates WHERE storage_id=? ORDER BY code", h.storage)
	if err != nil {
		h.failure(w, err)
		return
	}
	defer rows.Close()
	items := []webTemplate{}
	for rows.Next() {
		var d webTemplate
		if err := rows.Scan(&d.ID, &d.Code, &d.Name, &d.Width, &d.Height, &d.DPI, &d.Enabled, &d.Version); err != nil {
			h.failure(w, err)
			return
		}
		items = append(items, d)
	}
	if err := rows.Err(); err != nil {
		h.failure(w, err)
		return
	}
	templateReply(w, 200, items)
}

func (h webTemplateHandler) get(ctx context.Context, id string) (webTemplate, error) {
	var d webTemplate
	var bg, preview string
	err := h.db.QueryRowContext(ctx, "SELECT "+webTemplateColumns+",layout,background_key,preview_key FROM templates WHERE storage_id=? AND id=?", h.storage, id).
		Scan(&d.ID, &d.Code, &d.Name, &d.Width, &d.Height, &d.DPI, &d.Enabled, &d.Version, &d.Layout, &bg, &preview)
	if err != nil {
		return d, err
	}
	if !strings.HasPrefix(bg, "templates/") || !strings.HasSuffix(bg, "/background.png") {
		return d, errors.New("invalid shared template image key")
	}
	d.imageRev = strings.TrimSuffix(strings.TrimPrefix(bg, "templates/"), "/background.png")
	if !validHex(d.imageRev, 32) || preview != "templates/"+d.imageRev+"/preview.webp" {
		return d, errors.New("invalid shared template image revision")
	}
	return d, nil
}

func (h webTemplateHandler) detail(w http.ResponseWriter, r *http.Request) {
	if !validHex(r.PathValue("id"), 32) {
		h.failure(w, sql.ErrNoRows)
		return
	}
	d, err := h.get(r.Context(), r.PathValue("id"))
	if err != nil {
		h.failure(w, err)
		return
	}
	templateReply(w, 200, d)
}

func (h webTemplateHandler) imageKey(rev, name string) string {
	return "vagaga/" + h.workspace + "/templates/" + rev + "/" + name
}

func (h webTemplateHandler) image(w http.ResponseWriter, r *http.Request) {
	id, name := r.PathValue("id"), r.PathValue("name")
	if !validHex(id, 32) || (name != "background.png" && name != "preview.webp") {
		h.failure(w, sql.ErrNoRows)
		return
	}
	d, err := h.get(r.Context(), id)
	if err != nil {
		h.failure(w, err)
		return
	}
	if r.URL.Query().Get("version") != strconv.FormatInt(d.Version, 10) {
		h.failure(w, errConflict)
		return
	}
	response, size, err := h.openImage(r.Context(), d.imageRev, name)
	if err != nil {
		h.failure(w, err)
		return
	}
	defer response.Body.Close()
	w.Header().Set("Content-Type", sharedImageTypes[strings.SplitN(name, ".", 2)[1]])
	w.Header().Set("Content-Length", strconv.FormatInt(size, 10))
	if _, err := io.CopyN(w, response.Body, size); err != nil {
		h.logger(err)
	}
}

func (h webTemplateHandler) openImage(ctx context.Context, rev, name string) (*http.Response, int64, error) {
	var request *http.Request
	var size int64
	var err error
	if h.minio != nil {
		request, err = h.minio.request(ctx, http.MethodGet, "templates/"+rev+"/"+name, "", nil, time.Now())
	} else {
		key := h.imageKey(rev, name)
		stat, err := h.objects.stat(ctx, key)
		if err != nil {
			return nil, 0, err
		}
		if stat.Size < 1 || stat.Size > defaultFileLimit {
			return nil, 0, errUploadMismatch
		}
		size = stat.Size
		request, err = http.NewRequestWithContext(ctx, http.MethodGet, h.objects.download(key), nil)
		if err != nil {
			return nil, 0, errUpstream
		}
	}
	if err != nil {
		return nil, 0, err
	}
	request.Header.Set("Accept-Encoding", "identity")
	response, err := h.client.Do(request)
	if err != nil {
		return nil, 0, errUpstream
	}
	if response.StatusCode != http.StatusOK {
		response.Body.Close()
		if response.StatusCode == http.StatusNotFound {
			return nil, 0, errObjectMissing
		}
		return nil, 0, errUpstream
	}
	if h.minio != nil {
		size = response.ContentLength
	}
	if size < 1 || size > defaultFileLimit || (response.ContentLength >= 0 && response.ContentLength != size) {
		response.Body.Close()
		return nil, 0, errUploadMismatch
	}
	return response, size, nil
}

func (h webTemplateHandler) save(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	updating := id != ""
	bad := func() { fail(w, 400, "invalid_template", "请检查模板名称、编号、排版和图片格式。") }
	if updating && !validHex(id, 32) {
		bad()
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 27<<20)
	if err := r.ParseMultipartForm(2 << 20); err != nil {
		bad()
		return
	}
	defer r.MultipartForm.RemoveAll()
	var d webTemplate
	if raw := r.FormValue("draft"); len(raw) > maxJSONBody || json.Unmarshal([]byte(raw), &d) != nil || !d.valid(updating) {
		bad()
		return
	}
	background, err := readWebTemplateFile(r, "background")
	if err != nil {
		bad()
		return
	}
	preview, err := readWebTemplateFile(r, "preview")
	if err != nil {
		bad()
		return
	}
	config, err := png.DecodeConfig(bytes.NewReader(background))
	if err != nil || config.Width < 1 || config.Height < 1 || int64(config.Width) > 40000000/int64(config.Height) ||
		http.DetectContentType(preview) != "image/webp" {
		bad()
		return
	}
	if updating {
		old, err := h.get(r.Context(), id)
		if err != nil {
			h.failure(w, err)
			return
		}
		if old.Version != d.Version || old.Code != d.Code {
			h.failure(w, errConflict)
			return
		}
		d.Enabled = old.Enabled
	} else {
		var unused int
		err := h.db.QueryRowContext(r.Context(), "SELECT 1 FROM templates WHERE storage_id=? AND code=?", h.storage, d.Code).Scan(&unused)
		if err == nil {
			h.failure(w, errConflict)
			return
		}
		if !errors.Is(err, sql.ErrNoRows) {
			h.failure(w, err)
			return
		}
		d.Enabled = true
	}
	revision, err := newID()
	if err != nil {
		h.failure(w, err)
		return
	}
	if !updating {
		id = revision
	}
	d.ID = id
	if err := h.uploadImage(r.Context(), revision, "background.png", "image/png", background); err != nil {
		h.failure(w, err)
		return
	}
	if err := h.uploadImage(r.Context(), revision, "preview.webp", "image/webp", preview); err != nil {
		h.failure(w, err)
		return
	}
	previous := d.Version
	d.Version = max(time.Now().UnixMilli(), previous+1)
	bgKey, previewKey := "templates/"+revision+"/background.png", "templates/"+revision+"/preview.webp"
	ctx := r.Context()
	if updating {
		var result sql.Result
		result, err = h.db.ExecContext(ctx, `UPDATE templates SET name=?,width=?,height=?,dpi=?,layout=?,updated_at=?,background_key=?,preview_key=?
			WHERE storage_id=? AND id=? AND updated_at=?`, d.Name, d.Width, d.Height, d.DPI, string(d.Layout), d.Version, bgKey, previewKey, h.storage, id, previous)
		if err == nil {
			var count int64
			count, err = result.RowsAffected()
			if err == nil && count != 1 {
				err = errConflict
			}
		}
	} else {
		_, err = h.db.ExecContext(ctx, `INSERT INTO templates(storage_id,id,code,name,width,height,dpi,layout,enabled,updated_at,background_key,preview_key)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, h.storage, id, d.Code, d.Name, d.Width, d.Height, d.DPI, string(d.Layout), d.Enabled, d.Version, bgKey, previewKey)
	}
	if err != nil {
		h.failure(w, err)
		return
	}
	d.Layout = nil
	templateReply(w, 200, d)
}

func readWebTemplateFile(r *http.Request, name string) ([]byte, error) {
	file, header, err := r.FormFile(name)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	if header.Size < 1 || header.Size > webTemplateFileLimit {
		return nil, errInvalid
	}
	return io.ReadAll(io.LimitReader(file, webTemplateFileLimit))
}

func (h webTemplateHandler) uploadImage(ctx context.Context, revision, name, mimeType string, data []byte) error {
	if h.minio != nil {
		request, err := h.minio.request(ctx, http.MethodPut, "templates/"+revision+"/"+name, mimeType, data, time.Now())
		if err != nil {
			return err
		}
		response, err := h.client.Do(request)
		if err != nil {
			return errUpstream
		}
		defer response.Body.Close()
		if response.StatusCode/100 != 2 {
			return errUpstream
		}
		return nil
	}
	key := h.imageKey(revision, name)
	endpoint, token := h.objects.upload(key, uploadInput{ByteLength: int64(len(data)), MIME: mimeType})
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	if err := form.WriteField("token", token); err != nil {
		return err
	}
	if err := form.WriteField("key", key); err != nil {
		return err
	}
	part, err := form.CreatePart(textproto.MIMEHeader{
		"Content-Disposition": {mime.FormatMediaType("form-data", map[string]string{"name": "file", "filename": name})},
		"Content-Type":        {mimeType},
	})
	if err != nil {
		return err
	}
	if _, err := part.Write(data); err != nil {
		return err
	}
	if err := form.Close(); err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, &body)
	if err != nil {
		return errUpstream
	}
	req.Header.Set("Content-Type", form.FormDataContentType())
	response, err := h.client.Do(req)
	if err != nil {
		return errUpstream
	}
	defer response.Body.Close()
	if response.StatusCode/100 != 2 {
		return errUpstream
	}
	return nil
}

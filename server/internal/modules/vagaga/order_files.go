package vagaga

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"database/sql"
	"encoding/hex"
	"errors"
	"io"
	"mime"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-sql-driver/mysql"
)

const (
	OrderFilesPrefix = "/api/v1/order-files"

	orderFileKindPreview = "preview"
	orderFileKindNormal  = "normal"
	orderFileKindFinal   = "final"
	orderFileKindOther   = "other"
)

var (
	safeOrderKeySegment = regexp.MustCompile(`[^A-Za-z0-9._-]+`)
	validBatchDate      = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
)

type orderFileObjectStore interface {
	objectStore
	downloadAs(key, fileName string) string
}

type orderFileMinIOClient interface {
	putObject(ctx context.Context, key, mimeType string, data []byte) error
	getObject(ctx context.Context, key string) (*http.Response, error)
}

type minioOrderFileBackend struct {
	minio  *templateMinIO
	client *http.Client
}

func (b minioOrderFileBackend) putObject(ctx context.Context, key, mimeType string, data []byte) error {
	req, err := b.minio.request(ctx, http.MethodPut, key, mimeType, data, time.Now())
	if err != nil {
		return err
	}
	res, err := b.client.Do(req)
	if err != nil {
		return errUpstream
	}
	defer res.Body.Close()
	if res.StatusCode/100 != 2 {
		return errUpstream
	}
	return nil
}

func (b minioOrderFileBackend) getObject(ctx context.Context, key string) (*http.Response, error) {
	req, err := b.minio.request(ctx, http.MethodGet, key, "", nil, time.Now())
	if err != nil {
		return nil, err
	}
	res, err := b.client.Do(req)
	if err != nil {
		return nil, errUpstream
	}
	if res.StatusCode == http.StatusNotFound {
		_ = res.Body.Close()
		return nil, errObjectMissing
	}
	if res.StatusCode != http.StatusOK {
		_ = res.Body.Close()
		return nil, errUpstream
	}
	return res, nil
}

type orderFileRecord struct {
	ID           string    `json:"id"`
	OrderNumber  string    `json:"orderNumber"`
	BatchDate    string    `json:"batchDate"`
	Kind         string    `json:"kind"`
	VersionNo    int       `json:"versionNo"`
	VersionLabel string    `json:"versionLabel"`
	FileName     string    `json:"fileName"`
	ObjectKey    string    `json:"objectKey"`
	MIME         string    `json:"mime"`
	ByteLength   int64     `json:"byteLength"`
	SHA256       string    `json:"sha256"`
	CreatedAt    time.Time `json:"createdAt"`
}

type orderFileView struct {
	ID           string `json:"id"`
	OrderNumber  string `json:"orderNumber"`
	BatchDate    string `json:"batchDate"`
	Kind         string `json:"kind"`
	VersionNo    int    `json:"versionNo"`
	VersionLabel string `json:"versionLabel"`
	FileName     string `json:"fileName"`
	MIME         string `json:"mime"`
	ByteLength   int64  `json:"byteLength"`
	SHA256       string `json:"sha256"`
	CreatedAt    string `json:"createdAt"`
	PreviewURL   string `json:"previewUrl"`
	DownloadURL  string `json:"downloadUrl"`
}

type orderFileGroup struct {
	OrderNumber   string          `json:"orderNumber"`
	BatchDate     string          `json:"batchDate"`
	LatestVersion int             `json:"latestVersion"`
	UpdatedAt     string          `json:"updatedAt"`
	Files         []orderFileView `json:"files"`
}

type orderFilePresignInput struct {
	OrderNumber  string `json:"orderNumber"`
	BatchDate    string `json:"batchDate"`
	Kind         string `json:"kind"`
	VersionNo    int    `json:"versionNo"`
	VersionLabel string `json:"versionLabel"`
	FileName     string `json:"fileName"`
	MIME         string `json:"mime"`
	ByteLength   int64  `json:"byteLength"`
	SHA256       string `json:"sha256"`
}

type orderFileCompleteInput struct {
	orderFilePresignInput
	ObjectKey string `json:"objectKey"`
}

type orderFileRepo interface {
	ensureSchema(ctx context.Context) error
	findByID(ctx context.Context, id string) (orderFileRecord, bool, error)
	findByOrderSHA(ctx context.Context, orderNumber, sha string) (orderFileRecord, bool, error)
	insert(ctx context.Context, rec orderFileRecord) (orderFileRecord, error)
	search(ctx context.Context, query string, orderLimit int) ([]orderFileRecord, error)
	deleteByID(ctx context.Context, id string) (bool, error)
}

type mysqlOrderFileRepo struct {
	db     *sql.DB
	onceMu sync.Mutex
	ready  bool
}

func (r *mysqlOrderFileRepo) ensureSchema(ctx context.Context) error {
	r.onceMu.Lock()
	defer r.onceMu.Unlock()
	if r.ready {
		return nil
	}
	ctx, cancel := context.WithTimeout(ctx, databaseTimeout)
	defer cancel()
	_, err := r.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS order_files (
		id            CHAR(32)     NOT NULL PRIMARY KEY,
		order_number  VARCHAR(191) NOT NULL,
		batch_date    VARCHAR(16)  NOT NULL DEFAULT '',
		kind          VARCHAR(32)  NOT NULL,
		version_no    INT          NOT NULL DEFAULT 1,
		version_label VARCHAR(32)  NOT NULL DEFAULT '第一版',
		file_name     VARCHAR(255) NOT NULL,
		object_key    VARCHAR(255) NOT NULL,
		mime          VARCHAR(64)  NOT NULL,
		byte_length   BIGINT       NOT NULL,
		sha256        CHAR(64)     NOT NULL,
		created_at    DATETIME(6)  NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
		UNIQUE KEY uk_order_files_order_sha (order_number, sha256),
		KEY idx_order_files_order (order_number, version_no, created_at),
		KEY idx_order_files_created (created_at)
	) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
	if err != nil {
		return err
	}
	r.ready = true
	return nil
}

func (r *mysqlOrderFileRepo) findByID(ctx context.Context, id string) (orderFileRecord, bool, error) {
	ctx, cancel := context.WithTimeout(ctx, databaseTimeout)
	defer cancel()
	var rec orderFileRecord
	err := r.db.QueryRowContext(ctx, `SELECT id, order_number, batch_date, kind, version_no, version_label, file_name, object_key, mime, byte_length, sha256, created_at
		FROM order_files WHERE id=? LIMIT 1`, id).
		Scan(&rec.ID, &rec.OrderNumber, &rec.BatchDate, &rec.Kind, &rec.VersionNo, &rec.VersionLabel, &rec.FileName, &rec.ObjectKey, &rec.MIME, &rec.ByteLength, &rec.SHA256, &rec.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return orderFileRecord{}, false, nil
	}
	return rec, err == nil, err
}

func (r *mysqlOrderFileRepo) findByOrderSHA(ctx context.Context, orderNumber, sha string) (orderFileRecord, bool, error) {
	ctx, cancel := context.WithTimeout(ctx, databaseTimeout)
	defer cancel()
	var rec orderFileRecord
	err := r.db.QueryRowContext(ctx, `SELECT id, order_number, batch_date, kind, version_no, version_label, file_name, object_key, mime, byte_length, sha256, created_at
		FROM order_files WHERE order_number=? AND sha256=? LIMIT 1`, orderNumber, sha).
		Scan(&rec.ID, &rec.OrderNumber, &rec.BatchDate, &rec.Kind, &rec.VersionNo, &rec.VersionLabel, &rec.FileName, &rec.ObjectKey, &rec.MIME, &rec.ByteLength, &rec.SHA256, &rec.CreatedAt)
	if errors.Is(err, sql.ErrNoRows) {
		return orderFileRecord{}, false, nil
	}
	return rec, err == nil, err
}

func (r *mysqlOrderFileRepo) insert(ctx context.Context, rec orderFileRecord) (orderFileRecord, error) {
	ctx, cancel := context.WithTimeout(ctx, databaseTimeout)
	defer cancel()
	_, err := r.db.ExecContext(ctx, `INSERT INTO order_files
		(id, order_number, batch_date, kind, version_no, version_label, file_name, object_key, mime, byte_length, sha256, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		rec.ID, rec.OrderNumber, rec.BatchDate, rec.Kind, rec.VersionNo, rec.VersionLabel,
		rec.FileName, rec.ObjectKey, rec.MIME, rec.ByteLength, rec.SHA256, rec.CreatedAt.UTC())
	if err != nil {
		var myErr *mysql.MySQLError
		if errors.As(err, &myErr) && myErr.Number == 1062 {
			existing, ok, findErr := r.findByOrderSHA(ctx, rec.OrderNumber, rec.SHA256)
			if findErr == nil && ok {
				return existing, nil
			}
		}
		return orderFileRecord{}, err
	}
	return rec, nil
}

func (r *mysqlOrderFileRepo) search(ctx context.Context, query string, orderLimit int) ([]orderFileRecord, error) {
	ctx, cancel := context.WithTimeout(ctx, databaseTimeout)
	defer cancel()
	if orderLimit <= 0 || orderLimit > 100 {
		orderLimit = 30
	}

	var orderRows *sql.Rows
	var err error
	if query == "" {
		orderRows, err = r.db.QueryContext(ctx, `SELECT order_number FROM order_files
			GROUP BY order_number ORDER BY MAX(created_at) DESC LIMIT ?`, orderLimit)
	} else {
		pattern := "%" + escapeLike(query) + "%"
		orderRows, err = r.db.QueryContext(ctx, `SELECT order_number FROM order_files
			WHERE order_number LIKE ? ESCAPE '\\' OR file_name LIKE ? ESCAPE '\\'
			GROUP BY order_number ORDER BY MAX(created_at) DESC LIMIT ?`, pattern, pattern, orderLimit)
	}
	if err != nil {
		return nil, err
	}
	defer orderRows.Close()

	var orderNumbers []string
	for orderRows.Next() {
		var num string
		if err := orderRows.Scan(&num); err != nil {
			return nil, err
		}
		orderNumbers = append(orderNumbers, num)
	}
	if err := orderRows.Err(); err != nil {
		return nil, err
	}
	if len(orderNumbers) == 0 {
		return []orderFileRecord{}, nil
	}

	placeholders := strings.Repeat("?,", len(orderNumbers))
	placeholders = placeholders[:len(placeholders)-1]
	args := make([]any, len(orderNumbers))
	for i, n := range orderNumbers {
		args[i] = n
	}

	rows, err := r.db.QueryContext(ctx, `SELECT id, order_number, batch_date, kind, version_no, version_label, file_name, object_key, mime, byte_length, sha256, created_at
		FROM order_files WHERE order_number IN (`+placeholders+`)
		ORDER BY created_at DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var out []orderFileRecord
	for rows.Next() {
		var rec orderFileRecord
		if err := rows.Scan(&rec.ID, &rec.OrderNumber, &rec.BatchDate, &rec.Kind, &rec.VersionNo, &rec.VersionLabel, &rec.FileName, &rec.ObjectKey, &rec.MIME, &rec.ByteLength, &rec.SHA256, &rec.CreatedAt); err != nil {
			return nil, err
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

func (r *mysqlOrderFileRepo) deleteByID(ctx context.Context, id string) (bool, error) {
	ctx, cancel := context.WithTimeout(ctx, databaseTimeout)
	defer cancel()
	res, err := r.db.ExecContext(ctx, `DELETE FROM order_files WHERE id=?`, id)
	if err != nil {
		return false, err
	}
	n, err := res.RowsAffected()
	return n > 0, err
}

func escapeLike(value string) string {
	r := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return r.Replace(value)
}

type orderFilesHandler struct {
	repo        orderFileRepo
	minio       orderFileMinIOClient
	qiniu       orderFileObjectStore
	maxBytes    int64
	uploadToken string
	logger      func(error)
}

// OrderFilesFromEnvironment creates the /api/v1/order-files handler backed by MySQL + MinIO (preferred) or Qiniu.
func OrderFilesFromEnvironment(vagagaDB, appDB *sql.DB, logger func(error)) (http.Handler, *sql.DB) {
	var minioBackend orderFileMinIOClient
	var qiniuBackend orderFileObjectStore

	if env("PIC_SHARED_TEMPLATE_MINIO_ENDPOINT") != "" {
		minioCfg, _, err := templateMinIOFromEnvironment()
		if err != nil {
			if logger != nil {
				logger(err)
			}
			return unavailableOrderFiles("MinIO 共享存储配置无效，请检查 PIC_SHARED_TEMPLATE_MINIO_* 环境变量"), nil
		}
		minioBackend = minioOrderFileBackend{minio: minioCfg, client: newTemplateImageClient()}
	} else if q, err := qiniuFromEnvironment(); err == nil {
		qiniuBackend = q
	} else {
		return unavailableOrderFiles("对象存储尚未配置，请先在服务端配置 MinIO（PIC_SHARED_TEMPLATE_MINIO_*）或七牛云（PAIDAN_QINIU_*）"), nil
	}

	var opened *sql.DB
	db := vagagaDB
	if db == nil {
		if dsn := env("PAIDAN_MYSQL_DSN"); dsn != "" {
			var err error
			opened, err = OpenDatabase(dsn)
			if err != nil {
				if logger != nil {
					logger(err)
				}
				return unavailableOrderFiles("订单图库数据库连接失败"), nil
			}
			db = opened
		} else {
			db = appDB
		}
	}
	if db == nil {
		return unavailableOrderFiles("订单图库缺少数据库连接"), nil
	}
	maxBytes := int64(defaultFileLimit)
	if raw := env("PAIDAN_MAX_FILE_BYTES"); raw != "" {
		if parsed, parseErr := strconv.ParseInt(raw, 10, 64); parseErr == nil && parsed > 0 {
			maxBytes = parsed
		}
	}
	h := &orderFilesHandler{
		repo:        &mysqlOrderFileRepo{db: db},
		minio:       minioBackend,
		qiniu:       qiniuBackend,
		maxBytes:    maxBytes,
		uploadToken: env("ORDER_FILES_UPLOAD_TOKEN"),
		logger:      logger,
	}
	return h.routes(), opened
}

func newOrderFilesHandler(repo orderFileRepo, qiniu orderFileObjectStore, minio orderFileMinIOClient, maxBytes int64, uploadToken string) http.Handler {
	if maxBytes <= 0 {
		maxBytes = defaultFileLimit
	}
	h := &orderFilesHandler{repo: repo, qiniu: qiniu, minio: minio, maxBytes: maxBytes, uploadToken: uploadToken}
	return h.routes()
}

func unavailableOrderFiles(message string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		writeJSON(w, http.StatusServiceUnavailable, map[string]any{"code": http.StatusServiceUnavailable, "message": message})
	})
}

func (h *orderFilesHandler) routes() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+OrderFilesPrefix, h.search)
	mux.HandleFunc("POST "+OrderFilesPrefix+"/presign", h.presign)
	mux.HandleFunc("POST "+OrderFilesPrefix+"/upload", h.serverUpload)
	mux.HandleFunc("POST "+OrderFilesPrefix+"/complete", h.complete)
	mux.HandleFunc("GET "+OrderFilesPrefix+"/{id}/content", h.content)
	mux.HandleFunc("DELETE "+OrderFilesPrefix+"/{id}", h.remove)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Content-Type-Options", "nosniff")
		if !strings.HasSuffix(r.URL.Path, "/content") {
			w.Header().Set("Cache-Control", "no-store")
		}
		mux.ServeHTTP(w, r)
	})
}

func (h *orderFilesHandler) replyOK(w http.ResponseWriter, data any) {
	writeJSON(w, http.StatusOK, map[string]any{"code": 0, "message": "success", "data": data})
}

func (h *orderFilesHandler) replyErr(w http.ResponseWriter, status int, message string) {
	writeJSON(w, status, map[string]any{"code": status, "message": message})
}

func (h *orderFilesHandler) checkWriteAuth(r *http.Request) bool {
	if h.uploadToken == "" {
		return true
	}
	if origin := env("PIC_ORIGIN"); origin != "" && r.Header.Get("Origin") == origin {
		return true
	}
	scheme, token, ok := strings.Cut(strings.TrimSpace(r.Header.Get("Authorization")), " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") {
		return false
	}
	return subtle.ConstantTimeCompare([]byte(token), []byte(h.uploadToken)) == 1
}

func normalizeOrderFileInput(in *orderFilePresignInput, maxBytes int64) (string, bool) {
	in.OrderNumber = strings.TrimSpace(in.OrderNumber)
	in.FileName = strings.TrimSpace(in.FileName)
	in.BatchDate = strings.TrimSpace(in.BatchDate)
	in.Kind = strings.TrimSpace(strings.ToLower(in.Kind))
	in.VersionLabel = strings.TrimSpace(in.VersionLabel)
	in.MIME = strings.TrimSpace(strings.ToLower(in.MIME))
	in.SHA256 = strings.TrimSpace(strings.ToLower(in.SHA256))

	if !validOrderNumber(in.OrderNumber) {
		return "订单号格式无效", false
	}
	if !validFileName(in.FileName) {
		return "文件名格式无效", false
	}
	if in.BatchDate != "" && !validBatchDate.MatchString(in.BatchDate) {
		return "日期格式应为 YYYY-MM-DD", false
	}
	switch in.Kind {
	case orderFileKindPreview, orderFileKindNormal, orderFileKindFinal, orderFileKindOther:
	case "":
		in.Kind = orderFileKindOther
	default:
		return "不支持的图片类型", false
	}
	if in.VersionNo <= 0 {
		in.VersionNo = 1
	}
	if in.VersionNo > 99 {
		return "版本号超出范围", false
	}
	if in.VersionLabel == "" {
		in.VersionLabel = defaultVersionLabel(in.VersionNo)
	}
	if len(in.VersionLabel) > 32 {
		return "版本名称过长", false
	}
	if imageExtensions[in.MIME] == "" {
		return "仅支持 PNG / JPG / WEBP / GIF 图片", false
	}
	if in.ByteLength <= 0 || in.ByteLength > maxBytes {
		return "文件大小超出限制", false
	}
	if !validHex(in.SHA256, 64) {
		return "缺少有效的文件 SHA-256 校验值", false
	}
	return "", true
}

func defaultVersionLabel(n int) string {
	labels := map[int]string{1: "第一版", 2: "第二版", 3: "第三版", 4: "第四版", 5: "第五版"}
	if s, ok := labels[n]; ok {
		return s
	}
	return "第" + strconv.Itoa(n) + "版"
}

func buildOrderFileObjectKey(in orderFilePresignInput) string {
	safeOrder := safeOrderKeySegment.ReplaceAllString(in.OrderNumber, "_")
	safeOrder = strings.Trim(safeOrder, "._-")
	if safeOrder == "" {
		safeOrder = "order"
	}
	if len(safeOrder) > 80 {
		safeOrder = safeOrder[:80]
	}
	ext := imageExtensions[in.MIME]
	return "order-files/" + safeOrder + "/" + in.SHA256[:16] + "_" + in.Kind + "_v" + strconv.Itoa(in.VersionNo) + "." + ext
}

func (h *orderFilesHandler) toView(rec orderFileRecord) orderFileView {
	previewURL := OrderFilesPrefix + "/" + rec.ID + "/content"
	downloadURL := previewURL + "?download=1"
	if h.minio == nil && h.qiniu != nil {
		previewURL = h.qiniu.download(rec.ObjectKey)
		downloadURL = h.qiniu.downloadAs(rec.ObjectKey, rec.FileName)
	}
	return orderFileView{
		ID:           rec.ID,
		OrderNumber:  rec.OrderNumber,
		BatchDate:    rec.BatchDate,
		Kind:         rec.Kind,
		VersionNo:    rec.VersionNo,
		VersionLabel: rec.VersionLabel,
		FileName:     rec.FileName,
		MIME:         rec.MIME,
		ByteLength:   rec.ByteLength,
		SHA256:       rec.SHA256,
		CreatedAt:    rec.CreatedAt.UTC().Format(time.RFC3339),
		PreviewURL:   previewURL,
		DownloadURL:  downloadURL,
	}
}

func (h *orderFilesHandler) presign(w http.ResponseWriter, r *http.Request) {
	if !h.checkWriteAuth(r) {
		h.replyErr(w, http.StatusUnauthorized, "上传令牌无效")
		return
	}
	var in orderFilePresignInput
	if !decode(w, r, &in) {
		return
	}
	if msg, ok := normalizeOrderFileInput(&in, h.maxBytes); !ok {
		h.replyErr(w, http.StatusBadRequest, msg)
		return
	}
	if err := h.repo.ensureSchema(r.Context()); err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusServiceUnavailable, "初始化订单图库数据表失败")
		return
	}
	existing, found, err := h.repo.findByOrderSHA(r.Context(), in.OrderNumber, in.SHA256)
	if err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusInternalServerError, "查询历史记录失败")
		return
	}
	if found {
		h.replyOK(w, map[string]any{
			"exists": true,
			"item":   h.toView(existing),
		})
		return
	}
	key := buildOrderFileObjectKey(in)
	if h.minio != nil {
		h.replyOK(w, map[string]any{
			"exists":     false,
			"uploadMode": "server",
			"uploadUrl":  OrderFilesPrefix + "/upload",
			"objectKey":  key,
		})
		return
	}
	uploadURL, token := h.qiniu.upload(key, uploadInput{ByteLength: in.ByteLength, MIME: in.MIME})
	h.replyOK(w, map[string]any{
		"exists":     false,
		"uploadMode": "qiniu",
		"uploadUrl":  uploadURL,
		"token":      token,
		"objectKey":  key,
	})
}

func (h *orderFilesHandler) serverUpload(w http.ResponseWriter, r *http.Request) {
	if !h.checkWriteAuth(r) {
		h.replyErr(w, http.StatusUnauthorized, "上传令牌无效")
		return
	}
	if h.minio == nil {
		h.replyErr(w, http.StatusBadRequest, "当前后端使用七牛直传模式，请通过 presign + complete 上传")
		return
	}
	if err := r.ParseMultipartForm(8 << 20); err != nil {
		h.replyErr(w, http.StatusBadRequest, "解析上传表单失败")
		return
	}
	defer func() {
		if r.MultipartForm != nil {
			_ = r.MultipartForm.RemoveAll()
		}
	}()

	file, header, err := r.FormFile("file")
	if err != nil {
		h.replyErr(w, http.StatusBadRequest, "缺少上传图片文件")
		return
	}
	defer file.Close()

	data, err := io.ReadAll(io.LimitReader(file, h.maxBytes+1))
	if err != nil {
		h.replyErr(w, http.StatusBadRequest, "读取上传文件失败")
		return
	}
	if int64(len(data)) == 0 || int64(len(data)) > h.maxBytes {
		h.replyErr(w, http.StatusBadRequest, "文件大小超出限制")
		return
	}

	versionNo := 1
	if rawVer := strings.TrimSpace(r.FormValue("versionNo")); rawVer != "" {
		if parsed, parseErr := strconv.Atoi(rawVer); parseErr == nil && parsed > 0 {
			versionNo = parsed
		}
	}
	fileName := strings.TrimSpace(r.FormValue("fileName"))
	if fileName == "" && header != nil {
		fileName = strings.TrimSpace(header.Filename)
	}
	mimeType := strings.TrimSpace(strings.ToLower(r.FormValue("mime")))
	if imageExtensions[mimeType] == "" {
		detected := http.DetectContentType(data)
		if imageExtensions[detected] != "" {
			mimeType = detected
		}
	}
	sum := sha256.Sum256(data)
	shaHex := hex.EncodeToString(sum[:])

	in := orderFilePresignInput{
		OrderNumber:  r.FormValue("orderNumber"),
		BatchDate:    r.FormValue("batchDate"),
		Kind:         r.FormValue("kind"),
		VersionNo:    versionNo,
		VersionLabel: r.FormValue("versionLabel"),
		FileName:     fileName,
		MIME:         mimeType,
		ByteLength:   int64(len(data)),
		SHA256:       shaHex,
	}
	if msg, ok := normalizeOrderFileInput(&in, h.maxBytes); !ok {
		h.replyErr(w, http.StatusBadRequest, msg)
		return
	}
	if err := h.repo.ensureSchema(r.Context()); err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusServiceUnavailable, "初始化订单图库数据表失败")
		return
	}
	if existing, found, err := h.repo.findByOrderSHA(r.Context(), in.OrderNumber, in.SHA256); err == nil && found {
		h.replyOK(w, map[string]any{"item": h.toView(existing), "deduplicated": true})
		return
	}

	key := buildOrderFileObjectKey(in)
	if err := h.minio.putObject(r.Context(), key, in.MIME, data); err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusBadGateway, "上传 MinIO 共享存储失败，请稍后重试")
		return
	}

	id, err := newID()
	if err != nil {
		h.replyErr(w, http.StatusInternalServerError, "生成记录编号失败")
		return
	}
	rec := orderFileRecord{
		ID:           id,
		OrderNumber:  in.OrderNumber,
		BatchDate:    in.BatchDate,
		Kind:         in.Kind,
		VersionNo:    in.VersionNo,
		VersionLabel: in.VersionLabel,
		FileName:     in.FileName,
		ObjectKey:    key,
		MIME:         in.MIME,
		ByteLength:   in.ByteLength,
		SHA256:       in.SHA256,
		CreatedAt:    time.Now().UTC(),
	}
	saved, err := h.repo.insert(r.Context(), rec)
	if err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusInternalServerError, "保存订单图片记录失败")
		return
	}
	h.replyOK(w, map[string]any{"item": h.toView(saved), "deduplicated": false})
}

func (h *orderFilesHandler) complete(w http.ResponseWriter, r *http.Request) {
	if !h.checkWriteAuth(r) {
		h.replyErr(w, http.StatusUnauthorized, "上传令牌无效")
		return
	}
	if h.qiniu == nil {
		h.replyErr(w, http.StatusBadRequest, "当前后端使用 MinIO 上传接口，请直接提交到 /upload")
		return
	}
	var in orderFileCompleteInput
	if !decode(w, r, &in) {
		return
	}
	if msg, ok := normalizeOrderFileInput(&in.orderFilePresignInput, h.maxBytes); !ok {
		h.replyErr(w, http.StatusBadRequest, msg)
		return
	}
	expectedKey := buildOrderFileObjectKey(in.orderFilePresignInput)
	if strings.TrimSpace(in.ObjectKey) != expectedKey {
		h.replyErr(w, http.StatusBadRequest, "对象路径与预签名不一致")
		return
	}
	if err := h.repo.ensureSchema(r.Context()); err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusServiceUnavailable, "初始化订单图库数据表失败")
		return
	}
	if existing, found, err := h.repo.findByOrderSHA(r.Context(), in.OrderNumber, in.SHA256); err == nil && found {
		h.replyOK(w, map[string]any{"item": h.toView(existing), "deduplicated": true})
		return
	}

	stat, err := h.qiniu.stat(r.Context(), expectedKey)
	if errors.Is(err, errObjectMissing) {
		h.replyErr(w, http.StatusConflict, "文件尚未上传到对象存储，请重试")
		return
	}
	if err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusBadGateway, "校验对象存储文件失败，请稍后重试")
		return
	}
	if stat.Size != in.ByteLength {
		h.replyErr(w, http.StatusConflict, "对象存储文件大小与上传声明不一致")
		return
	}

	id, err := newID()
	if err != nil {
		h.replyErr(w, http.StatusInternalServerError, "生成记录编号失败")
		return
	}
	rec := orderFileRecord{
		ID:           id,
		OrderNumber:  in.OrderNumber,
		BatchDate:    in.BatchDate,
		Kind:         in.Kind,
		VersionNo:    in.VersionNo,
		VersionLabel: in.VersionLabel,
		FileName:     in.FileName,
		ObjectKey:    expectedKey,
		MIME:         in.MIME,
		ByteLength:   in.ByteLength,
		SHA256:       in.SHA256,
		CreatedAt:    time.Now().UTC(),
	}
	saved, err := h.repo.insert(r.Context(), rec)
	if err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusInternalServerError, "保存订单图片记录失败")
		return
	}
	h.replyOK(w, map[string]any{"item": h.toView(saved), "deduplicated": false})
}

func (h *orderFilesHandler) content(w http.ResponseWriter, r *http.Request) {
	id := strings.TrimSpace(r.PathValue("id"))
	if !validHex(id, 32) {
		h.replyErr(w, http.StatusBadRequest, "无效的记录编号")
		return
	}
	if err := h.repo.ensureSchema(r.Context()); err != nil {
		h.replyErr(w, http.StatusServiceUnavailable, "订单图库数据库暂不可用")
		return
	}
	rec, found, err := h.repo.findByID(r.Context(), id)
	if err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusInternalServerError, "查询图片记录失败")
		return
	}
	if !found {
		h.replyErr(w, http.StatusNotFound, "找不到该图片记录")
		return
	}
	if h.minio == nil && h.qiniu != nil {
		target := h.qiniu.download(rec.ObjectKey)
		if r.URL.Query().Get("download") == "1" {
			target = h.qiniu.downloadAs(rec.ObjectKey, rec.FileName)
		}
		http.Redirect(w, r, target, http.StatusFound)
		return
	}
	res, err := h.minio.getObject(r.Context(), rec.ObjectKey)
	if errors.Is(err, errObjectMissing) {
		h.replyErr(w, http.StatusNotFound, "MinIO 中找不到该图片文件")
		return
	}
	if err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusBadGateway, "读取 MinIO 图片失败")
		return
	}
	defer res.Body.Close()

	w.Header().Set("Content-Type", rec.MIME)
	w.Header().Set("Cache-Control", "private, max-age=3600")
	if rec.ByteLength > 0 {
		w.Header().Set("Content-Length", strconv.FormatInt(rec.ByteLength, 10))
	}
	if r.URL.Query().Get("download") == "1" {
		disposition := mime.FormatMediaType("attachment", map[string]string{"filename": rec.FileName})
		if disposition == "" {
			disposition = "attachment; filename*=UTF-8''" + url.PathEscape(rec.FileName)
		}
		w.Header().Set("Content-Disposition", disposition)
	}
	w.WriteHeader(http.StatusOK)
	_, _ = io.Copy(w, io.LimitReader(res.Body, h.maxBytes))
}

func kindRank(kind string) int {
	switch kind {
	case orderFileKindPreview:
		return 1
	case orderFileKindNormal:
		return 2
	case orderFileKindFinal:
		return 3
	default:
		return 4
	}
}

func (h *orderFilesHandler) search(w http.ResponseWriter, r *http.Request) {
	if err := h.repo.ensureSchema(r.Context()); err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusServiceUnavailable, "订单图库数据库暂不可用")
		return
	}
	query := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(query) > 200 {
		h.replyErr(w, http.StatusBadRequest, "搜索关键词过长")
		return
	}
	limit := 30
	if raw := strings.TrimSpace(r.URL.Query().Get("limit")); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 && parsed <= 100 {
			limit = parsed
		}
	}
	records, err := h.repo.search(r.Context(), query, limit)
	if err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusInternalServerError, "查询订单图片失败")
		return
	}

	groupMap := make(map[string]*orderFileGroup)
	groupTime := make(map[string]time.Time)
	var orderKeys []string
	for _, rec := range records {
		g, ok := groupMap[rec.OrderNumber]
		if !ok {
			g = &orderFileGroup{
				OrderNumber:   rec.OrderNumber,
				BatchDate:     rec.BatchDate,
				LatestVersion: rec.VersionNo,
				UpdatedAt:     rec.CreatedAt.UTC().Format(time.RFC3339),
			}
			groupMap[rec.OrderNumber] = g
			groupTime[rec.OrderNumber] = rec.CreatedAt
			orderKeys = append(orderKeys, rec.OrderNumber)
		}
		if rec.VersionNo > g.LatestVersion {
			g.LatestVersion = rec.VersionNo
		}
		if rec.BatchDate != "" && rec.BatchDate > g.BatchDate {
			g.BatchDate = rec.BatchDate
		}
		if rec.CreatedAt.After(groupTime[rec.OrderNumber]) {
			groupTime[rec.OrderNumber] = rec.CreatedAt
			g.UpdatedAt = rec.CreatedAt.UTC().Format(time.RFC3339)
		}
		g.Files = append(g.Files, h.toView(rec))
	}

	slices.SortFunc(orderKeys, func(a, b string) int {
		if groupTime[a].After(groupTime[b]) {
			return -1
		}
		if groupTime[b].After(groupTime[a]) {
			return 1
		}
		return strings.Compare(a, b)
	})

	groups := make([]orderFileGroup, 0, len(orderKeys))
	for _, key := range orderKeys {
		g := groupMap[key]
		slices.SortFunc(g.Files, func(a, b orderFileView) int {
			if a.VersionNo != b.VersionNo {
				return b.VersionNo - a.VersionNo
			}
			if kindRank(a.Kind) != kindRank(b.Kind) {
				return kindRank(a.Kind) - kindRank(b.Kind)
			}
			return strings.Compare(b.CreatedAt, a.CreatedAt)
		})
		groups = append(groups, *g)
	}

	storageMode := "qiniu"
	if h.minio != nil {
		storageMode = "minio"
	}

	h.replyOK(w, map[string]any{
		"query":       query,
		"storageMode": storageMode,
		"totalOrders": len(groups),
		"totalFiles":  len(records),
		"orders":      groups,
	})
}

func (h *orderFilesHandler) remove(w http.ResponseWriter, r *http.Request) {
	if !h.checkWriteAuth(r) {
		h.replyErr(w, http.StatusUnauthorized, "删除令牌无效")
		return
	}
	id := strings.TrimSpace(r.PathValue("id"))
	if !validHex(id, 32) {
		h.replyErr(w, http.StatusBadRequest, "无效的记录编号")
		return
	}
	if err := h.repo.ensureSchema(r.Context()); err != nil {
		h.replyErr(w, http.StatusServiceUnavailable, "订单图库数据库暂不可用")
		return
	}
	deleted, err := h.repo.deleteByID(r.Context(), id)
	if err != nil {
		if h.logger != nil {
			h.logger(err)
		}
		h.replyErr(w, http.StatusInternalServerError, "删除记录失败")
		return
	}
	if !deleted {
		h.replyErr(w, http.StatusNotFound, "找不到该图片记录")
		return
	}
	h.replyOK(w, map[string]any{"deleted": true})
}

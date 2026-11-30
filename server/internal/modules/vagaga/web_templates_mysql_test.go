package vagaga

import (
	"bytes"
	"context"
	"encoding/json"
	"image"
	"image/png"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestMinIOTemplateMatchesPCStorage(t *testing.T) {
	minio := templateMinIO{endpoint: "http://localhost:9000", bucket: "sample-templates", region: "us-east-1", accessKey: "sample", secretKey: "secret"}
	const storageID = "ae04fc1b982a9f148dfb5b6d68c55737522da16015da487484e7e1ac49027e26"
	if got := minioTemplateStorageID(minio.endpoint+"/", minio.bucket); got != storageID {
		t.Fatalf("PC template namespace mismatch: %s", got)
	}
	key := "templates/" + strings.Repeat("ab", 16) + "/background.png"
	now := time.Date(2026, 11, 30, 1, 2, 3, 0, time.UTC)
	request, err := minio.request(context.Background(), http.MethodPut, key, "image/png", []byte("test png"), now)
	if err != nil {
		t.Fatal(err)
	}
	if request.URL.Path != "/sample-templates/"+key {
		t.Fatalf("template saved outside PC directory: %s", request.URL.Path)
	}
	const authorization = "AWS4-HMAC-SHA256 Credential=sample/20261130/us-east-1/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=f56c024b40478067868470943e3e7514361f967869c04fa9d20e1bced32fd789"
	if request.Header.Get("Authorization") != authorization {
		t.Fatal("S3 signature is incompatible")
	}
}

type templateTestObjects struct {
	url   string
	mu    sync.Mutex
	files map[string][]byte
}

func (o *templateTestObjects) upload(_ string, _ uploadInput) (string, string) {
	return o.url + "/upload", "test-token"
}
func (o *templateTestObjects) download(key string) string { return o.url + "/" + key }
func (o *templateTestObjects) stat(_ context.Context, key string) (objectInfo, error) {
	o.mu.Lock()
	defer o.mu.Unlock()
	if data := o.files[key]; len(data) != 0 {
		return objectInfo{Size: int64(len(data))}, nil
	}
	return objectInfo{}, errObjectMissing
}

func TestWebTemplateSharedRoundTrip(t *testing.T) {
	dsn := os.Getenv("PAIDAN_TEST_MYSQL_DSN")
	if dsn == "" {
		t.Skip("PAIDAN_TEST_MYSQL_DSN is unset")
	}
	db, err := OpenDatabase(dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	ctx := context.Background()
	workspace, err := newID()
	if err != nil {
		t.Fatal(err)
	}
	storage := "qiniu:https://test.invalid#" + workspace
	defer db.ExecContext(ctx, "DELETE FROM templates WHERE storage_id=?", storage)

	objects := &templateTestObjects{files: make(map[string][]byte)}
	imageServer := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		objects.mu.Lock()
		defer objects.mu.Unlock()
		if r.Method == "PUT" {
			if !strings.HasPrefix(r.URL.Path, "/sample-templates/templates/") || !strings.HasPrefix(r.Header.Get("Authorization"), "AWS4-HMAC-SHA256 ") {
				http.Error(w, "unexpected S3 request", 400)
				return
			}
			objects.files[r.URL.Path[1:]], _ = io.ReadAll(r.Body)
			return
		}
		if r.Method == "POST" {
			file, header, err := r.FormFile("file")
			if err != nil {
				http.Error(w, err.Error(), 400)
				return
			}
			defer file.Close()
			key := r.FormValue("key")
			want := "image/png"
			if header.Filename == "preview.webp" {
				want = "image/webp"
			}
			if header.Header.Get("Content-Type") != want {
				http.Error(w, "unexpected image format", 400)
				return
			}
			objects.files[key], _ = io.ReadAll(file)
			return
		}
		data := objects.files[r.URL.Path[1:]]
		if len(data) == 0 {
			http.NotFound(w, r)
			return
		}
		w.Write(data)
	}))
	defer imageServer.Close()
	objects.url = imageServer.URL
	h := webTemplateHandler{db: db, workspace: workspace, storage: storage, objects: objects, client: imageServer.Client(), logger: func(err error) { t.Log(err) }}.routes()
	var background bytes.Buffer
	if err := png.Encode(&background, image.NewRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}
	preview := []byte("RIFF\x00\x00\x00\x00WEBPVP8 ")
	layout := json.RawMessage(`{"template":{"w":1,"h":1,"slots":[{"x":0,"y":0,"w":1,"h":1}]},"states":[{}]}`)
	request := func(method, path string, draft *webTemplate) *httptest.ResponseRecorder {
		t.Helper()
		var body bytes.Buffer
		var contentType string
		if draft != nil {
			form := multipart.NewWriter(&body)
			encoded, err := json.Marshal(draft)
			if err != nil {
				t.Fatal(err)
			}
			if err := form.WriteField("draft", string(encoded)); err != nil {
				t.Fatal(err)
			}
			for name, data := range map[string][]byte{"background": background.Bytes(), "preview": preview} {
				part, err := form.CreateFormFile(name, name)
				if err != nil {
					t.Fatal(err)
				}
				if _, err := part.Write(data); err != nil {
					t.Fatal(err)
				}
			}
			if err := form.Close(); err != nil {
				t.Fatal(err)
			}
			contentType = form.FormDataContentType()
		}
		r := httptest.NewRequest(method, path, &body)
		r.Header.Set("Content-Type", contentType)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	read := func(w *httptest.ResponseRecorder) webTemplate {
		t.Helper()
		var reply struct{ Data webTemplate }
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &reply) != nil {
			t.Fatalf("response %d: %s", w.Code, w.Body)
		}
		return reply.Data
	}
	input := webTemplate{Code: "A14", Name: "网页模板", Width: 144, Height: 210, DPI: 600, Layout: layout}
	created := read(request("POST", webTemplatesPath, &input))
	if w := request("POST", webTemplatesPath, &input); w.Code != 409 {
		t.Fatalf("duplicate code: %d", w.Code)
	}
	path := webTemplatesPath + "/" + created.ID
	w := request("GET", path+"/background.png?version="+strconv.FormatInt(created.Version, 10), nil)
	if w.Code != 200 || !bytes.Equal(w.Body.Bytes(), background.Bytes()) {
		t.Fatalf("download: %d", w.Code)
	}
	var previousKey string
	if err := db.QueryRowContext(ctx, "SELECT background_key FROM templates WHERE storage_id=? AND id=?", storage, created.ID).Scan(&previousKey); err != nil {
		t.Fatal(err)
	}
	if previousKey != "templates/"+created.ID+"/background.png" {
		t.Fatalf("PC cannot locate %q", previousKey)
	}
	// Simulate an update by PC against the same shared record.
	if _, err := db.ExecContext(ctx, "UPDATE templates SET name=?,updated_at=? WHERE storage_id=? AND id=?", "PC 更新", created.Version+1, storage, created.ID); err != nil {
		t.Fatal(err)
	}
	input.Version = created.Version
	if w := request("PUT", path, &input); w.Code != 409 {
		t.Fatalf("stale update: %d", w.Code)
	}
	current := read(request("GET", path, nil))
	if current.Name != "PC 更新" || current.Version != created.Version+1 {
		t.Fatalf("unexpected PC update: %+v", current)
	}
	input.Version = current.Version
	updated := read(request("PUT", path, &input))
	if updated.ID != created.ID || updated.Version <= current.Version {
		t.Fatalf("version did not advance: %+v", updated)
	}
	minio := templateMinIO{endpoint: imageServer.URL, bucket: "sample-templates", region: "us-east-1", accessKey: "sample", secretKey: "secret"}
	minioStorage := minioTemplateStorageID(minio.endpoint, minio.bucket)
	defer db.ExecContext(ctx, "DELETE FROM templates WHERE storage_id=?", minioStorage)
	h = webTemplateHandler{db: db, storage: minioStorage, minio: &minio, client: imageServer.Client(), logger: func(err error) { t.Log(err) }}.routes()
	input.Version = 0
	fromMinIO := read(request("POST", webTemplatesPath, &input))
	previewURL := webTemplatesPath + "/" + fromMinIO.ID + "/preview.webp?version=" + strconv.FormatInt(fromMinIO.Version, 10)
	if w := request("GET", previewURL, nil); w.Code != 200 || !bytes.Equal(w.Body.Bytes(), preview) {
		t.Fatalf("MinIO preview download: %d %s", w.Code, w.Body)
	}
}

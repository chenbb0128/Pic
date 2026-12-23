package vagaga

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"mime/multipart"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

type fakeOrderFileRepo struct {
	records []orderFileRecord
}

func (f *fakeOrderFileRepo) ensureSchema(context.Context) error { return nil }

func (f *fakeOrderFileRepo) findByID(_ context.Context, id string) (orderFileRecord, bool, error) {
	for _, r := range f.records {
		if r.ID == id {
			return r, true, nil
		}
	}
	return orderFileRecord{}, false, nil
}

func (f *fakeOrderFileRepo) findByOrderSHA(_ context.Context, orderNumber, sha string) (orderFileRecord, bool, error) {
	for _, r := range f.records {
		if r.OrderNumber == orderNumber && r.SHA256 == sha {
			return r, true, nil
		}
	}
	return orderFileRecord{}, false, nil
}

func (f *fakeOrderFileRepo) insert(_ context.Context, rec orderFileRecord) (orderFileRecord, error) {
	if existing, ok, _ := f.findByOrderSHA(context.Background(), rec.OrderNumber, rec.SHA256); ok {
		return existing, nil
	}
	f.records = append(f.records, rec)
	return rec, nil
}

func (f *fakeOrderFileRepo) search(_ context.Context, query string, _ int) ([]orderFileRecord, error) {
	var out []orderFileRecord
	q := strings.ToLower(query)
	for _, r := range f.records {
		if q == "" || strings.Contains(strings.ToLower(r.OrderNumber), q) || strings.Contains(strings.ToLower(r.FileName), q) {
			out = append(out, r)
		}
	}
	return out, nil
}

func (f *fakeOrderFileRepo) deleteByID(_ context.Context, id string) (bool, error) {
	for i, r := range f.records {
		if r.ID == id {
			f.records = append(f.records[:i], f.records[i+1:]...)
			return true, nil
		}
	}
	return false, nil
}

type fakeOrderFileObjects struct {
	sizes map[string]int64
}

func (f *fakeOrderFileObjects) upload(key string, _ uploadInput) (string, string) {
	return "https://up-z2.qiniup.com", "token-for-" + key
}

func (f *fakeOrderFileObjects) stat(_ context.Context, key string) (objectInfo, error) {
	size, ok := f.sizes[key]
	if !ok {
		return objectInfo{}, errObjectMissing
	}
	return objectInfo{Size: size, ETag: "Fh12345678901234567890123456"}, nil
}

func (f *fakeOrderFileObjects) download(key string) string {
	return "https://cdn.example.com/" + key + "?e=999&token=sig"
}

func (f *fakeOrderFileObjects) downloadAs(key, fileName string) string {
	return "https://cdn.example.com/" + key + "?attname=" + url.QueryEscape(fileName) + "&e=999&token=sig"
}

type fakeMinIOClient struct {
	blobs map[string][]byte
}

func (f *fakeMinIOClient) putObject(_ context.Context, key, _ string, data []byte) error {
	f.blobs[key] = append([]byte(nil), data...)
	return nil
}

func (f *fakeMinIOClient) getObject(_ context.Context, key string) (*http.Response, error) {
	data, ok := f.blobs[key]
	if !ok {
		return nil, errObjectMissing
	}
	return &http.Response{
		StatusCode: http.StatusOK,
		Body:       io.NopCloser(bytes.NewReader(data)),
		Header:     make(http.Header),
	}, nil
}

func TestOrderFilesMinIOUploadStreamAndSearch(t *testing.T) {
	repo := &fakeOrderFileRepo{}
	minio := &fakeMinIOClient{blobs: map[string][]byte{}}
	h := newOrderFilesHandler(repo, nil, minio, 100<<20, "")

	pngBytes := []byte("\x89PNG\r\n\x1a\nfake-png-content")
	sum := sha256.Sum256(pngBytes)
	shaHex := hex.EncodeToString(sum[:])

	// 1. Presign reports server upload mode for MinIO
	presignBody, _ := json.Marshal(map[string]any{
		"orderNumber":  "261222-467958505110508",
		"batchDate":    "2026-12-23",
		"kind":         "final",
		"versionNo":    2,
		"versionLabel": "第二版",
		"fileName":     "261222-467958505110508_第二版_最终打印图.png",
		"mime":         "image/png",
		"byteLength":   len(pngBytes),
		"sha256":       shaHex,
	})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, OrderFilesPrefix+"/presign", bytes.NewReader(presignBody)))
	if rec.Code != http.StatusOK {
		t.Fatalf("presign status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var presignResp struct {
		Data struct {
			Exists     bool   `json:"exists"`
			UploadMode string `json:"uploadMode"`
			UploadURL  string `json:"uploadUrl"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &presignResp)
	if presignResp.Data.Exists || presignResp.Data.UploadMode != "server" {
		t.Fatalf("expected server uploadMode, got %+v", presignResp.Data)
	}

	// 2. Multipart upload stores directly to MinIO and saves record
	var formBuf bytes.Buffer
	mw := multipart.NewWriter(&formBuf)
	_ = mw.WriteField("orderNumber", "261222-467958505110508")
	_ = mw.WriteField("batchDate", "2026-12-23")
	_ = mw.WriteField("kind", "final")
	_ = mw.WriteField("versionNo", "2")
	_ = mw.WriteField("versionLabel", "第二版")
	_ = mw.WriteField("fileName", "261222-467958505110508_第二版_最终打印图.png")
	_ = mw.WriteField("mime", "image/png")
	fw, _ := mw.CreateFormFile("file", "261222-467958505110508_第二版_最终打印图.png")
	_, _ = fw.Write(pngBytes)
	_ = mw.Close()

	req := httptest.NewRequest(http.MethodPost, OrderFilesPrefix+"/upload", &formBuf)
	req.Header.Set("Content-Type", mw.FormDataContentType())
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("upload status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var uploadResp struct {
		Data struct {
			Item orderFileView `json:"item"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &uploadResp)
	if uploadResp.Data.Item.ID == "" || !strings.HasSuffix(uploadResp.Data.Item.PreviewURL, "/content") {
		t.Fatalf("unexpected MinIO view: %+v", uploadResp.Data.Item)
	}

	// 3. Content streaming endpoint serves bytes inline and attachment on ?download=1
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, uploadResp.Data.Item.DownloadURL, nil))
	if rec.Code != http.StatusOK || !bytes.Equal(rec.Body.Bytes(), pngBytes) {
		t.Fatalf("content download status=%d bytes=%q", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Header().Get("Content-Disposition"), "attachment") {
		t.Fatalf("expected attachment Content-Disposition, got %q", rec.Header().Get("Content-Disposition"))
	}
}

func TestOrderFilesQiniuPresignCompleteSearchDelete(t *testing.T) {
	repo := &fakeOrderFileRepo{}
	objects := &fakeOrderFileObjects{sizes: map[string]int64{}}
	h := newOrderFilesHandler(repo, objects, nil, 100<<20, "")

	sha1 := strings.Repeat("a", 64)
	payload := map[string]any{
		"orderNumber":  "261222-467958505110508",
		"batchDate":    "2026-12-23",
		"kind":         "final",
		"versionNo":    2,
		"versionLabel": "第二版",
		"fileName":     "261222-467958505110508_第二版_最终打印图.png",
		"mime":         "image/png",
		"byteLength":   4096,
		"sha256":       sha1,
	}

	body, _ := json.Marshal(payload)
	rec := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodPost, OrderFilesPrefix+"/presign", bytes.NewReader(body))
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("presign status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var presignResp struct {
		Code int `json:"code"`
		Data struct {
			Exists     bool   `json:"exists"`
			UploadMode string `json:"uploadMode"`
			UploadURL  string `json:"uploadUrl"`
			Token      string `json:"token"`
			ObjectKey  string `json:"objectKey"`
		} `json:"data"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &presignResp); err != nil {
		t.Fatalf("decode presign: %v", err)
	}
	if presignResp.Code != 0 || presignResp.Data.Exists || presignResp.Data.UploadMode != "qiniu" {
		t.Fatalf("unexpected presign response: %+v", presignResp)
	}

	payload["objectKey"] = presignResp.Data.ObjectKey
	body, _ = json.Marshal(payload)
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, OrderFilesPrefix+"/complete", bytes.NewReader(body))
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusConflict {
		t.Fatalf("expected 409 when object missing, got %d", rec.Code)
	}

	objects.sizes[presignResp.Data.ObjectKey] = 4096
	rec = httptest.NewRecorder()
	req = httptest.NewRequest(http.MethodPost, OrderFilesPrefix+"/complete", bytes.NewReader(body))
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("complete status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var completeResp struct {
		Data struct {
			Item orderFileView `json:"item"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &completeResp)
	if completeResp.Data.Item.ID == "" || !strings.Contains(completeResp.Data.Item.DownloadURL, "attname=") {
		t.Fatalf("unexpected saved view: %+v", completeResp.Data.Item)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, OrderFilesPrefix+"?q=110508", nil))
	var searchResp struct {
		Data struct {
			TotalOrders int              `json:"totalOrders"`
			TotalFiles  int              `json:"totalFiles"`
			Orders      []orderFileGroup `json:"orders"`
		} `json:"data"`
	}
	_ = json.Unmarshal(rec.Body.Bytes(), &searchResp)
	if searchResp.Data.TotalOrders != 1 || searchResp.Data.TotalFiles != 1 || searchResp.Data.Orders[0].LatestVersion != 2 {
		t.Fatalf("unexpected search data: %+v", searchResp.Data)
	}

	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodDelete, OrderFilesPrefix+"/"+completeResp.Data.Item.ID, nil))
	if rec.Code != http.StatusOK || len(repo.records) != 0 {
		t.Fatalf("delete failed status=%d remaining=%d", rec.Code, len(repo.records))
	}
}

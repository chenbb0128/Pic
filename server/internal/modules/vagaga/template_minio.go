package vagaga

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"net/url"
	"regexp"
	"strings"
	"time"
)

type templateMinIO struct {
	endpoint, bucket, region, accessKey, secretKey string
}

var templateMinIOBucket = regexp.MustCompile(`^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$`)

func templateMinIOFromEnvironment() (*templateMinIO, string, error) {
	const prefix = "PIC_SHARED_TEMPLATE_MINIO_"
	m := &templateMinIO{
		endpoint: strings.TrimRight(env(prefix+"ENDPOINT"), "/"), bucket: env(prefix + "BUCKET"),
		region: env(prefix + "REGION"), accessKey: env(prefix + "ACCESS_KEY"), secretKey: env(prefix + "SECRET_KEY"),
	}
	validURL := func(value string) bool {
		u, err := url.Parse(value)
		return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Hostname() != "" && u.User == nil &&
			!u.ForceQuery && u.RawQuery == "" && u.Fragment == ""
	}
	if !validURL(m.endpoint) || !templateMinIOBucket.MatchString(m.bucket) || strings.Contains(m.bucket, "..") || m.accessKey == "" || m.secretKey == "" {
		return nil, "", errors.New("shared templates require a valid MinIO endpoint, bucket and credentials")
	}
	if m.region == "" {
		m.region = "us-east-1"
	}
	pcEndpoint := strings.TrimRight(env(prefix+"PC_ENDPOINT"), "/")
	if pcEndpoint == "" {
		pcEndpoint = m.endpoint
	}
	if !validURL(pcEndpoint) {
		return nil, "", errors.New("invalid PIC_SHARED_TEMPLATE_MINIO_PC_ENDPOINT")
	}
	return m, minioTemplateStorageID(pcEndpoint, m.bucket), nil
}

// Matches CloudConfig::target in the desktop client, including its JSON serialization.
func minioTemplateStorageID(endpoint, bucket string) string {
	var encoded bytes.Buffer
	encoder := json.NewEncoder(&encoded)
	encoder.SetEscapeHTML(false)
	_ = encoder.Encode([]string{"minio", strings.TrimRight(endpoint, "/"), bucket})
	return hexSHA256(bytes.TrimSuffix(encoded.Bytes(), []byte("\n")))
}

func hexSHA256(value []byte) string {
	sum := sha256.Sum256(value)
	return hex.EncodeToString(sum[:])
}

func signTemplateS3(key []byte, data string) []byte {
	signature := hmac.New(sha256.New, key)
	signature.Write([]byte(data))
	return signature.Sum(nil)
}

func (m templateMinIO) request(ctx context.Context, method, key, mime string, data []byte, now time.Time) (*http.Request, error) {
	req, err := http.NewRequestWithContext(ctx, method, m.endpoint+"/"+m.bucket+"/"+key, bytes.NewReader(data))
	if err != nil {
		return nil, errUpstream
	}
	now = now.UTC()
	date, timestamp := now.Format("20060102"), now.Format("20060102T150405Z")
	hash := hexSHA256(data)
	const headers = "host;x-amz-content-sha256;x-amz-date"
	canonicalHeaders := "host:" + req.URL.Host + "\nx-amz-content-sha256:" + hash + "\nx-amz-date:" + timestamp + "\n"
	canonical := strings.Join([]string{method, req.URL.EscapedPath(), "", canonicalHeaders, headers, hash}, "\n")
	scope := date + "/" + m.region + "/s3/aws4_request"
	const algorithm = "AWS4-HMAC-SHA256"
	message := strings.Join([]string{algorithm, timestamp, scope, hexSHA256([]byte(canonical))}, "\n")
	signature := signTemplateS3([]byte("AWS4"+m.secretKey), date)
	for _, part := range []string{m.region, "s3", "aws4_request", message} {
		signature = signTemplateS3(signature, part)
	}
	req.Header.Set("X-Amz-Date", timestamp)
	req.Header.Set("X-Amz-Content-Sha256", hash)
	req.Header.Set("Authorization", algorithm+" Credential="+m.accessKey+"/"+scope+", SignedHeaders="+headers+", Signature="+hex.EncodeToString(signature))
	if mime != "" {
		req.Header.Set("Content-Type", mime)
	}
	return req, nil
}

package main

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-sql-driver/mysql"
)

const maxFileBytes = 100 << 20

var (
	reCnVersion = regexp.MustCompile(`第([一二三四五六七八九十\d]+)版`)
	reVVersion  = regexp.MustCompile(`(?i)(?:^|[_\-\s])v(\d{1,2})(?:$|[_\-\s])`)
	reBatchDate = regexp.MustCompile(`^\d{4}-\d{2}-\d{2}$`)
	reSafeSeg   = regexp.MustCompile(`[^A-Za-z0-9._-]+`)
	cnDigits    = map[string]int{
		"一": 1, "二": 2, "三": 3, "四": 4, "五": 5,
		"六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
	}
	extMime = map[string][2]string{
		".png":  {"image/png", "png"},
		".jpg":  {"image/jpeg", "jpg"},
		".jpeg": {"image/jpeg", "jpg"},
		".webp": {"image/webp", "webp"},
		".gif":  {"image/gif", "gif"},
	}
)

type cloudConfig struct {
	Provider  string `json:"provider"`
	Endpoint  string `json:"endpoint"`
	Bucket    string `json:"bucket"`
	AccessKey string `json:"accessKey"`
	SecretKey string `json:"secretKey"`
	Region    string `json:"region"`
}

type mysqlConfig struct {
	Host     string `json:"host"`
	Port     int    `json:"port"`
	User     string `json:"user"`
	Password string `json:"password"`
	DBName   string `json:"dbname"`
}

type parsedMeta struct {
	Path         string
	OrderNumber  string
	BatchDate    string
	Kind         string
	VersionNo    int
	VersionLabel string
	FileName     string
	MIME         string
	Ext          string
}

func defaultVersionLabel(n int) string {
	switch n {
	case 1:
		return "第一版"
	case 2:
		return "第二版"
	case 3:
		return "第三版"
	case 4:
		return "第四版"
	case 5:
		return "第五版"
	default:
		return fmt.Sprintf("第%d版", n)
	}
}

func parseFilePath(fullPath string) (parsedMeta, bool) {
	fileName := strings.TrimSpace(filepath.Base(fullPath))
	ext := strings.ToLower(filepath.Ext(fileName))
	info, ok := extMime[ext]
	if !ok {
		return parsedMeta{}, false
	}
	base := strings.TrimSpace(strings.TrimSuffix(fileName, filepath.Ext(fileName)))

	kind := "other"
	switch {
	case strings.Contains(base, "最终打印图"):
		kind = "final"
	case strings.Contains(base, "正常排版图"):
		kind = "normal"
	case strings.Contains(base, "效果图") || strings.Contains(base, "预览图"):
		kind = "preview"
	}

	versionNo := 1
	versionLabel := "第一版"
	afterVer := base
	if m := reCnVersion.FindStringSubmatch(base); len(m) == 2 {
		raw := m[1]
		if n, err := strconv.Atoi(raw); err == nil && n >= 1 && n <= 99 {
			versionNo = n
			versionLabel = "第" + raw + "版"
		} else if n, ok := cnDigits[raw]; ok {
			versionNo = n
			versionLabel = "第" + raw + "版"
		}
		afterVer = strings.Replace(base, m[0], "", 1)
	} else if m := reVVersion.FindStringSubmatch(base); len(m) == 2 {
		if n, err := strconv.Atoi(m[1]); err == nil && n >= 1 && n <= 99 {
			versionNo = n
			versionLabel = defaultVersionLabel(n)
		}
	}

	stripped := afterVer
	for _, marker := range []string{"最终打印图", "正常排版图", "效果图", "预览图"} {
		if idx := strings.Index(stripped, marker); idx >= 0 {
			stripped = stripped[:idx]
		}
	}
	stripped = strings.Trim(stripped, "_- \t")
	orderNumber := strings.TrimSpace(strings.Split(stripped, "_")[0])
	if orderNumber == "" {
		orderNumber = base
	}

	parent := filepath.Base(filepath.Dir(fullPath))
	batchDate := time.Now().Format("2006-01-02")
	if reBatchDate.MatchString(parent) {
		batchDate = parent
	}

	return parsedMeta{
		Path:         fullPath,
		OrderNumber:  orderNumber,
		BatchDate:    batchDate,
		Kind:         kind,
		VersionNo:    versionNo,
		VersionLabel: versionLabel,
		FileName:     fileName,
		MIME:         info[0],
		Ext:          info[1],
	}, true
}

func buildObjectKey(orderNumber, shaHex, kind string, versionNo int, ext string) string {
	safe := reSafeSeg.ReplaceAllString(orderNumber, "_")
	safe = strings.Trim(safe, "._-")
	if safe == "" {
		safe = "order"
	}
	if len(safe) > 80 {
		safe = safe[:80]
	}
	return fmt.Sprintf("order-files/%s/%s_%s_v%d.%s", safe, shaHex[:16], kind, versionNo, ext)
}

func hmacSHA256(key []byte, data string) []byte {
	mac := hmac.New(sha256.New, key)
	mac.Write([]byte(data))
	return mac.Sum(nil)
}

func putMinIO(ctx context.Context, client *http.Client, cfg cloudConfig, key, mimeType string, data []byte) error {
	endpoint := strings.TrimRight(strings.TrimSpace(cfg.Endpoint), "/")
	region := strings.TrimSpace(cfg.Region)
	if region == "" {
		region = "us-east-1"
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPut, endpoint+"/"+cfg.Bucket+"/"+key, bytes.NewReader(data))
	if err != nil {
		return err
	}
	now := time.Now().UTC()
	date, timestamp := now.Format("20060102"), now.Format("20060102T150405Z")
	sum := sha256.Sum256(data)
	payloadHash := hex.EncodeToString(sum[:])

	const signedHeaders = "host;x-amz-content-sha256;x-amz-date"
	canonicalHeaders := "host:" + req.URL.Host + "\nx-amz-content-sha256:" + payloadHash + "\nx-amz-date:" + timestamp + "\n"
	canonical := strings.Join([]string{http.MethodPut, req.URL.EscapedPath(), "", canonicalHeaders, signedHeaders, payloadHash}, "\n")
	scope := date + "/" + region + "/s3/aws4_request"
	canonHash := sha256.Sum256([]byte(canonical))
	stringToSign := strings.Join([]string{"AWS4-HMAC-SHA256", timestamp, scope, hex.EncodeToString(canonHash[:])}, "\n")

	sig := hmacSHA256([]byte("AWS4"+cfg.SecretKey), date)
	for _, part := range []string{region, "s3", "aws4_request", stringToSign} {
		sig = hmacSHA256(sig, part)
	}
	req.Header.Set("X-Amz-Date", timestamp)
	req.Header.Set("X-Amz-Content-Sha256", payloadHash)
	req.Header.Set("Authorization", "AWS4-HMAC-SHA256 Credential="+cfg.AccessKey+"/"+scope+", SignedHeaders="+signedHeaders+", Signature="+hex.EncodeToString(sig))
	req.Header.Set("Content-Type", mimeType)

	resp, err := client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode/100 != 2 {
		body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
		return fmt.Errorf("MinIO PUT %s failed: HTTP %d %s", key, resp.StatusCode, strings.TrimSpace(string(body)))
	}
	return nil
}

func randomHex16() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	return hex.EncodeToString(b[:])
}

func appendLog(logPath, msg string) {
	if logPath == "" {
		return
	}
	f, err := os.OpenFile(logPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0644)
	if err != nil {
		return
	}
	defer f.Close()
	_, _ = fmt.Fprintf(f, "%s %s\n", time.Now().Format("2006-01-02 15:04:05"), msg)
}

func main() {
	home, _ := os.UserHomeDir()
	defaultConfigDir := filepath.Join(home, "Desktop", "data")
	defaultSyncDir := filepath.Join(home, "Desktop", "自动生图存图")

	configDir := flag.String("config-dir", defaultConfigDir, "directory containing vagaga cloud.json and mysql.json")
	syncDir := flag.String("dir", defaultSyncDir, "directory containing generated order images")
	minAgeSec := flag.Int("min-age-sec", 2, "skip files modified less than N seconds ago")
	quiet := flag.Bool("quiet", false, "only write log line when files are uploaded or errors occur")
	flag.Parse()

	logPath := filepath.Join(*configDir, "order-files-sync.log")

	// Best-effort single-instance lock to avoid overlapping scheduled runs.
	lockPath := filepath.Join(*configDir, ".order-files-sync.lock")
	if info, err := os.Stat(lockPath); err == nil && time.Since(info.ModTime()) < 5*time.Minute {
		return
	}
	_ = os.WriteFile(lockPath, []byte(strconv.Itoa(os.Getpid())), 0644)
	defer os.Remove(lockPath)

	cloudBytes, err := os.ReadFile(filepath.Join(*configDir, "cloud.json"))
	if err != nil {
		msg := fmt.Sprintf("ERROR read cloud.json: %v", err)
		appendLog(logPath, msg)
		fmt.Fprintln(os.Stderr, msg)
		os.Exit(1)
	}
	var cCfg cloudConfig
	if err := json.Unmarshal(cloudBytes, &cCfg); err != nil || strings.ToLower(cCfg.Provider) != "minio" || cCfg.Endpoint == "" || cCfg.Bucket == "" {
		msg := fmt.Sprintf("ERROR invalid MinIO cloud.json (provider=%q)", cCfg.Provider)
		appendLog(logPath, msg)
		fmt.Fprintln(os.Stderr, msg)
		os.Exit(1)
	}

	mysqlBytes, err := os.ReadFile(filepath.Join(*configDir, "mysql.json"))
	if err != nil {
		msg := fmt.Sprintf("ERROR read mysql.json: %v", err)
		appendLog(logPath, msg)
		fmt.Fprintln(os.Stderr, msg)
		os.Exit(1)
	}
	var mCfg mysqlConfig
	if err := json.Unmarshal(mysqlBytes, &mCfg); err != nil || mCfg.Host == "" || mCfg.User == "" || mCfg.DBName == "" {
		msg := "ERROR invalid mysql.json"
		appendLog(logPath, msg)
		fmt.Fprintln(os.Stderr, msg)
		os.Exit(1)
	}
	if mCfg.Port <= 0 {
		mCfg.Port = 3306
	}

	dsnCfg := mysql.NewConfig()
	dsnCfg.User = mCfg.User
	dsnCfg.Passwd = mCfg.Password
	dsnCfg.Net = "tcp"
	dsnCfg.Addr = fmt.Sprintf("%s:%d", strings.TrimSpace(mCfg.Host), mCfg.Port)
	dsnCfg.DBName = strings.TrimSpace(mCfg.DBName)
	dsnCfg.ParseTime = true
	dsnCfg.Timeout = 10 * time.Second
	dsnCfg.ReadTimeout = 30 * time.Second
	dsnCfg.WriteTimeout = 30 * time.Second
	dsnCfg.Params = map[string]string{"charset": "utf8mb4"}

	db, err := sql.Open("mysql", dsnCfg.FormatDSN())
	if err != nil {
		msg := fmt.Sprintf("ERROR open mysql: %v", err)
		appendLog(logPath, msg)
		fmt.Fprintln(os.Stderr, msg)
		os.Exit(1)
	}
	defer db.Close()

	ctx := context.Background()
	if err := db.PingContext(ctx); err != nil {
		msg := fmt.Sprintf("ERROR ping mysql: %v", err)
		appendLog(logPath, msg)
		fmt.Fprintln(os.Stderr, msg)
		os.Exit(1)
	}

	_, err = db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS order_files (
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
		msg := fmt.Sprintf("ERROR ensure table: %v", err)
		appendLog(logPath, msg)
		fmt.Fprintln(os.Stderr, msg)
		os.Exit(1)
	}

	existing := map[[2]string]bool{}
	rows, err := db.QueryContext(ctx, `SELECT order_number, sha256 FROM order_files`)
	if err != nil {
		msg := fmt.Sprintf("ERROR query existing: %v", err)
		appendLog(logPath, msg)
		fmt.Fprintln(os.Stderr, msg)
		os.Exit(1)
	}
	for rows.Next() {
		var num, sha string
		if scanErr := rows.Scan(&num, &sha); scanErr == nil {
			existing[[2]string{num, sha}] = true
		}
	}
	_ = rows.Close()

	var files []parsedMeta
	_ = filepath.WalkDir(*syncDir, func(p string, d os.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() {
			return nil
		}
		if meta, ok := parseFilePath(p); ok {
			files = append(files, meta)
		}
		return nil
	})
	sort.Slice(files, func(i, j int) bool { return files[i].Path < files[j].Path })

	httpClient := &http.Client{Timeout: 60 * time.Second}
	scanned, uploaded, skipped, failed := 0, 0, 0, 0
	for _, meta := range files {
		info, statErr := os.Stat(meta.Path)
		if statErr != nil || info.IsDir() || info.Size() <= 0 || info.Size() > maxFileBytes {
			continue
		}
		if *minAgeSec > 0 && time.Since(info.ModTime()) < time.Duration(*minAgeSec)*time.Second {
			continue
		}
		scanned++
		data, readErr := os.ReadFile(meta.Path)
		if readErr != nil {
			failed++
			appendLog(logPath, fmt.Sprintf("READ_FAIL %s: %v", meta.FileName, readErr))
			continue
		}
		sum := sha256.Sum256(data)
		shaHex := hex.EncodeToString(sum[:])
		pair := [2]string{meta.OrderNumber, shaHex}
		if existing[pair] {
			skipped++
			continue
		}

		objKey := buildObjectKey(meta.OrderNumber, shaHex, meta.Kind, meta.VersionNo, meta.Ext)
		if putErr := putMinIO(ctx, httpClient, cCfg, objKey, meta.MIME, data); putErr != nil {
			failed++
			appendLog(logPath, fmt.Sprintf("MINIO_FAIL %s: %v", meta.FileName, putErr))
			continue
		}

		id := randomHex16()
		_, insErr := db.ExecContext(ctx, `INSERT IGNORE INTO order_files
			(id, order_number, batch_date, kind, version_no, version_label, file_name, object_key, mime, byte_length, sha256)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			id, meta.OrderNumber, meta.BatchDate, meta.Kind, meta.VersionNo, meta.VersionLabel,
			meta.FileName, objKey, meta.MIME, len(data), shaHex)
		if insErr != nil {
			failed++
			appendLog(logPath, fmt.Sprintf("MYSQL_FAIL %s: %v", meta.FileName, insErr))
			continue
		}
		existing[pair] = true
		uploaded++
		appendLog(logPath, fmt.Sprintf("UPLOADED order=%s ver=%s kind=%s file=%s", meta.OrderNumber, meta.VersionLabel, meta.Kind, meta.FileName))
	}

	summary := fmt.Sprintf("SYNC scanned=%d uploaded=%d skipped=%d failed=%d dir=%s", scanned, uploaded, skipped, failed, *syncDir)
	if !*quiet || uploaded > 0 || failed > 0 {
		appendLog(logPath, summary)
		fmt.Println(summary)
	}
	if failed > 0 {
		os.Exit(2)
	}
}

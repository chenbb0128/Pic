//! 桌面端「云端查图」模块：复用设置中的共享存储（MinIO / WebDAV / SMB）与共享 MySQL，
//! 把桌面「自动生图存图」中的 效果图 / 正常排版图 / 最终打印图 归档到共享对象存储，
//! 并支持任意工位按订单号（或后几位）秒查、预览、复制、另存和批量下载。

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};

use mysql_async::prelude::*;
use mysql_async::Conn;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::{cloud, mysql, store, workflow_db, AppState};

const SETTING_SYNC_DIR: &str = "order-files-sync-dir";
const SETTING_AUTO_SYNC: &str = "order-files-auto-sync";
const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderFilesSettingsDto {
    pub sync_dir: String,
    pub auto_sync: bool,
    pub storage_ready: bool,
    pub storage_label: String,
    pub mysql_ready: bool,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderFileItemDto {
    pub id: String,
    pub order_number: String,
    pub batch_date: String,
    pub kind: String,
    pub version_no: i32,
    pub version_label: String,
    pub file_name: String,
    pub mime: String,
    pub byte_length: i64,
    pub sha256: String,
    pub created_at: String,
    pub local_path: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderFileGroupDto {
    pub order_number: String,
    pub batch_date: String,
    pub latest_version: i32,
    pub updated_at: String,
    pub files: Vec<OrderFileItemDto>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderFilesSearchDto {
    pub query: String,
    pub total_orders: usize,
    pub total_files: usize,
    pub orders: Vec<OrderFileGroupDto>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderFilesSyncDto {
    pub dir: String,
    pub scanned: usize,
    pub uploaded: usize,
    pub skipped: usize,
    pub failed: usize,
    pub errors: Vec<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrderFilesBatchSaveDto {
    pub folder: String,
    pub saved: usize,
    pub failed: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct ParsedMeta {
    order_number: String,
    batch_date: String,
    kind: String,
    version_no: i32,
    version_label: String,
    file_name: String,
    mime: String,
    ext: String,
}

struct DbRecord {
    id: String,
    order_number: String,
    batch_date: String,
    kind: String,
    version_no: i32,
    version_label: String,
    file_name: String,
    object_key: String,
    mime: String,
    byte_length: i64,
    sha256: String,
    created_at: String,
}

pub(crate) fn default_sync_dir() -> String {
    if let Ok(profile) = std::env::var("USERPROFILE") {
        let candidate = PathBuf::from(profile).join("Desktop").join("自动生图存图");
        return candidate.to_string_lossy().to_string();
    }
    if let Ok(home) = std::env::var("HOME") {
        let candidate = PathBuf::from(home).join("Desktop").join("自动生图存图");
        return candidate.to_string_lossy().to_string();
    }
    String::new()
}

pub(crate) fn auto_sync_config(store: &store::Store) -> (bool, String) {
    let enabled = workflow_db::setting(store, SETTING_AUTO_SYNC)
        .ok()
        .flatten()
        .is_some_and(|v| v == "true" || v == "1");
    let dir = workflow_db::setting(store, SETTING_SYNC_DIR)
        .ok()
        .flatten()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(default_sync_dir);
    (enabled, dir)
}

fn cache_dir(data_root: &Path) -> PathBuf {
    data_root.join("order_files")
}

fn mime_to_ext(mime: &str) -> &'static str {
    match mime {
        "image/jpeg" => "jpg",
        "image/webp" => "webp",
        "image/gif" => "gif",
        _ => "png",
    }
}

fn ext_to_mime(ext: &str) -> Option<(&'static str, &'static str)> {
    match ext.to_ascii_lowercase().as_str() {
        "png" => Some(("image/png", "png")),
        "jpg" | "jpeg" => Some(("image/jpeg", "jpg")),
        "webp" => Some(("image/webp", "webp")),
        "gif" => Some(("image/gif", "gif")),
        _ => None,
    }
}

fn cache_path_for(data_root: &Path, id: &str, mime: &str) -> PathBuf {
    cache_dir(data_root).join(format!("{id}.{}", mime_to_ext(mime)))
}

fn existing_cache_path(data_root: &Path, id: &str, mime: &str, expected_len: i64) -> Option<String> {
    let path = cache_path_for(data_root, id, mime);
    let meta = fs::metadata(&path).ok()?;
    if meta.is_file() && (expected_len <= 0 || meta.len() == expected_len as u64) {
        Some(path.to_string_lossy().to_string())
    } else {
        None
    }
}

fn write_cache_bytes(data_root: &Path, id: &str, mime: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let dir = cache_dir(data_root);
    fs::create_dir_all(&dir).map_err(|e| format!("创建缓存目录失败：{e}"))?;
    let target = cache_path_for(data_root, id, mime);
    let tmp = dir.join(format!(".{id}-{}.tmp", store::random_hex_pub(4)));
    fs::write(&tmp, bytes).map_err(|e| format!("写入本地缓存失败：{e}"))?;
    if let Err(err) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        // Windows rename fails if target already exists; overwrite directly.
        if target.exists() {
            fs::write(&target, bytes).map_err(|e| format!("更新本地缓存失败：{e}"))?;
        } else {
            return Err(format!("保存本地缓存失败：{err}"));
        }
    }
    Ok(target)
}

fn parse_cn_version(raw: &str) -> Option<i32> {
    if let Ok(n) = raw.parse::<i32>() {
        return (1..=99).contains(&n).then_some(n);
    }
    match raw {
        "一" => Some(1),
        "二" => Some(2),
        "三" => Some(3),
        "四" => Some(4),
        "五" => Some(5),
        "六" => Some(6),
        "七" => Some(7),
        "八" => Some(8),
        "九" => Some(9),
        "十" => Some(10),
        _ => None,
    }
}

fn default_version_label(n: i32) -> String {
    match n {
        1 => "第一版".into(),
        2 => "第二版".into(),
        3 => "第三版".into(),
        4 => "第四版".into(),
        5 => "第五版".into(),
        _ => format!("第{n}版"),
    }
}

fn is_date_yyyy_mm_dd(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 10
        && b[4] == b'-'
        && b[7] == b'-'
        && b[0..4].iter().all(u8::is_ascii_digit)
        && b[5..7].iter().all(u8::is_ascii_digit)
        && b[8..10].iter().all(u8::is_ascii_digit)
}

fn extract_version(base: &str) -> (i32, String, String) {
    // Match `第X版` anywhere in stem
    if let Some(pos) = base.find('第') {
        let rest = &base[pos + '第'.len_utf8()..];
        if let Some(end) = rest.find('版') {
            let mid = &rest[..end];
            if !mid.is_empty() && mid.chars().count() <= 2 {
                if let Some(n) = parse_cn_version(mid) {
                    let full = format!("第{mid}版");
                    let cleaned = base.replacen(&full, "", 1);
                    return (n, full, cleaned);
                }
            }
        }
    }
    // Match trailing/separated `_v2` / `-v3`
    for sep in ['_', '-', ' '] {
        for part in base.split(sep) {
            if let Some(rest) = part.strip_prefix('v').or_else(|| part.strip_prefix('V')) {
                if !rest.is_empty() && rest.len() <= 2 && rest.bytes().all(|b| b.is_ascii_digit()) {
                    if let Ok(n) = rest.parse::<i32>() {
                        if (1..=99).contains(&n) {
                            return (n, default_version_label(n), base.to_owned());
                        }
                    }
                }
            }
        }
    }
    (1, "第一版".into(), base.to_owned())
}

fn parse_file_path(path: &Path, order_override: Option<&str>) -> Option<ParsedMeta> {
    let file_name = path.file_name()?.to_str()?.trim().to_owned();
    let ext_raw = path.extension()?.to_str()?;
    let (mime, ext) = ext_to_mime(ext_raw)?;
    let base = path.file_stem()?.to_str()?.trim();

    let kind = if base.contains("最终打印图") {
        "final"
    } else if base.contains("正常排版图") {
        "normal"
    } else if base.contains("效果图") || base.contains("预览图") {
        "preview"
    } else {
        "other"
    };

    let (version_no, version_label, after_ver) = extract_version(base);

    let order_number = if let Some(ov) = order_override.map(str::trim).filter(|s| !s.is_empty()) {
        ov.to_owned()
    } else {
        let mut s = after_ver;
        for marker in ["最终打印图", "正常排版图", "效果图", "预览图"] {
            if let Some(idx) = s.find(marker) {
                s.truncate(idx);
            }
        }
        let trimmed = s.trim_matches(|c: char| c == '_' || c == '-' || c.is_whitespace());
        let first = trimmed.split('_').next().unwrap_or(trimmed).trim();
        if first.is_empty() {
            base.to_owned()
        } else {
            first.to_owned()
        }
    };

    let batch_date = path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .filter(|s| is_date_yyyy_mm_dd(s))
        .map(str::to_owned)
        .unwrap_or_else(|| chrono::Local::now().format("%Y-%m-%d").to_string());

    Some(ParsedMeta {
        order_number,
        batch_date,
        kind: kind.to_owned(),
        version_no,
        version_label,
        file_name,
        mime: mime.to_owned(),
        ext: ext.to_owned(),
    })
}

fn build_object_key(order_number: &str, sha256: &str, kind: &str, version_no: i32, ext: &str) -> String {
    let mut safe = String::with_capacity(order_number.len().min(80));
    for ch in order_number.chars() {
        if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '_' | '-') {
            safe.push(ch);
        } else {
            safe.push('_');
        }
        if safe.len() >= 80 {
            break;
        }
    }
    let trimmed = safe.trim_matches(|c| matches!(c, '.' | '_' | '-'));
    let seg = if trimmed.is_empty() { "order" } else { trimmed };
    let short_sha = &sha256[..16.min(sha256.len())];
    format!("order-files/{seg}/{short_sha}_{kind}_v{version_no}.{ext}")
}

fn escape_like(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '%' => out.push_str("\\%"),
            '_' => out.push_str("\\_"),
            other => out.push(other),
        }
    }
    out
}

fn kind_rank(kind: &str) -> i32 {
    match kind {
        "preview" => 1,
        "normal" => 2,
        "final" => 3,
        _ => 4,
    }
}

fn collect_images(root: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_images(&path, out);
        } else if path.is_file() {
            if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
                if ext_to_mime(ext).is_some() {
                    out.push(path);
                }
            }
        }
    }
}

fn open_storage(data_root: &Path) -> Result<cloud::FileStorage, String> {
    let cfg = cloud::load_config(data_root);
    cfg.client()
        .map_err(|err| format!("共享存储尚未配置好，请先在「设置 → 共享存储」检查 MinIO 连接：{err}"))
}

async fn open_mysql(data_root: &Path) -> Result<Conn, String> {
    let cfg = mysql::load_config(data_root);
    if !cfg.valid() {
        return Err("共享数据库尚未配置，请先在「设置 → 共享数据库」填写 MySQL 连接信息。".into());
    }
    let client = mysql::MyClient::new(&cfg);
    let mut conn = client.conn().await?;
    conn.query_drop(
        "CREATE TABLE IF NOT EXISTS order_files (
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
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4",
    )
    .await
    .map_err(|e| format!("初始化 order_files 数据表失败：{e}"))?;
    Ok(conn)
}

type OrderFileRow = (
    String,
    String,
    String,
    String,
    i32,
    String,
    String,
    String,
    String,
    i64,
    String,
    String,
);

fn row_to_record(row: OrderFileRow) -> DbRecord {
    DbRecord {
        id: row.0,
        order_number: row.1,
        batch_date: row.2,
        kind: row.3,
        version_no: row.4,
        version_label: row.5,
        file_name: row.6,
        object_key: row.7,
        mime: row.8,
        byte_length: row.9,
        sha256: row.10,
        created_at: row.11,
    }
}

async fn find_record_by_id(conn: &mut Conn, id: &str) -> Result<Option<DbRecord>, String> {
    let row: Option<OrderFileRow> = conn
        .exec_first(
            "SELECT id, order_number, batch_date, kind, version_no, version_label, file_name, object_key, mime, byte_length, sha256,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s')
             FROM order_files WHERE id = ? LIMIT 1",
            (id,),
        )
        .await
        .map_err(|e| format!("查询图片记录失败：{e}"))?;
    Ok(row.map(row_to_record))
}

async fn ensure_local_file(data_root: &Path, rec: &DbRecord) -> Result<PathBuf, String> {
    if let Some(cached) = existing_cache_path(data_root, &rec.id, &rec.mime, rec.byte_length) {
        return Ok(PathBuf::from(cached));
    }
    let storage = open_storage(data_root)?;
    let bytes = storage
        .get_object(&rec.object_key)
        .await?
        .ok_or_else(|| format!("共享存储中找不到该图片（{}）", rec.file_name))?;
    write_cache_bytes(data_root, &rec.id, &rec.mime, &bytes)
}

async fn sync_paths_impl(
    data_root: &Path,
    dir_label: String,
    paths: Vec<PathBuf>,
    order_override: Option<String>,
    skip_recent_ms: Option<u128>,
) -> Result<OrderFilesSyncDto, String> {
    let storage = open_storage(data_root)?;
    let mut conn = open_mysql(data_root).await?;

    // Load existing (order_number, sha256) pairs once so incremental sync is instant.
    let existing_rows: Vec<(String, String)> = conn
        .query("SELECT order_number, sha256 FROM order_files")
        .await
        .map_err(|e| format!("读取已上传索引失败：{e}"))?;
    let mut existing: HashSet<(String, String)> = existing_rows.into_iter().collect();

    let mut scanned = 0usize;
    let mut uploaded = 0usize;
    let mut skipped = 0usize;
    let mut failed = 0usize;
    let mut errors = Vec::new();

    for path in paths {
        let Some(meta) = parse_file_path(&path, order_override.as_deref()) else {
            continue;
        };
        let Ok(file_meta) = fs::metadata(&path) else {
            continue;
        };
        if !file_meta.is_file() || file_meta.len() == 0 || file_meta.len() > MAX_FILE_BYTES {
            continue;
        }
        if let Some(min_age) = skip_recent_ms {
            if let Ok(modified) = file_meta.modified() {
                if let Ok(elapsed) = modified.elapsed() {
                    if elapsed.as_millis() < min_age {
                        continue;
                    }
                }
            }
        }
        scanned += 1;
        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(err) => {
                failed += 1;
                if errors.len() < 10 {
                    errors.push(format!("{}: 读取失败（{err}）", meta.file_name));
                }
                continue;
            }
        };
        let digest = format!("{:x}", Sha256::digest(&bytes));
        let key_pair = (meta.order_number.clone(), digest.clone());
        if existing.contains(&key_pair) {
            skipped += 1;
            continue;
        }

        let object_key = build_object_key(
            &meta.order_number,
            &digest,
            &meta.kind,
            meta.version_no,
            &meta.ext,
        );
        if let Err(err) = storage.put_object(&object_key, bytes.clone()).await {
            failed += 1;
            if errors.len() < 10 {
                errors.push(format!("{}: 上传 MinIO 失败（{err}）", meta.file_name));
            }
            continue;
        }

        let id = store::random_hex_pub(16);
        let insert_res = conn
            .exec_drop(
                "INSERT IGNORE INTO order_files
                 (id, order_number, batch_date, kind, version_no, version_label, file_name, object_key, mime, byte_length, sha256)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    &id,
                    &meta.order_number,
                    &meta.batch_date,
                    &meta.kind,
                    meta.version_no,
                    &meta.version_label,
                    &meta.file_name,
                    &object_key,
                    &meta.mime,
                    bytes.len() as i64,
                    &digest,
                ),
            )
            .await;
        match insert_res {
            Ok(()) => {
                let _ = write_cache_bytes(data_root, &id, &meta.mime, &bytes);
                existing.insert(key_pair);
                uploaded += 1;
            }
            Err(err) => {
                failed += 1;
                if errors.len() < 10 {
                    errors.push(format!("{}: 写入数据库失败（{err}）", meta.file_name));
                }
            }
        }
    }

    Ok(OrderFilesSyncDto {
        dir: dir_label,
        scanned,
        uploaded,
        skipped,
        failed,
        errors,
    })
}

pub(crate) async fn background_auto_sync(state: &AppState) -> Option<OrderFilesSyncDto> {
    let (enabled, dir) = auto_sync_config(&state.store);
    if !enabled || dir.trim().is_empty() {
        return None;
    }
    let root = PathBuf::from(&dir);
    if !root.is_dir() {
        return None;
    }
    let mut paths = Vec::new();
    collect_images(&root, &mut paths);
    if paths.is_empty() {
        return None;
    }
    paths.sort();
    sync_paths_impl(&state.data_root, dir, paths, None, Some(2000))
        .await
        .ok()
        .filter(|res| res.uploaded > 0)
}

/* ---------- Tauri Commands ---------- */

#[tauri::command]
pub(crate) fn order_files_settings(state: State<'_, AppState>) -> OrderFilesSettingsDto {
    let (auto_sync, sync_dir) = auto_sync_config(&state.store);
    let cloud_cfg = cloud::load_config(&state.data_root);
    let mysql_cfg = mysql::load_config(&state.data_root);
    OrderFilesSettingsDto {
        sync_dir,
        auto_sync,
        storage_ready: cloud_cfg.client().is_ok(),
        storage_label: format!(
            "{} ({})",
            cloud_cfg.provider.label(),
            if cloud_cfg.bucket.is_empty() {
                cloud_cfg.endpoint.as_str()
            } else {
                cloud_cfg.bucket.as_str()
            }
        ),
        mysql_ready: mysql_cfg.valid(),
    }
}

#[tauri::command]
pub(crate) fn order_files_save_settings(
    state: State<'_, AppState>,
    sync_dir: String,
    auto_sync: bool,
) -> Result<OrderFilesSettingsDto, String> {
    let trimmed = sync_dir.trim();
    let final_dir = if trimmed.is_empty() {
        default_sync_dir()
    } else {
        trimmed.to_owned()
    };
    workflow_db::put_setting(&state.store, SETTING_SYNC_DIR, &final_dir)
        .map_err(|e| format!("保存同步目录失败：{e}"))?;
    workflow_db::put_setting(
        &state.store,
        SETTING_AUTO_SYNC,
        if auto_sync { "true" } else { "false" },
    )
    .map_err(|e| format!("保存自动同步开关失败：{e}"))?;
    Ok(order_files_settings(state))
}

#[tauri::command]
pub(crate) async fn order_files_pick_sync_dir(app: AppHandle) -> Result<Option<String>, String> {
    let mut dialog = app.dialog().file().set_title("选择自动生图存图目录");
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    dialog.pick_folder(move |selected| {
        let _ = tx.send(selected);
    });
    let picked = rx
        .await
        .map_err(|_| "无法打开目录选择框")?
        .map(|p| p.into_path())
        .transpose()
        .map_err(|e| format!("无法读取所选目录：{e}"))?;
    Ok(picked.map(|p| p.to_string_lossy().to_string()))
}

#[tauri::command]
pub(crate) async fn order_files_search(
    state: State<'_, AppState>,
    query: String,
    limit: Option<u32>,
) -> Result<OrderFilesSearchDto, String> {
    let mut conn = open_mysql(&state.data_root).await?;
    let trimmed = query.trim();
    let max_orders = limit.unwrap_or(40).clamp(1, 100);

    let order_numbers: Vec<String> = if trimmed.is_empty() {
        conn.exec(
            "SELECT order_number FROM order_files
             GROUP BY order_number ORDER BY MAX(created_at) DESC LIMIT ?",
            (max_orders,),
        )
        .await
        .map_err(|e| format!("查询最近订单失败：{e}"))?
    } else {
        let pattern = format!("%{}%", escape_like(trimmed));
        conn.exec(
            "SELECT order_number FROM order_files
             WHERE order_number LIKE ? ESCAPE '\\\\' OR file_name LIKE ? ESCAPE '\\\\'
             GROUP BY order_number ORDER BY MAX(created_at) DESC LIMIT ?",
            (&pattern, &pattern, max_orders),
        )
        .await
        .map_err(|e| format!("按订单号查询失败：{e}"))?
    };

    if order_numbers.is_empty() {
        return Ok(OrderFilesSearchDto {
            query: trimmed.to_owned(),
            total_orders: 0,
            total_files: 0,
            orders: Vec::new(),
        });
    }

    let placeholders = vec!["?"; order_numbers.len()].join(",");
    let sql = format!(
        "SELECT id, order_number, batch_date, kind, version_no, version_label, file_name, object_key, mime, byte_length, sha256,
                DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s')
         FROM order_files
         WHERE order_number IN ({placeholders})
         ORDER BY created_at DESC"
    );
    let params = mysql_async::Params::Positional(
        order_numbers
            .iter()
            .cloned()
            .map(mysql_async::Value::from)
            .collect(),
    );
    let rows: Vec<OrderFileRow> = conn
        .exec(sql, params)
        .await
        .map_err(|e| format!("加载订单图片列表失败：{e}"))?;

    let total_files = rows.len();
    let mut groups_map: HashMap<String, OrderFileGroupDto> = HashMap::new();
    for row in rows {
        let rec = row_to_record(row);
        let local_path = existing_cache_path(&state.data_root, &rec.id, &rec.mime, rec.byte_length);
        let entry = groups_map
            .entry(rec.order_number.clone())
            .or_insert_with(|| OrderFileGroupDto {
                order_number: rec.order_number.clone(),
                batch_date: rec.batch_date.clone(),
                latest_version: rec.version_no,
                updated_at: rec.created_at.clone(),
                files: Vec::new(),
            });
        if rec.version_no > entry.latest_version {
            entry.latest_version = rec.version_no;
        }
        if rec.batch_date > entry.batch_date {
            entry.batch_date = rec.batch_date.clone();
        }
        if rec.created_at > entry.updated_at {
            entry.updated_at = rec.created_at.clone();
        }
        entry.files.push(OrderFileItemDto {
            id: rec.id,
            order_number: rec.order_number,
            batch_date: rec.batch_date,
            kind: rec.kind,
            version_no: rec.version_no,
            version_label: rec.version_label,
            file_name: rec.file_name,
            mime: rec.mime,
            byte_length: rec.byte_length,
            sha256: rec.sha256,
            created_at: rec.created_at,
            local_path,
        });
    }

    let mut orders: Vec<OrderFileGroupDto> = order_numbers
        .into_iter()
        .filter_map(|num| groups_map.remove(&num))
        .collect();
    for group in &mut orders {
        group.files.sort_by(|a, b| {
            b.version_no
                .cmp(&a.version_no)
                .then_with(|| kind_rank(&a.kind).cmp(&kind_rank(&b.kind)))
                .then_with(|| b.created_at.cmp(&a.created_at))
        });
    }

    Ok(OrderFilesSearchDto {
        query: trimmed.to_owned(),
        total_orders: orders.len(),
        total_files,
        orders,
    })
}

#[tauri::command]
pub(crate) async fn order_files_fetch_preview(
    state: State<'_, AppState>,
    id: String,
) -> Result<String, String> {
    let mut conn = open_mysql(&state.data_root).await?;
    let rec = find_record_by_id(&mut conn, id.trim())
        .await?
        .ok_or("找不到该图片记录或已被删除")?;
    let path = ensure_local_file(&state.data_root, &rec).await?;
    Ok(path.to_string_lossy().to_string())
}

fn extract_png_ppm(bytes: &[u8]) -> Option<(i32, i32)> {
    const SIG: &[u8; 8] = b"\x89PNG\r\n\x1a\n";
    if bytes.len() < 8 || &bytes[..8] != SIG {
        return None;
    }
    let mut off = 8usize;
    while off + 12 <= bytes.len() {
        let len = u32::from_be_bytes(bytes[off..off + 4].try_into().ok()?) as usize;
        let kind = &bytes[off + 4..off + 8];
        let data_start = off + 8;
        let data_end = data_start.checked_add(len)?;
        if data_end + 4 > bytes.len() {
            break;
        }
        if kind == b"pHYs" && len == 9 {
            let x = u32::from_be_bytes(bytes[data_start..data_start + 4].try_into().ok()?);
            let y = u32::from_be_bytes(bytes[data_start + 4..data_start + 8].try_into().ok()?);
            let unit = bytes[data_start + 8];
            if unit == 1 && x > 0 && y > 0 {
                return Some((x.min(i32::MAX as u32) as i32, y.min(i32::MAX as u32) as i32));
            }
            return None;
        }
        if kind == b"IDAT" || kind == b"IEND" {
            break;
        }
        off = data_end + 4;
    }
    None
}

fn extract_jpeg_ppm(bytes: &[u8]) -> Option<(i32, i32)> {
    if bytes.len() < 4 || bytes[0] != 0xFF || bytes[1] != 0xD8 {
        return None;
    }
    let mut off = 2usize;
    while off + 4 <= bytes.len() {
        if bytes[off] != 0xFF {
            break;
        }
        let marker = bytes[off + 1];
        if marker == 0xD9 || marker == 0xDA {
            break;
        }
        let seg_len = u16::from_be_bytes(bytes[off + 2..off + 4].try_into().ok()?) as usize;
        if seg_len < 2 || off + 2 + seg_len > bytes.len() {
            break;
        }
        if marker == 0xE0 && seg_len >= 16 && &bytes[off + 4..off + 9] == b"JFIF\0" {
            let units = bytes[off + 11];
            let xd = u16::from_be_bytes(bytes[off + 12..off + 14].try_into().ok()?) as f64;
            let yd = u16::from_be_bytes(bytes[off + 14..off + 16].try_into().ok()?) as f64;
            if xd > 0.0 && yd > 0.0 {
                if units == 1 {
                    return Some(((xd / 0.0254).round() as i32, (yd / 0.0254).round() as i32));
                }
                if units == 2 {
                    return Some(((xd * 100.0).round() as i32, (yd * 100.0).round() as i32));
                }
            }
        }
        off += 2 + seg_len;
    }
    None
}

fn extract_pixels_per_meter(bytes: &[u8]) -> (i32, i32) {
    extract_png_ppm(bytes)
        .or_else(|| extract_jpeg_ppm(bytes))
        .unwrap_or((0, 0))
}

fn build_dibv5_bytes(width: u32, height: u32, rgba: &[u8], x_ppm: i32, y_ppm: i32) -> Vec<u8> {
    const HEADER_SIZE: usize = 124;
    let pixel_bytes = (width as usize) * (height as usize) * 4;
    let mut out = vec![0u8; HEADER_SIZE + pixel_bytes];
    // BITMAPV5HEADER
    out[0..4].copy_from_slice(&(HEADER_SIZE as u32).to_le_bytes()); // bV5Size
    out[4..8].copy_from_slice(&(width as i32).to_le_bytes()); // bV5Width
    out[8..12].copy_from_slice(&(height as i32).to_le_bytes()); // bV5Height (positive = bottom-up)
    out[12..14].copy_from_slice(&1u16.to_le_bytes()); // bV5Planes
    out[14..16].copy_from_slice(&32u16.to_le_bytes()); // bV5BitCount
    out[16..20].copy_from_slice(&3u32.to_le_bytes()); // bV5Compression = BI_BITFIELDS
    out[20..24].copy_from_slice(&(pixel_bytes as u32).to_le_bytes()); // bV5SizeImage
    out[24..28].copy_from_slice(&x_ppm.to_le_bytes()); // bV5XPelsPerMeter
    out[28..32].copy_from_slice(&y_ppm.to_le_bytes()); // bV5YPelsPerMeter
    out[40..44].copy_from_slice(&0x00FF_0000u32.to_le_bytes()); // bV5RedMask
    out[44..48].copy_from_slice(&0x0000_FF00u32.to_le_bytes()); // bV5GreenMask
    out[48..52].copy_from_slice(&0x0000_00FFu32.to_le_bytes()); // bV5BlueMask
    out[52..56].copy_from_slice(&0xFF00_0000u32.to_le_bytes()); // bV5AlphaMask
    out[56..60].copy_from_slice(&0x7352_4742u32.to_le_bytes()); // bV5CSType = LCS_sRGB ('sRGB')
    out[108..112].copy_from_slice(&4u32.to_le_bytes()); // bV5Intent = LCS_GM_IMAGES

    let stride = (width as usize) * 4;
    for y in 0..height as usize {
        let src_row = &rgba[(height as usize - 1 - y) * stride..(height as usize - y) * stride];
        let dst_row = &mut out[HEADER_SIZE + y * stride..HEADER_SIZE + (y + 1) * stride];
        for x in 0..width as usize {
            let s = x * 4;
            dst_row[s] = src_row[s + 2]; // B
            dst_row[s + 1] = src_row[s + 1]; // G
            dst_row[s + 2] = src_row[s]; // R
            dst_row[s + 3] = src_row[s + 3]; // A
        }
    }
    out
}

fn build_hdrop_bytes(path: &Path) -> Vec<u8> {
    // DROPFILES header (20 bytes): pFiles=20, pt=(0,0), fNC=0, fWide=1
    let mut out = vec![0u8; 20];
    out[0..4].copy_from_slice(&20u32.to_le_bytes());
    out[16..20].copy_from_slice(&1u32.to_le_bytes());
    let path_str = path.to_string_lossy();
    for unit in path_str.encode_utf16() {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    // Double NUL terminator for UTF-16LE file list
    out.extend_from_slice(&[0, 0, 0, 0]);
    out
}

fn stage_clipboard_file(data_root: &Path, id: &str, file_name: &str, bytes: &[u8]) -> Result<PathBuf, String> {
    let safe_name = Path::new(file_name)
        .file_name()
        .and_then(|n| n.to_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("image.png");
    let dir = cache_dir(data_root).join("clipboard").join(id);
    fs::create_dir_all(&dir).map_err(|e| format!("创建剪贴板缓存目录失败：{e}"))?;
    let target = dir.join(safe_name);
    fs::write(&target, bytes).map_err(|e| format!("写入剪贴板缓存文件失败：{e}"))?;
    Ok(target)
}

#[cfg(windows)]
fn copy_file_to_system_clipboard(
    staged_file: &Path,
    mime: &str,
    raw_bytes: &[u8],
    dibv5_bytes: &[u8],
) -> Result<(), String> {
    use std::ptr;
    use windows_sys::Win32::Foundation::GlobalFree;
    use windows_sys::Win32::System::DataExchange::{
        CloseClipboard, EmptyClipboard, OpenClipboard, RegisterClipboardFormatW, SetClipboardData,
    };
    use windows_sys::Win32::System::Memory::{GlobalAlloc, GlobalLock, GlobalUnlock, GMEM_MOVEABLE};

    const CF_HDROP: u32 = 15;
    const CF_DIBV5: u32 = 17;

    unsafe fn set_bytes(format: u32, data: &[u8]) -> Result<(), String> {
        let hmem = GlobalAlloc(GMEM_MOVEABLE, data.len());
        if hmem.is_null() {
            return Err("分配剪贴板内存失败".into());
        }
        let dst = GlobalLock(hmem) as *mut u8;
        if dst.is_null() {
            GlobalFree(hmem);
            return Err("锁定剪贴板内存失败".into());
        }
        ptr::copy_nonoverlapping(data.as_ptr(), dst, data.len());
        GlobalUnlock(hmem);
        if SetClipboardData(format, hmem).is_null() {
            GlobalFree(hmem);
            return Err(format!("写入剪贴板格式 {format} 失败"));
        }
        Ok(())
    }

    let hdrop = build_hdrop_bytes(staged_file);
    let mut opened = false;
    for _ in 0..10 {
        if unsafe { OpenClipboard(ptr::null_mut()) } != 0 {
            opened = true;
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    if !opened {
        return Err("剪贴板正被其他程序占用，请稍后重试".into());
    }

    let result = unsafe {
        if EmptyClipboard() == 0 {
            Err("清空剪贴板失败".into())
        } else {
            // 1. Register & write original PNG bytes (preserves exact 600 DPI pHYs + alpha in WPS / PS / Office / Chrome)
            if mime == "image/png" {
                let name: Vec<u16> = "PNG\0".encode_utf16().collect();
                let cf_png = RegisterClipboardFormatW(name.as_ptr());
                if cf_png != 0 {
                    let _ = set_bytes(cf_png, raw_bytes);
                }
            } else if mime == "image/jpeg" {
                let name: Vec<u16> = "JFIF\0".encode_utf16().collect();
                let cf_jfif = RegisterClipboardFormatW(name.as_ptr());
                if cf_jfif != 0 {
                    let _ = set_bytes(cf_jfif, raw_bytes);
                }
            }
            // 2. Write CF_HDROP pointing to the exact original file (for WPS web / Explorer / WeChat / chat apps)
            set_bytes(CF_HDROP, &hdrop)?;
            // 3. Write CF_DIBV5 with exact physical DPI (bV5XPelsPerMeter / bV5YPelsPerMeter) + alpha
            set_bytes(CF_DIBV5, dibv5_bytes)
        }
    };
    unsafe {
        CloseClipboard();
    }
    result
}

#[tauri::command]
pub(crate) async fn order_files_copy_image(
    state: State<'_, AppState>,
    id: String,
) -> Result<(), String> {
    let mut conn = open_mysql(&state.data_root).await?;
    let rec = find_record_by_id(&mut conn, id.trim())
        .await?
        .ok_or("找不到该图片记录或已被删除")?;
    let path = ensure_local_file(&state.data_root, &rec).await?;
    let data_root = state.data_root.clone();
    let rec_id = rec.id.clone();
    let file_name = rec.file_name.clone();
    let mime = rec.mime.clone();
    tokio::task::spawn_blocking(move || {
        let bytes = fs::read(&path).map_err(|e| format!("读取图片失败：{e}"))?;
        let decoded = image::load_from_memory(&bytes).map_err(|e| format!("解码图片失败：{e}"))?;
        let rgba = decoded.to_rgba8();
        let (width, height) = rgba.dimensions();
        #[cfg(windows)]
        {
            let staged = stage_clipboard_file(&data_root, &rec_id, &file_name, &bytes)?;
            let (x_ppm, y_ppm) = extract_pixels_per_meter(&bytes);
            let dibv5 = build_dibv5_bytes(width, height, rgba.as_raw(), x_ppm, y_ppm);
            copy_file_to_system_clipboard(&staged, &mime, &bytes, &dibv5)
        }
        #[cfg(not(windows))]
        {
            let _ = (&data_root, &rec_id, &file_name, &mime);
            let mut clipboard =
                arboard::Clipboard::new().map_err(|e| format!("打开剪贴板失败：{e}"))?;
            clipboard
                .set_image(arboard::ImageData {
                    width: width as usize,
                    height: height as usize,
                    bytes: rgba.into_raw().into(),
                })
                .map_err(|e| format!("写入剪贴板失败：{e}"))
        }
    })
    .await
    .map_err(|e| format!("复制图片失败：{e}"))?
}

#[tauri::command]
pub(crate) async fn order_files_save_as(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<String>, String> {
    let mut conn = open_mysql(&state.data_root).await?;
    let rec = find_record_by_id(&mut conn, id.trim())
        .await?
        .ok_or("找不到该图片记录或已被删除")?;
    let source = ensure_local_file(&state.data_root, &rec).await?;
    let ext = mime_to_ext(&rec.mime);

    let mut dialog = app
        .dialog()
        .file()
        .set_title("保存订单图片")
        .set_file_name(&rec.file_name)
        .add_filter("图片", &[ext]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    dialog.save_file(move |selected| {
        let _ = tx.send(selected);
    });
    let Some(dest) = rx
        .await
        .map_err(|_| "无法打开保存对话框")?
        .map(|p| p.into_path())
        .transpose()
        .map_err(|e| format!("无法使用所选保存路径：{e}"))?
    else {
        return Ok(None);
    };
    fs::copy(&source, &dest).map_err(|e| format!("保存图片失败：{e}"))?;
    Ok(Some(dest.to_string_lossy().to_string()))
}

#[tauri::command]
pub(crate) async fn order_files_save_order_to_folder(
    app: AppHandle,
    state: State<'_, AppState>,
    order_number: String,
) -> Result<Option<OrderFilesBatchSaveDto>, String> {
    let mut conn = open_mysql(&state.data_root).await?;
    let rows: Vec<OrderFileRow> = conn
        .exec(
            "SELECT id, order_number, batch_date, kind, version_no, version_label, file_name, object_key, mime, byte_length, sha256,
                    DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s')
             FROM order_files WHERE order_number = ? ORDER BY version_no DESC, created_at DESC",
            (order_number.trim(),),
        )
        .await
        .map_err(|e| format!("查询订单图片失败：{e}"))?;
    if rows.is_empty() {
        return Err("该订单暂无可下载的图片".into());
    }

    let mut dialog = app.dialog().file().set_title("选择保存整单图片的文件夹");
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    dialog.pick_folder(move |selected| {
        let _ = tx.send(selected);
    });
    let Some(folder) = rx
        .await
        .map_err(|_| "无法打开文件夹选择框")?
        .map(|p| p.into_path())
        .transpose()
        .map_err(|e| format!("无法读取所选文件夹：{e}"))?
    else {
        return Ok(None);
    };

    let mut saved = 0usize;
    let mut failed = 0usize;
    for row in rows {
        let rec = row_to_record(row);
        match ensure_local_file(&state.data_root, &rec).await {
            Ok(source) => {
                let target = folder.join(&rec.file_name);
                if fs::copy(&source, &target).is_ok() {
                    saved += 1;
                } else {
                    failed += 1;
                }
            }
            Err(_) => failed += 1,
        }
    }

    Ok(Some(OrderFilesBatchSaveDto {
        folder: folder.to_string_lossy().to_string(),
        saved,
        failed,
    }))
}

#[tauri::command]
pub(crate) async fn order_files_sync_folder(
    state: State<'_, AppState>,
    dir: Option<String>,
) -> Result<OrderFilesSyncDto, String> {
    let target_dir = dir
        .map(|d| d.trim().to_owned())
        .filter(|d| !d.is_empty())
        .unwrap_or_else(|| auto_sync_config(&state.store).1);
    if target_dir.is_empty() {
        return Err("请先指定本地同步目录".into());
    }
    let root = PathBuf::from(&target_dir);
    if !root.is_dir() {
        return Err(format!("找不到同步目录：{target_dir}"));
    }
    let mut paths = Vec::new();
    collect_images(&root, &mut paths);
    paths.sort();
    sync_paths_impl(&state.data_root, target_dir, paths, None, None).await
}

#[tauri::command]
pub(crate) async fn order_files_pick_and_upload(
    app: AppHandle,
    state: State<'_, AppState>,
    order_number: Option<String>,
) -> Result<Option<OrderFilesSyncDto>, String> {
    let mut dialog = app
        .dialog()
        .file()
        .set_title("选择要上传到共享存储的订单图片")
        .add_filter("图片文件", &["png", "jpg", "jpeg", "webp", "gif"]);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.set_parent(&window);
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    dialog.pick_files(move |selected| {
        let _ = tx.send(selected);
    });
    let Some(items) = rx.await.map_err(|_| "无法打开文件选择框")? else {
        return Ok(None);
    };
    let mut paths = Vec::with_capacity(items.len());
    for item in items {
        let path = item
            .into_path()
            .map_err(|e| format!("无法读取所选文件：{e}"))?;
        paths.push(path);
    }
    if paths.is_empty() {
        return Ok(None);
    }
    let res = sync_paths_impl(
        &state.data_root,
        "手动选择".into(),
        paths,
        order_number.filter(|s| !s.trim().is_empty()),
        None,
    )
    .await?;
    Ok(Some(res))
}

#[tauri::command]
pub(crate) async fn order_files_delete(
    state: State<'_, AppState>,
    id: String,
) -> Result<bool, String> {
    let mut conn = open_mysql(&state.data_root).await?;
    let existing = find_record_by_id(&mut conn, id.trim()).await?;
    conn.exec_drop("DELETE FROM order_files WHERE id = ?", (id.trim(),))
        .await
        .map_err(|e| format!("删除图片记录失败：{e}"))?;
    if let Some(rec) = existing {
        let cached = cache_path_for(&state.data_root, &rec.id, &rec.mime);
        let _ = fs::remove_file(cached);
        return Ok(true);
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_real_xiaoman_desktop_filenames() {
        let a = parse_file_path(
            Path::new(r"C:\Users\user\Desktop\自动生图存图\2026-12-23\261222-467958505110508_第二版_最终打印图.png"),
            None,
        )
        .unwrap();
        assert_eq!(a.order_number, "261222-467958505110508");
        assert_eq!(a.kind, "final");
        assert_eq!(a.version_no, 2);
        assert_eq!(a.version_label, "第二版");
        assert_eq!(a.batch_date, "2026-12-23");
        assert_eq!(a.mime, "image/png");

        let b = parse_file_path(
            Path::new(r"C:\Users\user\Desktop\自动生图存图\2026-12-23\3317236644006252165_效果图.jpg"),
            None,
        )
        .unwrap();
        assert_eq!(b.order_number, "3317236644006252165");
        assert_eq!(b.kind, "preview");
        assert_eq!(b.version_no, 1);
        assert_eq!(b.version_label, "第一版");
        assert_eq!(b.mime, "image/jpeg");

        let c = parse_file_path(
            Path::new(r"C:\Users\user\Desktop\自动生图存图\2026-12-23\P813416599661016151_第三版_正常排版图.png"),
            None,
        )
        .unwrap();
        assert_eq!(c.order_number, "P813416599661016151");
        assert_eq!(c.kind, "normal");
        assert_eq!(c.version_no, 3);
        assert_eq!(c.version_label, "第三版");
    }

    #[test]
    fn builds_safe_ascii_minio_keys_and_escapes_like() {
        let key = build_object_key(
            "261222-467958505110508",
            "0123456789abcdef0000000000000000",
            "final",
            2,
            "png",
        );
        assert_eq!(
            key,
            "order-files/261222-467958505110508/0123456789abcdef_final_v2.png"
        );
        assert_eq!(escape_like(r"100%_a\b"), r"100\%\_a\\b");
    }

    #[test]
    fn extracts_600_dpi_from_png_phys_and_jpeg_jfif_and_builds_dibv5() {
        // Minimal PNG with pHYs = 23622 x 23622 px/m (600 DPI)
        let mut png = Vec::new();
        png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
        png.extend_from_slice(&9u32.to_be_bytes());
        png.extend_from_slice(b"pHYs");
        png.extend_from_slice(&23622u32.to_be_bytes());
        png.extend_from_slice(&23622u32.to_be_bytes());
        png.push(1);
        png.extend_from_slice(&0u32.to_be_bytes()); // dummy crc
        assert_eq!(extract_pixels_per_meter(&png), (23622, 23622));

        // Minimal JPEG with JFIF APP0 600 DPI (units=1, xd=600, yd=600)
        let mut jpg = vec![0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10];
        jpg.extend_from_slice(b"JFIF\0");
        jpg.extend_from_slice(&[1, 1, 1]); // version 1.1, units=1 (dpi)
        jpg.extend_from_slice(&600u16.to_be_bytes());
        jpg.extend_from_slice(&600u16.to_be_bytes());
        jpg.extend_from_slice(&[0, 0]);
        assert_eq!(extract_pixels_per_meter(&jpg), (23622, 23622));

        let dib = build_dibv5_bytes(2, 1, &[10, 20, 30, 255, 40, 50, 60, 128], 23622, 23622);
        assert_eq!(dib.len(), 124 + 8);
        assert_eq!(i32::from_le_bytes(dib[24..28].try_into().unwrap()), 23622);
        assert_eq!(i32::from_le_bytes(dib[28..32].try_into().unwrap()), 23622);
        // Pixel 0 RGBA(10,20,30,255) -> BGRA(30,20,10,255)
        assert_eq!(&dib[124..128], &[30, 20, 10, 255]);

        let hdrop = build_hdrop_bytes(Path::new(r"C:\tmp\test.png"));
        assert_eq!(u32::from_le_bytes(hdrop[0..4].try_into().unwrap()), 20);
        assert_eq!(u32::from_le_bytes(hdrop[16..20].try_into().unwrap()), 1);
        assert!(hdrop.ends_with(&[0, 0, 0, 0]));
    }
}

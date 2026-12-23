-- +goose Up
CREATE TABLE IF NOT EXISTS order_files (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- +goose Down
DROP TABLE IF EXISTS order_files;

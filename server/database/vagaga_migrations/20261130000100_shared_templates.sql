-- +goose Up
CREATE TABLE IF NOT EXISTS templates (
    storage_id VARBINARY(1024) NOT NULL,
    id CHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    code VARCHAR(12) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    name VARCHAR(80) NOT NULL,
    width DOUBLE NOT NULL, height DOUBLE NOT NULL, dpi INT UNSIGNED NOT NULL,
    layout JSON NOT NULL, enabled BOOLEAN NOT NULL, updated_at BIGINT NOT NULL,
    background_key VARCHAR(128) CHARACTER SET ascii NOT NULL,
    preview_key VARCHAR(128) CHARACTER SET ascii NOT NULL,
    PRIMARY KEY (storage_id, id), UNIQUE KEY template_code (storage_id, code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- +goose Down
-- The desktop app may have created this table before the migration.
SELECT 1;

PRAGMA application_id = 0x41584131; -- AXA1

CREATE TABLE app_identity (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    store_id TEXT NOT NULL CHECK (length(store_id) = 36)
);

CREATE TABLE app_records (
    id TEXT PRIMARY KEY NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('bundle', 'service')),
    digest TEXT NOT NULL DEFAULT '',
    manifest_json TEXT NOT NULL CHECK (json_valid(manifest_json)),
    grants_json TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(grants_json)),
    service_json TEXT NOT NULL DEFAULT 'null' CHECK (json_valid(service_json)),
    generation INTEGER NOT NULL CHECK (typeof(generation) = 'integer' AND generation > 0),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    installed INTEGER NOT NULL CHECK (installed IN (0, 1)),
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (installed = 1 OR enabled = 0),
    CHECK (kind != 'bundle' OR length(digest) = 64)
);

CREATE TABLE app_kv (
    app_id TEXT NOT NULL REFERENCES app_records(id) ON DELETE CASCADE,
    key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 256),
    value TEXT NOT NULL CHECK (json_valid(value)),
    size_bytes INTEGER NOT NULL CHECK (typeof(size_bytes) = 'integer' AND size_bytes >= 0),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (typeof(revision) = 'integer' AND revision >= 1),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (app_id, key)
);

CREATE TABLE app_blobs (
    app_id TEXT NOT NULL REFERENCES app_records(id) ON DELETE CASCADE,
    key TEXT NOT NULL CHECK (length(key) BETWEEN 1 AND 256),
    sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
    content_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL CHECK (typeof(size_bytes) = 'integer' AND size_bytes >= 0),
    revision INTEGER NOT NULL DEFAULT 1 CHECK (typeof(revision) = 'integer' AND revision >= 1),
    updated_at TEXT NOT NULL,
    PRIMARY KEY (app_id, key)
);

PRAGMA application_id = 0x41585731;

CREATE TABLE identity (
    singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
    id TEXT NOT NULL,
    desktop TEXT NOT NULL
) STRICT;
CREATE TABLE workflows (
    id TEXT PRIMARY KEY,
    project TEXT NOT NULL,
    enabled INTEGER NOT NULL,
    archived INTEGER NOT NULL,
    version INTEGER NOT NULL
) STRICT;
CREATE TABLE versions (
    workflow TEXT NOT NULL REFERENCES workflows(id),
    version INTEGER NOT NULL,
    body TEXT NOT NULL CHECK(json_valid(body)),
    PRIMARY KEY (workflow,version)
) STRICT;
CREATE TABLE templates (
    body TEXT PRIMARY KEY CHECK(json_valid(body))
) STRICT;
-- Mutation authority belongs to the underlying directory, including while
-- paused, awaiting approval or resolving an interrupted attempt.
CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    workflow TEXT NOT NULL REFERENCES workflows(id),
    authorized_version INTEGER NOT NULL,
    request TEXT UNIQUE NOT NULL,
    owner TEXT UNIQUE,
    summary TEXT NOT NULL CHECK(json_valid(summary)),
    body TEXT NOT NULL CHECK(json_valid(body)),
    digest BLOB NOT NULL
) STRICT;
CREATE INDEX recent ON runs(workflow);
CREATE TABLE events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT UNIQUE NOT NULL,
    run TEXT NOT NULL REFERENCES runs(id),
    project TEXT NOT NULL,
    state TEXT NOT NULL,
    at TEXT NOT NULL
) STRICT;

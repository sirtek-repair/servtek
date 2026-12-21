// SQLite database. One file, no server to run. All timestamps are generated here
// on the server (ISO 8601 UTC, millisecond precision); clients never send times.
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const DB_PATH = process.env.SERVTEK_DB || path.join(__dirname, '..', 'data', 'servtek.db');
if (DB_PATH !== ':memory:') fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  role          TEXT NOT NULL CHECK (role IN ('busser','runner','host','bartender','manager')),
  pin_hash      TEXT NOT NULL,
  active        INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS requests (
  id             INTEGER PRIMARY KEY,
  created_at     TEXT NOT NULL,
  section        TEXT NOT NULL,
  side           TEXT NOT NULL,
  side_overridden INTEGER NOT NULL DEFAULT 0,
  item_type      TEXT NOT NULL CHECK (item_type IN ('drink','food','napkins','utensils','check','other')),
  item_text      TEXT NOT NULL,
  transcript_raw TEXT,
  created_by     INTEGER NOT NULL REFERENCES users(id),
  dispatched_at  TEXT,
  dispatched_by  INTEGER REFERENCES users(id),
  completed_at   TEXT,
  completed_by   INTEGER REFERENCES users(id),
  escalated_at   TEXT,
  cancelled_at   TEXT,
  cancelled_by   INTEGER REFERENCES users(id),
  status         TEXT NOT NULL DEFAULT 'open'
                 CHECK (status IN ('open','dispatched','done','escalated','cancelled')),
  client_key     TEXT UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_requests_status  ON requests(status);
CREATE INDEX IF NOT EXISTS idx_requests_created ON requests(created_at);

-- Optional follow-up, not required for dispatch: "Server visited in 5 min?"
CREATE TABLE IF NOT EXISTS visit_checks (
  id          INTEGER PRIMARY KEY,
  request_id  INTEGER NOT NULL REFERENCES requests(id),
  answer      TEXT NOT NULL CHECK (answer IN ('yes','no','10+')),
  recorded_by INTEGER NOT NULL REFERENCES users(id),
  recorded_at TEXT NOT NULL
);

-- Manager-entered Toast drink count for reconciliation (no Toast API in v1).
CREATE TABLE IF NOT EXISTS toast_counts (
  id          INTEGER PRIMARY KEY,
  night       TEXT NOT NULL,          -- service date, YYYY-MM-DD
  side        TEXT NOT NULL,          -- side id, or '*' for whole night
  hour_block  TEXT NOT NULL,          -- block label, or '*' for all blocks
  drink_count INTEGER NOT NULL CHECK (drink_count >= 0),
  entered_by  INTEGER NOT NULL REFERENCES users(id),
  entered_at  TEXT NOT NULL,
  UNIQUE (night, side, hour_block)
);
`);

const now = () => new Date().toISOString();

module.exports = { db, now, DB_PATH };

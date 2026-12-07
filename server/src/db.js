import { DatabaseSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The desktop app points this at the user's profile folder; in dev it's server/data.
export const dataDir = process.env.JPSTUDY_DATA_DIR ?? resolve(dirname(fileURLToPath(import.meta.url)), '../data')
mkdirSync(dataDir, { recursive: true })

export const db = new DatabaseSync(resolve(dataDir, 'study.db'))

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- One conversation with the tutor. session_id is the Claude Code session it continues.
  CREATE TABLE IF NOT EXISTS chats (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL DEFAULT 'New chat',
    session_id TEXT,
    created_at INTEGER NOT NULL DEFAULT (unixepoch()),
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  );

  -- role: 'user' | 'assistant'. tools: JSON list of the tool calls made while writing this reply (for display).
  CREATE TABLE IF NOT EXISTS messages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id    INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    role       TEXT NOT NULL,
    content    TEXT NOT NULL,
    tools      TEXT,
    error      TEXT,
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE INDEX IF NOT EXISTS messages_chat ON messages(chat_id, id);

  -- The library: each book is split into chapters, and each chapter into passages of a few hundred characters.
  CREATE TABLE IF NOT EXISTS books (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    title      TEXT NOT NULL,
    author     TEXT,
    format     TEXT NOT NULL,
    file       TEXT NOT NULL,
    chars      INTEGER NOT NULL DEFAULT 0,
    added_at   INTEGER NOT NULL DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS chapters (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id    INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
    position   INTEGER NOT NULL,
    title      TEXT NOT NULL,
    chars      INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX IF NOT EXISTS chapters_book ON chapters(book_id, position);
  CREATE TABLE IF NOT EXISTS passages (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    chapter_id INTEGER NOT NULL REFERENCES chapters(id) ON DELETE CASCADE,
    position   INTEGER NOT NULL,
    text       TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS passages_chapter ON passages(chapter_id, position);
  -- Trigram search works for Japanese, which has no spaces between words.
  CREATE VIRTUAL TABLE IF NOT EXISTS passages_fts USING fts5(text, content='passages', content_rowid='id', tokenize='trigram');
  CREATE TRIGGER IF NOT EXISTS passages_ai AFTER INSERT ON passages BEGIN
    INSERT INTO passages_fts(rowid, text) VALUES (new.id, new.text);
  END;
  CREATE TRIGGER IF NOT EXISTS passages_ad AFTER DELETE ON passages BEGIN
    INSERT INTO passages_fts(passages_fts, rowid, text) VALUES ('delete', old.id, old.text);
  END;

  -- Changes to Anki that Claude proposed. Nothing reaches Anki until the learner approves (see anki.js).
  -- status: pending | applied | partial | failed | rejected | undone
  -- changes: JSON list; each change carries its own 'approved' flag and, once applied, its 'result'.
  -- before: JSON snapshot (notes as they were when proposed), used to show differences and to undo.
  CREATE TABLE IF NOT EXISTS anki_proposals (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id     INTEGER REFERENCES chats(id) ON DELETE SET NULL,
    summary     TEXT NOT NULL,
    changes     TEXT NOT NULL,
    before      TEXT NOT NULL DEFAULT '{}',
    status      TEXT NOT NULL DEFAULT 'pending',
    backup_dir  TEXT,
    log         TEXT,
    created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
    decided_at  INTEGER
  );

  -- Tests and exercises Claude made (see tests.js). content: what the learner sees; answer_key: only Claude and the grader see it
  -- (sent to the learner only after grading). kind: test | exercise.
  -- status: new | in_progress | grading | graded | grading_failed (exercises stay in_progress; each question is checked on its own)
  CREATE TABLE IF NOT EXISTS tests (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    kind         TEXT NOT NULL DEFAULT 'test',
    title        TEXT NOT NULL,
    description  TEXT NOT NULL DEFAULT '',
    chat_id      INTEGER REFERENCES chats(id) ON DELETE SET NULL,
    content      TEXT NOT NULL,
    answer_key   TEXT NOT NULL,
    answers      TEXT NOT NULL DEFAULT '{}',
    result       TEXT,
    status       TEXT NOT NULL DEFAULT 'new',
    error        TEXT,
    seen         INTEGER NOT NULL DEFAULT 0,
    result_seen  INTEGER NOT NULL DEFAULT 1,
    created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
    submitted_at INTEGER,
    graded_at    INTEGER
  );
`)

db.exec(`
  -- Every wrong (or partly wrong) answer from a test or exercise, to study from later.
  -- status: open | reviewed (sent to Anki or a follow-up exercise) | known (the learner says they've got it now)
  CREATE TABLE IF NOT EXISTS mistakes (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    test_id      INTEGER REFERENCES tests(id) ON DELETE SET NULL,
    question_id  TEXT,
    section_type TEXT,
    topic        TEXT NOT NULL,
    prompt       TEXT NOT NULL,
    given        TEXT,
    correct      TEXT,
    note         TEXT,
    status       TEXT NOT NULL DEFAULT 'open',
    created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
    UNIQUE (test_id, question_id)
  );
  CREATE INDEX IF NOT EXISTS mistakes_status ON mistakes(status, id);
`)

// Columns added after the first version.
const hasColumn = (table, column) => db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column)
// A chat that belongs to an exercise (its "Ask Claude" panel): kept out of the Tutor's chat list.
if (!hasColumn('chats', 'test_id')) db.exec('ALTER TABLE chats ADD COLUMN test_id INTEGER REFERENCES tests(id) ON DELETE CASCADE')
// When a timed test was started (its clock runs from here, even while the app is closed).
if (!hasColumn('tests', 'started_at')) db.exec('ALTER TABLE tests ADD COLUMN started_at INTEGER')
// Pictures sent with a message (file names in data/images), as JSON.
if (!hasColumn('messages', 'images')) db.exec('ALTER TABLE messages ADD COLUMN images TEXT')
// Which other app started the chat (e.g. 'Japan Guide', see POST /api/integration/request); NULL for chats started here.
if (!hasColumn('chats', 'origin')) db.exec('ALTER TABLE chats ADD COLUMN origin TEXT')

export function getSetting(key, fallback = null) {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return row ? row.value : fallback
}

export function setSetting(key, value) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value))
}

/** Runs fn inside one transaction. */
export function transaction(fn) {
  db.exec('BEGIN')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
}

-- Initial schema (PRD §4). PRAGMAs are set per connection in db.go.
--
-- The *_fts tables are external content tables without triggers: every write to
-- books, highlights or notes must go through the helpers in fts.go (PRD D4).

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT UNIQUE NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,             -- argon2id
  role TEXT NOT NULL DEFAULT 'reader' CHECK (role IN ('admin','reader')),
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                     -- hash dari token cookie
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at DATETIME NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

-- PDF-only: 1 buku = 1 file, sehingga tabel book_files dihapus
CREATE TABLE books (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  description TEXT DEFAULT '',
  isbn TEXT DEFAULT '',
  publisher TEXT DEFAULT '',
  published_year INTEGER,
  language TEXT DEFAULT 'id',
  series TEXT DEFAULT '',
  series_index REAL,
  storage_key TEXT NOT NULL,               -- key PDF di R2
  file_size_bytes INTEGER NOT NULL,
  file_sha256 TEXT UNIQUE NOT NULL,        -- deteksi duplikat & pencocokan import anotasi
  page_count INTEGER NOT NULL,
  cover_key TEXT DEFAULT '',               -- key cover di R2
  authors_text TEXT DEFAULT '',            -- denormalisasi untuk FTS (dikelola service layer)
  tags_text TEXT DEFAULT '',               -- denormalisasi untuk FTS (dikelola service layer)
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE authors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL
);

CREATE TABLE book_authors (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  author_id INTEGER NOT NULL REFERENCES authors(id) ON DELETE CASCADE,
  PRIMARY KEY (book_id, author_id)
);

CREATE TABLE tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL
);

CREATE TABLE book_tags (
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (book_id, tag_id)
);

CREATE TABLE reading_progress (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL DEFAULT 1,
  percentage REAL DEFAULT 0 CHECK (percentage BETWEEN 0 AND 100),
  status TEXT DEFAULT 'unread' CHECK (status IN ('unread','reading','finished')),
  client_updated_at DATETIME NOT NULL,     -- dasar last-write-wins
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (user_id, book_id)
);

CREATE TABLE shelves (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  is_public INTEGER NOT NULL DEFAULT 0,
  UNIQUE (user_id, name)
);

CREATE TABLE shelf_books (
  shelf_id INTEGER NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  PRIMARY KEY (shelf_id, book_id)
);

-- ===== Anotasi =====
CREATE TABLE bookmarks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  label TEXT DEFAULT '',
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, book_id, page)
);

CREATE TABLE highlights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  color TEXT NOT NULL DEFAULT 'yellow' CHECK (color IN ('yellow','green','blue','red')),
  quote TEXT NOT NULL,                     -- teks yang di-highlight
  rects TEXT NOT NULL,                     -- JSON: [[x,y,w,h], ...] dinormalisasi 0–1
  is_public INTEGER NOT NULL DEFAULT 0,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_highlights_book_page ON highlights(book_id, page);
CREATE INDEX idx_highlights_public ON highlights(book_id, is_public);

CREATE TABLE notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  highlight_id INTEGER REFERENCES highlights(id) ON DELETE CASCADE, -- NULL = note halaman
  page INTEGER NOT NULL,
  body TEXT NOT NULL,                      -- Markdown sederhana
  is_public INTEGER NOT NULL DEFAULT 0,    -- diabaikan jika highlight_id terisi (ikut highlight)
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_notes_book_page ON notes(book_id, page);
CREATE UNIQUE INDEX idx_notes_one_per_highlight ON notes(highlight_id) WHERE highlight_id IS NOT NULL;

-- ===== Full-Text Search (external content) =====
-- Disinkronkan oleh service layer dalam transaksi yang sama dengan penulisan tabel sumber.
CREATE VIRTUAL TABLE books_fts USING fts5(
  title, description, authors_text, tags_text, series,
  content='books', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

-- Pencarian di halaman "Semua Anotasi" (kutipan highlight + isi note)
CREATE VIRTUAL TABLE highlights_fts USING fts5(
  quote, content='highlights', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);
CREATE VIRTUAL TABLE notes_fts USING fts5(
  body, content='notes', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2'
);

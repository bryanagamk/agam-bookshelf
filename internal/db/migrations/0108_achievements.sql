-- Pages read per day (PRD D52). day is the date where the user was. No reference to
-- the book: what was read stays when the book is deleted, and ids are never used again.
CREATE TABLE reading_days (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL CHECK (day GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  book_id INTEGER NOT NULL,
  pages TEXT NOT NULL,                     -- sorted ranges: '82-93,97'
  page_count INTEGER NOT NULL CHECK (page_count > 0), -- number of pages in it
  PRIMARY KEY (user_id, day, book_id)
) WITHOUT ROWID;

-- What is known of a user and a book beyond single days. Also outlives the book.
CREATE TABLE book_reads (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL,
  pages_before INTEGER NOT NULL DEFAULT 0, -- 1..n count as read before days were recorded
  finished_day TEXT,                       -- never changes once set
  days INTEGER,                            -- from the first day to finished_day; NULL = unknown
  celebrated INTEGER NOT NULL DEFAULT 0 CHECK (celebrated IN (0, 1)),
  PRIMARY KEY (user_id, book_id)
) WITHOUT ROWID;

-- Rows are only ever added.
CREATE TABLE badges (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  badge TEXT NOT NULL,
  day TEXT NOT NULL,
  PRIMARY KEY (user_id, badge)
) WITHOUT ROWID;

-- The allowed goals are checked by the server: a CHECK cannot be changed later.
ALTER TABLE users ADD COLUMN reading_goal INTEGER NOT NULL DEFAULT 20 CHECK (reading_goal > 0);
ALTER TABLE users ADD COLUMN goal_celebrated_day TEXT;

-- Readers of today. +7 hours: the date in western Indonesia; the real zone is unknown.
INSERT INTO book_reads (user_id, book_id, pages_before, finished_day, celebrated)
  SELECT user_id, book_id, page,
    CASE WHEN status = 'finished' THEN date(client_updated_at, '+7 hours') END,
    status = 'finished'
  FROM reading_progress WHERE status IN ('reading', 'finished');

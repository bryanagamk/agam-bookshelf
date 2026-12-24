-- Reviews of books (PRD D41): a rating and an optional comment, one per user and
-- book. A changed review keeps its row, so newer ids are newer reviews.
CREATE TABLE reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  book_id INTEGER NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
  comment TEXT NOT NULL DEFAULT '',        -- plain text
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (user_id, book_id)
);
-- Also sorts the reviews of a book by id: every index ends with it.
CREATE INDEX idx_reviews_book ON reviews(book_id);

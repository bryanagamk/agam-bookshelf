-- Books uploaded before publisher, year and series were read from the PDF
-- (PRD D49, AB-057). internal/book/reread.go reads each of these PDFs again and
-- then removes the book from this list; new books are never added.
CREATE TABLE pdf_rereads (
  book_id INTEGER PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  attempts INTEGER NOT NULL DEFAULT 0      -- that failed or killed the server
);
INSERT INTO pdf_rereads (book_id) SELECT id FROM books
  WHERE coalesce(publisher, '') = '' OR published_year IS NULL OR coalesce(series, '') = '' OR series_index IS NULL;

-- Private books (PRD D48): only the uploader and admins see them. Existing
-- books stay visible to all.
ALTER TABLE books ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0 CHECK (is_private IN (0, 1));

-- What the uploader chose, so that the book is private from its first moment.
ALTER TABLE uploads ADD COLUMN is_private INTEGER NOT NULL DEFAULT 0 CHECK (is_private IN (0, 1));

-- internal/access reads the private books in almost every query.
CREATE INDEX idx_books_private ON books(uploaded_by) WHERE is_private = 1;

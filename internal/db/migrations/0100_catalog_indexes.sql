-- Indexes for the catalog (AB-017): sort orders and filters of GET /api/books.
-- Keep the title expression equal to titleKey in internal/catalog/list.go,
-- otherwise SQLite does not use the index.

CREATE INDEX idx_books_newest ON books(created_at, id);
CREATE INDEX idx_books_title ON books(substr(title, 1, 80) COLLATE NOCASE, id);
CREATE INDEX idx_books_series ON books(series);
CREATE INDEX idx_book_authors_author ON book_authors(author_id);
CREATE INDEX idx_book_tags_tag ON book_tags(tag_id);

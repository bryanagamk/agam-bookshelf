-- Indexes for the filters by language and publisher (AB-047), and for listing
-- their values. With the columns of idx_books_newest, a filter for the language
-- of nearly every book needs no sorting.

CREATE INDEX idx_books_language ON books(language, created_at, id);
CREATE INDEX idx_books_publisher ON books(publisher, created_at, id);

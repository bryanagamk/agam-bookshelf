-- Prefix indexes for searches of one and two letters (AB-017). Such a prefix
-- matches most books, and without these indexes FTS5 merges the entries of every
-- word that begins with it on each search. Only the option prefix is new.

DROP TABLE books_fts;

CREATE VIRTUAL TABLE books_fts USING fts5(
  title, description, authors_text, tags_text, series,
  content='books', content_rowid='id',
  tokenize='unicode61 remove_diacritics 2',
  prefix='1 2'
);

INSERT INTO books_fts(books_fts) VALUES('rebuild');

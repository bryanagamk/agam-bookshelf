-- Annotations are mostly read per user, or per user and book, and deleted with
-- their user. The indexes of 0001 only start with book_id.
CREATE INDEX idx_highlights_user_book ON highlights(user_id, book_id, page);
CREATE INDEX idx_notes_user_book ON notes(user_id, book_id, page);

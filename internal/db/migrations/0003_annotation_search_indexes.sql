-- GET /api/annotations lists the annotations of a user across books, newest
-- first (AB-023). Notes on a highlight are part of it, not items of their own.
CREATE INDEX idx_highlights_user_created ON highlights(user_id, created_at, id);
CREATE INDEX idx_notes_user_created ON notes(user_id, created_at, id) WHERE highlight_id IS NULL;

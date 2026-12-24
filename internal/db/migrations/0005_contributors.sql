-- Role contributor (PRD D39): uploads books, and edits and deletes only those.
--
-- The CHECK of a column cannot be changed, so the column is replaced. Dropping
-- it also drops its CHECK. Rebuilding users would touch far more.
ALTER TABLE users ADD COLUMN new_role TEXT NOT NULL DEFAULT 'reader' CHECK (new_role IN ('admin','contributor','reader'));
UPDATE users SET new_role = role;
ALTER TABLE users DROP COLUMN role;
ALTER TABLE users RENAME COLUMN new_role TO role;

-- NULL for books from before this migration, and if the user was deleted: then
-- only admins may change the book.
ALTER TABLE books ADD COLUMN uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX idx_books_uploaded_by ON books(uploaded_by);

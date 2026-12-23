-- Upload sessions (AB-016): created with the presigned URLs, deleted when the
-- upload is completed or refused, or after expires_at. The id also names all
-- objects of the session, see internal/book/upload.go.
CREATE TABLE uploads (
  id TEXT PRIMARY KEY,                     -- UUID
  -- NULL if the user was deleted: the objects still have to be cleaned up.
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  filename TEXT NOT NULL,
  has_cover INTEGER NOT NULL,              -- a cover was announced
  attempts INTEGER NOT NULL DEFAULT 0,     -- extractions that hit a resource limit or killed the server
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX uploads_expires_at ON uploads(expires_at);
CREATE INDEX uploads_user_id ON uploads(user_id);

-- The cleanup job looks up each object under covers/.
CREATE INDEX books_cover_key ON books(cover_key);

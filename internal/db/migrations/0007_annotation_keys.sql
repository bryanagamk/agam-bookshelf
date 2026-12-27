-- Idempotency keys of new annotations (PRD D53, AB-061): a request that arrives
-- again, also long after the first, creates nothing.
--
-- No reference to the annotation: the key must outlive it, so that a late request
-- does not bring back what was deleted. Ids are never used again (AUTOINCREMENT).
-- Rows are never cleaned up; they go with their user.
CREATE TABLE annotation_keys (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key TEXT NOT NULL,                       -- chosen by the client
  kind TEXT NOT NULL CHECK (kind IN ('bookmark','highlight','note')),
  item_id INTEGER NOT NULL,                -- in the table of that kind, or deleted
  PRIMARY KEY (user_id, key)
) WITHOUT ROWID;

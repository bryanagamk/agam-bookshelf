-- Objects in the storage that nothing refers to any more (AB-015). A key is
-- added in the transaction that removes the last reference to it, and removed
-- once the object is gone, so an outage of the storage leaves no object behind.
CREATE TABLE storage_deletions (
  key TEXT PRIMARY KEY,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

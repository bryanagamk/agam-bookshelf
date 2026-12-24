-- Invitation links (PRD D38): whoever has the link may create one account, as a
-- reader. A row is deleted when the link is used or withdrawn, or after it has
-- expired. The links of an admin end with the account of that admin.
CREATE TABLE invitations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT UNIQUE NOT NULL,         -- the token is only in the link
  label TEXT NOT NULL DEFAULT '',          -- for whom it is, as a reminder for admins
  created_by INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at DATETIME NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_invitations_created_by ON invitations(created_by);

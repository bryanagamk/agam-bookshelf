-- PRD D27: 1 while the user should be advised, not forced, to choose a password
-- of their own. Set when an admin creates the user or resets the password,
-- cleared when the user changes it. 0 for users that existed before and for the
-- bootstrap admin, whose password nobody else chose.
ALTER TABLE users ADD COLUMN password_change_suggested INTEGER NOT NULL DEFAULT 0;

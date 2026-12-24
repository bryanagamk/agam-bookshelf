-- PRD D38: 1 if all users may download the PDF. Admins always may. 0 for all
-- books, also those that existed before, until an admin allows it.
ALTER TABLE books ADD COLUMN download_allowed INTEGER NOT NULL DEFAULT 0;

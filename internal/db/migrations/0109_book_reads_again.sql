-- 0108 copied the positions of before days were recorded, but the app that records them
-- came later. What was read in between counts as read before, too, by the same rules.
--
-- Not for a book with recorded days: its position can be from a jump that was recorded as
-- one page, and must not make the book finished, nor give a badge, which is never taken back.
INSERT INTO book_reads (user_id, book_id, pages_before, finished_day, celebrated)
  SELECT p.user_id, p.book_id, p.page,
    CASE WHEN p.status = 'finished' THEN date(p.client_updated_at, '+7 hours') END,
    p.status = 'finished'
  FROM reading_progress p
  WHERE p.status IN ('reading', 'finished')
    AND NOT EXISTS (SELECT 1 FROM reading_days d WHERE d.user_id = p.user_id AND d.book_id = p.book_id)
  ON CONFLICT (user_id, book_id) DO UPDATE SET
    pages_before = max(pages_before, excluded.pages_before),
    finished_day = coalesce(finished_day, excluded.finished_day),
    -- All of these see the old row: a finish that was there already keeps its own.
    celebrated = iif(finished_day IS NULL, excluded.celebrated, celebrated);

-- 0108 copied the positions of before days were recorded, but the app that records them
-- came later. What was read in between counts as read before, too.
--
-- Unlike in 0108, a book is finished only if its position is, or was, at half of its pages or
-- further, as the server asks for (newFinishes in internal/achievement). Marking a book as
-- finished without opening it must not give a badge, which is never taken back. A jump to the
-- end cannot be told from reading.
--
-- Not for a book with recorded days: its position can be from a jump that was recorded as
-- one page. The server decides about it, by the records.
INSERT INTO book_reads (user_id, book_id, pages_before, finished_day, celebrated)
  SELECT user_id, book_id, page, iif(is_finish, date(client_updated_at, '+7 hours'), NULL), is_finish
  FROM (
    SELECT p.user_id, p.book_id, p.page, p.client_updated_at,
      p.status = 'finished' AND b.page_count > 0 AND 2 * max(p.page, coalesce(r.pages_before, 0)) >= b.page_count AS is_finish
    FROM reading_progress p
      JOIN books b ON b.id = p.book_id
      LEFT JOIN book_reads r ON r.user_id = p.user_id AND r.book_id = p.book_id
    WHERE p.status IN ('reading', 'finished')
      AND NOT EXISTS (SELECT 1 FROM reading_days d WHERE d.user_id = p.user_id AND d.book_id = p.book_id)
  )
  WHERE true -- or else SQLite takes ON CONFLICT for a join
  ON CONFLICT (user_id, book_id) DO UPDATE SET
    pages_before = max(pages_before, excluded.pages_before),
    finished_day = coalesce(finished_day, excluded.finished_day),
    -- All of these see the old row: a finish that was there already keeps its own.
    celebrated = iif(finished_day IS NULL, excluded.celebrated, celebrated);

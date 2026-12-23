-- Deleting a book looks up the shelves that contain it (ON DELETE CASCADE, and
-- the impact shown before). The primary key only helps to search by shelf.
CREATE INDEX idx_shelf_books_book ON shelf_books(book_id);

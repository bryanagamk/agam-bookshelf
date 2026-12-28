package catalog

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"

	"github.com/bryanagamk/agam-bookshelf/internal/access"
	"github.com/bryanagamk/agam-bookshelf/internal/db"
)

// Series is the schema Series of the API contract. Like everything here, it
// counts only the books that the user sees.
type Series struct {
	Name          string      `json:"name"`
	BookCount     int64       `json:"book_count"`
	FinishedCount int64       `json:"finished_count"` // by the current user
	FirstBooks    []CoverBook `json:"first_books"`    // by number, at most maxFirstBooks
}

// CoverBook is the schema CoverBook of the API contract: what it takes to draw a
// cover, also for a book without one.
type CoverBook struct {
	ID       int64    `json:"id"`
	Title    string   `json:"title"`
	Authors  []string `json:"authors"`
	CoverURL *string  `json:"cover_url"`
}

// SeriesPage is a page of series.
type SeriesPage struct {
	Items      []Series `json:"items"`
	NextCursor *string  `json:"next_cursor"`
}

const maxFirstBooks = 3

// InSeriesOrder is the order of the books b of one series, in SQL: that of bySeries.
var InSeriesOrder = strings.Join(seriesKeys[1:], ", ")

// describeSeries adds to a page of names what the user has read of these series,
// and their first books. It reads only the books of this page: the catalog asks
// for series every time it is opened.
func describeSeries(ctx context.Context, tx db.Queryer, userID int64, names NamePage) (SeriesPage, error) {
	page := SeriesPage{make([]Series, len(names.Items)), names.NextCursor}
	if len(names.Items) == 0 {
		return page, nil
	}
	var f filter
	f.add(access.Visible(access.Viewer(userID), "b.id"))
	list := make([]string, len(names.Items))
	byName := make(map[string]*Series, len(names.Items))
	for i, n := range names.Items {
		page.Items[i] = Series{Name: n.Name, BookCount: n.BookCount, FirstBooks: make([]CoverBook, 0, maxFirstBooks)}
		list[i], byName[n.Name] = n.Name, &page.Items[i]
	}
	f.addAny("b.series IN (?)", list)

	var ids []int64
	first := map[int64]*CoverBook{}
	err := each(ctx, tx, func(rows *sql.Rows) error {
		b := CoverBook{Authors: []string{}}
		var series, coverKey string
		var finished bool
		if err := rows.Scan(&series, &b.ID, &b.Title, &coverKey, &finished); err != nil {
			return err
		}
		s := byName[series]
		if finished {
			s.FinishedCount++
		}
		if len(s.FirstBooks) < maxFirstBooks {
			b.CoverURL = CoverURL(b.ID, coverKey)
			s.FirstBooks = append(s.FirstBooks, b)
			ids, first[b.ID] = append(ids, b.ID), &s.FirstBooks[len(s.FirstBooks)-1]
		}
		return nil
	}, `SELECT b.series, b.id, b.title, coalesce(b.cover_key, ''), p.book_id IS NOT NULL
		FROM books b LEFT JOIN reading_progress p ON p.user_id = ? AND p.book_id = b.id AND p.status = 'finished'`+
		f.where()+" ORDER BY "+InSeriesOrder, append([]any{userID}, f.args...)...)
	if err != nil {
		return SeriesPage{}, err
	}
	idList, err := json.Marshal(ids)
	if err != nil {
		return SeriesPage{}, err
	}
	err = eachName(ctx, tx, authorsOfBooks, string(idList), func(id int64, name string) {
		first[id].Authors = append(first[id].Authors, name)
	})
	return page, err
}

// StartedSeries is the schema StartedSeries of the API contract.
type StartedSeries struct {
	Name          string `json:"name"`
	BookCount     int64  `json:"book_count"`
	FinishedCount int64  `json:"finished_count"`
	NextBook      Book   `json:"next_book"`
}

// ContinueSeries returns the series of which the user has finished a book but not
// all, each with the first book that is not finished (the same as seriesProgress
// in web/src/features/catalog/series-progress.ts). Series with a book that the
// user is reading are left out: ContinueReading has that book.
//
// The series whose book was finished last comes first. There is no time of
// finishing: it is the last time that the progress of a finished book changed on
// the device of the user, so that reading in it again counts too.
func ContinueSeries(ctx context.Context, tx db.Queryer, userID int64, limit int) ([]StartedSeries, error) {
	viewer := access.Viewer(userID)
	list := []StartedSeries{}
	var ids []int64
	err := each(ctx, tx, func(rows *sql.Rows) error {
		var s StartedSeries
		var id int64
		err := rows.Scan(&s.Name, &s.BookCount, &s.FinishedCount, &id)
		list, ids = append(list, s), append(ids, id)
		return err
	}, `SELECT s.series, s.books, s.finished, (
			SELECT b.id FROM books b LEFT JOIN reading_progress p ON p.user_id = ?1 AND p.book_id = b.id
			WHERE b.series = s.series AND p.status IS NOT 'finished' AND `+access.Visible(viewer, "b.id")+`
			ORDER BY `+InSeriesOrder+` LIMIT 1)
		FROM (
			SELECT b.series AS series, count(*) AS books, count(*) FILTER (WHERE p.status = 'finished') AS finished,
				max(p.client_updated_at) FILTER (WHERE p.status = 'finished') AS last
			FROM books b LEFT JOIN reading_progress p ON p.user_id = ?1 AND p.book_id = b.id
			WHERE b.series <> '' AND b.series IN (
				SELECT f.series FROM reading_progress r JOIN books f ON f.id = r.book_id WHERE r.user_id = ?1 AND r.status = 'finished')
				AND `+access.Visible(viewer, "b.id")+`
			GROUP BY b.series
			HAVING finished BETWEEN 1 AND books - 1 AND count(*) FILTER (WHERE p.status = 'reading') = 0
			ORDER BY last DESC, b.series LIMIT ?2
		) s ORDER BY s.last DESC, s.series`, userID, limit)
	if err != nil {
		return nil, err
	}
	books, err := Books(ctx, tx, viewer, userID, ids)
	if err != nil {
		return nil, err
	}
	for i := range books { // all of them are there: they were read in the same transaction
		list[i].NextBook = books[i]
	}
	return list, nil
}

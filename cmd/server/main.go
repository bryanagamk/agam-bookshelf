// Command server runs Agam Bookshelf: the JSON API, OPDS feed and the
// embedded single-page app, all from one binary.
//
// This is intentionally minimal (AB-001). Config loading with fail-fast
// validation, structured logging, /healthz and graceful shutdown are added in
// AB-004.
package main

import (
	"log"
	"net/http"
	"os"
	"time"

	"github.com/bryanagamk/agam-bookshelf/internal/app"
	"github.com/bryanagamk/agam-bookshelf/internal/server"
	"github.com/bryanagamk/agam-bookshelf/web"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	spa, built := web.FS()
	if !built {
		log.Println("warning: SPA not built; serving placeholder page (run `make build`)")
	}

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           server.New(spa, &app.Deps{}),
		ReadHeaderTimeout: 10 * time.Second,
	}

	log.Printf("listening on %s", srv.Addr)
	if err := srv.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		log.Fatal(err)
	}
}

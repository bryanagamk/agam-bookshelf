// Package audit logs who changed what: accounts, books and what others published.
//
// The lines are ordinary log lines with the message "audit". Logs are kept
// elsewhere and longer than the data, so only ids, names of fields and roles may
// be in them: never emails, names, titles, texts or passwords.
package audit

import (
	"context"
	"log/slog"

	"github.com/bryanagamk/agam-bookshelf/internal/auth"
)

// Log records an action of the current user. Call it after the transaction was
// committed, and not for requests that changed nothing. attrs are alternating
// keys and values, like those of slog.
func Log(ctx context.Context, log *slog.Logger, action string, attrs ...any) {
	actor, _ := auth.CurrentUser(ctx)
	log.InfoContext(ctx, "audit", append([]any{"action", action, "actor_id", actor.ID}, attrs...)...)
}

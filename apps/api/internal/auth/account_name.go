package auth

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// AccountName answers the name the papers print for one account: its display name, or its username
// when the account states no display name, or the empty string when no such live account exists.
//
// It is the one read the printable documents make to name the person who issued them (S8), and it is
// therefore a read of `auth_accounts`, the table this package owns: no other vertical carries an SQL
// statement about accounts. The shape is the one the certificate asks for
// (`httpapi.AccountName`), so the service is handed to the paper as it is.
//
// The empty display name is legal in this product -- the private bootstrap writes none at all
// (migration 014 leaves it as the empty default) -- so the username is the fallback name here exactly
// as `transferact` states it for the acta's dispatcher: an account created without a display name is
// named by its username rather than printed blank.
//
// A retired account is the absence the paper prints as no user line at all: retirement is
// `deleted_at`, which retains the row and its history, so this read admits only `deleted_at IS NULL`,
// the same rule the administration directory states. An unknown id is the same absence and is not an
// error: a certificate is not a service failure because the clerk's record is gone. Never is a
// placeholder invented here -- "No registrado" is not a person.
//
// It is one statement and no write: naming a document changes no account, no session and no document.
func (s *Service) AccountName(ctx context.Context, accountID int64) (string, error) {
	if s == nil || ctx == nil || s.pool == nil || s.now == nil {
		return "", ErrUnavailable
	}
	// An id no account can hold resolves to the absence without a round trip.
	if accountID < 1 {
		return "", nil
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var displayName, username string
	err := s.pool.QueryRow(ctx, `SELECT a.display_name,a.username FROM auth_accounts a
 WHERE a.id=$1 AND a.deleted_at IS NULL`, accountID).Scan(&displayName, &username)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", nil
	}
	if err != nil {
		if ctx.Err() != nil {
			return "", ctx.Err()
		}
		return "", err
	}
	if name := strings.TrimSpace(displayName); name != "" {
		return name, nil
	}
	// The username pattern admits no blank (3..64 characters), so the fallback is a name whenever the
	// row exists at all; trimming it keeps the shape of the display name's answer.
	return strings.TrimSpace(username), nil
}

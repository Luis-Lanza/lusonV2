package inventory

import (
	"context"
	"errors"
	"math"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/auth/testpg"
	"luson/api/internal/bootstrap"
	"luson/api/internal/config"
)

// lowStockFixture is the installation this delivery reads: the versioned locations and
// catalogue, the three private accounts of the fixture, and the operators of a warehouse
// that already changed their mandatory passwords.
func lowStockFixture(t *testing.T) (context.Context, *pgxpool.Pool, auth.Identity, auth.Identity) {
	t.Helper()
	p := testpg.Open(t)
	ctx := context.Background()
	if err := bootstrap.Initialize(ctx, p, config.LocalTrial); err != nil {
		p.Close()
		t.Fatal("initialize fixture failed")
	}
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if err := bootstrap.Provision(ctx, p, credentials); err != nil {
		p.Close()
		t.Fatal("private test provisioning failed")
	}
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false`); err != nil {
		p.Close()
		t.Fatal("low stock fixture setup failed")
	}
	t.Cleanup(p.Close)
	administrator := auth.Identity{AccountID: 1, Location: auth.Location{ID: 1, Name: "Almacén"}}
	operator := auth.Identity{AccountID: 2, Location: auth.Location{ID: 2, Name: "Sucursal A"}}
	return ctx, p, administrator, operator
}

// TestLowStockThresholdsStore proves the pair the store publishes (S1, S3): any
// authenticated session reads the installation's three and three, the warehouse
// administrator replaces them in one transaction, and the answer is the pair the database
// holds, never the one the caller sent.
func TestLowStockThresholdsStore(t *testing.T) {
	ctx, p, administrator, operator := lowStockFixture(t)
	s := New(p)

	seed, err := s.Thresholds(ctx, administrator)
	if err != nil || seed.Battery != 3 || seed.Other != 3 {
		t.Fatalf("the installation must answer three and three, got %+v (%v)", seed, err)
	}
	// Every authenticated session reads the same global pair: a branch operator too.
	if branch, err := s.Thresholds(ctx, operator); err != nil || branch != seed {
		t.Fatalf("a branch session must read the same pair, got %+v (%v)", branch, err)
	}
	// An unresolved identity reads nothing.
	if _, err := s.Thresholds(ctx, auth.Identity{}); !errors.Is(err, ErrInvalid) {
		t.Fatalf("an unresolved identity must not read the pair, got %v", err)
	}

	// The administrator replaces the pair, zero included: an entry whose physical stock is
	// zero is low stock, so zero is a legitimate threshold.
	written, err := s.SetThresholds(ctx, administrator, Thresholds{Battery: 5, Other: 0})
	if err != nil || written.Battery != 5 || written.Other != 0 {
		t.Fatalf("the administrator must write the pair, got %+v (%v)", written, err)
	}
	if stored, err := s.Thresholds(ctx, operator); err != nil || stored != written {
		t.Fatalf("the written pair must be stored, got %+v (%v)", stored, err)
	}

	// The column's own bound is admitted and one step above it is refused before any
	// statement runs, so an impossible value never reaches the database.
	if _, err := s.SetThresholds(ctx, administrator, Thresholds{Battery: math.MaxInt32, Other: math.MaxInt32}); err != nil {
		t.Fatalf("the column's own bound must be admitted: %v", err)
	}
	for name, pair := range map[string]Thresholds{
		"negative battery": {Battery: -1, Other: 3},
		"negative other":   {Battery: 3, Other: -1},
		"beyond battery":   {Battery: math.MaxInt32 + 1, Other: 3},
		"beyond other":     {Battery: 3, Other: math.MaxInt32 + 1},
	} {
		if _, err := s.SetThresholds(ctx, administrator, pair); !errors.Is(err, ErrInvalid) {
			t.Fatalf("%s must be refused as invalid, got %v", name, err)
		}
	}

	// A branch operator is not the administrator of the warehouse: the write is refused and
	// the stored pair is exactly what it was.
	if _, err := s.SetThresholds(ctx, operator, Thresholds{Battery: 9, Other: 9}); !errors.Is(err, ErrThresholdForbidden) {
		t.Fatalf("a branch operator must not write the pair, got %v", err)
	}
	if _, err := s.SetThresholds(ctx, auth.Identity{}, Thresholds{Battery: 9, Other: 9}); !errors.Is(err, ErrThresholdForbidden) {
		t.Fatalf("an unresolved identity must not write the pair, got %v", err)
	}
	if stored, err := s.Thresholds(ctx, administrator); err != nil ||
		stored.Battery != math.MaxInt32 || stored.Other != math.MaxInt32 {
		t.Fatalf("a refused write must leave the pair untouched, got %+v (%v)", stored, err)
	}
}

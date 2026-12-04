package ledger

import (
	"testing"
	"time"

	"luson/api/internal/auth"
)

// The gate and the query are the two pure decisions this contract makes before any row is read, so they are
// judged without a database: a table of identities the gate must refuse, and a table of queries the read
// must not widen. The row-reading tests live in store_test.go, against a real PostgreSQL.
//
// Both tables exist because the store is the second gate and not a convenience: a handler that forgot to
// call the authority would still be refused here, and a query the handler mis-parsed would still be refused
// before a statement runs.

func TestTheStoreGateAdmitsOnlyTheWarehouseAdministrator(t *testing.T) {
	cases := []struct {
		name   string
		actor  auth.Identity
		admit  bool
		reason string
	}{
		{"the warehouse administrator",
			auth.Identity{AccountID: 1, Location: auth.Location{ID: 1}}, true,
			"account 1 at the warehouse, with its password changed"},
		{"a branch account",
			auth.Identity{AccountID: 2, Location: auth.Location{ID: 2}}, false,
			"a branch reads its own screens, never every branch's"},
		{"the warehouse administrator at another location",
			auth.Identity{AccountID: 1, Location: auth.Location{ID: 2}}, false,
			"account 1 is the administrator only at the warehouse"},
		{"another account at the warehouse",
			auth.Identity{AccountID: 7, Location: auth.Location{ID: 1}}, false,
			"the warehouse is a location, not a privilege"},
		{"the warehouse administrator owing a password change",
			auth.Identity{AccountID: 1, Location: auth.Location{ID: 1}, MustChangePassword: true}, false,
			"a session that owes the change reads nothing private"},
		{"no identity at all", auth.Identity{}, false,
			"a zero identity is not the administrator"},
	}
	for _, c := range cases {
		if got := isAdministrator(c.actor); got != c.admit {
			t.Fatalf("%s: isAdministrator=%v, want %v (%s)", c.name, got, c.admit, c.reason)
		}
	}
}

func TestTheStoreRefusesEveryQueryOutsideTheContract(t *testing.T) {
	day := time.Date(2026, 3, 14, 0, 0, 0, 0, time.UTC)
	branch := func(id int64) *int64 { return &id }
	valid := func() Query {
		return Query{From: day, Until: day.AddDate(0, 0, 1), Page: 1, PageSize: 25}
	}
	cases := []struct {
		name   string
		mutate func(*Query)
		admit  bool
	}{
		{"the contract's own query", func(*Query) {}, true},
		{"every branch, every kind", func(q *Query) { q.Kind = "all" }, true},
		{"one named branch", func(q *Query) { q.Branch = branch(2) }, true},
		{"the last branch the column holds", func(q *Query) { q.Branch = branch(32767) }, true},
		{"a page below the first", func(q *Query) { q.Page = 0 }, false},
		{"a page above the ceiling", func(q *Query) { q.Page = maxPage + 1 }, false},
		{"a page size outside the frozen list", func(q *Query) { q.PageSize = 7 }, false},
		{"a window with no width", func(q *Query) { q.Until = q.From }, false},
		{"an inverted window", func(q *Query) { q.Until = q.From.Add(-time.Hour) }, false},
		{"no window at all", func(q *Query) { q.From, q.Until = time.Time{}, time.Time{} }, false},
		// The warehouse is location 1 and owns no branch's history: naming it is a query this contract does
		// not write, and the store must refuse it even when a caller bypassed the handler's own bound.
		{"the warehouse named as a branch", func(q *Query) { q.Branch = branch(administratorLocationID) }, false},
		{"a branch below the warehouse", func(q *Query) { q.Branch = branch(0) }, false},
		{"a branch beyond the column", func(q *Query) { q.Branch = branch(32768) }, false},
		{"a kind outside the vocabulary", func(q *Query) { q.Kind = "nope" }, false},
	}
	for _, c := range cases {
		query := valid()
		c.mutate(&query)
		if got := validQuery(query); got != c.admit {
			t.Fatalf("%s: validQuery=%v, want %v", c.name, got, c.admit)
		}
	}
}

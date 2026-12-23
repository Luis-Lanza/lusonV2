package purchases_test

import (
	"errors"
	"strings"
	"testing"

	"luson/api/internal/auth"
	"luson/api/internal/purchases"
)

// TestStorePeriodsPageAuthorityAndValidation proves the store side of the branch's period list:
// the same branch-only authority as the metrics read (the warehouse and an account reading another
// branch are forbidden), a missing pool fails closed and every malformed page or search is an
// invalid request before any statement runs.
func TestStorePeriodsPageAuthorityAndValidation(t *testing.T) {
	f := newPurchaseFixture(t)
	valid := purchases.PeriodPageQuery{Page: 1}

	// The warehouse owns no branch period list.
	if _, err := f.store.PeriodsPage(f.ctx, f.warehouse, valid); !errors.Is(err, purchases.ErrForbidden) {
		t.Fatalf("the warehouse must be forbidden, got %v", err)
	}
	// An account that names another branch than its own is forbidden, exactly like metrics.
	foreign := auth.Identity{AccountID: 2, Location: auth.Location{ID: 3}}
	if _, err := f.store.PeriodsPage(f.ctx, foreign, valid); !errors.Is(err, purchases.ErrForbidden) {
		t.Fatalf("an account reading another branch must be forbidden, got %v", err)
	}

	for name, query := range map[string]purchases.PeriodPageQuery{
		"zero page":            {Page: 0},
		"page above the bound": {Page: purchases.MaxPage + 1},
		"negative page":        {Page: -1},
		"padded search":        {Page: 1, Search: " 104"},
		"nul search":           {Page: 1, Search: "10\x00"},
		"search above bound":   {Page: 1, Search: strings.Repeat("a", purchases.MaxPeriodSearch+1)},
	} {
		if _, err := f.store.PeriodsPage(f.ctx, f.branch, query); !errors.Is(err, purchases.ErrInvalid) {
			t.Fatalf("%s must be invalid, got %v", name, err)
		}
	}

	// A branch without settlements reads an empty page and the two always-present anchors.
	page, err := f.store.PeriodsPage(f.ctx, f.branch, valid)
	if err != nil || page.Total != 0 || len(page.Periods) != 0 || page.PageSize != purchases.PeriodPageSize ||
		len(page.Pinned) != 2 || page.Pinned[0].Kind != purchases.PeriodPending ||
		page.Pinned[1].Kind != purchases.PeriodAll {
		t.Fatalf("an empty branch period list must still publish its anchors: %+v %v", page, err)
	}

	var missing *purchases.Store
	if _, err := missing.PeriodsPage(f.ctx, f.branch, valid); !errors.Is(err, purchases.ErrUnavailable) {
		t.Fatalf("a nil store must fail closed, got %v", err)
	}
}

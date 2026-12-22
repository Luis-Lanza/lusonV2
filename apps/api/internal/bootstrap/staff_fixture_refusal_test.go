package bootstrap_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"luson/api/internal/bootstrap"
	"luson/api/internal/catalog"
	"luson/api/internal/db"
	"luson/api/internal/testpg"
)

func cloneStaff(staff catalog.Staff) catalog.Staff {
	staff.Operators = append([]catalog.StaffOperator(nil), staff.Operators...)
	staff.Commissions = append([]catalog.StaffCommission(nil), staff.Commissions...)
	return staff
}

func corruptedStaffCases() map[string]func(*catalog.Staff) {
	return map[string]func(*catalog.Staff){
		"missing operator": func(staff *catalog.Staff) { staff.Operators = staff.Operators[:5] },
		"operator location one": func(staff *catalog.Staff) {
			staff.Operators[0].LocationID = 1
		},
		"duplicate username": func(staff *catalog.Staff) {
			staff.Operators[1].Username = staff.Operators[0].Username
		},
		"invalid username": func(staff *catalog.Staff) { staff.Operators[0].Username = "ab" },
		"wrong display name": func(staff *catalog.Staff) {
			staff.Operators[0].DisplayName = "RODRIGO F."
		},
		"noncanonical rate": func(staff *catalog.Staff) {
			staff.Commissions[1].CommissionRatePercent = "4.5"
		},
		"out of range rate": func(staff *catalog.Staff) {
			staff.Commissions[1].CommissionRatePercent = "100.01"
		},
		"rate mismatch": func(staff *catalog.Staff) {
			staff.Commissions[1].CommissionRatePercent = "3.00"
		},
		"missing commission": func(staff *catalog.Staff) { staff.Commissions = staff.Commissions[:5] },
		"warehouse manager":  func(staff *catalog.Staff) { staff.WarehouseManager = "OTRO" },
		"source sha":         func(staff *catalog.Staff) { staff.SourceSHA = "0000" },
		"source sheet":       func(staff *catalog.Staff) { staff.Sheet = "PRECIOS" },
	}
}

func TestImportRefusesCorruptedStaffFixtureBeforeAnyWrite(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	source := theSource(t)
	p := testpg.Open(t)
	if err := db.Apply(ctx, p); err != nil {
		t.Fatal(err)
	}
	before := installationSnapshot(t, ctx, p)
	for name, mutate := range corruptedStaffCases() {
		t.Run(name, func(t *testing.T) {
			broken := source
			broken.Staff = cloneStaff(source.Staff)
			mutate(&broken.Staff)
			err := bootstrap.Import(ctx, p, broken, generatedAdmin(t))
			if err == nil {
				t.Fatalf("corrupted staff fixture accepted: %s", name)
			}
			if errors.Is(err, bootstrap.ErrAccountsExist) || errors.Is(err, bootstrap.ErrAdminCredentials) {
				t.Fatalf("corrupted staff fixture must be refused by the source loader first: %v", err)
			}
			if after := installationSnapshot(t, ctx, p); after != before {
				t.Fatalf("corrupted staff fixture wrote rows: %s -> %s", before, after)
			}
		})
	}
}

func TestResetRefusesCorruptedStaffFixtureBeforeAnyWrite(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	source := theSource(t)
	p := testpg.Open(t)
	seedLegacy(t, ctx, p)
	database := p.Config().ConnConfig.Database
	before := fullDatabaseSnapshot(t, ctx, p)
	for name, mutate := range corruptedStaffCases() {
		t.Run(name, func(t *testing.T) {
			broken := source
			broken.Staff = cloneStaff(source.Staff)
			mutate(&broken.Staff)
			err := bootstrap.ResetAndImport(ctx, p, broken, generatedAdmin(t), database, database)
			if err == nil {
				t.Fatalf("corrupted staff fixture accepted: %s", name)
			}
			if errors.Is(err, bootstrap.ErrResetConfirmation) {
				t.Fatalf("corrupted staff fixture must not be reported as a confirmation refusal: %v", err)
			}
			if after := fullDatabaseSnapshot(t, ctx, p); after != before {
				t.Fatal("corrupted staff fixture wrote to the database")
			}
		})
	}
}

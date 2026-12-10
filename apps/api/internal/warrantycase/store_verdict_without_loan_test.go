package warrantycase_test

import (
	"testing"

	"luson/api/internal/warrantycase"
)

// TestTheClaimResolutionStatesNoLoanDestination pins S3, S4, S5 and S9 on the store: a claim states
// the verdict, the destination of its reported battery and the motive, and nothing about the lent one
// -- the factory verdict describes the reported unit and never the loans -- so `not_covered` is
// admitted with no reference to the loan at all, and the retired column is written NULL on a new row.
// The column stays for the rows that already carry it, which the read keeps publishing as it was
// written.
func TestTheClaimResolutionStatesNoLoanDestination(t *testing.T) {
	f := newFixture(t)
	// The retired column is the one the resolution used to write, and the store must state the NULL the
	// database now holds for every new row (S5).
	column := func(t *testing.T, id int64) *string {
		t.Helper()
		var stored *string
		if err := f.pool.QueryRow(f.ctx,
			`SELECT loan_destination FROM warranty_cases WHERE id=$1`, id).Scan(&stored); err != nil {
			t.Fatalf("the loan destination of the case %d could not be read: %v", id, err)
		}
		return stored
	}

	// A factory verdict states the reported unit: the verdict, where that unit ends and why.
	repair := f.openClaim(t, "SIN-DESTINO/1")
	f.atFactory(t, repair)
	resolved, err := f.store.Resolve(f.ctx, f.actor(1), repair.ID, warrantycase.ResolutionInput{
		Verdict:             warrantycase.VerdictRepaired,
		ReportedDestination: warrantycase.DestinationCustomer,
		Note:                "Reparada por fábrica"})
	if err != nil {
		t.Fatalf("a claim resolved on the reported unit must be admitted: %v", err)
	}
	if resolved.Verdict == nil || *resolved.Verdict != warrantycase.VerdictRepaired ||
		resolved.ReportedDestination == nil ||
		*resolved.ReportedDestination != warrantycase.DestinationCustomer ||
		resolved.LoanDestination != nil || resolved.StockDestination != nil {
		t.Fatalf("the claim states the reported unit and nothing about the loan: %+v", resolved)
	}
	if stored := column(t, repair.ID); stored != nil {
		t.Fatalf("a new row writes no loan destination: %q", *stored)
	}

	// `not_covered` is registered with no reference to the loan: the rule that obliged it to leave the
	// lent battery with the client was expressed over the field the verdict no longer states (S4).
	refused := f.openClaim(t, "SIN-DESTINO/2")
	f.atFactory(t, refused)
	kept, err := f.store.Resolve(f.ctx, f.actor(1), refused.ID, warrantycase.ResolutionInput{
		Verdict:             warrantycase.VerdictNotCovered,
		ReportedDestination: warrantycase.DestinationStock,
		Note:                "Fábrica rechazó la garantía"})
	if err != nil {
		t.Fatalf("not_covered states the reported unit and no loan: %v", err)
	}
	if kept.Verdict == nil || *kept.Verdict != warrantycase.VerdictNotCovered ||
		kept.ReportedDestination == nil ||
		*kept.ReportedDestination != warrantycase.DestinationStock ||
		kept.LoanDestination != nil || kept.StockDestination != nil {
		t.Fatalf("not_covered keeps the damaged unit in the used pool: %+v", kept)
	}
	if stored := column(t, refused.ID); stored != nil {
		t.Fatalf("not_covered writes no loan destination either: %q", *stored)
	}

	// The column is kept for the rows that already carry it and no row is rewritten: a value written by
	// the field the verdict retired is still published as the history of the case (S5).
	if _, err := f.pool.Exec(f.ctx,
		`UPDATE warranty_cases SET loan_destination='customer' WHERE id=$1`, refused.ID); err != nil {
		t.Fatalf("the historic row of the fixture could not be stated: %v", err)
	}
	if historic := f.read(t, refused.ID); historic.LoanDestination == nil ||
		*historic.LoanDestination != warrantycase.DestinationCustomer {
		t.Fatalf("a historic row still publishes the loan destination it carries: %+v", historic)
	}
}

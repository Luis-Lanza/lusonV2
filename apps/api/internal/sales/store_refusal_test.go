package sales

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

// TestUnitRefusalNamesTheSerial pins D8 for the one producer of the already-sold refusal. The
// unit guard raises LV009 with the serial in its detail, so the published refusal names the
// battery the database refused instead of guessing.
//
// The second producer this test used to pin is gone. 080 retired the unique index on the stored
// serial, because a returned unit is sellable again and liveness is not a fact of `sale_units`;
// 081 made an AFTER STATEMENT trigger the authority that refuses a repeated live serial, and it
// answers LV009 like every other door of the domain. A 23505 is therefore never a serial, so the
// mapping that published one is retired too -- and the retired index's name must now fail closed
// like any constraint this domain does not know, which is what this test holds.
func TestUnitRefusalNamesTheSerial(t *testing.T) {
	serial := SerialNumber("ABC123")
	var already *SerialAlreadySold
	// The guard's own refusal names the battery the database refused, and it is published
	// unchanged: the mapping never overwrites a serial the database stated.
	guarded := mapUnitFailure(context.Background(), &pgconn.PgError{
		Code: "LV009", Detail: "FROM-DATABASE",
	}, serial)
	if !errors.As(guarded, &already) || !errors.Is(guarded, ErrSerialAlreadySold) {
		t.Fatalf("a refused serial must be the already-sold refusal: %v", guarded)
	}
	if already.Serial != "FROM-DATABASE" {
		t.Fatalf("the guard's own serial must survive the mapping: %v", guarded)
	}
	// The retired index is gone and nothing else can raise a 23505 on it. Its name is not
	// special any more: it fails closed with every other unmapped unique violation, and the
	// serial the caller was writing is never invented into a refusal the database did not make.
	for name, failure := range map[string]error{
		"retired_serial_index": mapUnitFailure(context.Background(), &pgconn.PgError{
			Code: "23505", ConstraintName: "sale_units_serial_number",
		}, serial),
		"other_unique": mapUnitFailure(context.Background(), &pgconn.PgError{
			Code: "23505", ConstraintName: "sales_branch_location_id_warranty_number_key",
		}, serial),
		"nil": mapUnitFailure(context.Background(), nil, serial),
	} {
		if failure != nil && errors.Is(failure, ErrSerialAlreadySold) {
			t.Fatalf("%s must not be published as an already-sold serial: %v", name, failure)
		}
	}
	if mapped := mapUnitFailure(context.Background(), &pgconn.PgError{
		Code: "23505", ConstraintName: "sale_units_serial_number",
	}, serial); !errors.Is(mapped, ErrUnavailable) {
		t.Fatalf("the retired serial index must fail closed, not publish a serial: %v", mapped)
	}
}

// TestFrozenBranchIsARefusalNotAnOutage pins the freeze of 035 at the counter: LC001 is
// raised by admit_frozen_branch_sale before a single row of the document is written, and
// it names no variant and no amount. Published as an unmapped failure it reaches the
// counter as 503 service_unavailable, which reads as "the system is down" while the real
// answer is "the branch has an open settlement". It is the same refusal the purchase,
// transfer and adjustment stores already publish, so it keeps that class here.
func TestFrozenBranchIsARefusalNotAnOutage(t *testing.T) {
	frozen := &pgconn.PgError{Code: "LC001",
		Message: "The branch has an open account settlement and cannot operate"}
	for name, mapped := range map[string]error{
		"document": mapFailure(context.Background(), frozen),
		"unit":     mapUnitFailure(context.Background(), frozen, SerialNumber("ABC123")),
	} {
		if !errors.Is(mapped, ErrBranchFrozen) {
			t.Fatalf("%s: LC001 must be the frozen-branch refusal, got %v", name, mapped)
		}
		if errors.Is(mapped, ErrUnavailable) {
			t.Fatalf("%s: the freeze is a refusal the branch acts on, never an outage: %v", name, mapped)
		}
	}
	// A cancellation keeps its own semantics: the freeze is read only from the database's
	// own SQLSTATE, never from the driver's mood.
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	if mapped := mapFailure(ctx, frozen); !errors.Is(mapped, context.Canceled) {
		t.Fatalf("a cancelled context must stay a cancellation: %v", mapped)
	}
}

// TestWarrantyCustomerRefusalComesFromTheDatabase pins S9's last clause: the deferred trigger
// LV015 and the rule this domain derives before writing are one refusal, never a service
// failure. The database names the missing fields in its detail, in its own column names, so
// the refusal is published with exactly the fields the paper needs and in the paper's order.
func TestWarrantyCustomerRefusalComesFromTheDatabase(t *testing.T) {
	for name, tc := range map[string]struct {
		detail  string
		missing []string
	}{
		"one": {detail: CustomerPhoneField, missing: []string{CustomerPhoneField}},
		"all": {detail: "customer_document,customer_name,customer_phone",
			missing: []string{CustomerNameField, CustomerPhoneField, CustomerDocumentField}},
		"no_read": {detail: "", missing: nil},
		"garbage": {detail: "credit_limit", missing: nil},
	} {
		mapped := mapFailure(context.Background(), &pgconn.PgError{Code: "LV015", Detail: tc.detail})
		var refused *WarrantyCustomerIncomplete
		if !errors.As(mapped, &refused) {
			t.Fatalf("%s: LV015 must be the incomplete-customer refusal, got %v", name, mapped)
		}
		if !errors.Is(mapped, ErrInvalid) {
			t.Fatalf("%s: the refusal must stay the invalid-document class: %v", name, mapped)
		}
		if len(refused.Missing) != len(tc.missing) {
			t.Fatalf("%s: the refusal must name %v, got %v", name, tc.missing, refused.Missing)
		}
		for i := range tc.missing {
			if refused.Missing[i] != tc.missing[i] {
				t.Fatalf("%s: the refusal must name %v, got %v", name, tc.missing, refused.Missing)
			}
		}
	}
}

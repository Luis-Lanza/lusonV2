package sales

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

// TestUnitRefusalNamesTheSerial pins D8 for the second producer of the already-sold refusal.
// The unit guard raises LV009 with the serial in its detail, but a concurrent writer is
// refused by the unique index instead, and that error carries no key at all: the mapping
// alone cannot name the battery. The insertion knows the serial it was writing, so the
// published refusal carries it and the counter never receives a refusal it cannot act on.
func TestUnitRefusalNamesTheSerial(t *testing.T) {
	serial := SerialNumber("ABC123")
	refused := mapUnitFailure(context.Background(), &pgconn.PgError{
		Code:           "23505",
		ConstraintName: "sale_units_serial_number",
		Detail:         "Key (upper(btrim(serial_number)))=(ABC123) already exists.",
	}, serial)
	var already *SerialAlreadySold
	if !errors.As(refused, &already) || !errors.Is(refused, ErrSerialAlreadySold) {
		t.Fatalf("a concurrent serial must be the already-sold refusal: %v", refused)
	}
	if already.Serial != serial {
		t.Fatalf("the index refusal must name the serial it was inserting, got %q", already.Serial)
	}
	// The guard's own refusal already names the battery the database refused, so it is
	// published unchanged instead of being overwritten by the caller's serial.
	guarded := mapUnitFailure(context.Background(), &pgconn.PgError{
		Code: "LV009", Detail: "FROM-DATABASE",
	}, serial)
	if !errors.As(guarded, &already) || already.Serial != "FROM-DATABASE" {
		t.Fatalf("the guard's own serial must survive the mapping: %v", guarded)
	}
	// A unique violation that is not the serial index is not a serial refusal, and a nil
	// failure stays nil: the mapping publishes the database's decision and nothing else.
	for name, failure := range map[string]error{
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
		Code: "23505", ConstraintName: "sales_branch_location_id_warranty_number_key",
	}, serial); !errors.Is(mapped, ErrUnavailable) {
		t.Fatalf("an unmapped unique violation must fail closed: %v", mapped)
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

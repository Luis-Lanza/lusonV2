package wholesale_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/catalog"
	"luson/api/internal/closings"
	"luson/api/internal/ledger"
	"luson/api/internal/sales"
	"luson/api/internal/wholesale"
)

// wholesalePrice writes the warehouse's amount for one battery, so a line of that battery
// is a line the schema admits (S3, S4).
func wholesalePrice(t *testing.T, ctx context.Context, p *pgxpool.Pool, entry int32, price string) {
	t.Helper()
	if _, err := p.Exec(ctx, `INSERT INTO wholesale_prices(catalog_entry_id,price,updated_by_account_id)
 VALUES($1,$2::numeric,1)`, entry, price); err != nil {
		t.Fatalf("wholesale price fixture failed: %v", err)
	}
}

// warehouseStock reads one cell of the warehouse's shelf, the only stock a wholesale sale
// decrements (S8).
func warehouseStock(t *testing.T, ctx context.Context, p *pgxpool.Pool, variant int32) (int64, int64) {
	t.Helper()
	var existing, reserved int64
	if err := p.QueryRow(ctx, `SELECT existing,reserved FROM inventory_balances
 WHERE location_id=1 AND variant_id=$1`, variant).Scan(&existing, &reserved); err != nil {
		t.Fatalf("warehouse stock read failed: %v", err)
	}
	return existing, reserved
}

// warehouseReserve writes the reservation a sale must never touch, so the tests can prove
// `reserved` is not written instead of assuming it is zero (S8).
func warehouseReserve(t *testing.T, ctx context.Context, p *pgxpool.Pool, variant, reserved int32) {
	t.Helper()
	if _, err := p.Exec(ctx, `UPDATE inventory_balances SET reserved=$2
 WHERE location_id=1 AND variant_id=$1`, variant, reserved); err != nil {
		t.Fatalf("warehouse reservation fixture failed: %v", err)
	}
}

// secondBattery is a battery of the catalogue that is not the fixture's first entry, so a
// test can give it its own wholesale amount and its own line: the amount is per battery, so
// the two polarities of one battery share it.
func secondBattery(t *testing.T, ctx context.Context, p *pgxpool.Pool, minimum int64) (int32, int32) {
	t.Helper()
	var variant, entry int32
	if err := p.QueryRow(ctx, `SELECT variant.id,variant.catalog_entry_id FROM catalog_variants variant
 JOIN inventory_balances balance ON balance.variant_id=variant.id AND balance.location_id=1
 WHERE variant.catalog_entry_id<>1 AND balance.existing>=$1 ORDER BY variant.id LIMIT 1`,
		minimum).Scan(&variant, &entry); err != nil {
		t.Fatalf("the second battery fixture failed: %v", err)
	}
	return variant, entry
}

// saleBusiness creates one record of the registry through the book's own contract, so the
// sale is exercised against the document it names instead of a second copy of it.
func saleBusiness(t *testing.T, ctx context.Context, s *wholesale.Store, name string) int64 {
	t.Helper()
	business, err := s.Create(ctx, warehouseIdentity(), wholesale.CreateInput{Name: name,
		Phone: "700-12345", Document: "CI-654321", Address: "Av. América 123"})
	if err != nil {
		t.Fatalf("the business %q could not be created: %v", name, err)
	}
	return business.ID
}

// documentedTables is what a wholesale sale writes by design: the document, its lines, its
// collections and the warehouse's shelf. Every other table of the installation must stay
// identical (S12).
func documentedTables() map[string]bool {
	return map[string]bool{
		"businesses":              true,
		"wholesale_sales":         true,
		"wholesale_sale_lines":    true,
		"wholesale_collections":   true,
		"wholesale_prices":        true,
		"inventory_balances":      true,
		"realtime_revisions":      true,
		"initialization_metadata": true,
		"schema_migrations":       true,
		"auth_sessions":           true,
	}
}

// untouchedTables snapshots every table of the installation the document does not write,
// so a sale or a collection that reached a branch's cash, a branch's closing, the ledger or
// the point of sale fails this test by name instead of by inspection (S12).
func untouchedTables(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	rows, err := p.Query(ctx, `SELECT table_name FROM information_schema.tables
 WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name`)
	if err != nil {
		t.Fatalf("table directory read failed: %v", err)
	}
	names := make([]string, 0, 64)
	for rows.Next() {
		var name string
		if rows.Scan(&name) != nil {
			rows.Close()
			t.Fatal("table directory is not decodable")
		}
		if documentedTables()[name] {
			continue
		}
		names = append(names, name)
	}
	rows.Close()
	parts := make([]string, 0, len(names))
	for _, name := range names {
		var data string
		if err := p.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)),'[]'::jsonb)::text
 FROM "`+name+`" t`).Scan(&data); err != nil {
			t.Fatalf("the table %s could not be read: %v", name, err)
		}
		parts = append(parts, name+"="+data)
	}
	return strings.Join(parts, "\n")
}

// branchReads is the branch facing money of the installation, read through the very stores
// that publish it: every branch's metrics, the consolidated metric, every branch's cash
// ledger and the warehouse's ledger. A wholesale sale that reached any of them changes this
// answer (S12).
func branchReads(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	parts := make([]string, 0, 8)
	add := func(name string, value any, err error) {
		if err != nil {
			t.Fatalf("%s could not be read: %v", name, err)
		}
		data, err := json.Marshal(value)
		if err != nil {
			t.Fatalf("%s is not readable as a payload: %v", name, err)
		}
		parts = append(parts, name+"="+string(data))
	}
	closingsStore := closings.New(p)
	consolidated, err := closingsStore.BranchMetrics(ctx, warehouseIdentity(), closings.MetricsModeLastClosing)
	add("consolidated", consolidated, err)
	for _, branch := range []int{2, 3} {
		actor := auth.Identity{AccountID: branch, Location: auth.Location{ID: branch}}
		metrics, err := closingsStore.Metrics(ctx, actor, closings.MetricsPeriod{History: true})
		add(fmt.Sprintf("metrics_%d", branch), metrics, err)
		ledgerRead, err := closingsStore.CashLedger(ctx, actor, nil, nil)
		add(fmt.Sprintf("cash_ledger_%d", branch), ledgerRead, err)
		catalogue, err := sales.New(p).Sellable(ctx, actor,
			sales.SellableQuery{Kind: catalog.AllKinds, Page: 1, PageSize: 50})
		add(fmt.Sprintf("sellable_%d", branch), catalogue, err)
	}
	from := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	until := from.Add(20 * 365 * 24 * time.Hour)
	page, err := ledger.New(p).Read(ctx, warehouseIdentity(),
		ledger.Query{From: from, Until: until, Page: 1, PageSize: 50})
	add("ledger", page, err)
	return strings.Join(parts, "\n")
}

// saleCount reads one count of the document's own tables, so a refusal is proven to have
// written nothing at all.
func saleCount(t *testing.T, ctx context.Context, p *pgxpool.Pool, query string) int64 {
	t.Helper()
	var count int64
	if err := p.QueryRow(ctx, query).Scan(&count); err != nil {
		t.Fatalf("the count could not be read: %v", err)
	}
	return count
}

// TestSaleStoreIssue is S1, S3, S8, S9, S10 and S13: a sale is issued to a registered
// business with lines of a battery by the piece, the price is copied from the warehouse's
// catalogue and frozen, the number is the warehouse's own and sequential, the warehouse's
// stock falls in the same transaction and the sale states what it collected on the spot.
func TestSaleStoreIssue(t *testing.T) {
	ctx, p, s := wholesaleFixture(t)
	wholesalePrice(t, ctx, p, 1, "5000.00")
	variant, entry := secondBattery(t, ctx, p, 5)
	wholesalePrice(t, ctx, p, entry, "1234.55")
	warehouseReserve(t, ctx, p, 1, 2)
	business := saleBusiness(t, ctx, s, "Distribuidora Andina")

	before, reserved := warehouseStock(t, ctx, p, 1)
	beforeOther, otherReserved := warehouseStock(t, ctx, p, variant)
	issued, err := s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{
		BusinessID:       business,
		CollectedAtIssue: "0.01",
		Lines:            []wholesale.SaleLineInput{{VariantID: int64(variant), Quantity: 3}, {VariantID: 1, Quantity: 2}},
	})
	if err != nil {
		t.Fatalf("a complete sale was not issued: %v", err)
	}
	// The number is the warehouse's first document and never the client's (S9).
	if issued.Number != "VM-1-000001" || issued.ID < 1 {
		t.Fatalf("the first document of the warehouse is VM-1-000001, got %q", issued.Number)
	}
	// S3: the line copies the stored amount and derives its own subtotal, exact to the cent.
	if issued.Total != "13703.65" || issued.CollectedAtIssue != "0.01" ||
		issued.Collected != "0.01" || issued.Balance != "13703.64" || issued.Status != wholesale.SaleIssued {
		t.Fatalf("the money of the document does not match the contract: %+v", issued)
	}
	if len(issued.Lines) != 2 {
		t.Fatalf("the document carries its lines: %+v", issued.Lines)
	}
	line := issued.Lines[0]
	if line.VariantID != 1 || line.Quantity != 2 || line.UnitPrice != "5000.00" ||
		line.Subtotal != "10000.00" || line.CatalogEntryID != 1 || line.Brand == "" ||
		line.Model == "" || line.Capacity == "" || line.Polarity == "" {
		t.Fatalf("the first line does not publish its battery and its frozen price: %+v", line)
	}
	if other := issued.Lines[1]; other.VariantID != int64(variant) || other.Quantity != 3 ||
		other.UnitPrice != "1234.55" || other.Subtotal != "3703.65" ||
		other.CatalogEntryID != int64(entry) {
		t.Fatalf("the second line does not match the catalogue: %+v", other)
	}
	// The document names the business of the registry, with its record and its own balance.
	if issued.Business.ID != business || issued.Business.Name != "Distribuidora Andina" ||
		issued.Business.Balance != "13703.64" {
		t.Fatalf("the document must carry the business of the registry: %+v", issued.Business)
	}
	if issued.IssuedAt.IsZero() || issued.IssuedByAccountID != 1 ||
		issued.IssuedByDisplayName != "" {
		t.Fatalf("the document states who issued it and when: %+v", issued)
	}
	if issued.CancelledAt != nil || issued.CancellationMotive != "" ||
		len(issued.Collections) != 0 {
		t.Fatalf("a new document is issued and uncollected: %+v", issued)
	}
	// S8: what fell is the warehouse's stock, by exactly what was sold, and the reservation
	// it did not touch is still there.
	if existing, kept := warehouseStock(t, ctx, p, 1); existing != before-2 || kept != reserved {
		t.Fatalf("variant 1 must fall by two and keep its reservation, got %d/%d", existing, reserved)
	}
	if existing, kept := warehouseStock(t, ctx, p, variant); existing != beforeOther-3 || kept != otherReserved {
		t.Fatalf("the second battery must fall by three, got %d/%d", existing, kept)
	}
	// S13: a line is a quantity, never one record per piece: a document of two lines is two
	// rows and no unit table is written at all.
	if got := saleCount(t, ctx, p, `SELECT count(*) FROM wholesale_sale_lines WHERE sale_id=`+
		strconv.FormatInt(issued.ID, 10)); got != 2 {
		t.Fatalf("the document carries one row per line, got %d", got)
	}
	for _, table := range []string{"sale_units", "sale_lines", "sales"} {
		if got := saleCount(t, ctx, p, `SELECT count(*) FROM `+table); got != 0 {
			t.Fatalf("a wholesale sale writes no %s, got %d rows", table, got)
		}
	}
	// S9: the second document takes the next number of the same series, chosen by the
	// database, and never the first one again.
	second, err := s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: business,
		CollectedAtIssue: "0.00", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}})
	if err != nil || second.Number != "VM-1-000002" {
		t.Fatalf("the series of the warehouse continues, got %q (%v)", second.Number, err)
	}
	// S3: a later catalogue change never rewrites an issued sale. The price it was issued
	// with is frozen in its line and the document keeps its money.
	if _, err := p.Exec(ctx, `UPDATE wholesale_prices SET price=9999.00 WHERE catalog_entry_id=1`); err != nil {
		t.Fatalf("the catalogue change failed: %v", err)
	}
	read, err := s.ReadSale(ctx, warehouseIdentity(), issued.ID)
	if err != nil {
		t.Fatalf("the issued sale could not be read: %v", err)
	}
	if read.Total != "13703.65" || read.Lines[0].UnitPrice != "5000.00" ||
		read.Lines[0].Subtotal != "10000.00" || read.Lines[1].UnitPrice != "1234.55" {
		t.Fatalf("an issued sale is frozen at its own price: %+v", read)
	}
}

// TestSaleStoreRefusals is S4, S6 and S8's other half: a battery without a wholesale price,
// a business that is not a live record, a line that is not a battery, a warehouse that
// cannot cover the sale and a document outside the contract are all refused, and a refused
// sale writes nothing at all: no header, no line, no stock movement.
func TestSaleStoreRefusals(t *testing.T) {
	ctx, p, s := wholesaleFixture(t)
	wholesalePrice(t, ctx, p, 1, "5000.00")
	business := saleBusiness(t, ctx, s, "Distribuidora Andina")
	retired := saleBusiness(t, ctx, s, "Distribuidora Retirada")
	if _, err := s.Retire(ctx, warehouseIdentity(), retired); err != nil {
		t.Fatalf("the retirement fixture failed: %v", err)
	}
	// A product of the other kind is never sold wholesale (S5), and it is not a battery even
	// with a wholesale amount behind it.
	var product int32
	if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other','Agua acidulada')
 RETURNING id`).Scan(&product); err != nil {
		t.Fatalf("the product fixture failed: %v", err)
	}
	var productVariant int32
	if err := p.QueryRow(ctx, `INSERT INTO catalog_variants(catalog_entry_id) VALUES($1)
 RETURNING id`, product).Scan(&productVariant); err != nil {
		t.Fatalf("the product variant fixture failed: %v", err)
	}
	document := func() string {
		var data string
		if err := p.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)),'[]'::jsonb)::text
 FROM wholesale_sales t`).Scan(&data); err != nil {
			t.Fatal("the document snapshot failed")
		}
		var lines string
		if err := p.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)),'[]'::jsonb)::text
 FROM wholesale_sale_lines t`).Scan(&lines); err != nil {
			t.Fatal("the line snapshot failed")
		}
		var stock string
		if err := p.QueryRow(ctx, `SELECT coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)),'[]'::jsonb)::text
 FROM inventory_balances t`).Scan(&stock); err != nil {
			t.Fatal("the stock snapshot failed")
		}
		return data + lines + stock
	}
	// The wholesale price of the first battery is the only one: a battery of another entry has
	// none, so it is not sellable wholesale (S4).
	unpriced, _ := secondBattery(t, ctx, p, 0)
	_, err := s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: business,
		CollectedAtIssue: "0.00", Lines: []wholesale.SaleLineInput{{VariantID: int64(unpriced), Quantity: 1}}})
	var notPriced *wholesale.NotPriced
	if !errors.As(err, &notPriced) || notPriced.VariantID != int64(unpriced) ||
		!errors.Is(err, wholesale.ErrNotPriced) {
		t.Fatalf("a battery without a wholesale price must be refused as not priced: %v", err)
	}
	// Selling more than the warehouse holds is the cause the product already publishes as
	// insufficient_stock (S8): variant 1 holds 18.
	before := document()
	_, err = s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: business,
		CollectedAtIssue: "0.00", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 19}}})
	var uncovered *wholesale.InsufficientStock
	if !errors.As(err, &uncovered) || uncovered.VariantID != 1 ||
		!errors.Is(err, wholesale.ErrInsufficientStock) {
		t.Fatalf("selling more than the warehouse holds must be insufficient stock: %v", err)
	}
	if document() != before {
		t.Fatal("a refused sale writes no header, no line and no stock movement")
	}
	// The reservation of the shelf is covered too: 17 of 18 leaves 1, under the 2 reserved.
	warehouseReserve(t, ctx, p, 1, 2)
	before = document()
	_, err = s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: business,
		CollectedAtIssue: "0.00", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 17}}})
	if !errors.As(err, &uncovered) || uncovered.VariantID != 1 {
		t.Fatalf("a sale under the reservation must be insufficient stock: %v", err)
	}
	if document() != before {
		t.Fatal("a refused sale must leave the reservation exactly as it was")
	}
	warehouseReserve(t, ctx, p, 1, 0)
	// A business that left the registry is refused by name (S6), an unknown one is not a
	// document at all, and a line that is not a battery is refused (S5).
	var retiredBusiness *wholesale.RetiredBusiness
	_, err = s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: retired,
		CollectedAtIssue: "0.00", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}})
	if !errors.As(err, &retiredBusiness) || retiredBusiness.BusinessID != retired {
		t.Fatalf("a retired business must be refused by name: %v", err)
	}
	for name, in := range map[string]wholesale.IssueInput{
		"unknown_business": {BusinessID: business + 1000, CollectedAtIssue: "0.00",
			Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}},
		"zero_business": {CollectedAtIssue: "0.00",
			Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}},
		"unknown_variant": {BusinessID: business, CollectedAtIssue: "0.00",
			Lines: []wholesale.SaleLineInput{{VariantID: 999999, Quantity: 1}}},
		"product_line": {BusinessID: business, CollectedAtIssue: "0.00",
			Lines: []wholesale.SaleLineInput{{VariantID: int64(productVariant), Quantity: 1}}},
		"no_lines": {BusinessID: business, CollectedAtIssue: "0.00"},
		"collected_above_total": {BusinessID: business, CollectedAtIssue: "5000.01",
			Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}},
	} {
		before = document()
		if _, err := s.Issue(ctx, warehouseIdentity(), in); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("%s must be an invalid document: %v", name, err)
		}
		if document() != before {
			t.Fatalf("%s must write nothing at all", name)
		}
	}
	// A refusal of the sale is the sale's: no collection was written either.
	if got := saleCount(t, ctx, p, `SELECT count(*) FROM wholesale_collections`); got != 0 {
		t.Fatalf("a refused sale collects nothing: %d rows", got)
	}
}

// TestSaleStoreCollections is S10 and S11: a payment names its sale and lowers its balance
// to the cent, the balance is total minus collected, nothing above the outstanding balance
// is admitted, a cancelled sale takes no payment, and owing never blocks a sale.
func TestSaleStoreCollections(t *testing.T) {
	ctx, p, s := wholesaleFixture(t)
	wholesalePrice(t, ctx, p, 1, "1234.55")
	business := saleBusiness(t, ctx, s, "Distribuidora Andina")
	issued, err := s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: business,
		CollectedAtIssue: "0.01", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 3}}})
	if err != nil {
		t.Fatalf("the fixture sale was not issued: %v", err)
	}
	if issued.Total != "3703.65" || issued.Collected != "0.01" || issued.Balance != "3703.64" {
		t.Fatalf("the issued document does not state its money: %+v", issued)
	}
	// A payment names its sale, states one method and its moment is the database's clock.
	before := time.Now().Add(-time.Second)
	payment, err := s.Collect(ctx, warehouseIdentity(), issued.ID,
		wholesale.CollectInput{Amount: "703.64", Method: "cash"})
	if err != nil {
		t.Fatalf("a payment inside the balance was not registered: %v", err)
	}
	if payment.ID < 1 || payment.SaleID != issued.ID || payment.Amount != "703.64" ||
		payment.Method != "cash" || payment.RegisteredByAccountID != 1 ||
		payment.CollectedAt.Before(before) {
		t.Fatalf("the registered payment does not match the contract: %+v", payment)
	}
	read, err := s.ReadSale(ctx, warehouseIdentity(), issued.ID)
	if err != nil {
		t.Fatalf("the sale could not be read: %v", err)
	}
	if read.Collected != "703.65" || read.Balance != "3000.00" {
		t.Fatalf("a payment lowers the balance of its sale to the cent: %+v", read)
	}
	if len(read.Collections) != 1 || read.Collections[0].ID != payment.ID {
		t.Fatalf("the detail carries the payments of the sale: %+v", read.Collections)
	}
	// A payment above the outstanding balance is refused, names the balance and writes
	// nothing at all.
	counted := saleCount(t, ctx, p, `SELECT count(*) FROM wholesale_collections`)
	_, err = s.Collect(ctx, warehouseIdentity(), issued.ID,
		wholesale.CollectInput{Amount: "3000.01", Method: "transfer"})
	var overpaid *wholesale.Overpayment
	if !errors.As(err, &overpaid) || overpaid.SaleID != issued.ID ||
		overpaid.Balance != "3000.00" || !errors.Is(err, wholesale.ErrInvalid) {
		t.Fatalf("a payment above the balance must be refused with the balance: %v", err)
	}
	if got := saleCount(t, ctx, p, `SELECT count(*) FROM wholesale_collections`); got != counted {
		t.Fatalf("a refused payment writes no row: %d became %d", counted, got)
	}
	// Collecting exactly the balance leaves zero and never a negative: the account of the
	// business is settled with it.
	if _, err := s.Collect(ctx, warehouseIdentity(), issued.ID,
		wholesale.CollectInput{Amount: "3000.00", Method: "transfer"}); err != nil {
		t.Fatalf("the exact balance must be collectable: %v", err)
	}
	settled, err := s.ReadSale(ctx, warehouseIdentity(), issued.ID)
	if err != nil || settled.Balance != "0.00" || settled.Collected != settled.Total {
		t.Fatalf("collecting the balance settles the document: %+v (%v)", settled, err)
	}
	if settled.Business.Balance != "0.00" {
		t.Fatalf("a settled business owes nothing: %+v", settled.Business)
	}
	// A payment against the settled document is refused: the outstanding balance is zero.
	if _, err := s.Collect(ctx, warehouseIdentity(), issued.ID,
		wholesale.CollectInput{Amount: "0.01", Method: "cash"}); !errors.As(err, &overpaid) {
		t.Fatalf("a settled document takes no payment: %v", err)
	}
	// S11: owing never blocks a sale and debt never falls due. The business owes nothing
	// here, so the second document is issued with a full debt and no date of any kind.
	owing, err := s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: business,
		CollectedAtIssue: "0.00", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}})
	if err != nil {
		t.Fatalf("a business that owes money must still be sold to: %v", err)
	}
	if owing.Balance != "1234.55" || len(owing.Collections) != 0 {
		t.Fatalf("a sale may leave the whole document owing: %+v", owing)
	}
	// The vocabulary of a collection is the product's own and never `mixed`.
	for name, in := range map[string]wholesale.CollectInput{
		"mixed":     {Amount: "1.00", Method: "mixed"},
		"zero":      {Amount: "0.00", Method: "cash"},
		"negative":  {Amount: "-1.00", Method: "cash"},
		"not_money": {Amount: "1,5", Method: "cash"},
		"unknown":   {Amount: "1.00", Method: "voucher"},
	} {
		if _, err := s.Collect(ctx, warehouseIdentity(), owing.ID, in); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("%s must be an invalid collection: %v", name, err)
		}
	}
	// A collection names a persisted sale: an unknown one is not found.
	if _, err := s.Collect(ctx, warehouseIdentity(), owing.ID+1000,
		wholesale.CollectInput{Amount: "1.00", Method: "cash"}); !errors.Is(err, wholesale.ErrNotFound) {
		t.Fatalf("a collection requires a persisted sale: %v", err)
	}
}

// TestSaleStoreCancellation is S14 with the v1 limit of L7: the cancellation states its
// motive, returns the quantity to the warehouse, zeroes the business's debt, is taken once,
// keeps the document readable with its motive, and is refused once the sale has a
// collection, because this vertical models no refund.
func TestSaleStoreCancellation(t *testing.T) {
	ctx, p, s := wholesaleFixture(t)
	wholesalePrice(t, ctx, p, 1, "5000.00")
	warehouseReserve(t, ctx, p, 1, 2)
	business := saleBusiness(t, ctx, s, "Distribuidora Andina")
	issued, err := s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: business,
		CollectedAtIssue: "0.00", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 4}}})
	if err != nil {
		t.Fatalf("the fixture sale was not issued: %v", err)
	}
	live, err := s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: business,
		CollectedAtIssue: "0.00", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}})
	if err != nil {
		t.Fatalf("the second fixture sale was not issued: %v", err)
	}
	// The motive is mandatory and inside the bound a quote is voided with.
	for name, motive := range map[string]string{"empty": "", "blank": "   ",
		"too_long": strings.Repeat("a", wholesale.MaxMotive+1)} {
		if _, err := s.Cancel(ctx, warehouseIdentity(), issued.ID, motive); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("%s must not be a motive: %v", name, err)
		}
	}
	if existing, reserved := warehouseStock(t, ctx, p, 1); existing != 13 || reserved != 2 {
		t.Fatalf("the fixture must have decremented the warehouse: %d/%d", existing, reserved)
	}
	cancelled, err := s.Cancel(ctx, warehouseIdentity(), issued.ID, "  error de carga  ")
	if err != nil {
		t.Fatalf("a sale with a motive was not cancelled: %v", err)
	}
	if cancelled.Status != wholesale.SaleCancelled || cancelled.Number != issued.Number ||
		cancelled.CancellationMotive != "error de carga" || cancelled.CancelledAt == nil ||
		cancelled.CancelledAt.IsZero() {
		t.Fatalf("the cancelled document does not match the contract: %+v", cancelled)
	}
	if cancelled.Total != issued.Total || cancelled.CollectedAtIssue != issued.CollectedAtIssue {
		t.Fatalf("a cancelled document keeps the money it was issued with: %+v", cancelled)
	}
	// S14: the quantity comes back to the warehouse and the reservation is untouched.
	if existing, reserved := warehouseStock(t, ctx, p, 1); existing != 17 || reserved != 2 {
		t.Fatalf("cancelling returns the stock without touching reserved: %d/%d", existing, reserved)
	}
	// The debt of the business is zero once its only live document is the one that was not
	// cancelled: a cancelled sale is no longer debt.
	if cancelled.Business.Balance != live.Balance {
		t.Fatalf("a cancelled sale leaves its business with the debt of its live sales: %+v want %s",
			cancelled.Business.Balance, live.Balance)
	}
	// It is cancelled once.
	if _, err := s.Cancel(ctx, warehouseIdentity(), issued.ID, "otra vez"); !errors.Is(err, wholesale.ErrConflict) {
		t.Fatalf("a wholesale sale is cancelled once: %v", err)
	}
	// A cancelled sale does not disappear: it stays readable with its motive and its number.
	read, err := s.ReadSale(ctx, warehouseIdentity(), issued.ID)
	if err != nil || read.Status != wholesale.SaleCancelled || read.CancellationMotive != "error de carga" ||
		read.Number != "VM-1-000001" || len(read.Lines) != 1 {
		t.Fatalf("a cancelled sale stays readable: %+v (%v)", read, err)
	}
	// The history lists it with its motive, newest first.
	page, err := s.ListSales(ctx, warehouseIdentity(), wholesale.SaleQuery{Page: 1, PageSize: 10})
	if err != nil || page.Total != 2 || len(page.Sales) != 2 {
		t.Fatalf("the history lists both documents: %+v (%v)", page, err)
	}
	if page.Sales[0].ID != live.ID || page.Sales[1].ID != issued.ID ||
		page.Sales[1].Status != wholesale.SaleCancelled ||
		page.Sales[1].CancellationMotive != "error de carga" ||
		page.Sales[1].BusinessName != "Distribuidora Andina" {
		t.Fatalf("the history is newest first and keeps the cancellation: %+v", page.Sales)
	}
	// A cancelled sale takes no payment: its debt is cancelled, not collectable.
	if _, err := s.Collect(ctx, warehouseIdentity(), issued.ID,
		wholesale.CollectInput{Amount: "1.00", Method: "cash"}); !errors.Is(err, wholesale.ErrSaleCancelled) {
		t.Fatalf("a cancelled sale takes no collection: %v", err)
	}
	// S14 and L7: a sale with a collection cannot be cancelled, because giving the money back
	// would need a till this vertical does not have. The refusal names the sale.
	if _, err := s.Collect(ctx, warehouseIdentity(), live.ID,
		wholesale.CollectInput{Amount: "1000.00", Method: "cash"}); err != nil {
		t.Fatalf("the collection fixture failed: %v", err)
	}
	before, _ := warehouseStock(t, ctx, p, 1)
	_, err = s.Cancel(ctx, warehouseIdentity(), live.ID, "devolucion")
	var collected *wholesale.SaleHasCollections
	if !errors.As(err, &collected) || collected.SaleID != live.ID ||
		!errors.Is(err, wholesale.ErrSaleHasCollections) {
		t.Fatalf("a sale with collections must not be cancelled: %v", err)
	}
	if existing, _ := warehouseStock(t, ctx, p, 1); existing != before {
		t.Fatal("a refused cancellation moves no stock")
	}
	if read, err := s.ReadSale(ctx, warehouseIdentity(), live.ID); err != nil ||
		read.Status != wholesale.SaleIssued {
		t.Fatalf("a refused cancellation leaves the document issued: %+v (%v)", read, err)
	}
}

// TestSaleStoreIsolation is S12: the wholesale money is apart. Issuing a sale, collecting a
// payment against it and cancelling another one changes no branch's cash, no branch's
// closing, no branch's fund, no branch's metrics, no branch's ledger, no branch's till
// expectation, no branch's counter catalogue, and writes no branch sale, no return and no
// warranty. Every table of the installation the document does not own stays identical, and
// so does every branch facing read.
func TestSaleStoreIsolation(t *testing.T) {
	ctx, p, s := wholesaleFixture(t)
	wholesalePrice(t, ctx, p, 1, "5000.00")
	business := saleBusiness(t, ctx, s, "Distribuidora Andina")
	tables := untouchedTables(t, ctx, p)
	reads := branchReads(t, ctx, p)
	sale, err := s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: business,
		CollectedAtIssue: "1000.00", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 2}}})
	if err != nil {
		t.Fatalf("the fixture sale was not issued: %v", err)
	}
	if _, err := s.Collect(ctx, warehouseIdentity(), sale.ID,
		wholesale.CollectInput{Amount: "500.00", Method: "transfer"}); err != nil {
		t.Fatalf("the fixture collection failed: %v", err)
	}
	another, err := s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: business,
		CollectedAtIssue: "0.00", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}})
	if err != nil {
		t.Fatalf("the second fixture sale was not issued: %v", err)
	}
	if _, err := s.Cancel(ctx, warehouseIdentity(), another.ID, "error de carga"); err != nil {
		t.Fatalf("the fixture cancellation failed: %v", err)
	}
	if after := untouchedTables(t, ctx, p); after != tables {
		t.Fatalf("the wholesale document reached a table it does not own:\n%s", diffText(tables, after))
	}
	if after := branchReads(t, ctx, p); after != reads {
		t.Fatalf("the wholesale document reached a branch's read:\n%s", diffText(reads, after))
	}
	// The ledger's own vocabulary gained no kind: the wholesale document is not one of its
	// sources and never will be.
	from := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	until := from.Add(20 * 365 * 24 * time.Hour)
	page, err := ledger.New(p).Read(ctx, warehouseIdentity(),
		ledger.Query{From: from, Until: until, Page: 1, PageSize: 50})
	if err != nil {
		t.Fatalf("the ledger could not be read: %v", err)
	}
	for _, line := range page.Lines {
		switch line.Kind {
		case ledger.KindSale, ledger.KindPurchase, ledger.KindTransfer, ledger.KindSettlement,
			ledger.KindCash, ledger.KindAdjustment, ledger.KindEntry, ledger.KindFund:
		default:
			t.Fatalf("the ledger gained a kind: %q", line.Kind)
		}
	}
	// And the point of sale has no document of this vertical: no sale, no line and no unit
	// was written by any of it.
	for _, query := range []string{
		`SELECT count(*) FROM sales`, `SELECT count(*) FROM sale_lines`,
		`SELECT count(*) FROM sale_units`,
	} {
		if got := saleCount(t, ctx, p, query); got != 0 {
			t.Fatalf("the wholesale document wrote a branch sale: %s answered %d", query, got)
		}
	}
}

// diffText names the first line two snapshots disagree on, so a negative assertion reports
// what moved instead of only that something did.
func diffText(before, after string) string {
	beforeLines, afterLines := strings.Split(before, "\n"), strings.Split(after, "\n")
	for i := 0; i < len(beforeLines) && i < len(afterLines); i++ {
		if beforeLines[i] != afterLines[i] {
			return "before: " + beforeLines[i] + "\nafter:  " + afterLines[i]
		}
	}
	return fmt.Sprintf("the snapshots differ in length: %d became %d", len(beforeLines), len(afterLines))
}

// TestSaleStoreGuards is S17: only the warehouse administrator issues, reads, collects and
// cancels a wholesale sale, a call without a store fails closed, and the reads and writes of
// another identity touch no stored row.
func TestSaleStoreGuards(t *testing.T) {
	ctx, p, s := wholesaleFixture(t)
	wholesalePrice(t, ctx, p, 1, "5000.00")
	business := saleBusiness(t, ctx, s, "Distribuidora Andina")
	issued, err := s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: business,
		CollectedAtIssue: "0.00", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}})
	if err != nil {
		t.Fatalf("the fixture sale was not issued: %v", err)
	}
	nilPool := wholesale.New(nil)
	var nilStore *wholesale.Store
	issue := wholesale.IssueInput{BusinessID: business, CollectedAtIssue: "0.00",
		Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}}
	collect := wholesale.CollectInput{Amount: "1.00", Method: "cash"}
	for name, call := range map[string]func() error{
		"issue_nil_pool": func() error { _, err := nilPool.Issue(ctx, warehouseIdentity(), issue); return err },
		"issue_nil_ctx":  func() error { _, err := nilPool.Issue(nil, warehouseIdentity(), issue); return err },
		"issue_nil_store": func() error {
			_, err := nilStore.Issue(ctx, warehouseIdentity(), issue)
			return err
		},
		"list_nil_pool": func() error {
			_, err := nilPool.ListSales(ctx, warehouseIdentity(), wholesale.SaleQuery{Page: 1, PageSize: 10})
			return err
		},
		"read_nil_pool": func() error { _, err := nilPool.ReadSale(ctx, warehouseIdentity(), 1); return err },
		"collect_nil_pool": func() error {
			_, err := nilPool.Collect(ctx, warehouseIdentity(), 1, collect)
			return err
		},
		"cancel_nil_pool": func() error {
			_, err := nilPool.Cancel(ctx, warehouseIdentity(), 1, "motivo")
			return err
		},
	} {
		if err := call(); !errors.Is(err, wholesale.ErrUnavailable) {
			t.Fatalf("%s must fail closed", name)
		}
	}
	pending := warehouseIdentity()
	pending.MustChangePassword = true
	for name, actor := range map[string]auth.Identity{
		"branch":          branchIdentity(),
		"branch_third":    {AccountID: 3, Location: auth.Location{ID: 3}},
		"warehouse_label": {AccountID: 2, Location: auth.Location{ID: 1}},
		"clerk":           {AccountID: 1, Location: auth.Location{ID: 2}},
		"unassigned":      {},
		"password_change": pending,
	} {
		before := untouchedTables(t, ctx, p)
		if _, err := s.Issue(ctx, actor, issue); !errors.Is(err, wholesale.ErrForbidden) {
			t.Fatalf("%s must not issue a sale", name)
		}
		if _, err := s.ListSales(ctx, actor, wholesale.SaleQuery{Page: 1, PageSize: 10}); !errors.Is(err, wholesale.ErrForbidden) {
			t.Fatalf("%s must not read the history", name)
		}
		if _, err := s.ReadSale(ctx, actor, issued.ID); !errors.Is(err, wholesale.ErrForbidden) {
			t.Fatalf("%s must not read a sale", name)
		}
		if _, err := s.Collect(ctx, actor, issued.ID, collect); !errors.Is(err, wholesale.ErrForbidden) {
			t.Fatalf("%s must not collect", name)
		}
		if _, err := s.Cancel(ctx, actor, issued.ID, "motivo"); !errors.Is(err, wholesale.ErrForbidden) {
			t.Fatalf("%s must not cancel", name)
		}
		if untouchedTables(t, ctx, p) != before {
			t.Fatalf("%s changed a stored row", name)
		}
	}
	// Every inadmissible filter or identity stops before the first statement.
	for name, call := range map[string]func() error{
		"list_page_zero": func() error {
			_, err := s.ListSales(ctx, warehouseIdentity(), wholesale.SaleQuery{Page: 0, PageSize: 10})
			return err
		},
		"list_page_size": func() error {
			_, err := s.ListSales(ctx, warehouseIdentity(), wholesale.SaleQuery{Page: 1, PageSize: 15})
			return err
		},
		"read_zero_id": func() error {
			_, err := s.ReadSale(ctx, warehouseIdentity(), 0)
			return err
		},
		"cancel_zero_id": func() error {
			_, err := s.Cancel(ctx, warehouseIdentity(), 0, "motivo")
			return err
		},
		"collect_zero_sale": func() error {
			_, err := s.Collect(ctx, warehouseIdentity(), 0, collect)
			return err
		},
	} {
		if err := call(); !errors.Is(err, wholesale.ErrInvalid) {
			t.Fatalf("%s must be an invalid request", name)
		}
	}
	// An unknown document is not found, on both reads and both actions.
	if _, err := s.ReadSale(ctx, warehouseIdentity(), issued.ID+1000); !errors.Is(err, wholesale.ErrNotFound) {
		t.Fatalf("an unknown sale is not found: %v", err)
	}
	if _, err := s.Cancel(ctx, warehouseIdentity(), issued.ID+1000, "motivo"); !errors.Is(err, wholesale.ErrNotFound) {
		t.Fatalf("an unknown sale is not cancelled: %v", err)
	}
}

// TestSaleStoreList is the history's own contract: newest first, one page of the frozen
// sizes, optionally narrowed to one business, and every row carrying the money the database
// derives.
func TestSaleStoreList(t *testing.T) {
	ctx, p, s := wholesaleFixture(t)
	wholesalePrice(t, ctx, p, 1, "5000.00")
	first := saleBusiness(t, ctx, s, "alfa Baterías")
	second := saleBusiness(t, ctx, s, "Beta Mayorista")
	a, err := s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: first,
		CollectedAtIssue: "1000.00", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 2}}})
	if err != nil {
		t.Fatalf("the first fixture sale failed: %v", err)
	}
	b, err := s.Issue(ctx, warehouseIdentity(), wholesale.IssueInput{BusinessID: second,
		CollectedAtIssue: "0.00", Lines: []wholesale.SaleLineInput{{VariantID: 1, Quantity: 1}}})
	if err != nil {
		t.Fatalf("the second fixture sale failed: %v", err)
	}
	page, err := s.ListSales(ctx, warehouseIdentity(), wholesale.SaleQuery{Page: 1, PageSize: 10})
	if err != nil || page.Total != 2 || len(page.Sales) != 2 {
		t.Fatalf("the history does not describe the document: %+v (%v)", page, err)
	}
	if page.Sales[0].ID != b.ID || page.Sales[1].ID != a.ID {
		t.Fatalf("the history is newest first: %+v", page.Sales)
	}
	if page.Sales[0].Number != "VM-1-000002" || page.Sales[0].BusinessName != "Beta Mayorista" ||
		page.Sales[0].Balance != "5000.00" || page.Sales[0].Collected != "0.00" {
		t.Fatalf("a history row carries its own money: %+v", page.Sales[0])
	}
	if page.Sales[1].Collected != "1000.00" || page.Sales[1].Balance != "9000.00" {
		t.Fatalf("a history row states what was collected and what is left: %+v", page.Sales[1])
	}
	// The business filter narrows the same history and the same count.
	narrowed, err := s.ListSales(ctx, warehouseIdentity(),
		wholesale.SaleQuery{BusinessID: first, Page: 1, PageSize: 10})
	if err != nil || narrowed.Total != 1 || len(narrowed.Sales) != 1 || narrowed.Sales[0].ID != a.ID {
		t.Fatalf("the business filter must narrow the history: %+v (%v)", narrowed, err)
	}
	// A page beyond the last one is legitimately empty and keeps the total.
	beyond, err := s.ListSales(ctx, warehouseIdentity(), wholesale.SaleQuery{Page: 2, PageSize: 10})
	if err != nil || beyond.Total != 2 || len(beyond.Sales) != 0 {
		t.Fatalf("a page beyond the last one is empty and keeps the total: %+v (%v)", beyond, err)
	}
	// The three admitted page sizes answer the same history.
	for _, size := range []int{10, 25, 50} {
		sizePage, err := s.ListSales(ctx, warehouseIdentity(), wholesale.SaleQuery{Page: 1, PageSize: size})
		if err != nil || sizePage.PageSize != size || sizePage.Total != 2 || len(sizePage.Sales) != 2 {
			t.Fatalf("page_size %d must answer the whole history: %+v (%v)", size, sizePage, err)
		}
	}
}

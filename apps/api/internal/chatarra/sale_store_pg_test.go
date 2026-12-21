package chatarra_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/chatarra"
)

// saleStoreFixture reuses the buyer fixture and configures the branch commission a
// settlement needs to walk to closed.
func saleStoreFixture(t *testing.T) (context.Context, *pgxpool.Pool, *chatarra.Store, auth.Identity, auth.Identity) {
	t.Helper()
	ctx, p, store, warehouse, branch := buyerStoreFixture(t)
	if _, err := p.Exec(ctx, `INSERT INTO branch_settings(branch_location_id,
 commission_rate_percent,updated_by_account_id) VALUES(2,12.50,1)
 ON CONFLICT (branch_location_id) DO NOTHING`); err != nil {
		t.Fatalf("the branch commission cannot be configured: %v", err)
	}
	return ctx, p, store, warehouse, branch
}

// saleClosing writes one settlement of branch 2 with its material lines counted and walks
// it to the asked status; only closed delivers to the warehouse.
func saleClosing(t *testing.T, ctx context.Context, p *pgxpool.Pool, status string,
	used map[string]string, scrap map[int]string) int64 {
	t.Helper()
	var closing int64
	if err := p.QueryRow(ctx, `INSERT INTO branch_closings(branch_location_id,period_start,
 opened_by_account_id) VALUES(2,now(),1) RETURNING id`).Scan(&closing); err != nil {
		t.Fatalf("the settlement cannot open: %v", err)
	}
	for model, units := range used {
		if _, err := p.Exec(ctx, `INSERT INTO closing_material_lines(closing_id,kind,model,
 expected_quantity,counted_quantity) VALUES($1,'used',$2,0,$3::numeric)`,
			closing, model, units); err != nil {
			t.Fatalf("the used line cannot be counted: %v", err)
		}
	}
	for material, kg := range scrap {
		if _, err := p.Exec(ctx, `INSERT INTO closing_material_lines(closing_id,kind,
 material_id,expected_quantity,counted_quantity) VALUES($1,'scrap',$2,0,$3::numeric)`,
			closing, material, kg); err != nil {
			t.Fatalf("the scrap line cannot be counted: %v", err)
		}
	}
	if status == "open" {
		return closing
	}
	propose := func(round int) {
		if _, err := p.Exec(ctx, `INSERT INTO closing_proposals(closing_id,round,
 proposed_payload,proposed_by_account_id) VALUES($1,$2,'{"fund":"0.00"}'::jsonb,1)`,
			closing, round); err != nil {
			t.Fatalf("the proposal round cannot be recorded: %v", err)
		}
		if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='proposed',
 counted_cash=0.00,contributed_cash=0.00,closing_cash=0.00 WHERE id=$1`, closing); err != nil {
			t.Fatalf("the settlement cannot be proposed: %v", err)
		}
	}
	propose(1)
	if status == "proposed" {
		return closing
	}
	if status == "rejected" {
		if _, err := p.Exec(ctx, `UPDATE closing_proposals SET decision='rejected',
 decision_reason='se corrige',decided_by_account_id=2 WHERE closing_id=$1`, closing); err != nil {
			t.Fatal(err)
		}
		if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='rejected' WHERE id=$1`, closing); err != nil {
			t.Fatal(err)
		}
		return closing
	}
	if _, err := p.Exec(ctx, `UPDATE closing_proposals SET decision='accepted',
 decided_by_account_id=2 WHERE closing_id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='closed' WHERE id=$1`, closing); err != nil {
		t.Fatal(err)
	}
	return closing
}

func saleCount(t *testing.T, ctx context.Context, p *pgxpool.Pool, query string, args ...any) int64 {
	t.Helper()
	var n int64
	if err := p.QueryRow(ctx, query, args...).Scan(&n); err != nil {
		t.Fatalf("the count could not be read: %v", err)
	}
	return n
}

func storeBuyer(t *testing.T, ctx context.Context, store *chatarra.Store,
	warehouse auth.Identity) chatarra.Buyer {
	t.Helper()
	buyer, err := store.Create(ctx, warehouse, chatarra.CreateInput{
		Name: "Recicladora del Sur", Contact: "Marta Quispe · 2 555 0181"})
	if err != nil {
		t.Fatalf("the buyer cannot be created: %v", err)
	}
	return buyer
}

// TestSaleStoreIssueReplayAndCorrection proves the store's document contract: the CH
// series, mixed validation, exact replay and retry conflict, the unique negative
// counter-document with its motive, and the single correction rule.
func TestSaleStoreIssueReplayAndCorrection(t *testing.T) {
	ctx, p, store, warehouse, branch := saleStoreFixture(t)
	saleClosing(t, ctx, p, "closed", map[string]string{"NS60ZL": "6"},
		map[int]string{1: "15.000", 3: "5.000"})
	buyer := storeBuyer(t, ctx, store, warehouse)

	var nilStore *chatarra.Store
	for name, call := range map[string]func() error{
		"nil_store_list": func() error {
			_, err := nilStore.ListSales(ctx, warehouse, chatarra.SaleQuery{Page: 1, PageSize: 25})
			return err
		},
		"branch_issue": func() error {
			_, _, err := store.CreateSale(ctx, branch, chatarra.SaleInput{})
			return err
		},
		"branch_list": func() error {
			_, err := store.ListSales(ctx, branch, chatarra.SaleQuery{Page: 1, PageSize: 25})
			return err
		},
		"branch_read": func() error { _, err := store.ReadSale(ctx, branch, 1); return err },
		"branch_correct": func() error {
			_, _, err := store.CorrectSale(ctx, branch, 1, "store-corr-branch-01", "motivo")
			return err
		},
		"branch_balances": func() error {
			_, err := store.Balances(ctx, branch, chatarra.BalanceQuery{Page: 1, PageSize: 25})
			return err
		},
		"branch_ingresos": func() error {
			_, err := store.Ingresos(ctx, branch, chatarra.IngresoQuery{Page: 1, PageSize: 25})
			return err
		},
	} {
		if name == "branch_issue" {
			if err := call(); !errors.Is(err, chatarra.ErrInvalid) {
				// authority is checked before the payload, so the branch is forbidden
				if !errors.Is(err, chatarra.ErrForbidden) {
					t.Fatalf("%s must be refused: %v", name, err)
				}
			}
		}
		if name == "branch_correct" {
			if err := call(); !errors.Is(err, chatarra.ErrForbidden) {
				t.Fatalf("%s must be forbidden: %v", name, err)
			}
		}
		if strings.HasPrefix(name, "nil_") {
			if err := call(); !errors.Is(err, chatarra.ErrUnavailable) {
				t.Fatalf("%s must fail closed: %v", name, err)
			}
		}
		if strings.HasPrefix(name, "branch_") && name != "branch_issue" && name != "branch_correct" {
			if err := call(); !errors.Is(err, chatarra.ErrForbidden) {
				t.Fatalf("%s must be forbidden: %v", name, err)
			}
		}
	}

	key := "store-sale-key-0001"
	good := chatarra.SaleInput{
		OperationKey: key, BuyerID: buyer.ID,
		ScrapLines: []chatarra.SaleScrapInput{
			{MaterialID: 1, Kg: "12.500", PricePerKg: "1200.00"},
			{MaterialID: 3, Kg: "3.000", PricePerKg: "900.00"},
		},
	}
	for name, in := range map[string]chatarra.SaleInput{
		"bad_key":   {OperationKey: "short", BuyerID: buyer.ID, ScrapLines: good.ScrapLines},
		"no_lines":  {OperationKey: key, BuyerID: buyer.ID},
		"bad_buyer": {OperationKey: key, BuyerID: 0, ScrapLines: good.ScrapLines},
		"dup_scrap": {OperationKey: key, BuyerID: buyer.ID,
			ScrapLines: []chatarra.SaleScrapInput{
				{MaterialID: 1, Kg: "1.000", PricePerKg: "1200.00"},
				{MaterialID: 1, Kg: "2.000", PricePerKg: "1200.00"},
			}},
		"dup_used": {OperationKey: key, BuyerID: buyer.ID,
			UsedLines: []chatarra.SaleUsedInput{
				{Model: "NS60ZL", Units: 1, PricePerUnit: "8000.00"},
				{Model: " ns60zl ", Units: 1, PricePerUnit: "8000.00"},
			}},
		"bad_weight": {OperationKey: key, BuyerID: buyer.ID,
			ScrapLines: []chatarra.SaleScrapInput{{MaterialID: 1, Kg: "12.5000", PricePerKg: "1200.00"}}},
		"bad_price": {OperationKey: key, BuyerID: buyer.ID,
			ScrapLines: []chatarra.SaleScrapInput{{MaterialID: 1, Kg: "12.500", PricePerKg: "0.00"}}},
		"bad_units": {OperationKey: key, BuyerID: buyer.ID,
			UsedLines: []chatarra.SaleUsedInput{{Model: "NS60ZL", Units: 0, PricePerUnit: "8000.00"}}},
		"bad_model": {OperationKey: key, BuyerID: buyer.ID,
			UsedLines: []chatarra.SaleUsedInput{{Model: "NS 60 ZL!", Units: 1, PricePerUnit: "8000.00"}}},
	} {
		if _, _, err := store.CreateSale(ctx, warehouse, in); !errors.Is(err, chatarra.ErrInvalid) {
			t.Fatalf("%s must be invalid, got %v", name, err)
		}
	}
	if got := saleCount(t, ctx, p, `SELECT count(*) FROM scrap_sales`); got != 0 {
		t.Fatalf("invalid sales write nothing, got %d", got)
	}

	sale, replayed, err := store.CreateSale(ctx, warehouse, good)
	if err != nil || replayed {
		t.Fatalf("the S6 sale must issue: %+v replayed=%v err=%v", sale, replayed, err)
	}
	if sale.ID < 1 || sale.Number != "CH-000001" || sale.Total != "17700.00" ||
		sale.BuyerID != buyer.ID || sale.BuyerName != "Recicladora del Sur" ||
		sale.IssuedByAccountID != 1 || sale.IssuedAt.IsZero() ||
		sale.ReversesSaleID != nil || sale.CorrectedBy != nil ||
		len(sale.ScrapLines) != 2 ||
		sale.ScrapLines[0].Material != "Cobre" || sale.ScrapLines[0].Kg != "12.500" ||
		sale.ScrapLines[0].PricePerKg != "1200.00" || sale.ScrapLines[0].Amount != "15000.00" ||
		sale.ScrapLines[1].Material != "Plomo" || sale.ScrapLines[1].Kg != "3.000" ||
		sale.ScrapLines[1].Amount != "2700.00" {
		t.Fatalf("S6 sale did not read back as the document: %+v", sale)
	}
	// The canonical spelling of a weight and a model is an exact replay of the same intent.
	replayIn := good
	replayIn.ScrapLines = []chatarra.SaleScrapInput{
		{MaterialID: 1, Kg: "12.5", PricePerKg: "1200.00"},
		{MaterialID: 3, Kg: "3", PricePerKg: "900.00"},
	}
	replay, isReplay, err := store.CreateSale(ctx, warehouse, replayIn)
	if err != nil || !isReplay || replay.ID != sale.ID || replay.Number != sale.Number ||
		replay.Total != sale.Total {
		t.Fatalf("an exact replay returns the persisted document, got %+v replay=%v err=%v",
			replay, isReplay, err)
	}
	if got := saleCount(t, ctx, p, `SELECT count(*) FROM scrap_sales`); got != 1 {
		t.Fatalf("a replay writes no second document, got %d", got)
	}
	conflict := good
	conflict.ScrapLines = []chatarra.SaleScrapInput{
		{MaterialID: 1, Kg: "12.500", PricePerKg: "1200.00"},
		{MaterialID: 3, Kg: "3.001", PricePerKg: "900.00"},
	}
	if _, _, err := store.CreateSale(ctx, warehouse, conflict); !errors.Is(err, chatarra.ErrRetryConflict) {
		t.Fatalf("a reused key with a different payload is retry_conflict, got %v", err)
	}
	if got := saleCount(t, ctx, p, `SELECT count(*) FROM scrap_sales`); got != 1 {
		t.Fatalf("a conflict writes nothing, got %d", got)
	}

	// A mixed sale canonicalizes the model and adds both kinds.
	mixedIn := chatarra.SaleInput{
		OperationKey: "store-sale-key-0002", BuyerID: buyer.ID,
		ScrapLines: []chatarra.SaleScrapInput{{MaterialID: 1, Kg: "2.500", PricePerKg: "1.01"}},
		UsedLines:  []chatarra.SaleUsedInput{{Model: " ns60zl ", Units: 4, PricePerUnit: "8000.00"}},
	}
	mixed, _, err := store.CreateSale(ctx, warehouse, mixedIn)
	if err != nil || mixed.Number != "CH-000002" || mixed.Total != "32002.53" ||
		len(mixed.UsedLines) != 1 || mixed.UsedLines[0].Model != "NS60ZL" ||
		mixed.UsedLines[0].Units != 4 || mixed.UsedLines[0].Amount != "32000.00" {
		t.Fatalf("mixed sale = %+v err=%v", mixed, err)
	}

	corrKey := "store-corr-key-0001"
	corr, corrReplay, err := store.CorrectSale(ctx, warehouse, sale.ID, corrKey, "  se cargó de más  ")
	if err != nil || corrReplay {
		t.Fatalf("the correction must issue: %+v replay=%v err=%v", corr, corrReplay, err)
	}
	if corr.ID < 1 || corr.Number != "CH-000001-C" || corr.Total != "-17700.00" ||
		corr.Motive != "se cargó de más" || corr.ReversesSaleID == nil ||
		*corr.ReversesSaleID != sale.ID || corr.BuyerID != buyer.ID ||
		len(corr.ScrapLines) != 2 || corr.ScrapLines[0].Kg != "-12.500" ||
		corr.ScrapLines[0].Amount != "-15000.00" || corr.ScrapLines[1].Amount != "-2700.00" {
		t.Fatalf("counter-document = %+v", corr)
	}
	corrReplayDoc, corrIsReplay, err := store.CorrectSale(ctx, warehouse, sale.ID, corrKey, "se cargó de más")
	if err != nil || !corrIsReplay || corrReplayDoc.ID != corr.ID {
		t.Fatalf("correction replay = %+v replay=%v err=%v", corrReplayDoc, corrIsReplay, err)
	}
	if _, _, err := store.CorrectSale(ctx, warehouse, sale.ID, corrKey, "otro motivo"); !errors.Is(err, chatarra.ErrRetryConflict) {
		t.Fatalf("same key different motive is retry_conflict, got %v", err)
	}
	if _, _, err := store.CorrectSale(ctx, warehouse, sale.ID, "store-corr-key-0002", "otra vez"); !errors.Is(err, chatarra.ErrAlreadyCorrected) {
		t.Fatalf("a second correction is refused, got %v", err)
	}
	if _, _, err := store.CorrectSale(ctx, warehouse, corr.ID, "store-corr-key-0003", "revertir"); !errors.Is(err, chatarra.ErrAlreadyCorrected) {
		t.Fatalf("a counter-document is never corrected, got %v", err)
	}
	if _, _, err := store.CorrectSale(ctx, warehouse, 999999, "store-corr-key-0004", "motivo"); !errors.Is(err, chatarra.ErrNotFound) {
		t.Fatalf("an unknown sale is not found, got %v", err)
	}
	if _, _, err := store.CorrectSale(ctx, warehouse, sale.ID, "store-corr-key-0005", "   "); !errors.Is(err, chatarra.ErrInvalid) {
		t.Fatalf("a blank motive is invalid, got %v", err)
	}

	read, err := store.ReadSale(ctx, warehouse, sale.ID)
	if err != nil || read.CorrectedBy == nil || *read.CorrectedBy != corr.ID {
		t.Fatalf("the original reports its correction: %+v err=%v", read, err)
	}
	if read, err := store.ReadSale(ctx, warehouse, corr.ID); err != nil || read.CorrectedBy != nil ||
		read.ReversesSaleID == nil || *read.ReversesSaleID != sale.ID {
		t.Fatalf("the correction reports its original: %+v err=%v", read, err)
	}
	if _, err := store.ReadSale(ctx, warehouse, 999999); !errors.Is(err, chatarra.ErrNotFound) {
		t.Fatalf("unknown sale read must be not found, got %v", err)
	}

	page, err := store.ListSales(ctx, warehouse, chatarra.SaleQuery{Page: 1, PageSize: 25})
	if err != nil || page.TotalSales != 3 || len(page.Sales) != 3 {
		t.Fatalf("sales history = %+v err=%v", page, err)
	}
	seen := map[string]bool{}
	for _, row := range page.Sales {
		seen[row.Number] = true
	}
	if !seen["CH-000001"] || !seen["CH-000001-C"] || !seen["CH-000002"] {
		t.Fatalf("sales history is missing documents: %v", seen)
	}
	if _, err := store.ListSales(ctx, warehouse, chatarra.SaleQuery{Page: 1, PageSize: 15}); !errors.Is(err, chatarra.ErrInvalid) {
		t.Fatalf("an inadmissible page size is invalid, got %v", err)
	}
}

// TestSaleStoreBalancesAndOverselling proves the warehouse balances: only close
// delivers, scrap is closed deliveries minus net sales, used is the real pool
// (used_battery_stock) minus sales, overselling is refused for both keys without
// writing, and the counter-document restores them.
func TestSaleStoreBalancesAndOverselling(t *testing.T) {
	ctx, p, store, warehouse, _ := saleStoreFixture(t)
	buyer := storeBuyer(t, ctx, store, warehouse)

	// A live settlement delivers nothing to the balances or the history.
	open := saleClosing(t, ctx, p, "open", map[string]string{"NS60ZL": "6"},
		map[int]string{1: "12.500"})
	balances, err := store.Balances(ctx, warehouse, chatarra.BalanceQuery{Page: 1, PageSize: 25})
	if err != nil || len(balances.Scrap) != 4 || len(balances.Used) != 0 ||
		balances.TotalUsed != 0 || balances.Scrap[0].Available != "0.000" {
		t.Fatalf("an open closing delivers nothing: %+v err=%v", balances, err)
	}
	ingresos, err := store.Ingresos(ctx, warehouse, chatarra.IngresoQuery{Page: 1, PageSize: 25})
	if err != nil || ingresos.TotalIngresos != 0 || len(ingresos.Ingresos) != 0 {
		t.Fatalf("an open closing has no ingreso: %+v err=%v", ingresos, err)
	}
	// The same closing is proposed and rejected: still nothing delivered.
	if _, err := p.Exec(ctx, `INSERT INTO closing_proposals(closing_id,round,proposed_payload,
 proposed_by_account_id) VALUES($1,1,'{"fund":"0.00"}'::jsonb,1)`, open); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='proposed',counted_cash=0.00,
 contributed_cash=0.00,closing_cash=0.00 WHERE id=$1`, open); err != nil {
		t.Fatal(err)
	}
	if balances, err := store.Balances(ctx, warehouse, chatarra.BalanceQuery{Page: 1, PageSize: 25}); err != nil ||
		balances.TotalUsed != 0 || balances.Scrap[0].Delivered != "0.000" {
		t.Fatalf("a proposed closing delivers nothing: %+v err=%v", balances, err)
	}
	if _, err := p.Exec(ctx, `UPDATE closing_proposals SET decision='rejected',
 decision_reason='se corrige',decided_by_account_id=2 WHERE closing_id=$1`, open); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='rejected' WHERE id=$1`, open); err != nil {
		t.Fatal(err)
	}
	if balances, err := store.Balances(ctx, warehouse, chatarra.BalanceQuery{Page: 1, PageSize: 25}); err != nil ||
		balances.TotalUsed != 0 || balances.Scrap[0].Delivered != "0.000" {
		t.Fatalf("a rejected closing delivers nothing: %+v err=%v", balances, err)
	}
	if administrados, err := store.Ingresos(ctx, warehouse, chatarra.IngresoQuery{Page: 1, PageSize: 25}); err != nil ||
		administrados.TotalIngresos != 0 {
		t.Fatalf("a rejected closing has no ingreso: %+v err=%v", administrados, err)
	}
	// Accepted and closed: the same quantities become the delivery.
	if _, err := p.Exec(ctx, `INSERT INTO closing_proposals(closing_id,round,proposed_payload,
 proposed_by_account_id) VALUES($1,2,'{"fund":"0.00"}'::jsonb,1)`, open); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='proposed' WHERE id=$1`, open); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, `UPDATE closing_proposals SET decision='accepted',
 decided_by_account_id=2 WHERE closing_id=$1 AND round=2`, open); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, `UPDATE branch_closings SET status='closed' WHERE id=$1`, open); err != nil {
		t.Fatal(err)
	}
	balances, err = store.Balances(ctx, warehouse, chatarra.BalanceQuery{Page: 1, PageSize: 25})
	if err != nil || len(balances.Scrap) != 4 || balances.TotalUsed != 1 ||
		balances.Scrap[0].Delivered != "12.500" || balances.Scrap[0].Sold != "0.000" ||
		balances.Scrap[0].Available != "12.500" {
		t.Fatalf("closed delivery scrap balance = %+v err=%v", balances, err)
	}
	used := balances.Used[0]
	if used.Model != "NS60ZL" || used.Delivered != "6" || used.FactoryReturns != "0" ||
		used.LoansReturned != "0" || used.LoansGiven != "0" || used.Sold != "0" ||
		used.Available != "6" {
		t.Fatalf("closed delivery used balance = %+v", used)
	}

	// Overselling scrap is refused naming the material and writes nothing.
	_, _, err = store.CreateSale(ctx, warehouse, chatarra.SaleInput{
		OperationKey: "store-over-scrap-0001", BuyerID: buyer.ID,
		ScrapLines: []chatarra.SaleScrapInput{{MaterialID: 1, Kg: "12.501", PricePerKg: "1200.00"}},
	})
	var insufficient *chatarra.InsufficientStock
	if !errors.As(err, &insufficient) || insufficient.Kind != "scrap" ||
		insufficient.MaterialID != 1 {
		t.Fatalf("overselling scrap = %v", err)
	}
	// Overselling used is refused naming the model and writes nothing.
	_, _, err = store.CreateSale(ctx, warehouse, chatarra.SaleInput{
		OperationKey: "store-over-used-0001", BuyerID: buyer.ID,
		UsedLines: []chatarra.SaleUsedInput{{Model: "NS60ZL", Units: 7, PricePerUnit: "8000.00"}},
	})
	if !errors.As(err, &insufficient) || insufficient.Kind != "used" ||
		insufficient.Model != "NS60ZL" {
		t.Fatalf("overselling used = %v", err)
	}
	if got := saleCount(t, ctx, p, `SELECT count(*) FROM scrap_sales`); got != 0 {
		t.Fatalf("refused sales write nothing, got %d", got)
	}
	if got := saleCount(t, ctx, p, `SELECT count(*) FROM scrap_sale_scrap_lines`); got != 0 {
		t.Fatalf("refused sales write no line, got %d", got)
	}

	sale, _, err := store.CreateSale(ctx, warehouse, chatarra.SaleInput{
		OperationKey: "store-mixed-0000001", BuyerID: buyer.ID,
		ScrapLines: []chatarra.SaleScrapInput{{MaterialID: 1, Kg: "12.500", PricePerKg: "1200.00"}},
		UsedLines:  []chatarra.SaleUsedInput{{Model: "NS60ZL", Units: 4, PricePerUnit: "8000.00"}},
	})
	if err != nil || sale.Total != "47000.00" {
		t.Fatalf("mixed sale = %+v err=%v", sale, err)
	}
	balances, err = store.Balances(ctx, warehouse, chatarra.BalanceQuery{Page: 1, PageSize: 25})
	if err != nil || balances.Scrap[0].Sold != "12.500" || balances.Scrap[0].Available != "0.000" ||
		balances.Used[0].Sold != "4" || balances.Used[0].Available != "2" {
		t.Fatalf("post-sale balances = %+v err=%v", balances, err)
	}
	var sold, available string
	if err := p.QueryRow(ctx, `SELECT sold::text,available::text FROM used_battery_stock()
 WHERE location_id=1 AND model='NS60ZL'`).Scan(&sold, &available); err != nil ||
		sold != "4" || available != "2" || balances.Used[0].Sold != sold ||
		balances.Used[0].Available != available {
		t.Fatalf("balances must match used_battery_stock(): %s/%s vs %+v (%v)",
			sold, available, balances.Used[0], err)
	}
	// Search narrows the used page without changing the total of the filter's answer.
	none, err := store.Balances(ctx, warehouse, chatarra.BalanceQuery{
		Page: 1, PageSize: 25, Search: "ZZZ"})
	if err != nil || len(none.Used) != 0 || none.TotalUsed != 0 || len(none.Scrap) != 4 {
		t.Fatalf("balance search = %+v err=%v", none, err)
	}
	found, err := store.Balances(ctx, warehouse, chatarra.BalanceQuery{
		Page: 1, PageSize: 25, Search: "ns60"})
	if err != nil || len(found.Used) != 1 || found.TotalUsed != 1 {
		t.Fatalf("balance search model = %+v err=%v", found, err)
	}

	// The negative counter-document restores both balances, and once only.
	if _, _, err := store.CorrectSale(ctx, warehouse, sale.ID, "store-fix-key-00001", "se cargó de más"); err != nil {
		t.Fatalf("the correction must issue: %v", err)
	}
	balances, err = store.Balances(ctx, warehouse, chatarra.BalanceQuery{Page: 1, PageSize: 25})
	if err != nil || balances.Scrap[0].Sold != "0.000" || balances.Scrap[0].Available != "12.500" ||
		balances.Used[0].Sold != "0" || balances.Used[0].Available != "6" {
		t.Fatalf("the correction restores balances: %+v err=%v", balances, err)
	}
	if _, _, err := store.CorrectSale(ctx, warehouse, sale.ID, "store-fix-key-00002", "otra vez"); !errors.Is(err, chatarra.ErrAlreadyCorrected) {
		t.Fatalf("a second correction is refused, got %v", err)
	}

	// The ingresos history reads the closed settlement with its branch, cut date and lines.
	ingresos, err = store.Ingresos(ctx, warehouse, chatarra.IngresoQuery{Page: 1, PageSize: 25})
	if err != nil || ingresos.TotalIngresos != 1 || len(ingresos.Ingresos) != 1 {
		t.Fatalf("ingresos history = %+v err=%v", ingresos, err)
	}
	entry := ingresos.Ingresos[0]
	if entry.ClosingID != open || entry.BranchLocationID != 2 || entry.BranchName == "" ||
		entry.CutAt.IsZero() || len(entry.Used) != 1 || entry.Used[0].Model != "NS60ZL" ||
		entry.Used[0].Units != 6 || len(entry.Scrap) != 1 ||
		entry.Scrap[0].MaterialID != 1 || entry.Scrap[0].Kg != "12.500" {
		t.Fatalf("ingreso entry = %+v", entry)
	}
	empty, err := store.Ingresos(ctx, warehouse, chatarra.IngresoQuery{
		Page: 1, PageSize: 25, Search: "no-existe"})
	if err != nil || empty.TotalIngresos != 0 || len(empty.Ingresos) != 0 {
		t.Fatalf("ingreso search = %+v err=%v", empty, err)
	}
	matched, err := store.Ingresos(ctx, warehouse, chatarra.IngresoQuery{
		Page: 1, PageSize: 25, Search: entry.BranchName})
	if err != nil || matched.TotalIngresos != 1 {
		t.Fatalf("ingreso search by branch = %+v err=%v", matched, err)
	}
}

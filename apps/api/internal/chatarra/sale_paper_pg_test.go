package chatarra_test

import (
	"context"
	"errors"
	"testing"

	"luson/api/internal/chatarra"
)

// TestSaleStorePaperRead proves the store's paper read: one snapshot carries the document, its
// buyer's contact, the issuing location, the issuing account's display name, and the numbers of
// the sale and counter-document they point at. It also proves the same authority and identity
// boundaries as every other warehouse read.
func TestSaleStorePaperRead(t *testing.T) {
	ctx, p, store, warehouse, branch := saleStoreFixture(t)
	saleClosing(t, ctx, p, "closed", map[string]string{"NS60ZL": "6"},
		map[int]string{1: "15.000", 3: "5.000"})
	buyer := storeBuyer(t, ctx, store, warehouse)
	sale, replayed, err := store.CreateSale(ctx, warehouse, chatarra.SaleInput{
		OperationKey: "paper-store-sale-0001", BuyerID: buyer.ID,
		ScrapLines: []chatarra.SaleScrapInput{
			{MaterialID: 1, Kg: "12.500", PricePerKg: "1200.00"},
			{MaterialID: 3, Kg: "3.000", PricePerKg: "900.00"},
		},
		UsedLines: []chatarra.SaleUsedInput{{Model: "NS60ZL", Units: 4, PricePerUnit: "8000.00"}},
	})
	if err != nil || replayed {
		t.Fatalf("the paper sale cannot be issued: %+v replayed=%v err=%v", sale, replayed, err)
	}
	counter, _, err := store.CorrectSale(ctx, warehouse, sale.ID, "paper-store-corr-0001", "se cargó de más")
	if err != nil {
		t.Fatalf("the paper counter-document cannot be issued: %v", err)
	}

	var issuer, displayName string
	if err := p.QueryRow(ctx, `SELECT location.name,account.display_name FROM scrap_sales sale
 JOIN locations location ON location.id=sale.location_id
 JOIN auth_accounts account ON account.id=sale.issued_by_account_id WHERE sale.id=$1`, sale.ID).
		Scan(&issuer, &displayName); err != nil {
		t.Fatalf("the paper issuer cannot be read: %v", err)
	}

	paper, err := store.ReadSalePaper(ctx, warehouse, sale.ID)
	if err != nil {
		t.Fatalf("ReadSalePaper sale: %v", err)
	}
	if paper.Sale.ID != sale.ID || paper.Sale.Number != "CH-000001" ||
		paper.Sale.BuyerName != "Recicladora del Sur" || paper.Sale.Total != "49700.00" ||
		paper.Issuer != issuer || paper.IssuedByDisplayName != displayName ||
		paper.BuyerContact != "Marta Quispe · 2 555 0181" ||
		paper.ReversesSaleNumber != "" || paper.CorrectedByNumber != "CH-000001-C" ||
		len(paper.Sale.ScrapLines) != 2 || len(paper.Sale.UsedLines) != 1 {
		t.Fatalf("sale paper = %+v", paper)
	}

	counterPaper, err := store.ReadSalePaper(ctx, warehouse, counter.ID)
	if err != nil {
		t.Fatalf("ReadSalePaper counter: %v", err)
	}
	if counterPaper.Sale.ID != counter.ID || counterPaper.Sale.Number != "CH-000001-C" ||
		counterPaper.Sale.Total != "-49700.00" || counterPaper.Sale.Motive != "se cargó de más" ||
		counterPaper.ReversesSaleNumber != "CH-000001" || counterPaper.CorrectedByNumber != "" ||
		counterPaper.Issuer != issuer || counterPaper.BuyerContact != "Marta Quispe · 2 555 0181" ||
		len(counterPaper.Sale.ScrapLines) != 2 || len(counterPaper.Sale.UsedLines) != 1 {
		t.Fatalf("counter paper = %+v", counterPaper)
	}

	var nilStore *chatarra.Store
	if _, err := nilStore.ReadSalePaper(ctx, warehouse, sale.ID); !errors.Is(err, chatarra.ErrUnavailable) {
		t.Fatalf("a nil store is unavailable, got %v", err)
	}
	if _, err := store.ReadSalePaper(ctx, branch, sale.ID); !errors.Is(err, chatarra.ErrForbidden) {
		t.Fatalf("a branch cannot read the paper, got %v", err)
	}
	if _, err := store.ReadSalePaper(ctx, warehouse, 0); !errors.Is(err, chatarra.ErrInvalid) {
		t.Fatalf("a zero identity is invalid, got %v", err)
	}
	if _, err := store.ReadSalePaper(ctx, warehouse, 999999); !errors.Is(err, chatarra.ErrNotFound) {
		t.Fatalf("an unknown sale is not found, got %v", err)
	}
	if _, err := store.ReadSalePaper(context.Background(), warehouse, sale.ID); err != nil {
		t.Fatalf("a live context reads the paper: %v", err)
	}
}

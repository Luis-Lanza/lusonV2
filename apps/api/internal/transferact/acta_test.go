package transferact_test

import (
	"errors"
	"strings"
	"testing"
	"time"

	"luson/api/internal/catalog"
	"luson/api/internal/transferact"
	"luson/api/internal/transfers"
)

// bolivia is the zone the paper reads every date in (S12).
var bolivia = time.FixedZone("America/La_Paz", -4*60*60)

// dispatchedAt is the persisted instant of one dispatch: 10:04 in Bolivia.
var dispatchedAt = time.Date(2026, 12, 6, 14, 4, 0, 0, time.UTC)

func text(value string) *string { return &value }

// dispatchedRecord is one transfer already dispatched by Sucursal A towards Sucursal B:
// two batteries and one other product, as the artboard draws them.
func dispatchedRecord() transfers.Request {
	dispatched := dispatchedAt
	origin := 2
	return transfers.Request{
		ID:                 418,
		Reference:          "TR-418",
		Kind:               transfers.RequestStock,
		Status:             "in_transit",
		Creator:            transfers.Location{ID: 2, Name: "Sucursal A"},
		Origin:             transfers.Location{ID: 2, Name: "Sucursal A"},
		Destination:        transfers.Location{ID: 3, Name: "Sucursal B"},
		Approver:           transfers.Location{ID: 2, Name: "Sucursal A"},
		DispatchLocationID: &origin,
		DispatchedAt:       &dispatched,
		Items: []transfers.Item{
			transfers.NewItem(catalog.BatteryIdentity(11, "ULTRACELL", "U1R-550", "100", "L"), 12),
			transfers.NewItem(catalog.BatteryIdentity(12, "TOYO", "NS60L", "45", "L"), 8),
			transfers.NewItem(catalog.ProductIdentity(13, "Agua acidulada",
				[]catalog.Field{{Name: "Envase", Kind: catalog.TextField, Text: text("1 L")}}), 6),
		},
		Activity: []transfers.Activity{
			{Category: "transfer", Action: "create",
				Actor:      transfers.PersonalActor{AccountID: "9", Username: "vendedor", DisplayName: "Vendedor Ajeno"},
				LocationID: 2, LocationName: "Sucursal A", RecordedAt: dispatchedAt.Add(-72 * time.Hour)},
			{Category: "transfer", Action: "approve",
				Actor:      transfers.PersonalActor{AccountID: "7", Username: "encargado", DisplayName: "Encargado A"},
				LocationID: 2, LocationName: "Sucursal A", RecordedAt: dispatchedAt.Add(-24 * time.Hour)},
			{Category: "transfer", Action: "dispatch",
				Actor:      transfers.PersonalActor{AccountID: "1", Username: "marta", DisplayName: "Marta Giménez"},
				LocationID: 2, LocationName: "Sucursal A", RecordedAt: dispatchedAt},
		},
	}
}

// TestFromBuildsTheDispatchedAct pins the domain document of S7, S8, S9, S12 and S16: the
// reference the transfer already has, the business and the two branch names, the Bolivian
// dispatch instant, the person of the dispatch activity (never a header column), the kind in
// Spanish, the lines with catalogue identity and quantity, and the two totals.
func TestFromBuildsTheDispatchedAct(t *testing.T) {
	doc, err := transferact.From(dispatchedRecord())
	if err != nil {
		t.Fatalf("From returned error: %v", err)
	}

	if doc.Reference != "TR-418" {
		t.Errorf("reference = %q, want the transfer reference TR-418", doc.Reference)
	}
	if doc.BusinessName != "Luson" {
		t.Errorf("business name = %q, want Luson", doc.BusinessName)
	}
	if doc.OriginName != "Sucursal A" || doc.DestinationName != "Sucursal B" {
		t.Errorf("branches = %q -> %q, want Sucursal A -> Sucursal B", doc.OriginName, doc.DestinationName)
	}
	if doc.Kind != transferact.RequestStockKind {
		t.Errorf("kind = %q, want %q", doc.Kind, transferact.RequestStockKind)
	}
	// The dispatch instant is the Bolivian one, not the stored UTC one (S12).
	want := time.Date(2026, 12, 6, 10, 4, 0, 0, bolivia)
	if !doc.DispatchedAt.Equal(want) {
		t.Errorf("dispatched at = %s, want %s", doc.DispatchedAt, want)
	}
	if got := doc.DispatchedAt.Format("02/01/2006 · 15:04"); got != "06/12/2026 · 10:04" {
		t.Errorf("drawn dispatch instant = %q, want 06/12/2026 · 10:04", got)
	}
	if name, _ := doc.DispatchedAt.Zone(); name != "America/La_Paz" {
		t.Errorf("dispatch instant is read in zone %q, want America/La_Paz", name)
	}
	// The dispatcher is the person of the dispatch activity, not the creator and not the
	// approver, and the branch is the one the activity recorded.
	if doc.DispatcherName != "Marta Giménez" {
		t.Errorf("dispatcher = %q, want Marta Giménez", doc.DispatcherName)
	}
	if doc.DispatcherLocation != "Sucursal A" {
		t.Errorf("dispatch branch = %q, want Sucursal A", doc.DispatcherLocation)
	}

	wantLines := []transferact.Line{
		{ProductName: "ULTRACELL · U1R-550", Detail: "100 Ah · L", Kind: transferact.BatteryLine, Quantity: 12},
		{ProductName: "TOYO · NS60L", Detail: "45 Ah · L", Kind: transferact.BatteryLine, Quantity: 8},
		{ProductName: "Agua acidulada", Detail: "Envase: 1 L", Kind: transferact.OtherLine, Quantity: 6},
	}
	if len(doc.Lines) != len(wantLines) {
		t.Fatalf("lines = %d, want %d", len(doc.Lines), len(wantLines))
	}
	for i, want := range wantLines {
		if doc.Lines[i] != want {
			t.Errorf("line %d = %+v, want %+v", i+1, doc.Lines[i], want)
		}
	}
	if doc.Totals.Lines != 3 || doc.Totals.Units != 26 {
		t.Errorf("totals = %+v, want 3 lines and 26 units", doc.Totals)
	}
}

// TestFromReadsTheKindInSpanish pins the three labels the paper prints.
func TestFromReadsTheKindInSpanish(t *testing.T) {
	for kind, want := range map[transfers.Kind]transferact.Kind{
		transfers.RequestStock:    "Pedido de stock",
		transfers.SendToWarehouse: "Envío al almacén",
		transfers.DirectShipment:  "Envío directo",
	} {
		record := dispatchedRecord()
		record.Kind = kind
		doc, err := transferact.From(record)
		if err != nil {
			t.Fatalf("From(%q) returned error: %v", kind, err)
		}
		if doc.Kind != want {
			t.Errorf("kind %q reads as %q, want %q", kind, doc.Kind, want)
		}
	}
}

// TestFromOutlivesTheReceipt pins S1: the act exists from the dispatch onward, so a received
// transfer still has one. The receipt never rewrites it, because the lines are immutable.
func TestFromOutlivesTheReceipt(t *testing.T) {
	record := dispatchedRecord()
	record.Status = "received"
	received := dispatchedAt.Add(48 * time.Hour)
	destination := 3
	record.ReceiptLocationID = &destination
	record.ReceivedAt = &received

	doc, err := transferact.From(record)
	if err != nil {
		t.Fatalf("From returned error for a received transfer: %v", err)
	}
	if doc.DispatchedAt.Format("02/01/2006 · 15:04") != "06/12/2026 · 10:04" {
		t.Fatalf("the receipt changed the dispatch instant: %s", doc.DispatchedAt)
	}
	if doc.Totals.Units != 26 {
		t.Fatalf("the receipt changed the dispatched units: %+v", doc.Totals)
	}
}

// TestFromRefusesAnUndispatchedTransfer pins S1: pending, approved, rejected and cancelled
// transfers have no act, and a record without its dispatch instant has none either.
func TestFromRefusesAnUndispatchedTransfer(t *testing.T) {
	for _, status := range []string{"pending", "approved", "rejected", "cancelled", "in_transit", "received"} {
		record := dispatchedRecord()
		record.Status = status
		record.DispatchedAt = nil
		record.DispatchLocationID = nil
		if _, err := transferact.From(record); !errors.Is(err, transferact.ErrNotDispatched) {
			t.Errorf("From(%q without a dispatch instant) = %v, want ErrNotDispatched", status, err)
		}
	}
	// A dispatch instant alone does not make an act: the status must be past the dispatch.
	for _, status := range []string{"pending", "approved", "rejected", "cancelled"} {
		record := dispatchedRecord()
		record.Status = status
		if _, err := transferact.From(record); !errors.Is(err, transferact.ErrNotDispatched) {
			t.Errorf("From(%q with a dispatch instant) = %v, want ErrNotDispatched", status, err)
		}
	}
}

// TestFromRefusesAMissingDispatcher pins that the person of the dispatch activity is
// mandatory: the paper never prints a blank dispatcher.
func TestFromRefusesAMissingDispatcher(t *testing.T) {
	withoutDispatch := dispatchedRecord()
	withoutDispatch.Activity = withoutDispatch.Activity[:2]
	if _, err := transferact.From(withoutDispatch); !errors.Is(err, transferact.ErrNoDispatcher) {
		t.Errorf("From(no dispatch activity) = %v, want ErrNoDispatcher", err)
	}

	noActivity := dispatchedRecord()
	noActivity.Activity = nil
	if _, err := transferact.From(noActivity); !errors.Is(err, transferact.ErrNoDispatcher) {
		t.Errorf("From(no activity) = %v, want ErrNoDispatcher", err)
	}

	// Only a person with neither a display name nor a username has no name to print.
	nameless := dispatchedRecord()
	nameless.Activity[2].Actor.DisplayName = "   "
	nameless.Activity[2].Actor.Username = ""
	if _, err := transferact.From(nameless); !errors.Is(err, transferact.ErrNoDispatcher) {
		t.Errorf("From(blank display name and username) = %v, want ErrNoDispatcher", err)
	}

	spaces := dispatchedRecord()
	spaces.Activity[2].Actor.DisplayName = ""
	spaces.Activity[2].Actor.Username = "   "
	if _, err := transferact.From(spaces); !errors.Is(err, transferact.ErrNoDispatcher) {
		t.Errorf("From(blank username) = %v, want ErrNoDispatcher", err)
	}

	blankBranch := dispatchedRecord()
	blankBranch.Activity[2].LocationName = ""
	if _, err := transferact.From(blankBranch); !errors.Is(err, transferact.ErrNoDispatcher) {
		t.Errorf("From(blank dispatch branch) = %v, want ErrNoDispatcher", err)
	}
}

// TestFromNamesTheDispatcherByUsername pins the read contract of
// docs/personal-transfer-activity.md: an empty display_name is legal for the bootstrap accounts and
// the username is what the screen shows instead. The act prints the person who dispatched, so it
// never refuses a dispatch made by an account that has no full name typed yet.
func TestFromNamesTheDispatcherByUsername(t *testing.T) {
	record := dispatchedRecord()
	record.Activity[2].Actor.DisplayName = ""
	record.Activity[2].Actor.Username = "marta"

	doc, err := transferact.From(record)
	if err != nil {
		t.Fatalf("From returned error for a dispatched transfer without a display name: %v", err)
	}
	if doc.DispatcherName != "marta" {
		t.Errorf("dispatcher = %q, want the username marta", doc.DispatcherName)
	}
	if doc.DispatcherLocation != "Sucursal A" {
		t.Errorf("dispatch branch = %q, want Sucursal A", doc.DispatcherLocation)
	}

	// A whitespace display name is the same case as an empty one.
	spaces := dispatchedRecord()
	spaces.Activity[2].Actor.DisplayName = "   "
	spaces.Activity[2].Actor.Username = "encargado"
	named, err := transferact.From(spaces)
	if err != nil {
		t.Fatalf("From returned error for a blank display name: %v", err)
	}
	if named.DispatcherName != "encargado" {
		t.Errorf("dispatcher = %q, want the username encargado", named.DispatcherName)
	}

	// A display name that exists still wins over the username.
	both := dispatchedRecord()
	both.Activity[2].Actor.Username = "marta"
	if named, err := transferact.From(both); err != nil || named.DispatcherName != "Marta Giménez" {
		t.Errorf("From(display name and username) = %q, %v, want Marta Giménez", named.DispatcherName, err)
	}
}

// TestFromRefusesWhatTheCatalogueCannotHave pins the refusals that keep a paper from lying:
// no lines, a line without a product, a quantity below one, an unknown kind and an unknown
// transfer kind.
func TestFromRefusesWhatTheCatalogueCannotHave(t *testing.T) {
	noLines := dispatchedRecord()
	noLines.Items = nil
	if _, err := transferact.From(noLines); !errors.Is(err, transferact.ErrInvalidAct) {
		t.Errorf("From(no lines) = %v, want ErrInvalidAct", err)
	}

	tooMany := dispatchedRecord()
	tooMany.Items = make([]transfers.Item, transferact.MaxLines+1)
	for i := range tooMany.Items {
		tooMany.Items[i] = transfers.NewItem(catalog.BatteryIdentity(i+1, "TOYO", "NS60L", "45", "L"), 1)
	}
	if _, err := transferact.From(tooMany); !errors.Is(err, transferact.ErrInvalidAct) {
		t.Errorf("From(%d lines) = %v, want ErrInvalidAct", len(tooMany.Items), err)
	}

	for name, mutate := range map[string]func(*transfers.Request){
		"blank product":   func(r *transfers.Request) { r.Items[1].Name = "  "; r.Items[1].Battery = nil },
		"zero quantity":   func(r *transfers.Request) { r.Items[1].Quantity = 0 },
		"negative":        func(r *transfers.Request) { r.Items[1].Quantity = -3 },
		"unknown product": func(r *transfers.Request) { r.Items[1].Kind = "unknown" },
		"unknown kind":    func(r *transfers.Request) { r.Kind = "gift" },
		"no reference":    func(r *transfers.Request) { r.Reference = " " },
	} {
		record := dispatchedRecord()
		mutate(&record)
		if _, err := transferact.From(record); !errors.Is(err, transferact.ErrInvalidAct) {
			t.Errorf("From(%s) = %v, want ErrInvalidAct", name, err)
		}
	}
}

// TestFromNeverCarriesMoneyOrSerials pins S9 on the domain document: a line has a quantity, a
// product and a detail, and nothing else, so no price, cost or serial can reach the paper.
func TestFromNeverCarriesMoneyOrSerials(t *testing.T) {
	doc, err := transferact.From(dispatchedRecord())
	if err != nil {
		t.Fatalf("From returned error: %v", err)
	}
	for i, line := range doc.Lines {
		joined := strings.ToLower(line.ProductName + " " + line.Detail)
		for _, forbidden := range []string{"bs", "precio", "costo", "importe", "serial", "serie"} {
			if strings.Contains(joined, forbidden) {
				t.Errorf("line %d carries %q: %+v", i+1, forbidden, line)
			}
		}
	}
}

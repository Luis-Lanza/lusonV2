// Package transferact renders the dispatch act (acta de despacho) of one transfer: the document
// built from a transfer already dispatched, and the Carta sheet it prints on.
//
// The act exists from the dispatch onward and not before (S1): a pending, approved, rejected or
// cancelled transfer has no act, so From refuses a record whose status is not in_transit or
// received and a record without its dispatch instant. The act says what left the origin and
// never what the destination counted (S4): the receiving count is a different fact that lives in
// its own record, and the lines of a transfer are immutable once created (S10).
//
// The person who dispatched is not a column of the header: it is the transfer activity whose
// action is "dispatch", the same private evidence the detail already publishes. The person is the
// display name of the account, and its username when the account has no display name: an empty
// display_name is legal for the bootstrap accounts (docs/personal-transfer-activity.md), so the act
// prints the username rather than refusing a dispatch that really happened. Only a dispatch with no
// person at all is refused -- no dispatch activity, or one whose account carries neither a display
// name nor a username -- instead of printed with a blank name.
//
// The paper carries catalogue identity and quantity only (S9, S16). A transfer moves no money and
// stores no serial, and the branches of this system have a name and nothing else, so the act
// prints the business and the two branch names and never invents an address, a phone, a price or
// a serial. The dispatch instant is read in America/La_Paz, like every other read of the system
// (S12).
package transferact

import (
	"errors"
	"fmt"
	"strings"
	"time"

	"luson/api/internal/catalog"
	"luson/api/internal/transfers"
)

var (
	// ErrInvalidAct is the base of every refusal of this package. Every other error of the
	// package wraps it, so a caller can tell a document it cannot print from a broken one.
	ErrInvalidAct = errors.New("invalid dispatch act")
	// ErrNotDispatched rejects a transfer that never left its origin (S1).
	ErrNotDispatched = errors.New("the transfer was not dispatched")
	// ErrNoDispatcher rejects a dispatched transfer whose dispatch activity is missing.
	ErrNoDispatcher = errors.New("the dispatch has no dispatcher")
)

// Kind is the transfer kind in the words the paper prints.
type Kind string

const (
	RequestStockKind    Kind = "Pedido de stock"
	SendToWarehouseKind Kind = "Envío al almacén"
	DirectShipmentKind  Kind = "Envío directo"
)

// LineKind is the kind of one dispatched product in the words the paper prints under the
// product name. A transfer is all batteries or all other products, so the kind is the only
// difference the paper shows between two rows.
type LineKind string

const (
	BatteryLine LineKind = "Batería"
	OtherLine   LineKind = "Otro producto"
)

// BusinessName is the name the paper prints. The system stores no address and no phone of the
// business, so this is the whole of its data (S16).
const BusinessName = "Luson"

const (
	// MaxLines is the number of rows one transfer admits: the act paginates up to it (S11).
	MaxLines = 190

	statusInTransit = "in_transit"
	statusReceived  = "received"
	actionDispatch  = "dispatch"
)

// bolivia is the zone every date of the paper is read in (S12). It is a fixed zone on purpose:
// the production image ships without zoneinfo, so a named lookup would fail there while passing
// on a machine that has /usr/share/zoneinfo. Bolivia has not observed daylight saving since 1932.
var bolivia = time.FixedZone("America/La_Paz", -4*60*60)

// Line is one dispatched row: how many units, the product as the catalogue names it, its kind and
// its detail. There is no price, no cost and no serial (S9).
type Line struct {
	ProductName string
	Detail      string
	Kind        LineKind
	Quantity    int64
}

// Totals are the two closing figures of the act: how many rows and how many units.
type Totals struct {
	Lines int
	Units int64
}

// Document is one dispatch act: the reference the transfer already has, the business and the two
// branches, the Bolivian dispatch instant, the person who dispatched from which branch, the
// transfer kind, what left and the two totals.
type Document struct {
	Reference       string
	BusinessName    string
	OriginName      string
	DestinationName string
	DispatchedAt    time.Time
	// DispatcherName is the person of the dispatch activity: the display name of the account, or
	// its username when the display name is empty. An empty display_name is legal for the bootstrap
	// accounts, so the username is the fallback and not a refusal.
	DispatcherName     string
	DispatcherLocation string
	Kind               Kind
	Lines              []Line
	Totals             Totals
}

// From builds the act of one transfer already read by internal/transfers. It never recalculates a
// quantity and never reads the clock: every fact arrives from the stored record, so a reprint
// years later returns the same act (S10, S13).
func From(record transfers.Request) (Document, error) {
	name := reference(record)
	if record.DispatchedAt == nil {
		return Document{}, invalidWith(ErrNotDispatched, "la transferencia %s todavía no se despachó", name)
	}
	switch record.Status {
	case statusInTransit, statusReceived:
	default:
		return Document{}, invalidWith(ErrNotDispatched,
			"la transferencia %s está en estado %q y no tiene acta", name, record.Status)
	}
	kind, ok := transferKind(record.Kind)
	if !ok {
		return Document{}, invalid("transferencia %s: tipo de transferencia desconocido %q", name, string(record.Kind))
	}
	if strings.TrimSpace(record.Reference) == "" {
		return Document{}, invalid("transferencia %s: referencia vacía", name)
	}
	if strings.TrimSpace(record.Origin.Name) == "" || strings.TrimSpace(record.Destination.Name) == "" {
		return Document{}, invalid("transferencia %s: falta el nombre de una sucursal", name)
	}
	person, place, err := dispatcherOf(record, name)
	if err != nil {
		return Document{}, err
	}
	if len(record.Items) == 0 {
		return Document{}, invalid("transferencia %s: el despacho no tiene líneas", name)
	}
	if len(record.Items) > MaxLines {
		return Document{}, invalid("transferencia %s: %d líneas, máximo %d", name, len(record.Items), MaxLines)
	}
	lines := make([]Line, 0, len(record.Items))
	totals := Totals{Lines: len(record.Items)}
	for i, item := range record.Items {
		line, err := lineOf(item)
		if err != nil {
			return Document{}, invalid("transferencia %s: línea %d: %v", name, i+1, err)
		}
		if line.Quantity > 0 && totals.Units > 0 && line.Quantity > maxInt64-totals.Units {
			return Document{}, invalid("transferencia %s: línea %d: las unidades no caben en un total", name, i+1)
		}
		totals.Units += line.Quantity
		lines = append(lines, line)
	}
	return Document{
		Reference:          record.Reference,
		BusinessName:       BusinessName,
		OriginName:         record.Origin.Name,
		DestinationName:    record.Destination.Name,
		DispatchedAt:       record.DispatchedAt.In(bolivia),
		DispatcherName:     person,
		DispatcherLocation: place,
		Kind:               kind,
		Lines:              lines,
		Totals:             totals,
	}, nil
}

// dispatcherOf finds the person of the dispatch activity and the branch they dispatched from. It is
// the one record of the transfer history that says who dispatched and from where, and it is unique:
// the activity table keys one "dispatch" operation per transfer.
//
// The person is the display name of the account, or its username when the display name is empty.
// An empty display_name is legal in this product -- the bootstrap accounts are created without one
// (migration 014 leaves it as the empty default) and docs/personal-transfer-activity.md makes the
// username the fallback the screen shows -- so refusing it would make the act impossible to print on
// a fresh install for a dispatch that really happened. ErrNoDispatcher is kept for the case that has
// no person at all: no dispatch activity, or an activity whose account carries neither a display
// name nor a username. Do not turn the empty display name back into a refusal.
func dispatcherOf(record transfers.Request, name string) (string, string, error) {
	for _, entry := range record.Activity {
		if entry.Action != actionDispatch {
			continue
		}
		person := strings.TrimSpace(entry.Actor.DisplayName)
		if person == "" {
			person = strings.TrimSpace(entry.Actor.Username)
		}
		if person == "" || strings.TrimSpace(entry.LocationName) == "" {
			return "", "", invalidWith(ErrNoDispatcher,
				"la transferencia %s tiene un despacho sin persona o sin sucursal", name)
		}
		return person, entry.LocationName, nil
	}
	return "", "", invalidWith(ErrNoDispatcher,
		"la transferencia %s no registra quién la despachó", name)
}

// lineOf composes one printed row from the identity the store published. The identity is drawn
// exactly as the proforma draws it -- a battery as its brand and model plus "capacity Ah ·
// polarity", an other product as its name plus its field summary -- because the two papers are
// the same family and the same catalogue.
func lineOf(item transfers.Item) (Line, error) {
	name, detail := identity(item)
	if name == "" {
		return Line{}, errors.New("producto vacío")
	}
	if item.Quantity < 1 {
		return Line{}, fmt.Errorf("cantidad %d menor que 1", item.Quantity)
	}
	var kind LineKind
	switch item.Kind {
	case catalog.BatteryKind:
		kind = BatteryLine
	case catalog.OtherKind:
		kind = OtherLine
	default:
		return Line{}, fmt.Errorf("tipo de producto desconocido %q", string(item.Kind))
	}
	return Line{ProductName: name, Detail: detail, Kind: kind, Quantity: item.Quantity}, nil
}

// identity renders the two lines of a row: the name and the detail. A name and a detail are never
// empty in this catalogue, so a product without fields prints its own name as its detail.
func identity(item transfers.Item) (string, string) {
	name := strings.TrimSpace(item.Name)
	detail := strings.TrimSpace(item.Detail)
	if battery := item.Battery; battery != nil {
		if name == "" {
			name = catalog.BatteryName(battery.Brand, battery.Model)
		}
		if detail == "" {
			detail = catalog.BatteryDetail(battery.Capacity, battery.Polarity)
		}
	}
	if detail == "" {
		detail = name
	}
	return name, detail
}

// transferKind reads the kind of the transfer in the words of the paper.
func transferKind(kind transfers.Kind) (Kind, bool) {
	switch kind {
	case transfers.RequestStock:
		return RequestStockKind, true
	case transfers.SendToWarehouse:
		return SendToWarehouseKind, true
	case transfers.DirectShipment:
		return DirectShipmentKind, true
	}
	return "", false
}

// reference names the transfer in an error message, before the document exists.
func reference(record transfers.Request) string {
	if name := strings.TrimSpace(record.Reference); name != "" {
		return name
	}
	return fmt.Sprintf("#%d", record.ID)
}

const maxInt64 = int64(^uint64(0) >> 1)

func invalid(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrInvalidAct, fmt.Sprintf(format, args...))
}

// invalidWith refuses a document because of base, and still reports it as an invalid act, so a
// caller checks either the specific refusal or the family it belongs to.
func invalidWith(base error, format string, args ...any) error {
	return fmt.Errorf("%w: %w: %s", ErrInvalidAct, base, fmt.Sprintf(format, args...))
}

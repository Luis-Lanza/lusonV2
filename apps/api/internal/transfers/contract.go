// Package transfers persists immutable requests and their owned stock lifecycle.
package transfers

import (
	"crypto/sha256"
	"encoding/binary"
	"errors"
	"math"
	"regexp"
	"sort"
	"time"

	"luson/api/internal/auth"
	"luson/api/internal/catalog"
)

type Kind string

const (
	RequestStock    Kind = "request_stock"
	SendToWarehouse Kind = "send_to_warehouse"
	DirectShipment  Kind = "direct_shipment"
)

var (
	ErrForbidden         = errors.New("transfer forbidden")
	ErrInvalid           = errors.New("invalid transfer request")
	ErrNotFound          = errors.New("transfer not found")
	ErrInsufficientStock = errors.New("insufficient transfer stock")
	ErrRetryConflict     = errors.New("transfer retry conflict")
	ErrDecisionConflict  = errors.New("transfer decision conflict")
	ErrBranchFrozen      = errors.New("the branch has an open account settlement and cannot operate")
	ErrUnavailable       = errors.New("transfer store unavailable")
)

type Line struct {
	VariantID int64
	Quantity  int64
}
type CreateInput struct {
	Kind           Kind
	CounterpartyID int
	RetryKey       string
	Items          []Line
}
type Intent struct {
	CreatorID, OriginID, DestinationID, ApproverID int
	Kind                                           Kind
	RetryKey                                       string
	Items                                          []Line
	Fingerprint                                    [32]byte
}
type Location struct {
	ID   int
	Name string
}
type Item struct {
	// A line is one variant identity, never a battery shape: the shared catalogue
	// identity every other surface reads, plus the quantity this document carries.
	catalog.Identity
	Quantity int64
}

// NewItem composes one published line from the identity of its variant.
func NewItem(identity catalog.Identity, quantity int64) Item {
	return Item{Identity: identity, Quantity: quantity}
}

type Request struct {
	Activity                               []Activity `json:"activity,omitempty"`
	ID                                     int64
	Reference                              string
	Kind                                   Kind
	Status                                 string
	Creator, Origin, Destination, Approver Location
	CreatedAt                              time.Time
	DecisionLocationID                     *int
	DecidedAt                              *time.Time
	DispatchLocationID                     *int
	DispatchedAt                           *time.Time
	Items                                  []Item
	ReceiptLocationID                      *int
	ReceivedAt                             *time.Time
	Receipt                                *Receipt
	CancellationLocationID                 *int
	CancelledAt                            *time.Time
}
type CreateResult struct {
	Request  Request
	Replayed bool
}

// CatalogueKind is the kind of the catalogue entries this document names. It is
// derived from the document's own lines on every read and never stored: the one
// kind they all name, or empty exactly when they disagree. Each line still
// renders by its own identity, so no reader has to choose one shape.
func (r Request) CatalogueKind() catalog.Kind {
	kind := catalog.Kind("")
	for _, item := range r.Items {
		if kind == "" {
			kind = item.Kind
			continue
		}
		if item.Kind != kind {
			return ""
		}
	}
	return kind
}

var retryKeyPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{16,128}$`)

func assigned(actor auth.Identity) bool {
	return actor.AccountID > 0 && actor.Location.ID >= 1 && actor.Location.ID <= math.MaxInt16 &&
		(actor.AccountID == 1) == (actor.Location.ID == 1) && !actor.MustChangePassword
}

// Validate derives direction only from the trusted authenticated identity. It
// rejects duplicate variants before sorting a copy, never modifies the cart,
// and never adds quantities across lines (their sum could overflow int64).
// pendingWarehouseHold is the one direction whose origin is the Almacén while
// the request is still pending: a branch asks the warehouse for stock. It owns
// its active reservation before approval; every other direction reserves later.
func pendingWarehouseHold(kind Kind, origin int) bool {
	return kind == RequestStock && origin == 1
}

// reservesAtCreation reports whether creation itself owns the whole cart's
// reservation: direct shipments and pending warehouse requests.
func reservesAtCreation(kind Kind, origin int) bool {
	return kind == DirectShipment || pendingWarehouseHold(kind, origin)
}

func Validate(actor auth.Identity, input CreateInput) (Intent, error) {
	if !assigned(actor) {
		return Intent{}, ErrForbidden
	}
	return locationIntent(actor.Location.ID, input)
}

// Canonical persisted payloads identify locations, not historical user accounts.
func locationIntent(creator int, input CreateInput) (Intent, error) {
	if creator < 1 || creator > math.MaxInt16 || (creator == 1 && input.Kind != DirectShipment) || (creator != 1 && input.Kind == DirectShipment) {
		return Intent{}, ErrForbidden
	}
	if !retryKeyPattern.MatchString(input.RetryKey) || len(input.Items) == 0 || len(input.Items) > 190 {
		return Intent{}, ErrInvalid
	}
	n := Intent{CreatorID: creator, Kind: input.Kind, RetryKey: input.RetryKey}
	switch input.Kind {
	case DirectShipment:
		if input.CounterpartyID < 2 || input.CounterpartyID > math.MaxInt16 {
			return Intent{}, ErrInvalid
		}
		n.OriginID, n.ApproverID = 1, 1
		n.DestinationID = input.CounterpartyID
	case RequestStock:
		if input.CounterpartyID < 1 || input.CounterpartyID > math.MaxInt16 || input.CounterpartyID == n.CreatorID {
			return Intent{}, ErrInvalid
		}
		n.OriginID = input.CounterpartyID
		n.DestinationID = n.CreatorID
		n.ApproverID = n.OriginID
	case SendToWarehouse:
		if input.CounterpartyID != 1 {
			return Intent{}, ErrInvalid
		}
		n.OriginID = n.CreatorID
		n.DestinationID = 1
		n.ApproverID = 1
	default:
		return Intent{}, ErrInvalid
	}
	seen := make(map[int64]bool, len(input.Items))
	for _, line := range input.Items {
		if line.VariantID < 1 || line.VariantID > math.MaxInt32 || line.Quantity < 1 || seen[line.VariantID] {
			return Intent{}, ErrInvalid
		}
		seen[line.VariantID] = true
	}
	n.Items = append([]Line(nil), input.Items...)
	sort.Slice(n.Items, func(i, j int) bool { return n.Items[i].VariantID < n.Items[j].VariantID })
	h := sha256.New()
	_, _ = h.Write([]byte("luson.pending/v1\x00" + string(n.Kind) + "\x00"))
	for _, value := range []int64{int64(n.CreatorID), int64(input.CounterpartyID), int64(len(n.Items))} {
		_ = binary.Write(h, binary.BigEndian, value)
	}
	for _, line := range n.Items {
		_ = binary.Write(h, binary.BigEndian, line.VariantID)
		_ = binary.Write(h, binary.BigEndian, line.Quantity)
	}
	copy(n.Fingerprint[:], h.Sum(nil))
	return n, nil
}

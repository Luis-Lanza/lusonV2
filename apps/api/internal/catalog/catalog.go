// Package catalog models the immutable source catalog and integer stock quantities.
package catalog

import (
	"bytes"
	"crypto/sha256"
	_ "embed"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"

	"luson/api/fixtures"
)

// locationsFile is the versioned locations file of a first installation: the one
// authority for which places exist at installation time, embedded beside the decoder
// so the seed, the importer and the tests read the same bytes and none of them can
// carry a literal of its own. The file is the source; this package is its reader.
//
//go:embed locations.json
var locationsFile []byte

// Decimal is a canonical positive decimal, never a binary float.
// The schema supports at most six integral and six fractional digits.
type Decimal string

var decimalPattern = regexp.MustCompile(`^[0-9]+(\.[0-9]{1,6})?$`)

func ParseDecimal(s string) (Decimal, error) {
	if !decimalPattern.MatchString(s) {
		return "", errors.New("capacity must be a positive decimal")
	}
	parts := strings.SplitN(s, ".", 2)
	whole := strings.TrimLeft(parts[0], "0")
	if whole == "" {
		whole = "0"
	}
	if len(whole) > 6 {
		return "", errors.New("capacity exceeds numeric precision")
	}
	fraction := ""
	if len(parts) == 2 {
		fraction = strings.TrimRight(parts[1], "0")
	}
	if whole == "0" && fraction == "" {
		return "", errors.New("capacity must be positive")
	}
	if fraction != "" {
		whole += "." + fraction
	}
	return Decimal(whole), nil
}
func (d *Decimal) UnmarshalJSON(data []byte) error {
	value, err := ParseDecimal(string(data))
	if err == nil {
		*d = value
	}
	return err
}
func (d Decimal) MarshalJSON() ([]byte, error) {
	value, err := ParseDecimal(string(d))
	if err != nil {
		return nil, err
	}
	return []byte(value), nil
}

// Entry is one catalogue entry of the versioned source: a battery (brand, model and
// capacity, with both branch suggested and wholesale source prices) or a complementary
// other product (name and branch suggested source price). Min prices are derived from
// the source price by the documented rule, never stored in the fixture.
type Entry struct {
	ID             int      `json:"id"`
	Kind           Kind     `json:"kind"`
	Brand          string   `json:"brand,omitempty"`
	Model          string   `json:"model,omitempty"`
	Capacity       Decimal  `json:"capacity_ah,omitempty"`
	Name           string   `json:"name,omitempty"`
	SuggestedPrice Decimal  `json:"suggested_price"`
	WholesalePrice *Decimal `json:"wholesale_price,omitempty"`
	Cells          []string `json:"cells"`
}

// Counts records the exact dataset the versioned fixture declares as provenance.
type Counts struct {
	Locations       int `json:"locations"`
	BatteryEntries  int `json:"battery_entries"`
	OtherEntries    int `json:"other_entries"`
	BatteryVariants int `json:"battery_variants"`
	OtherVariants   int `json:"other_variants"`
}

type Catalog struct {
	SourceSHA string   `json:"source_sha256"`
	Sheets    []string `json:"sheets"`
	Counts    Counts   `json:"counts"`
	Entries   []Entry  `json:"entries"`
}

const SourceSHA = "8d24a19582c733c663bab7f0efaf182dec6a7c554fea2d7943977cf48297d381"

const (
	batteryEntryCount = 76
	otherEntryCount   = 5
	brandCount        = 8
	priceFloorBs      = 5000 // 50.00 Bs in integer cents
)

var sourceSheets = []string{"PRECIOS", "INFORMACION DE SUCURSALES", "PRODUCTOS COMPLEMENTARIOS"}

var expectedCounts = Counts{
	Locations:       7,
	BatteryEntries:  batteryEntryCount,
	OtherEntries:    otherEntryCount,
	BatteryVariants: batteryEntryCount * 2,
	OtherVariants:   otherEntryCount,
}

// batteryBlocks are the source sheet's brand blocks: the merged brand cell and the data
// rows of that brand. It is the grid the fixture's cells must match, laid out exactly as
// the workbook PRECIOS sheet. Row 16, 29, 41, 47, 55, 69 and 80 carry a block header.
var batteryBlocks = []struct{ start, end, brandRow int }{
	{4, 15, 4},
	{17, 28, 16},
	{30, 40, 29},
	{42, 46, 41},
	{48, 54, 47},
	{56, 68, 55},
	{70, 79, 69},
	{81, 86, 80},
}

func batteryCells() [][]string {
	cells := make([][]string, 0, batteryEntryCount)
	for _, block := range batteryBlocks {
		for row := block.start; row <= block.end; row++ {
			cells = append(cells, []string{
				"B" + strconv.Itoa(block.brandRow),
				"C" + strconv.Itoa(row),
				"D" + strconv.Itoa(row),
			})
		}
	}
	return cells
}

func Load() (Catalog, error) { return Decode(fixtures.Catalog) }
func Decode(data []byte) (Catalog, error) {
	var c Catalog
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&c); err != nil {
		return c, fmt.Errorf("invalid catalog: %w", err)
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return c, errors.New("trailing catalog content")
	}
	if err := validateCatalog(c); err != nil {
		return c, err
	}
	return c, nil
}

// validateCatalog restates the versioned fixture's provenance, counts and source shape
// for both the embedded file and a source assembled in memory.
func validateCatalog(c Catalog) error {
	if c.SourceSHA != SourceSHA || !sameStrings(c.Sheets, sourceSheets) || c.Counts != expectedCounts {
		return errors.New("invalid catalog provenance or counts")
	}
	if len(c.Entries) != batteryEntryCount+otherEntryCount {
		return errors.New("invalid catalog entry count")
	}
	wantBatteryCells := batteryCells()
	brands := map[string]bool{}
	pairs := map[string]bool{}
	names := map[string]bool{}
	batteries, others := 0, 0
	for i, e := range c.Entries {
		if e.ID != i+1 {
			return errors.New("invalid catalog entry identity")
		}
		switch e.Kind {
		case BatteryKind:
			if batteries >= batteryEntryCount {
				return errors.New("invalid battery count")
			}
			if e.Brand == "" || e.Model == "" || e.Name != "" ||
				strings.TrimSpace(e.Brand) != e.Brand || strings.TrimSpace(e.Model) != e.Model {
				return errors.New("invalid battery entry")
			}
			if _, err := ParseDecimal(string(e.Capacity)); err != nil {
				return err
			}
			if len(e.Cells) != 3 || strings.Join(e.Cells, ",") != strings.Join(wantBatteryCells[batteries], ",") {
				return errors.New("invalid battery source cells")
			}
			if e.WholesalePrice == nil {
				return errors.New("battery entry without wholesale price")
			}
			if _, err := e.MinPriceText(); err != nil {
				return err
			}
			if _, err := e.SuggestedPriceText(); err != nil {
				return err
			}
			if _, err := e.WholesalePriceText(); err != nil {
				return err
			}
			key := e.Brand + "\x00" + e.Model
			if pairs[key] {
				return errors.New("duplicate battery entry")
			}
			pairs[key] = true
			brands[e.Brand] = true
			batteries++
		case OtherKind:
			if others >= otherEntryCount {
				return errors.New("invalid other product count")
			}
			if e.Name == "" || strings.TrimSpace(e.Name) != e.Name || e.Brand != "" || e.Model != "" || e.Capacity != "" || e.WholesalePrice != nil {
				return errors.New("invalid complementary product entry")
			}
			row := 8 + others
			wantCells := []string{"C" + strconv.Itoa(row), "D" + strconv.Itoa(row), "D6"}
			if len(e.Cells) != 3 || strings.Join(e.Cells, ",") != strings.Join(wantCells, ",") {
				return errors.New("invalid complementary product source cells")
			}
			if _, err := e.MinPriceText(); err != nil {
				return err
			}
			if _, err := e.SuggestedPriceText(); err != nil {
				return err
			}
			lowered := strings.ToLower(e.Name)
			if names[lowered] {
				return errors.New("duplicate complementary product")
			}
			names[lowered] = true
			others++
		default:
			return errors.New("invalid catalog entry kind")
		}
	}
	if batteries != batteryEntryCount || others != otherEntryCount || len(brands) != brandCount {
		return errors.New("invalid catalog counts or brands")
	}
	return nil
}

func sameStrings(a, b []string) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func cellRefs(group string, row int) []string {
	refs := []string{}
	for _, col := range group {
		refs = append(refs, string(col)+strconv.Itoa(row))
	}
	return refs
}

var pricePattern = regexp.MustCompile(`^(0|[1-9][0-9]{0,9})(\.[0-9]{1,2})?$`)

// priceCents parses a canonical source price into integer cents: a positive Bs amount
// with at most two decimals and at most ten integral digits, the numeric(12,2) column.
func priceCents(value Decimal) (int64, error) {
	text := string(value)
	if !pricePattern.MatchString(text) {
		return 0, errors.New("invalid source price")
	}
	wholeText, fraction, _ := strings.Cut(text, ".")
	whole, err := strconv.ParseInt(wholeText, 10, 64)
	if err != nil {
		return 0, errors.New("invalid source price")
	}
	for len(fraction) < 2 {
		fraction += "0"
	}
	cents := int64(0)
	if len(fraction) == 2 {
		cents, err = strconv.ParseInt(fraction, 10, 64)
		if err != nil {
			return 0, errors.New("invalid source price")
		}
	}
	total := whole*100 + cents
	if total <= 0 {
		return 0, errors.New("source price must be positive")
	}
	return total, nil
}

func formatCents(cents int64) string {
	return fmt.Sprintf("%d.%02d", cents/100, cents%100)
}

// SuggestedPriceText is the branch suggested price of the entry as canonical two-decimal
// money.
func (e Entry) SuggestedPriceText() (string, error) {
	cents, err := priceCents(e.SuggestedPrice)
	if err != nil {
		return "", err
	}
	return formatCents(cents), nil
}

// MinPriceText is the branch minimum price: for a battery the suggested price minus 50
// Bs, and for an other product the same listed suggested price.
func (e Entry) MinPriceText() (string, error) {
	cents, err := priceCents(e.SuggestedPrice)
	if err != nil {
		return "", err
	}
	if e.Kind == BatteryKind {
		cents -= priceFloorBs
	}
	if cents <= 0 {
		return "", errors.New("branch minimum price must be positive")
	}
	return formatCents(cents), nil
}

// WholesalePriceText is the battery's wholesale source price as canonical two-decimal
// money. Only a battery carries one.
func (e Entry) WholesalePriceText() (string, error) {
	if e.Kind != BatteryKind || e.WholesalePrice == nil {
		return "", errors.New("only a battery has a wholesale price")
	}
	cents, err := priceCents(*e.WholesalePrice)
	if err != nil {
		return "", err
	}
	return formatCents(cents), nil
}

type Balance struct{ Existing, Reserved int64 }

func (b Balance) Available() (int64, error) {
	if b.Existing < 0 || b.Reserved < 0 || b.Reserved > b.Existing {
		return 0, errors.New("invalid stock quantities")
	}
	return b.Existing - b.Reserved, nil
}

type Polarity string

const (
	Left  Polarity = "L"
	Right Polarity = "R"
)

type Variant struct {
	ID, CatalogID int
	// Polarity is L or R for a battery; an other product's single variant carries none
	// (the empty value here, inserted as SQL NULL).
	Polarity Polarity
}

// Location is one place a first installation starts with. The schema numbers them:
// the warehouse is identity 1 and a branch is every identity after it.
type Location struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
}

// firstInstallationLocations is how many places a first installation declares: the
// warehouse and the six branches (migration 014 admits the warehouse identity and any
// positive branch identity). A later branch is allocated by `create_branch_funded`,
// never by editing this file.
const firstInstallationLocations = 7

// Source is the one versioned source a first installation is built from: the catalog,
// the locations and the staff/commission fixture, decoded and validated together. The
// local-trial seed and the production importer both read it, so the two procedures can
// never disagree about which batteries and which places an installation starts with.
type Source struct {
	Catalog   Catalog
	Locations []Location
	Staff     Staff
}

// LoadSource reads the embedded source: the catalog first, then the locations, then the
// staff and commission fixture. Every file is validated before a connection is opened.
func LoadSource() (Source, error) {
	source, err := Load()
	if err != nil {
		return Source{}, err
	}
	locations, err := LoadLocations()
	if err != nil {
		return Source{}, err
	}
	staff, err := LoadStaff()
	if err != nil {
		return Source{}, err
	}
	return Source{source, locations, staff}, nil
}

// Validate restates the file's rules for a source assembled in memory, so a caller cannot
// hand a procedure a source the versioned file would refuse: the identities the schema
// numbers, each once, in identity order, the catalog of this repository's source and the
// staff and commission fixture of its workbook sheet.
// The whole file is validated by Decode, DecodeLocations and DecodeStaff; this is the part
// a value can be asked, and the schema keeps its own half of the rules.
func (s Source) Validate() error {
	if err := validateLocations(s.Locations); err != nil {
		return err
	}
	if err := validateStaff(s.Staff); err != nil {
		return err
	}
	if s.Catalog.SourceSHA != SourceSHA || len(s.Catalog.Entries) == 0 {
		return errors.New("invalid catalog source")
	}
	return validateCatalog(s.Catalog)
}

// FixtureSHA256 is the digest of the embedded catalog bytes, the fingerprint an
// initialized database records beside the source SHA of the spreadsheet.
func FixtureSHA256() string {
	sum := sha256.Sum256(fixtures.Catalog)
	return hex.EncodeToString(sum[:])
}

// LoadLocations reads the embedded, versioned locations file.
func LoadLocations() ([]Location, error) { return DecodeLocations(locationsFile) }

// DecodeLocations validates a locations file. A first installation is exactly the
// identities the schema numbers, each once, in identity order and with a name each;
// a missing, repeated, displaced or unnamed place is refused here, before a row
// exists. The file never names a branch's money or its directory entry: it states
// which places exist, nothing else.
func DecodeLocations(data []byte) ([]Location, error) {
	var file struct {
		Locations []Location `json:"locations"`
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&file); err != nil {
		return nil, fmt.Errorf("invalid locations: %w", err)
	}
	if err := decoder.Decode(new(any)); err != io.EOF {
		return nil, errors.New("trailing locations content")
	}
	if err := validateLocations(file.Locations); err != nil {
		return nil, err
	}
	return file.Locations, nil
}

// validateLocations is the one rule for which places a first installation declares, used
// by the file decoder and by a source assembled in memory.
func validateLocations(locations []Location) error {
	if len(locations) != firstInstallationLocations {
		return errors.New("invalid locations count")
	}
	names := map[string]bool{}
	for i, location := range locations {
		// Identity order, not merely distinct identities: the private account CLI
		// prompts in the file's order and assigns location i+1 to entry i.
		if location.ID != i+1 {
			return errors.New("invalid locations identity")
		}
		if location.Name == "" || strings.TrimSpace(location.Name) != location.Name || names[location.Name] {
			return errors.New("invalid or duplicate locations name")
		}
		names[location.Name] = true
	}
	return nil
}

// Locations is the must form of LoadLocations for generated tests and callers that
// cannot report an error. Every installation path reports it instead.
func Locations() []Location {
	locations, err := LoadLocations()
	if err != nil {
		panic("invalid embedded locations: " + err.Error())
	}
	return locations
}
func (c Catalog) Variants() []Variant {
	result := make([]Variant, 0, len(c.Entries)*2)
	nextID := 1
	for _, e := range c.Entries {
		if e.Kind == OtherKind {
			result = append(result, Variant{nextID, e.ID, ""})
			nextID++
			continue
		}
		for _, p := range []Polarity{Left, Right} {
			result = append(result, Variant{nextID, e.ID, p})
			nextID++
		}
	}
	return result
}

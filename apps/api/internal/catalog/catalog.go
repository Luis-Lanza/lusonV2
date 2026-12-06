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

type Entry struct {
	ID       int      `json:"id"`
	Brand    string   `json:"brand"`
	Model    string   `json:"model"`
	Capacity Decimal  `json:"capacity_ah"`
	Cells    []string `json:"cells"`
}
type Catalog struct {
	SourceSHA        string     `json:"source_sha256"`
	Sheet            string     `json:"sheet"`
	NonemptyTriplets int        `json:"nonempty_triplets"`
	ExcludedHeaders  [][]string `json:"excluded_headers"`
	Entries          []Entry    `json:"entries"`
}

const SourceSHA = "b48e97ce1abf24304951831cc07498098391a12c3587cda6448fa7aea8faeacf"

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
	if c.SourceSHA != SourceSHA || c.Sheet != "baae de datos" || c.NonemptyTriplets != 101 || len(c.ExcludedHeaders) != 6 || len(c.Entries) != 95 {
		return c, errors.New("invalid catalog provenance or counts")
	}
	groups := []string{"BCD", "FGH", "JKL", "NOP"}
	expected := [][]string{}
	for _, row := range []int{22, 31} {
		for i, g := range groups {
			if row == 31 && i > 1 {
				break
			}
			expected = append(expected, cellRefs(g, row))
		}
	}
	for i, refs := range expected {
		if strings.Join(refs, ",") != strings.Join(c.ExcludedHeaders[i], ",") {
			return c, errors.New("invalid header provenance")
		}
	}
	brands := map[string]bool{}
	pairs := map[string]bool{}
	cells := map[string]bool{}
	for i, e := range c.Entries {
		if e.ID != i+1 || e.Brand == "" || e.Model == "" || len(e.Cells) != 3 {
			return c, errors.New("invalid catalog entry")
		}
		if _, err := ParseDecimal(string(e.Capacity)); err != nil {
			return c, err
		}
		valid := false
		for _, g := range groups {
			for row := 5; row <= 42; row++ {
				if row == 22 || row == 31 {
					continue
				}
				if strings.Join(e.Cells, ",") == strings.Join(cellRefs(g, row), ",") {
					valid = true
				}
			}
		}
		key := e.Brand + "\x00" + e.Model
		if !valid || pairs[key] || cells[e.Cells[0]] {
			return c, errors.New("invalid or duplicate source entry")
		}
		brands[e.Brand] = true
		pairs[key] = true
		cells[e.Cells[0]] = true
	}
	if len(brands) != 11 {
		return c, errors.New("invalid brand count")
	}
	return c, nil
}
func cellRefs(group string, row int) []string {
	refs := []string{}
	for _, col := range group {
		refs = append(refs, string(col)+strconv.Itoa(row))
	}
	return refs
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
	Polarity      Polarity
}

// Location is one place a first installation starts with. The schema numbers them:
// the warehouse is identity 1 and a branch is every identity after it.
type Location struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
}

// firstInstallationLocations is how many places a first installation declares: the
// warehouse and the two branches the schema admits at installation time
// (migration 001 admits identities 1..3). A later branch is allocated by
// `create_branch_funded`, never by editing this file.
const firstInstallationLocations = 3

// Source is the one versioned source a first installation is built from: the catalog
// and the locations, decoded and validated together. The local-trial seed and the
// production importer both read it, so the two procedures can never disagree about
// which batteries and which places an installation starts with.
type Source struct {
	Catalog   Catalog
	Locations []Location
}

// LoadSource reads the embedded source: the catalog first, then the locations.
func LoadSource() (Source, error) {
	source, err := Load()
	if err != nil {
		return Source{}, err
	}
	locations, err := LoadLocations()
	if err != nil {
		return Source{}, err
	}
	return Source{source, locations}, nil
}

// Validate restates the file's rules for a source assembled in memory, so a caller cannot
// hand a procedure a source the versioned file would refuse: the identities the schema
// numbers, each once, in identity order, and the catalog of this repository's source.
// The whole file is validated by Decode and DecodeLocations; this is the part a value
// can be asked, and the schema keeps its own half of the rules.
func (s Source) Validate() error {
	if err := validateLocations(s.Locations); err != nil {
		return err
	}
	if s.Catalog.SourceSHA != SourceSHA || len(s.Catalog.Entries) == 0 {
		return errors.New("invalid catalog source")
	}
	for i, entry := range s.Catalog.Entries {
		if entry.ID != i+1 || entry.Brand == "" || entry.Model == "" {
			return errors.New("invalid catalog entry identity")
		}
	}
	return nil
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
	for _, e := range c.Entries {
		for i, p := range []Polarity{Left, Right} {
			result = append(result, Variant{(e.ID-1)*2 + i + 1, e.ID, p})
		}
	}
	return result
}

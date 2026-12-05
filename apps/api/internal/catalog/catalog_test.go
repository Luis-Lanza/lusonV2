package catalog

import (
	"bytes"
	"luson/api/fixtures"
	"reflect"
	"testing"
)

func TestExactCatalog(t *testing.T) {
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Entries) != 95 || c.NonemptyTriplets != 101 || len(c.ExcludedHeaders) != 6 {
		t.Fatalf("wrong source counts: %+v", c)
	}
	brands := map[string]bool{}
	fractional := map[string]string{}
	for _, e := range c.Entries {
		brands[e.Brand] = true
		if e.Capacity == "6.5" {
			fractional[e.Brand] = e.Model
		}
	}
	if len(brands) != 11 || fractional["TOYO_MOTO"] != "12N6,5_3B" || fractional["ULTRON_MOTO"] != "YB6,5_BS" {
		t.Fatal("source spelling or decimals changed")
	}
	if c.SourceSHA != "b48e97ce1abf24304951831cc07498098391a12c3587cda6448fa7aea8faeacf" || c.Sheet != "baae de datos" {
		t.Fatal("wrong provenance")
	}
}
func TestDecimal(t *testing.T) {
	for _, s := range []string{"6.5", "35", "0.1", "0006.500"} {
		d, err := ParseDecimal(s)
		if err != nil || d == "" {
			t.Fatalf("%q: %v", s, err)
		}
	}
	d, _ := ParseDecimal("0006.500")
	if d != "6.5" {
		t.Fatal(d)
	}
	for _, s := range []string{"", "0", "-1", "NaN", "Infinity", "6,5", "1e3", "1.1234567", ".5", "1."} {
		if _, err := ParseDecimal(s); err == nil {
			t.Fatalf("accepted %q", s)
		}
	}
}
func TestBalance(t *testing.T) {
	for _, b := range []Balance{{0, 0}, {10, 4}, {9, 9}} {
		n, err := b.Available()
		if err != nil || n != b.Existing-b.Reserved {
			t.Fatalf("%+v: %v", b, err)
		}
	}
	for _, b := range []Balance{{-1, 0}, {1, -1}, {2, 3}} {
		if _, err := b.Available(); err == nil {
			t.Fatalf("accepted %+v", b)
		}
	}
}

// theThreeLocations is the first installation's places as the schema numbers them:
// the warehouse and the two branches of migration 001. Every other test here compares
// against the versioned file, never against this expectation, so a renamed file is a
// failed decode instead of a silent second copy.
func theThreeLocations() []Location {
	return []Location{{ID: 1, Name: "Almacén"}, {ID: 2, Name: "Sucursal A"}, {ID: 3, Name: "Sucursal B"}}
}

// The locations of a first installation are a versioned file, so the seed and the
// importer read the same bytes and neither of them can carry a literal of its own.
func TestLocationsSource(t *testing.T) {
	locations, err := LoadLocations()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(locations, theThreeLocations()) {
		t.Fatalf("versioned locations: %v", locations)
	}
	// The must form generated tests already use reads the same file, so it cannot
	// drift into a second copy of the values.
	if !reflect.DeepEqual(Locations(), theThreeLocations()) {
		t.Fatalf("must form: %v", Locations())
	}
	source, err := LoadSource()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(source.Locations, theThreeLocations()) || len(source.Catalog.Entries) != 95 || source.Catalog.SourceSHA != SourceSHA {
		t.Fatal("the one source must carry the catalog and the locations together")
	}
}

// The file is the authority: an edited file answers with its own names, which a Go
// literal could never do.
func TestLocationsFileIsTheAuthority(t *testing.T) {
	if !bytes.Contains(locationsFile, []byte("Sucursal A")) {
		t.Fatal("the versioned file must state the branch it is edited in this test")
	}
	edited := bytes.Replace(locationsFile, []byte("Sucursal A"), []byte("Sucursal Z"), 1)
	locations, err := DecodeLocations(edited)
	if err != nil {
		t.Fatal(err)
	}
	if locations[1].ID != 2 || locations[1].Name != "Sucursal Z" {
		t.Fatalf("the answer must come from the file: %v", locations)
	}
}

// A first installation is exactly the identities the schema numbers, each once, in
// identity order and with a name each. Anything else is refused before a row exists.
func TestLocationsRefusals(t *testing.T) {
	for _, c := range []struct{ name, data string }{
		{"empty file", ""},
		{"malformed", `{"locations":[`},
		{"trailing content", `{"locations":[{"id":1,"name":"Almacén"},{"id":2,"name":"Sucursal A"},{"id":3,"name":"Sucursal B"}]} {}`},
		{"not an object", `[]`},
		{"null locations", `{"locations":null}`},
		{"missing key", `{}`},
		{"unknown field", `{"locations":[{"id":1,"name":"Almacén"},{"id":2,"name":"Sucursal A"},{"id":3,"name":"Sucursal B"}],"imported_at":"2026-12-05"}`},
		{"unknown entry field", `{"locations":[{"id":1,"name":"Almacén","note":"x"},{"id":2,"name":"Sucursal A"},{"id":3,"name":"Sucursal B"}]}`},
		{"missing location", `{"locations":[{"id":1,"name":"Almacén"},{"id":2,"name":"Sucursal A"}]}`},
		{"four locations", `{"locations":[{"id":1,"name":"Almacén"},{"id":2,"name":"Sucursal A"},{"id":3,"name":"Sucursal B"},{"id":4,"name":"Sucursal C"}]}`},
		{"repeated identity", `{"locations":[{"id":1,"name":"Almacén"},{"id":1,"name":"Sucursal A"},{"id":3,"name":"Sucursal B"}]}`},
		{"displaced identity", `{"locations":[{"id":1,"name":"Almacén"},{"id":3,"name":"Sucursal B"},{"id":2,"name":"Sucursal A"}]}`},
		{"zero identity", `{"locations":[{"id":0,"name":"Almacén"},{"id":2,"name":"Sucursal A"},{"id":3,"name":"Sucursal B"}]}`},
		{"duplicate name", `{"locations":[{"id":1,"name":"Almacén"},{"id":2,"name":"Almacén"},{"id":3,"name":"Sucursal B"}]}`},
		{"empty name", `{"locations":[{"id":1,"name":""},{"id":2,"name":"Sucursal A"},{"id":3,"name":"Sucursal B"}]}`},
		{"padded name", `{"locations":[{"id":1,"name":" Almácen"},{"id":2,"name":"Sucursal A"},{"id":3,"name":"Sucursal B"}]}`},
		{"fractional identity", `{"locations":[{"id":1.5,"name":"Almacén"},{"id":2,"name":"Sucursal A"},{"id":3,"name":"Sucursal B"}]}`},
	} {
		t.Run(c.name, func(t *testing.T) {
			if _, err := DecodeLocations([]byte(c.data)); err == nil {
				t.Fatalf("accepted %s", c.name)
			}
		})
	}
}

func TestInvalidProvenance(t *testing.T) {
	for _, pair := range [][2]string{{"baae de datos", "wrong sheet"}, {"b48e97ce1abf24304951831cc07498098391a12c3587cda6448fa7aea8faeacf", "bad"}, {"\"B5\"", "\"B999\""}, {"\"capacity_ah\": 35", "\"capacity_ah\": 0"}} {
		corrupted := bytes.Replace(fixtures.Catalog, []byte(pair[0]), []byte(pair[1]), 1)
		if _, err := Decode(corrupted); err == nil {
			t.Fatalf("accepted corrupted %s", pair[0])
		}
	}
}

package catalog

import (
	"bytes"
	"encoding/json"
	"fmt"
	"luson/api/fixtures"
	"reflect"
	"strconv"
	"strings"
	"testing"
)

// fixtureCatalog is a local view of the versioned fixture JSON, so the test pins
// every source value without sharing the implementation's decoder. It also keeps the
// expected shape of the fixture explicit.
type fixtureCatalog struct {
	SourceSHA string   `json:"source_sha256"`
	Sheets    []string `json:"sheets"`
	Counts    struct {
		Locations       int `json:"locations"`
		BatteryEntries  int `json:"battery_entries"`
		OtherEntries    int `json:"other_entries"`
		BatteryVariants int `json:"battery_variants"`
		OtherVariants   int `json:"other_variants"`
	} `json:"counts"`
	Entries []fixtureEntry `json:"entries"`
}

type fixtureEntry struct {
	ID             int          `json:"id"`
	Kind           string       `json:"kind"`
	Brand          string       `json:"brand"`
	Model          string       `json:"model"`
	Capacity       json.Number  `json:"capacity_ah"`
	Name           string       `json:"name"`
	SuggestedPrice json.Number  `json:"suggested_price"`
	WholesalePrice *json.Number `json:"wholesale_price"`
	Cells          []string     `json:"cells"`
}

type expectedBattery struct {
	id        int
	brand     string
	model     string
	capacity  string
	suggested string
	wholesale string
	cells     []string
}

// The complete source table of sheet PRECIOS, verbatim trimmed, in source order.
func theBatteries() []expectedBattery {
	return []expectedBattery{
		{id: 1, brand: "TOYO", model: "NS40ZL", capacity: "40", suggested: "700", wholesale: "540", cells: []string{"B4", "C4", "D4"}},
		{id: 2, brand: "TOYO", model: "NS60L", capacity: "45", suggested: "750", wholesale: "640", cells: []string{"B4", "C5", "D5"}},
		{id: 3, brand: "TOYO", model: "BT50L", capacity: "50", suggested: "750", wholesale: "640", cells: []string{"B4", "C6", "D6"}},
		{id: 4, brand: "TOYO", model: "BT54L", capacity: "54", suggested: "800", wholesale: "655", cells: []string{"B4", "C7", "D7"}},
		{id: 5, brand: "TOYO", model: "N50ZL", capacity: "60", suggested: "850", wholesale: "735", cells: []string{"B4", "C8", "D8"}},
		{id: 6, brand: "TOYO", model: "NS70L", capacity: "65", suggested: "900", wholesale: "791", cells: []string{"B4", "C9", "D9"}},
		{id: 7, brand: "TOYO", model: "BT70", capacity: "70", suggested: "900", wholesale: "696", cells: []string{"B4", "C10", "D10"}},
		{id: 8, brand: "TOYO", model: "N70", capacity: "70", suggested: "950", wholesale: "847", cells: []string{"B4", "C11", "D11"}},
		{id: 9, brand: "TOYO", model: "90D31", capacity: "90", suggested: "1100", wholesale: "955", cells: []string{"B4", "C12", "D12"}},
		{id: 10, brand: "TOYO", model: "N100", capacity: "100", suggested: "1300", wholesale: "1132", cells: []string{"B4", "C13", "D13"}},
		{id: 11, brand: "TOYO", model: "N120", capacity: "120", suggested: "1500", wholesale: "1382", cells: []string{"B4", "C14", "D14"}},
		{id: 12, brand: "TOYO", model: "N150", capacity: "150", suggested: "1800", wholesale: "1578", cells: []string{"B4", "C15", "D15"}},
		{id: 13, brand: "VOLTA", model: "NS40ZL", capacity: "40", suggested: "600", wholesale: "503", cells: []string{"B16", "C17", "D17"}},
		{id: 14, brand: "VOLTA", model: "NS60L", capacity: "45", suggested: "650", wholesale: "583", cells: []string{"B16", "C18", "D18"}},
		{id: 15, brand: "VOLTA", model: "BT45L", capacity: "50", suggested: "650", wholesale: "583", cells: []string{"B16", "C19", "D19"}},
		{id: 16, brand: "VOLTA", model: "BT54L", capacity: "54", suggested: "700", wholesale: "591", cells: []string{"B16", "C20", "D20"}},
		{id: 17, brand: "VOLTA", model: "N50ZL", capacity: "60", suggested: "750", wholesale: "672", cells: []string{"B16", "C21", "D21"}},
		{id: 18, brand: "VOLTA", model: "NS70L", capacity: "65", suggested: "800", wholesale: "730", cells: []string{"B16", "C22", "D22"}},
		{id: 19, brand: "VOLTA", model: "BT70", capacity: "70", suggested: "800", wholesale: "730", cells: []string{"B16", "C23", "D23"}},
		{id: 20, brand: "VOLTA", model: "N70", capacity: "70", suggested: "850", wholesale: "768", cells: []string{"B16", "C24", "D24"}},
		{id: 21, brand: "VOLTA", model: "80D31", capacity: "90", suggested: "950", wholesale: "868", cells: []string{"B16", "C25", "D25"}},
		{id: 22, brand: "VOLTA", model: "N100", capacity: "100", suggested: "1200", wholesale: "994", cells: []string{"B16", "C26", "D26"}},
		{id: 23, brand: "VOLTA", model: "N120", capacity: "120", suggested: "1400", wholesale: "1270", cells: []string{"B16", "C27", "D27"}},
		{id: 24, brand: "VOLTA", model: "N150", capacity: "150", suggested: "1700", wholesale: "1418", cells: []string{"B16", "C28", "D28"}},
		{id: 25, brand: "HIBRID", model: "NS40ZL", capacity: "40", suggested: "650", wholesale: "503", cells: []string{"B29", "C30", "D30"}},
		{id: 26, brand: "HIBRID", model: "NS60L", capacity: "45", suggested: "780", wholesale: "583", cells: []string{"B29", "C31", "D31"}},
		{id: 27, brand: "HIBRID", model: "BT54L", capacity: "54", suggested: "700", wholesale: "591", cells: []string{"B29", "C32", "D32"}},
		{id: 28, brand: "HIBRID", model: "N50ZL", capacity: "60", suggested: "800", wholesale: "672", cells: []string{"B29", "C33", "D33"}},
		{id: 29, brand: "HIBRID", model: "NS70L", capacity: "65", suggested: "850", wholesale: "730", cells: []string{"B29", "C34", "D34"}},
		{id: 30, brand: "HIBRID", model: "BT70", capacity: "70", suggested: "850", wholesale: "730", cells: []string{"B29", "C35", "D35"}},
		{id: 31, brand: "HIBRID", model: "N70", capacity: "70", suggested: "900", wholesale: "768", cells: []string{"B29", "C36", "D36"}},
		{id: 32, brand: "HIBRID", model: "80D31", capacity: "90", suggested: "1000", wholesale: "868", cells: []string{"B29", "C37", "D37"}},
		{id: 33, brand: "HIBRID", model: "N100", capacity: "100", suggested: "1250", wholesale: "994", cells: []string{"B29", "C38", "D38"}},
		{id: 34, brand: "HIBRID", model: "N120", capacity: "120", suggested: "1600", wholesale: "1270", cells: []string{"B29", "C39", "D39"}},
		{id: 35, brand: "HIBRID", model: "N150", capacity: "150", suggested: "1750", wholesale: "1418", cells: []string{"B29", "C40", "D40"}},
		{id: 36, brand: "GS", model: "NS60L", capacity: "45", suggested: "1050", wholesale: "950", cells: []string{"B41", "C42", "D42"}},
		{id: 37, brand: "GS", model: "N50ZL", capacity: "60", suggested: "1200", wholesale: "1050", cells: []string{"B41", "C43", "D43"}},
		{id: 38, brand: "GS", model: "NS70L", capacity: "65", suggested: "1300", wholesale: "1100", cells: []string{"B41", "C44", "D44"}},
		{id: 39, brand: "GS", model: "N70", capacity: "70", suggested: "1450", wholesale: "1220", cells: []string{"B41", "C45", "D45"}},
		{id: 40, brand: "GS", model: "N105", capacity: "105", suggested: "1550", wholesale: "1350", cells: []string{"B41", "C46", "D46"}},
		{id: 41, brand: "FM-POWER", model: "NS60L", capacity: "45", suggested: "600", wholesale: "532", cells: []string{"B47", "C48", "D48"}},
		{id: 42, brand: "FM-POWER", model: "BT54L", capacity: "54", suggested: "650", wholesale: "543", cells: []string{"B47", "C49", "D49"}},
		{id: 43, brand: "FM-POWER", model: "N50ZL", capacity: "60", suggested: "700", wholesale: "612", cells: []string{"B47", "C50", "D50"}},
		{id: 44, brand: "FM-POWER", model: "NS70L", capacity: "65", suggested: "750", wholesale: "649", cells: []string{"B47", "C51", "D51"}},
		{id: 45, brand: "FM-POWER", model: "N70", capacity: "70", suggested: "800", wholesale: "698", cells: []string{"B47", "C52", "D52"}},
		{id: 46, brand: "FM-POWER", model: "N80", capacity: "80", suggested: "850", wholesale: "776", cells: []string{"B47", "C53", "D53"}},
		{id: 47, brand: "FM-POWER", model: "150", capacity: "150", suggested: "1500", wholesale: "1350", cells: []string{"B47", "C54", "D54"}},
		{id: 48, brand: "CAR BATTERY", model: "NS40ZL", capacity: "40", suggested: "600", wholesale: "488", cells: []string{"B55", "C56", "D56"}},
		{id: 49, brand: "CAR BATTERY", model: "NS60L", capacity: "45", suggested: "650", wholesale: "578", cells: []string{"B55", "C57", "D57"}},
		{id: 50, brand: "CAR BATTERY", model: "BT45L", capacity: "50", suggested: "650", wholesale: "578", cells: []string{"B55", "C58", "D58"}},
		{id: 51, brand: "CAR BATTERY", model: "BT54L", capacity: "54", suggested: "700", wholesale: "586", cells: []string{"B55", "C59", "D59"}},
		{id: 52, brand: "CAR BATTERY", model: "N50ZL", capacity: "60", suggested: "750", wholesale: "667", cells: []string{"B55", "C60", "D60"}},
		{id: 53, brand: "CAR BATTERY", model: "NS70L", capacity: "65", suggested: "800", wholesale: "725", cells: []string{"B55", "C61", "D61"}},
		{id: 54, brand: "CAR BATTERY", model: "BT70", capacity: "70", suggested: "800", wholesale: "725", cells: []string{"B55", "C62", "D62"}},
		{id: 55, brand: "CAR BATTERY", model: "N70", capacity: "70", suggested: "850", wholesale: "760", cells: []string{"B55", "C63", "D63"}},
		{id: 56, brand: "CAR BATTERY", model: "80D31", capacity: "80", suggested: "950", wholesale: "865", cells: []string{"B55", "C64", "D64"}},
		{id: 57, brand: "CAR BATTERY", model: "N100", capacity: "100", suggested: "1200", wholesale: "994", cells: []string{"B55", "C65", "D65"}},
		{id: 58, brand: "CAR BATTERY", model: "N120", capacity: "120", suggested: "1400", wholesale: "1270", cells: []string{"B55", "C66", "D66"}},
		{id: 59, brand: "CAR BATTERY", model: "BTN150", capacity: "135", suggested: "1650", wholesale: "1418", cells: []string{"B55", "C67", "D67"}},
		{id: 60, brand: "CAR BATTERY", model: "N150", capacity: "150", suggested: "1700", wholesale: "1418", cells: []string{"B55", "C68", "D68"}},
		{id: 61, brand: "TOYO FREE", model: "TL-S40PL", capacity: "40", suggested: "800", wholesale: "639", cells: []string{"B69", "C70", "D70"}},
		{id: 62, brand: "TOYO FREE", model: "TL-S50L", capacity: "50", suggested: "850", wholesale: "759", cells: []string{"B69", "C71", "D71"}},
		{id: 63, brand: "TOYO FREE", model: "TL-B60PL", capacity: "60", suggested: "950", wholesale: "803", cells: []string{"B69", "C72", "D72"}},
		{id: 64, brand: "TOYO FREE", model: "TL-N60PL", capacity: "60", suggested: "950", wholesale: "803", cells: []string{"B69", "C73", "D73"}},
		{id: 65, brand: "TOYO FREE", model: "TL-N70PL", capacity: "70", suggested: "1050", wholesale: "911", cells: []string{"B69", "C74", "D74"}},
		{id: 66, brand: "TOYO FREE", model: "TL-B75PL", capacity: "75", suggested: "1200", wholesale: "963", cells: []string{"B69", "C75", "D75"}},
		{id: 67, brand: "TOYO FREE", model: "TL-N95PL", capacity: "95", suggested: "1300", wholesale: "1156", cells: []string{"B69", "C76", "D76"}},
		{id: 68, brand: "TOYO FREE", model: "TL-H110", capacity: "110", suggested: "1550", wholesale: "1372", cells: []string{"B69", "C77", "D77"}},
		{id: 69, brand: "TOYO FREE", model: "TL-N150", capacity: "150", suggested: "2800", wholesale: "1800", cells: []string{"B69", "C78", "D78"}},
		{id: 70, brand: "TOYO FREE", model: "TL-N220", capacity: "220", suggested: "3800", wholesale: "2550", cells: []string{"B69", "C79", "D79"}},
		{id: 71, brand: "GTX", model: "50B24MF", capacity: "50", suggested: "900", wholesale: "740", cells: []string{"B80", "C81", "D81"}},
		{id: 72, brand: "GTX", model: "DIN60MF", capacity: "60", suggested: "950", wholesale: "800", cells: []string{"B80", "C82", "D82"}},
		{id: 73, brand: "GTX", model: "55D26MF", capacity: "60", suggested: "1000", wholesale: "800", cells: []string{"B80", "C83", "D83"}},
		{id: 74, brand: "GTX", model: "80D26MF", capacity: "70", suggested: "1050", wholesale: "840", cells: []string{"B80", "C84", "D84"}},
		{id: 75, brand: "GTX", model: "65D31ML", capacity: "70", suggested: "1100", wholesale: "920", cells: []string{"B80", "C85", "D85"}},
		{id: 76, brand: "GTX", model: "95D31MF", capacity: "80", suggested: "1200", wholesale: "1000", cells: []string{"B80", "C86", "D86"}},
	}
}

type expectedOther struct {
	id        int
	name      string
	suggested string
	cells     []string
}

func theComplementaryProducts() []expectedOther {
	return []expectedOther{
		{id: 77, name: "Agua destilada 1 lts", suggested: "5", cells: []string{"C8", "D8", "D6"}},
		{id: 78, name: "agua destilada 2 lts", suggested: "10", cells: []string{"C9", "D9", "D6"}},
		{id: 79, name: "Agua acidulada 1 lts", suggested: "15", cells: []string{"C10", "D10", "D6"}},
		{id: 80, name: "borne positivo", suggested: "10", cells: []string{"C11", "D11", "D6"}},
		{id: 81, name: "borne negativo", suggested: "10", cells: []string{"C12", "D12", "D6"}},
	}
}

func TestExactCatalog(t *testing.T) {
	var fixture fixtureCatalog
	decoder := json.NewDecoder(bytes.NewReader(fixtures.Catalog))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&fixture); err != nil {
		t.Fatal(err)
	}
	if fixture.SourceSHA != "8d24a19582c733c663bab7f0efaf182dec6a7c554fea2d7943977cf48297d381" {
		t.Fatalf("wrong fixture source SHA: %q", fixture.SourceSHA)
	}
	if SourceSHA != fixture.SourceSHA {
		t.Fatalf("const source SHA %q disagrees with fixture %q", SourceSHA, fixture.SourceSHA)
	}
	wantSheets := []string{"PRECIOS", "INFORMACION DE SUCURSALES", "PRODUCTOS COMPLEMENTARIOS"}
	if !reflect.DeepEqual(fixture.Sheets, wantSheets) {
		t.Fatalf("wrong sheet provenance: %v", fixture.Sheets)
	}
	if fixture.Counts.Locations != 7 || fixture.Counts.BatteryEntries != 76 || fixture.Counts.OtherEntries != 5 || fixture.Counts.BatteryVariants != 152 || fixture.Counts.OtherVariants != 5 {
		t.Fatalf("wrong fixture counts: %+v", fixture.Counts)
	}
	if len(fixture.Entries) != 81 {
		t.Fatalf("wrong entry count: %d", len(fixture.Entries))
	}
	batteries := theBatteries()
	for i, want := range batteries {
		got := fixture.Entries[i]
		if got.ID != want.id || got.Kind != "battery" || got.Brand != want.brand || got.Model != want.model ||
			got.Capacity.String() != want.capacity || got.SuggestedPrice.String() != want.suggested ||
			got.WholesalePrice == nil || got.WholesalePrice.String() != want.wholesale ||
			got.Name != "" || !reflect.DeepEqual(got.Cells, want.cells) {
			t.Fatalf("battery %d differs:\n got %+v\nwant %+v", want.id, got, want)
		}
	}
	products := theComplementaryProducts()
	for i, want := range products {
		got := fixture.Entries[len(batteries)+i]
		if got.ID != want.id || got.Kind != "other" || got.Name != want.name ||
			got.SuggestedPrice.String() != want.suggested || got.WholesalePrice != nil ||
			got.Brand != "" || got.Model != "" || got.Capacity != "" || !reflect.DeepEqual(got.Cells, want.cells) {
			t.Fatalf("complementary product %d differs:\n got %+v\nwant %+v", want.id, got, want)
		}
	}
	brands := map[string]bool{}
	for _, b := range batteries {
		brands[b.brand] = true
	}
	if len(brands) != 8 {
		t.Fatalf("wrong brand count: %d", len(brands))
	}
}

func TestSourceVariants(t *testing.T) {
	c, err := Load()
	if err != nil {
		t.Fatal(err)
	}
	variants := c.Variants()
	if len(variants) != 157 {
		t.Fatalf("variant count %d, want 157", len(variants))
	}
	for i := 0; i < 76; i++ {
		entryID := i + 1
		left := variants[i*2]
		right := variants[i*2+1]
		if left.ID != i*2+1 || left.CatalogID != entryID || left.Polarity != Left ||
			right.ID != i*2+2 || right.CatalogID != entryID || right.Polarity != Right {
			t.Fatalf("battery %d variants differ: %+v %+v", entryID, left, right)
		}
	}
	for i := 0; i < 5; i++ {
		got := variants[152+i]
		if got.ID != 153+i || got.CatalogID != 77+i || got.Polarity != "" {
			t.Fatalf("complementary variant %d differs: %+v", 77+i, got)
		}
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

// theSevenLocations is the first installation's places as the schema numbers them:
// the warehouse keeps its canonical Almacén name and the six branches load SUC 1..SUC 6.
func theSevenLocations() []Location {
	return []Location{
		{ID: 1, Name: "Almacén"},
		{ID: 2, Name: "SUC 1"},
		{ID: 3, Name: "SUC 2"},
		{ID: 4, Name: "SUC 3"},
		{ID: 5, Name: "SUC 4"},
		{ID: 6, Name: "SUC 5"},
		{ID: 7, Name: "SUC 6"},
	}
}

// The locations of a first installation are a versioned file, so the seed and the
// importer read the same bytes and neither of them can carry a literal of its own.
func TestLocationsSource(t *testing.T) {
	locations, err := LoadLocations()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(locations, theSevenLocations()) {
		t.Fatalf("versioned locations: %v", locations)
	}
	if !reflect.DeepEqual(Locations(), theSevenLocations()) {
		t.Fatalf("must form: %v", Locations())
	}
	source, err := LoadSource()
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(source.Locations, theSevenLocations()) || len(source.Catalog.Entries) != 81 || source.Catalog.SourceSHA != SourceSHA {
		t.Fatal("the one source must carry the catalog and the locations together")
	}
}

// The file is the authority: an edited file answers with its own names, which a Go
// literal could never do.
func TestLocationsFileIsTheAuthority(t *testing.T) {
	if !bytes.Contains(locationsFile, []byte("SUC 1")) {
		t.Fatal("the versioned file must state the branch it is edited in this test")
	}
	edited := bytes.Replace(locationsFile, []byte("SUC 1"), []byte("SUC Z"), 1)
	locations, err := DecodeLocations(edited)
	if err != nil {
		t.Fatal(err)
	}
	if locations[1].ID != 2 || locations[1].Name != "SUC Z" {
		t.Fatalf("the answer must come from the file: %v", locations)
	}
}

func locationEntry(id int, name string) string {
	return fmt.Sprintf(`{"id":%d,"name":%s}`, id, strconv.Quote(name))
}

func locationFile(entries ...string) string {
	return `{"locations":[` + strings.Join(entries, ",") + `]}`
}

func sevenLocationEntries() []string {
	locations := theSevenLocations()
	entries := make([]string, len(locations))
	for i, l := range locations {
		entries[i] = locationEntry(l.ID, l.Name)
	}
	return entries
}

// A first installation is exactly the identities the schema numbers, each once, in
// identity order and with a name each. Anything else is refused before a row exists.
func TestLocationsRefusals(t *testing.T) {
	base := sevenLocationEntries()
	replace := func(index int, value string) string {
		copied := append([]string(nil), base...)
		copied[index] = value
		return locationFile(copied...)
	}
	withoutLast := append([]string(nil), base[:len(base)-1]...)
	withExtra := append(append([]string(nil), base...), locationEntry(8, "SUC 7"))
	swapped := append([]string(nil), base...)
	swapped[1], swapped[2] = swapped[2], swapped[1]
	for _, c := range []struct{ name, data string }{
		{"empty file", ""},
		{"malformed", `{"locations":[`},
		{"trailing content", locationFile(base...) + ` {}`},
		{"not an object", `[]`},
		{"null locations", `{"locations":null}`},
		{"missing key", `{}`},
		{"unknown field", `{"locations":` + `[` + strings.Join(base, ",") + `],"imported_at":"2026-12-05"}`},
		{"unknown entry field", replace(0, `{"id":1,"name":"Almacén","note":"x"}`)},
		{"missing location", locationFile(withoutLast...)},
		{"eight locations", locationFile(withExtra...)},
		{"repeated identity", replace(1, locationEntry(1, "SUC 1"))},
		{"displaced identity", locationFile(swapped...)},
		{"zero identity", replace(0, locationEntry(0, "Almacén"))},
		{"duplicate name", replace(2, locationEntry(3, "SUC 1"))},
		{"empty name", replace(0, locationEntry(1, ""))},
		{"padded name", replace(0, locationEntry(1, " Almacén"))},
		{"fractional identity", replace(0, `{"id":1.5,"name":"Almacén"}`)},
	} {
		t.Run(c.name, func(t *testing.T) {
			if _, err := DecodeLocations([]byte(c.data)); err == nil {
				t.Fatalf("accepted %s", c.name)
			}
		})
	}
}

func TestInvalidProvenance(t *testing.T) {
	for _, pair := range [][2]string{
		{"PRECIOS", "wrong sheet"},
		{"8d24a19582c733c663bab7f0efaf182dec6a7c554fea2d7943977cf48297d381", "bad"},
		{`"B4"`, `"B999"`},
		{`"capacity_ah": 40`, `"capacity_ah": 0`},
		{`"suggested_price": 700`, `"suggested_price": 0`},
		{`"wholesale_price": 540`, `"wholesale_price": 0`},
	} {
		corrupted := bytes.Replace(fixtures.Catalog, []byte(pair[0]), []byte(pair[1]), 1)
		if _, err := Decode(corrupted); err == nil {
			t.Fatalf("accepted corrupted %s", pair[0])
		}
	}
}

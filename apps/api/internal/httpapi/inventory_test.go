package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"luson/api/internal/auth"
	"luson/api/internal/auth/testpg"
	"luson/api/internal/bootstrap"
	"luson/api/internal/catalog"
	"luson/api/internal/config"
	"luson/api/internal/httpapi"
	"luson/api/internal/inventory"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestInventoryAnonymous(t *testing.T) {
	h := httpapi.New(nil, config.Auth{})
	for _, path := range []string{"/api/inventory", "/api/inventory/metadata"} {
		w := httptest.NewRecorder()
		h.ServeHTTP(w, httptest.NewRequest("GET", path, nil))
		if w.Code != 401 || w.Body.String() != "{\"error\":\"unauthenticated\"}\n" {
			t.Errorf("%s: status %d, want JSON 401", path, w.Code)
		}
	}
}

func TestInventoryHTTPPostgres(t *testing.T) {
	p := testpg.Open(t)
	ctx := context.Background()
	if bootstrap.Initialize(ctx, p, config.LocalTrial) != nil {
		t.Fatal("fixture initialization")
	}
	creds := make([]bootstrap.Credentials, 3)
	for i := range creds {
		creds[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if bootstrap.Provision(ctx, p, creds) != nil {
		t.Fatal("private test provisioning")
	}
	// Inventory contracts exercise sessions after the mandatory password change.
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false`); err != nil {
		t.Fatal("inventory operational fixture setup")
	}
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	svc, err := auth.New(p, func() time.Time { return now })
	if err != nil {
		t.Fatal("service initialization")
	}
	cfg, err := config.ParseAuth(config.LocalTrial, "http://localhost:8080", "127.0.0.1:8080", "", "")
	if err != nil {
		t.Fatal(err)
	}
	h := httpapi.New(svc, cfg, inventory.New(p))
	request := func(method, path, body string, cookies ...*http.Cookie) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest(method, path, strings.NewReader(body))
		for _, cookie := range cookies {
			r.AddCookie(cookie)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		if w.Header().Get("Content-Type") != "application/json" || w.Header().Get("Cache-Control") != "no-store" || w.Header().Get("X-Content-Type-Options") != "nosniff" {
			t.Fatal("JSON/security headers")
		}
		return w
	}
	expectError := func(w *httptest.ResponseRecorder, status int, code string) {
		t.Helper()
		if w.Code != status || w.Body.String() != fmt.Sprintf("{\"error\":\"%s\"}\n", code) || len(w.Result().Cookies()) != 0 {
			t.Fatalf("sanitized error status %d want %d", w.Code, status)
		}
	}
	tokens := make([]string, 3)
	cookies := make([]*http.Cookie, 3)
	for i, c := range creds {
		session, token, err := svc.Login(ctx, c.Username, c.Password, fmt.Sprintf("127.0.0.%d", i+1), "")
		if err != nil || session.Identity.Location.ID != i+1 {
			t.Fatal("assigned login")
		}
		tokens[i] = token
		cookies[i] = &http.Cookie{Name: "luson_session", Value: token}
	}
	snapshot := func() string {
		t.Helper()
		var data string
		err := p.QueryRow(ctx, `SELECT jsonb_build_array(
   (SELECT jsonb_agg(to_jsonb(l) ORDER BY id) FROM locations l),
   (SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM catalog_entries e),
   (SELECT jsonb_agg(to_jsonb(v) ORDER BY id) FROM catalog_variants v),
   (SELECT jsonb_agg(to_jsonb(b) ORDER BY location_id,variant_id) FROM inventory_balances b))::text`).Scan(&data)
		if err != nil {
			t.Fatal("read-only snapshot failed")
		}
		return data
	}
	before := snapshot()
	for i, cookie := range cookies {
		meta := request("GET", "/api/inventory/metadata", "", cookie)
		var metadata inventory.Metadata
		if json.Unmarshal(meta.Body.Bytes(), &metadata) != nil || meta.Code != 200 || len(metadata.Locations) != 7 || len(metadata.Brands) != 8 {
			t.Fatal("metadata route")
		}
		for location := 1; location <= 7; location++ {
			w := request("GET", fmt.Sprintf("/api/inventory?location_id=%d", location), `{"actor":{"location_id":3}}`, cookie)
			var page inventory.Page
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil || page.Location != metadata.Locations[location-1] || page.Page != 1 || page.PageSize != 10 || page.TotalVariants != 152 || len(page.Items) != 10 {
				t.Fatal("nine account/location matrix")
			}
			for _, item := range page.Items {
				if item.Existing != int64((item.VariantID*7+location*11)%31) || item.Reserved != 0 || item.Available != item.Existing {
					t.Fatal("per-location stock")
				}
			}
		}
		assigned := request("GET", "/api/auth/session", "", cookie)
		var session struct {
			Authenticated bool          `json:"authenticated"`
			Identity      auth.Identity `json:"identity"`
		}
		if json.Unmarshal(assigned.Body.Bytes(), &session) != nil || !session.Authenticated || session.Identity.Location.ID != i+1 || session.Identity.Username != creds[i].Username {
			t.Fatal("consultation changed actor assignment")
		}
	}
	for _, query := range []string{
		"", "location_id=0", "location_id=8", "location_id=-1", "location_id=+1", "location_id=1.0", "location_id=1&location_id=2",
		"location_id=1&page=0", "location_id=1&page=1000001", "location_id=1&page=999999999999999999999999", "location_id=1&page=1&page=1",
		"location_id=1&page_size=11", "location_id=1&page_size=10&page_size=25", "location_id=1&polarity=l", "location_id=1&polarity=", "location_id=1&polarity=L&polarity=R",
		"location_id=1&brand=unknown", "location_id=1&brand=", "location_id=1&brand=a&brand=a", "location_id=1&search=a&search=b",
		"location_id=1&search=%FF", "location_id=1&search=%00", "location_id=1&search=%ZZ", "location_id=1&search=" + strings.Repeat("x", 129),
		"location_id=1&actor=2", "location_id=1&capacity_ah=6.5", "location_id=1&search=x;page=1", "location_id=1&%FF=a",
	} {
		expectError(request("GET", "/api/inventory?"+query, "", cookies[0]), 400, "invalid_request")
	}
	expectError(request("GET", "/api/inventory/metadata?location_id=1", "", cookies[0]), 400, "invalid_request")
	for _, path := range []string{"/api/inventory?location_id=1", "/api/inventory/metadata"} {
		for _, verb := range []string{"POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"} {
			w := request(verb, path, "", cookies[0])
			expectError(w, 405, "method_not_allowed")
			if w.Header().Get("Allow") != "GET" {
				t.Fatal("Allow GET missing")
			}
		}
		expectError(request("GET", path, ""), 401, "unauthenticated")
		expectError(request("GET", path, "", &http.Cookie{Name: "luson_session", Value: "invalid"}), 401, "unauthenticated")
		for _, pair := range [][]*http.Cookie{{cookies[0], cookies[0]}, {cookies[0], cookies[1]}, {cookies[1], cookies[0]}} {
			expectError(request("GET", path, "", pair...), 400, "invalid_request")
		}
	}
	if snapshot() != before {
		t.Fatal("consultation mutated catalog/balances")
	}
	if svc.Logout(ctx, tokens[0]) != nil {
		t.Fatal("test revocation")
	}
	expectError(request("GET", "/api/inventory?location_id=1", "", cookies[0]), 401, "unauthenticated")
	now = now.Add(8*time.Hour + time.Minute)
	recreated, err := auth.New(p, func() time.Time { return now })
	if err != nil {
		t.Fatal("service recreation")
	}
	h = httpapi.New(recreated, cfg, inventory.New(p))
	if w := request("GET", "/api/inventory/metadata", "", cookies[1]); w.Code != 200 {
		t.Fatal("time expired a live session after recreation")
	}
	if svc.Logout(ctx, tokens[1]) != nil {
		t.Fatal("test revocation")
	}
	expectError(request("GET", "/api/inventory/metadata", "", cookies[1]), 401, "unauthenticated")
	anonymous := request("GET", "/api/auth/session", "", cookies[1])
	var public map[string]json.RawMessage
	if json.Unmarshal(anonymous.Body.Bytes(), &public) != nil || string(public["authenticated"]) != "false" || public["expires_at"] != nil {
		t.Fatal("anonymous public session changed")
	}
	now = now.Add(time.Minute)
	_, fresh, err := recreated.Login(ctx, creds[2].Username, creds[2].Password, "127.0.0.3", "")
	if err != nil {
		t.Fatal("fresh session")
	}
	cookies[2] = &http.Cookie{Name: "luson_session", Value: fresh}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	r := httptest.NewRequest("GET", "/api/inventory?location_id=1", nil).WithContext(canceled)
	r.AddCookie(cookies[2])
	w := httptest.NewRecorder()
	h.ServeHTTP(w, r)
	expectError(w, 503, "service_unavailable")
	// Resolve identity successfully but fail the inventory store independently.
	closed := testpg.Open(t)
	closed.Close()
	h = httpapi.New(recreated, cfg, inventory.New(closed))
	expectError(request("GET", "/api/inventory?location_id=1", "", cookies[2]), 503, "service_unavailable")
	p.Close()
	expectError(request("GET", "/api/inventory/metadata", "", cookies[2]), 503, "service_unavailable")
}

// itemWire is one inventory row as the frozen contract spells it: the variant
// identity, the catalogue entry the grouping surfaces key on, and the three stock
// numbers of the location.
type itemWire struct {
	catalog.Identity
	CatalogEntryID int64 `json:"catalog_entry_id"`
	Existing       int64 `json:"existing"`
	Reserved       int64 `json:"reserved"`
	Available      int64 `json:"available"`
}

// The stock screen reads both kinds and filters by kind. The absent value is the
// battery-only listing every existing caller already had, so the closing count
// sheet keeps counting no product; `all` reads both kinds and `other` reads the
// products alone. An unknown value is a malformed request.
func TestInventoryKindQuery(t *testing.T) {
	p := testpg.Open(t)
	ctx := context.Background()
	if bootstrap.Initialize(ctx, p, config.LocalTrial) != nil {
		t.Fatal("fixture initialization")
	}
	creds := make([]bootstrap.Credentials, 3)
	for i := range creds {
		creds[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if bootstrap.Provision(ctx, p, creds) != nil {
		t.Fatal("private test provisioning")
	}
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false`); err != nil {
		t.Fatal("inventory fixture setup")
	}
	svc, err := auth.New(p, nil)
	if err != nil {
		t.Fatal("service initialization")
	}
	cfg, err := config.ParseAuth(config.LocalTrial, "http://localhost:8080", "127.0.0.1:8080", "", "")
	if err != nil {
		t.Fatal(err)
	}
	h := httpapi.New(svc, cfg, inventory.New(p))
	_, token, err := svc.Login(ctx, creds[0].Username, creds[0].Password, "127.0.0.1", "")
	if err != nil {
		t.Fatal("warehouse login")
	}
	cookie := &http.Cookie{Name: "luson_session", Value: token}
	request := func(path string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("GET", path, nil)
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	// One other product, written the way the catalog route writes it: a free name,
	// one polarity-less variant, one typed field and its zero balance rows.
	var entry, variant int64
	if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other','Agua acidulada') RETURNING id`).Scan(&entry); err != nil {
		t.Fatal("product fixture setup failed")
	}
	if _, err := p.Exec(ctx, `INSERT INTO catalog_variants(catalog_entry_id) VALUES($1)`, entry); err != nil {
		t.Fatal("product variant fixture setup failed")
	}
	if err := p.QueryRow(ctx, `SELECT id FROM catalog_variants WHERE catalog_entry_id=$1`, entry).Scan(&variant); err != nil {
		t.Fatal("product variant read failed")
	}
	if _, err := p.Exec(ctx, `INSERT INTO catalog_entry_fields(catalog_entry_id,name,kind,unit,number_value)
 VALUES($1,'volumen en L','number','L',5)`, entry); err != nil {
		t.Fatal("product field fixture setup failed")
	}
	decode := func(w *httptest.ResponseRecorder) (map[string]json.RawMessage, []map[string]json.RawMessage) {
		t.Helper()
		if w.Code != 200 {
			t.Fatalf("inventory status %d body %s", w.Code, w.Body.String())
		}
		var top map[string]json.RawMessage
		if json.Unmarshal(w.Body.Bytes(), &top) != nil {
			t.Fatal("inventory body is not an object")
		}
		var items []map[string]json.RawMessage
		if json.Unmarshal(top["items"], &items) != nil {
			t.Fatal("inventory items are not an array")
		}
		return top, items
	}
	// The default answer is the battery-only listing, byte for byte the answer that
	// predates the second kind.
	top, items := decode(request("/api/inventory?location_id=1&page_size=50"))
	var total int64
	if json.Unmarshal(top["total_variants"], &total) != nil || total != 152 || len(items) != 50 {
		t.Fatalf("the default listing must stay battery-only: %d", total)
	}
	for _, item := range items {
		if len(item) != 10 {
			t.Fatal("inventory item whitelist changed")
		}
		for _, key := range []string{"variant_id", "catalog_entry_id", "kind", "name", "detail", "battery", "fields", "existing", "reserved", "available"} {
			if _, ok := item[key]; !ok {
				t.Fatalf("inventory item whitelist incomplete: %s", key)
			}
		}
		raw, err := json.Marshal(item)
		var row itemWire
		if err != nil || json.Unmarshal(raw, &row) != nil || row.Identity.Valid() != nil ||
			row.CatalogEntryID < 1 ||
			row.Kind != catalog.BatteryKind || row.Battery == nil || row.Fields != nil ||
			row.Name != row.Battery.Brand+" · "+row.Battery.Model {
			t.Fatalf("a battery row must carry its battery identity: %+v", row)
		}
	}
	// The explicit battery state answers the same listing.
	if _, explicit := decode(request("/api/inventory?location_id=1&page_size=50&kind=battery")); len(explicit) != len(items) {
		t.Fatal("the explicit battery state must answer the default listing")
	}
	// Both kinds in one list.
	allTop, all := decode(request("/api/inventory?location_id=1&page_size=50&kind=all&page=4"))
	if json.Unmarshal(allTop["total_variants"], &total) != nil || total != 158 || len(all) != 8 {
		t.Fatalf("the all-kinds listing must count both kinds: %d", total)
	}
	var product itemWire
	if json.Unmarshal(mustJSON(t, all[len(all)-1]), &product) != nil || product.VariantID != int(variant) {
		t.Fatal("the product row must be the last variant")
	}
	// Products alone: the ingress product picker.
	otherTop, other := decode(request("/api/inventory?location_id=1&kind=other"))
	if json.Unmarshal(otherTop["total_variants"], &total) != nil || total != 6 || len(other) != 6 {
		t.Fatalf("the product listing must answer the seeded products and the created one: %d", total)
	}
	for i, want := range []string{"Agua destilada 1 lts", "agua destilada 2 lts", "Agua acidulada 1 lts", "borne positivo", "borne negativo"} {
		var seeded itemWire
		if json.Unmarshal(mustJSON(t, other[i]), &seeded) != nil || seeded.Kind != catalog.OtherKind ||
			seeded.Name != want || len(seeded.Fields) != 0 {
			t.Fatalf("seeded product %d mismatch: %+v", i, seeded)
		}
	}
	if json.Unmarshal(mustJSON(t, other[5]), &product) != nil {
		t.Fatal("the product row is not decodable")
	}
	if product.Kind != catalog.OtherKind || product.Name != "Agua acidulada" ||
		product.Detail != "volumen en L: 5 L" || product.Battery != nil || len(product.Fields) != 1 ||
		product.Fields[0].Name != "volumen en L" || product.Fields[0].Unit != "L" ||
		product.Fields[0].Number == nil || *product.Fields[0].Number != "5" ||
		product.Existing != 0 || product.Reserved != 0 || product.Available != 0 {
		t.Fatalf("the product row must carry its identity and its zero balance: %+v", product)
	}
	// An unknown value and a repeated value are malformed requests, never defaults.
	for name, query := range map[string]string{
		"unknown":   "&kind=gift",
		"upper":     "&kind=ALL",
		"blank":     "&kind=",
		"duplicate": "&kind=all&kind=other",
	} {
		t.Run(name, func(t *testing.T) {
			w := request("/api/inventory?location_id=1&page_size=10" + query)
			if w.Code != 400 || w.Body.String() != "{\"error\":\"invalid_request\"}\n" {
				t.Fatalf("%s kind must be invalid_request: %d %s", name, w.Code, w.Body.String())
			}
		})
	}
	// The metadata route carries no kind selection at all and stays battery-only.
	metadata := request("/api/inventory/metadata")
	var brands struct {
		Brands []string `json:"brands"`
	}
	if metadata.Code != 200 || json.Unmarshal(metadata.Body.Bytes(), &brands) != nil || len(brands.Brands) != 8 {
		t.Fatalf("the brand list must stay battery-only: %s", metadata.Body.String())
	}
	if w := request("/api/inventory/metadata?kind=all"); w.Code != 400 {
		t.Fatal("the metadata route must not accept a kind selection")
	}
}

func mustJSON(t *testing.T, value any) []byte {
	t.Helper()
	raw, err := json.Marshal(value)
	if err != nil {
		t.Fatal("value is not encodable")
	}
	return raw
}

// S4, S5 and S6: the listing gains one dimension, the stock selection. Its absent
// value and `all` answer today's listing byte for byte, `low` keeps only the variants
// of an active entry whose physical stock (`existing`, never `available`) at the
// consulted location is at or below the threshold of the entry's class, and any other
// value is a malformed request, never a silent default. Every expectation below is
// derived from this fixture, never hand written.
func TestInventoryStockQuery(t *testing.T) {
	p := testpg.Open(t)
	ctx := context.Background()
	if bootstrap.Initialize(ctx, p, config.LocalTrial) != nil {
		t.Fatal("fixture initialization")
	}
	creds := make([]bootstrap.Credentials, 3)
	for i := range creds {
		creds[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if bootstrap.Provision(ctx, p, creds) != nil {
		t.Fatal("private test provisioning")
	}
	if _, err := p.Exec(ctx, `UPDATE auth_accounts SET must_change_password=false`); err != nil {
		t.Fatal("inventory fixture setup")
	}
	svc, err := auth.New(p, nil)
	if err != nil {
		t.Fatal("service initialization")
	}
	cfg, err := config.ParseAuth(config.LocalTrial, "http://localhost:8080", "127.0.0.1:8080", "", "")
	if err != nil {
		t.Fatal(err)
	}
	h := httpapi.New(svc, cfg, inventory.New(p))
	_, token, err := svc.Login(ctx, creds[0].Username, creds[0].Password, "127.0.0.1", "")
	if err != nil {
		t.Fatal("warehouse login")
	}
	cookie := &http.Cookie{Name: "luson_session", Value: token}
	request := func(query string) *httptest.ResponseRecorder {
		t.Helper()
		r := httptest.NewRequest("GET", "/api/inventory?"+query, nil)
		r.AddCookie(cookie)
		w := httptest.NewRecorder()
		h.ServeHTTP(w, r)
		return w
	}
	// The pair the installation seeded: the derived expectation follows the stored
	// numbers, so a change of the pair moves both sides of every assertion below.
	var battery, other int64
	if err := p.QueryRow(ctx, `SELECT battery_threshold,other_threshold FROM low_stock_thresholds WHERE id=1`).
		Scan(&battery, &other); err != nil {
		t.Fatal("the seeded threshold pair is unavailable")
	}
	set := func(variant, existing, reserved int64) {
		t.Helper()
		if _, err := p.Exec(ctx, `UPDATE inventory_balances SET existing=$1,reserved=$2
 WHERE location_id=1 AND variant_id=$3`, existing, reserved, variant); err != nil {
			t.Fatal("balance fixture failed")
		}
	}
	// Both polarities of one battery entry sit exactly at the threshold: two rows, two
	// variants, both low -- the rule counts variants, not models (S6).
	var entry int64
	if err := p.QueryRow(ctx, `SELECT e.id FROM catalog_entries e
 JOIN catalog_variants v ON v.catalog_entry_id=e.id
 WHERE e.kind='battery' AND e.deleted_at IS NULL
 GROUP BY e.id HAVING count(*)=2 ORDER BY e.id LIMIT 1`).Scan(&entry); err != nil {
		t.Fatal("the trial catalogue has no battery entry with two polarities")
	}
	polarities := make([]int64, 0, 2)
	rows, err := p.Query(ctx, `SELECT id FROM catalog_variants WHERE catalog_entry_id=$1 ORDER BY id`, entry)
	if err != nil {
		t.Fatal("battery variant read failed")
	}
	for rows.Next() {
		var variant int64
		if err = rows.Scan(&variant); err != nil {
			rows.Close()
			t.Fatal("battery variant read failed")
		}
		polarities = append(polarities, variant)
	}
	rows.Close()
	if err = rows.Err(); err != nil || len(polarities) != 2 {
		t.Fatal("the shaped battery entry must keep both polarities")
	}
	for _, variant := range polarities {
		set(variant, battery, 0)
	}
	// Three other batteries of the trial catalogue, shaped around the boundary:
	// one above it (not low), one at zero (low, an entry with no physical stock is low)
	// and one whose physical stock is above the threshold while its whole quantity is
	// reserved, so `available` is zero and it is still not low (S4).
	candidates := make([]int64, 0, 3)
	rows, err = p.Query(ctx, `SELECT b.variant_id FROM inventory_balances b
 JOIN catalog_variants v ON v.id=b.variant_id
 JOIN catalog_entries e ON e.id=v.catalog_entry_id
 WHERE b.location_id=1 AND e.kind='battery' AND e.deleted_at IS NULL AND e.id<>$1
 ORDER BY b.variant_id LIMIT 3`, entry)
	if err != nil {
		t.Fatal("battery candidate read failed")
	}
	for rows.Next() {
		var variant int64
		if err = rows.Scan(&variant); err != nil {
			rows.Close()
			t.Fatal("battery candidate read failed")
		}
		candidates = append(candidates, variant)
	}
	rows.Close()
	if err = rows.Err(); err != nil || len(candidates) != 3 {
		t.Fatal("the trial catalogue must keep four distinct batteries")
	}
	set(candidates[0], battery+1, 0)
	set(candidates[1], 0, 0)
	set(candidates[2], battery+2, battery+2)
	// One other product, written the way the catalog route writes it: a free name and
	// one polarity-less variant the balance fan-out stocks with zero everywhere, so it
	// is low stock in the class of its own threshold (S6).
	var product int64
	if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,name) VALUES('other','Agua acidulada') RETURNING id`).Scan(&product); err != nil {
		t.Fatal("product fixture setup failed")
	}
	if _, err := p.Exec(ctx, `INSERT INTO catalog_variants(catalog_entry_id) VALUES($1)`, product); err != nil {
		t.Fatal("product variant fixture setup failed")
	}
	// A retired entry never counts, even though every balance of its variant is zero and
	// therefore at or below the threshold: it left the operating catalogue (S6).
	var retired int64
	if err := p.QueryRow(ctx, `INSERT INTO catalog_entries(kind,brand,model,capacity_ah)
 VALUES('battery','RETIRADA','40Ah',40) RETURNING id`).Scan(&retired); err != nil {
		t.Fatal("retirable battery fixture setup failed")
	}
	if _, err := p.Exec(ctx, `INSERT INTO catalog_variants(catalog_entry_id,polarity) VALUES($1,'L')`, retired); err != nil {
		t.Fatal("retirable variant fixture setup failed")
	}
	if _, err := p.Exec(ctx, `UPDATE catalog_entries SET deleted_at=CURRENT_TIMESTAMP WHERE id=$1`, retired); err != nil {
		t.Fatal("a battery without stock must be retirable")
	}
	// expectedLow writes the rule of S6 once, independently of the implementation: an
	// active entry, and the physical stock of the consulted location at or below the
	// threshold of the entry's class.
	expectedLow := func(location int64, kind string) map[int64]bool {
		t.Helper()
		rows, err := p.Query(ctx, `SELECT v.id::bigint FROM inventory_balances b
 JOIN catalog_variants v ON v.id=b.variant_id
 JOIN catalog_entries e ON e.id=v.catalog_entry_id
 WHERE b.location_id=$1 AND e.deleted_at IS NULL AND ($2='all' OR e.kind=$2)
 AND b.existing <= CASE WHEN e.kind='battery' THEN $3::bigint ELSE $4::bigint END`,
			location, kind, battery, other)
		if err != nil {
			t.Fatal("the low stock expectation is unavailable")
		}
		defer rows.Close()
		expected := map[int64]bool{}
		for rows.Next() {
			var variant int64
			if err = rows.Scan(&variant); err != nil {
				t.Fatal("the low stock expectation is unreadable")
			}
			expected[variant] = true
		}
		if err = rows.Err(); err != nil {
			t.Fatal("the low stock expectation is unreadable")
		}
		return expected
	}
	// total answers the count of one listing; ids walks every page, so the count and the
	// rows it claims are checked against each other and against the fixture.
	total := func(query string) int64 {
		t.Helper()
		w := request(query + "&page_size=50")
		var page struct {
			TotalVariants int64 `json:"total_variants"`
		}
		if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &page) != nil {
			t.Fatalf("the %s listing must be answered: %d %s", query, w.Code, w.Body.String())
		}
		return page.TotalVariants
	}
	ids := func(query string) []int64 {
		t.Helper()
		result := []int64{}
		for page := 1; ; page++ {
			w := request(fmt.Sprintf("%s&page=%d&page_size=50", query, page))
			var body struct {
				Items         []itemWire `json:"items"`
				TotalVariants int64      `json:"total_variants"`
			}
			if w.Code != 200 || json.Unmarshal(w.Body.Bytes(), &body) != nil {
				t.Fatalf("the %s listing must be answered: %d %s", query, w.Code, w.Body.String())
			}
			for _, item := range body.Items {
				result = append(result, int64(item.VariantID))
			}
			if int64(len(result)) >= body.TotalVariants || len(body.Items) == 0 {
				if int64(len(result)) != body.TotalVariants {
					t.Fatalf("the %s pager and its rows disagree: %d of %d", query, len(result), body.TotalVariants)
				}
				return result
			}
		}
	}
	matches := func(query string, expected map[int64]bool) {
		t.Helper()
		returned := ids(query)
		if int64(len(returned)) != int64(len(expected)) || total(query) != int64(len(expected)) {
			t.Fatalf("the %s listing must answer %d variants, got %d and %d",
				query, len(expected), len(returned), total(query))
		}
		for _, variant := range returned {
			if !expected[variant] {
				t.Fatalf("the %s listing answered the variant %d, which is not low stock", query, variant)
			}
		}
	}

	// The absent stock selection and `all` are the listing every caller already had,
	// byte for byte: the new dimension adds a state and changes no answer.
	defaults, all := request("location_id=1"), request("location_id=1&stock=all")
	if defaults.Code != 200 || defaults.Body.String() != all.Body.String() {
		t.Fatalf("the absent stock selection and all must answer the same listing: %d %q %q",
			defaults.Code, defaults.Body.String(), all.Body.String())
	}

	// Low stock alone keeps today's default kind, which is the battery-only listing.
	matches("location_id=1&stock=low", expectedLow(1, "battery"))
	// Both kinds, and each class against the threshold of its own class.
	matches("location_id=1&stock=low&kind=all", expectedLow(1, "all"))
	matches("location_id=1&stock=low&kind=other", expectedLow(1, "other"))
	// The stock selection composes with the filters the screen already has, because it
	// is one more conjunct of the same predicate.
	leftHanded := expectedLow(1, "all")
	for variant := range leftHanded {
		var polarity string
		if err := p.QueryRow(ctx, `SELECT coalesce(polarity,'') FROM catalog_variants WHERE id=$1`, variant).Scan(&polarity); err != nil {
			t.Fatal("variant polarity read failed")
		}
		if polarity != "L" {
			delete(leftHanded, variant)
		}
	}
	matches("location_id=1&stock=low&kind=all&polarity=L", leftHanded)
	// The rule is S4: the compared number is the physical stock. A variant whose whole
	// quantity is reserved has no available stock and is still not low; a variant at zero
	// and a variant exactly at the threshold are low.
	low := map[int64]bool{}
	for _, variant := range ids("location_id=1&stock=low&kind=all") {
		low[variant] = true
	}
	for name, variant := range map[string]int64{"at the threshold": polarities[0], "at zero": candidates[1]} {
		if !low[variant] {
			t.Fatalf("a variant at the threshold of %s must be low stock: %d", name, variant)
		}
	}
	for name, variant := range map[string]int64{"above the threshold": candidates[0], "fully reserved": candidates[2]} {
		if low[variant] {
			t.Fatalf("a variant %s must not be low stock: %d", name, variant)
		}
	}
	// Both polarities of the shaped entry are two rows and count separately.
	if !low[polarities[0]] || !low[polarities[1]] {
		t.Fatalf("both polarities of one entry must count: %v", polarities)
	}
	// The retired entry contributes no row to any listing.
	var retiredVariants []int64
	rows, err = p.Query(ctx, `SELECT id FROM catalog_variants WHERE catalog_entry_id=$1`, retired)
	if err != nil {
		t.Fatal("retired variant read failed")
	}
	for rows.Next() {
		var variant int64
		if err = rows.Scan(&variant); err != nil {
			rows.Close()
			t.Fatal("retired variant read failed")
		}
		retiredVariants = append(retiredVariants, variant)
	}
	rows.Close()
	if err = rows.Err(); err != nil || len(retiredVariants) == 0 {
		t.Fatal("the retired entry must keep its variant")
	}
	for _, variant := range retiredVariants {
		if low[variant] {
			t.Fatalf("a retired entry must never be low stock: %d", variant)
		}
	}
	// The product really is answered by its own class, so the class split is proven and
	// not vacuous: its zero balance is at or below the other-product threshold.
	var productVariant int64
	if err := p.QueryRow(ctx, `SELECT id FROM catalog_variants WHERE catalog_entry_id=$1`, product).Scan(&productVariant); err != nil {
		t.Fatal("product variant read failed")
	}
	if !low[productVariant] {
		t.Fatalf("a product with no physical stock must be low stock: %d", productVariant)
	}

	// Consulting another location is the read-only consultation it already is, and the
	// stock selection resolves on the location being consulted, exactly like the kind
	// selection: the server never rewrites either of them (the screen's own policy is
	// the one that drops the selectors when the location is not the assigned one).
	for location := int64(1); location <= 3; location++ {
		matches(fmt.Sprintf("location_id=%d&stock=low&kind=all", location), expectedLow(location, "all"))
	}

	// An unknown value and a repeated value are malformed requests, never defaults.
	for name, query := range map[string]string{
		"unknown":   "location_id=1&stock=empty",
		"upper":     "location_id=1&stock=LOW",
		"number":    "location_id=1&stock=0",
		"blank":     "location_id=1&stock=",
		"duplicate": "location_id=1&stock=low&stock=all",
	} {
		t.Run(name, func(t *testing.T) {
			w := request(query)
			if w.Code != 400 || w.Body.String() != "{\"error\":\"invalid_request\"}\n" {
				t.Fatalf("the %s stock selection must be invalid_request: %d %s", name, w.Code, w.Body.String())
			}
		})
	}
	// The metadata route carries no stock selection at all.
	metadata := httptest.NewRequest("GET", "/api/inventory/metadata?stock=low", nil)
	metadata.AddCookie(cookie)
	recorder := httptest.NewRecorder()
	h.ServeHTTP(recorder, metadata)
	if recorder.Code != 400 || recorder.Body.String() != "{\"error\":\"invalid_request\"}\n" {
		t.Fatalf("the metadata route must not accept a stock selection: %d %s", recorder.Code, recorder.Body.String())
	}
}

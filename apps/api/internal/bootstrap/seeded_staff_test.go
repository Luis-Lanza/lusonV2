package bootstrap_test

import (
	"context"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/db"
	"luson/api/internal/testpg"
	"time"
)

type expectedSeededOperator struct {
	locationID  int
	branch      string
	username    string
	displayName string
	rate        string
}

// theSeededOperators is the staff and commission table of S2-S3, stated here
// independently of the fixture loader so the test pins the database output.
func theSeededOperators() []expectedSeededOperator {
	return []expectedSeededOperator{
		{2, "SUC 1", "rodrigo.fernandez", "RODRIGO FERNANDEZ", "0.00"},
		{3, "SUC 2", "rodrigo.castro", "RODRIGO CASTRO", "4.50"},
		{4, "SUC 3", "romel.gallardo", "ROMEL GALLARDO", "3.00"},
		{5, "SUC 4", "sebastian.velasquez", "SEBASTIAN VELASQUEZ", "0.00"},
		{6, "SUC 5", "oriel.cardozo", "ORIEL CARDOZO", "3.00"},
		{7, "SUC 6", "fernando.tola", "FERNANDO TOLA", "3.00"},
	}
}

// trivialBranchPasswords are the candidates a seeded branch account must never
// accept: empty, common guesses, the account's own names and the repository's
// own test phrases.
var trivialBranchPasswords = []string{
	"", "password", "password123", "password1234", "Password123!", "Password1234",
	"123456789012", "admin12345", "cambiar1234", "luson1234", "temporal1234",
	"rodrigo.fernandez", "rodrigo.castro", "romel.gallardo", "sebastian.velasquez",
	"oriel.cardozo", "fernando.tola", "ARIEL COSON", "almacen1234", "sucursal1234",
}

func assertSeededStaffInstallation(t *testing.T, ctx context.Context, p *pgxpool.Pool, adminUsername string) {
	t.Helper()
	expected := theSeededOperators()

	var adminDisplay, adminHash string
	var adminLocation int
	var adminEnabled, adminMustChange bool
	var adminAuthority int
	if err := p.QueryRow(ctx, `SELECT username,display_name,location_id,enabled,must_change_password,authority_version,password_hash
 FROM auth_accounts WHERE id=1`).Scan(&adminUsername, &adminDisplay, &adminLocation, &adminEnabled, &adminMustChange, &adminAuthority, &adminHash); err != nil {
		t.Fatalf("first administrator row: %v", err)
	}
	if adminDisplay != "ARIEL COSON" || adminLocation != 1 || !adminEnabled || !adminMustChange || adminAuthority != 1 {
		t.Fatalf("first administrator: username=%q display=%q location=%d enabled=%v must_change=%v authority=%d",
			adminUsername, adminDisplay, adminLocation, adminEnabled, adminMustChange, adminAuthority)
	}

	seenIDs := map[int64]bool{1: true}
	seenHashes := map[string]bool{adminHash: true}
	rows, err := p.Query(ctx, `SELECT a.id,a.location_id,l.name,a.username,a.display_name,a.enabled,a.must_change_password,a.authority_version,a.password_hash
 FROM auth_accounts a JOIN locations l ON l.id=a.location_id WHERE a.id<>1 ORDER BY a.location_id`)
	if err != nil {
		t.Fatal(err)
	}
	count := 0
	for rows.Next() {
		var id int64
		var locationID int
		var locationName, username, displayName, hash string
		var enabled, mustChange bool
		var authority int
		if err := rows.Scan(&id, &locationID, &locationName, &username, &displayName, &enabled, &mustChange, &authority, &hash); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		if count >= len(expected) {
			rows.Close()
			t.Fatalf("unexpected extra branch account: %d %s", id, username)
		}
		want := expected[count]
		if locationID != want.locationID || locationName != want.branch || username != want.username || displayName != want.displayName {
			rows.Close()
			t.Fatalf("branch account %d differs: got location=%d/%s username=%q display=%q, want %d/%s %q %q",
				count, locationID, locationName, username, displayName, want.locationID, want.branch, want.username, want.displayName)
		}
		if id < 2 || seenIDs[id] {
			rows.Close()
			t.Fatalf("branch account %s has invalid or duplicate id %d", username, id)
		}
		if !enabled || !mustChange || authority != 1 {
			rows.Close()
			t.Fatalf("branch account %s: enabled=%v must_change=%v authority=%d, want true/true/1", username, enabled, mustChange, authority)
		}
		if !strings.HasPrefix(hash, "$argon2id$v=19$m=19456,t=2,p=1$") {
			rows.Close()
			t.Fatalf("branch account %s does not hold an auth.HashPassword argon2id hash", username)
		}
		for _, candidate := range append(trivialBranchPasswords, strings.ToLower(username), strings.ToLower(displayName)) {
			if auth.VerifyPassword(hash, candidate) {
				rows.Close()
				t.Fatalf("branch account %s verifies a trivial or known password %q", username, candidate)
			}
		}
		if seenHashes[hash] {
			rows.Close()
			t.Fatalf("branch account %s shares a password hash with another account", username)
		}
		seenIDs[id] = true
		seenHashes[hash] = true
		count++
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		t.Fatal(err)
	}
	rows.Close()
	if count != len(expected) {
		t.Fatalf("branch accounts %d, want %d", count, len(expected))
	}

	settingRows, err := p.Query(ctx, `SELECT branch_location_id,commission_rate_percent::text,updated_by_account_id
 FROM branch_settings ORDER BY branch_location_id`)
	if err != nil {
		t.Fatal(err)
	}
	settings := 0
	for settingRows.Next() {
		var branchID, author int
		var rate string
		if err := settingRows.Scan(&branchID, &rate, &author); err != nil {
			settingRows.Close()
			t.Fatal(err)
		}
		if settings >= len(expected) {
			settingRows.Close()
			t.Fatalf("unexpected extra branch_settings row for branch %d", branchID)
		}
		want := expected[settings]
		if branchID != want.locationID || rate != want.rate || author != 1 {
			settingRows.Close()
			t.Fatalf("branch_settings row %d differs: got branch=%d rate=%s author=%d, want %d/%s/1",
				settings, branchID, rate, author, want.locationID, want.rate)
		}
		settings++
	}
	if err := settingRows.Err(); err != nil {
		settingRows.Close()
		t.Fatal(err)
	}
	settingRows.Close()
	if settings != len(expected) {
		t.Fatalf("branch_settings rows %d, want %d", settings, len(expected))
	}
	var warehouseSetting int
	if err := p.QueryRow(ctx, "SELECT count(*) FROM branch_settings WHERE branch_location_id=1").Scan(&warehouseSetting); err != nil {
		t.Fatal(err)
	}
	if warehouseSetting != 0 {
		t.Fatal("the warehouse must never hold a commission setting")
	}
}

func TestSeededBranchPasswordsAreFreshAtInstallation(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	source := theSource(t)
	admin := generatedAdmin(t)
	installHashes := func(t *testing.T) map[string]string {
		t.Helper()
		p := testpg.Open(t)
		if err := db.Apply(ctx, p); err != nil {
			t.Fatal(err)
		}
		if err := bootstrap.Import(ctx, p, source, admin); err != nil {
			t.Fatal(err)
		}
		rows, err := p.Query(ctx, "SELECT username,password_hash FROM auth_accounts WHERE id<>1")
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		hashes := map[string]string{}
		for rows.Next() {
			var username, hash string
			if err := rows.Scan(&username, &hash); err != nil {
				t.Fatal(err)
			}
			hashes[username] = hash
		}
		if err := rows.Err(); err != nil {
			t.Fatal(err)
		}
		return hashes
	}
	first := installHashes(t)
	second := installHashes(t)
	if len(first) != len(theSeededOperators()) || len(second) != len(theSeededOperators()) {
		t.Fatalf("branch accounts: first=%d second=%d, want %d", len(first), len(second), len(theSeededOperators()))
	}
	for _, operator := range theSeededOperators() {
		f, fOK := first[operator.username]
		s, sOK := second[operator.username]
		if !fOK || !sOK {
			t.Fatalf("missing branch account %s", operator.username)
		}
		if f == s {
			t.Fatalf("branch account %s received the same password hash in two installations", operator.username)
		}
		if auth.VerifyPassword(s, f) {
			t.Fatalf("branch account %s second hash verifies the first hash as a password", operator.username)
		}
	}
}

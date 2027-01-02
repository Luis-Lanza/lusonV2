package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/bootstrap"
	"luson/api/internal/config"
	"luson/api/internal/db"
	"luson/api/internal/testpg"
)

func poolDSN(t *testing.T, p *pgxpool.Pool) string {
	t.Helper()
	cfg := p.Config().ConnConfig
	u := url.URL{
		Scheme:   "postgres",
		User:     url.UserPassword(cfg.User, cfg.Password),
		Host:     net.JoinHostPort(cfg.Host, strconv.Itoa(int(cfg.Port))),
		Path:     "/" + cfg.Database,
		RawQuery: "sslmode=disable",
	}
	if cfg.Host == "" || cfg.Database == "" {
		t.Fatal("fixture pool has no host or database")
	}
	return u.String()
}

func databaseDigest(t *testing.T, ctx context.Context, p *pgxpool.Pool) string {
	t.Helper()
	rows, err := p.Query(ctx, "SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")
	if err != nil {
		t.Fatal(err)
	}
	var tables []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			rows.Close()
			t.Fatal(err)
		}
		tables = append(tables, name)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		t.Fatal(err)
	}
	rows.Close()
	sum := sha256.New()
	for _, table := range tables {
		var content string
		query := fmt.Sprintf("SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY to_jsonb(x)::text),'[]'::jsonb)::text FROM %s x", pgx.Identifier{table}.Sanitize())
		if err := p.QueryRow(ctx, query).Scan(&content); err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(sum, "%s=%s\n", table, content)
	}
	return hex.EncodeToString(sum.Sum(nil))
}

func TestResetCommandAgainstDatabase(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Minute)
	defer cancel()
	p := testpg.Open(t)
	if err := db.Apply(ctx, p); err != nil {
		t.Fatal(err)
	}
	if err := bootstrap.Seed(ctx, p, config.LocalTrial); err != nil {
		t.Fatal(err)
	}
	if _, err := p.Exec(ctx, "INSERT INTO locations(id,name) VALUES(8,'SUC 7')"); err != nil {
		t.Fatal(err)
	}
	credentials := make([]bootstrap.Credentials, 3)
	for i := range credentials {
		credentials[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if err := bootstrap.Provision(ctx, p, credentials); err != nil {
		t.Fatal(err)
	}
	before := databaseDigest(t, ctx, p)
	database := p.Config().ConnConfig.Database

	cleanEnv(t)
	t.Setenv("LUSON_DATABASE_URL", poolDSN(t, p))
	t.Setenv("LUSON_ADMIN_USERNAME", "reset_admin")
	t.Setenv("LUSON_ADMIN_PASSWORD_FILE", privatePassword(t, "generated-reset-password", 0600))

	run := func(t *testing.T, args ...string) (int, string, string) {
		t.Helper()
		var stdout, stderr bytes.Buffer
		code := execute(args, &stdout, &stderr)
		return code, stdout.String(), stderr.String()
	}

	if code, out, errout := run(t, "--reset", "--confirm", "wrong"); code != 1 || out != "" || !strings.Contains(errout, bootstrap.ErrResetConfirmation.Error()) {
		t.Fatalf("wrong confirmation: exit=%d stdout=%q stderr=%q", code, out, errout)
	}
	if after := databaseDigest(t, ctx, p); after != before {
		t.Fatal("the wrong confirmation wrote to the database")
	}
	if code, out, errout := run(t, "--reset"); code != 2 || out != "" || !strings.Contains(errout, "usage: importer") {
		t.Fatalf("missing confirmation: exit=%d stdout=%q stderr=%q", code, out, errout)
	}
	if after := databaseDigest(t, ctx, p); after != before {
		t.Fatal("the missing confirmation wrote to the database")
	}
	// The normal no-argument run keeps its old refusal message against existing
	// accounts, and still writes nothing.
	if code, out, errout := run(t); code != 1 || out != "" || errout != "existing accounts present; installation refused\n" {
		t.Fatalf("normal import with existing accounts: exit=%d stdout=%q stderr=%q", code, out, errout)
	}
	if after := databaseDigest(t, ctx, p); after != before {
		t.Fatal("the refused normal import wrote to the database")
	}

	if code, out, errout := run(t, "--reset", "--confirm", database); code != 0 || errout != "" || out != "reset and first installation completed\n" {
		t.Fatalf("confirmed reset: exit=%d stdout=%q stderr=%q", code, out, errout)
	}
	for table, want := range map[string]int{
		"locations": 7, "catalog_entries": 81, "catalog_variants": 157,
		"inventory_balances": 1099, "branch_prices": 486, "wholesale_prices": 76,
		"initialization_metadata": 1, "auth_accounts": 7, "branch_settings": 6, "schema_migrations": 101,
	} {
		var n int
		if err := p.QueryRow(ctx, "SELECT count(*) FROM "+table).Scan(&n); err != nil || n != want {
			t.Fatalf("%s count %d, want %d (%v)", table, n, want, err)
		}
	}
	var old int
	if err := p.QueryRow(ctx, "SELECT count(*) FROM locations WHERE id=8 OR name='SUC 7'").Scan(&old); err != nil || old != 0 {
		t.Fatalf("old branch survived the command reset: %d (%v)", old, err)
	}
	var adminDisplay string
	if err := p.QueryRow(ctx, "SELECT display_name FROM auth_accounts WHERE id=1 AND username='reset_admin'").Scan(&adminDisplay); err != nil || adminDisplay != "ARIEL COSON" {
		t.Fatalf("first administrator display name %q (%v)", adminDisplay, err)
	}
	var branchAccounts int
	if err := p.QueryRow(ctx, `SELECT count(*) FROM auth_accounts WHERE id<>1 AND enabled AND must_change_password AND authority_version=1 AND location_id BETWEEN 2 AND 7`).Scan(&branchAccounts); err != nil || branchAccounts != 6 {
		t.Fatalf("branch accounts %d (%v)", branchAccounts, err)
	}
	var settings string
	if err := p.QueryRow(ctx, `SELECT string_agg(branch_location_id||':'||commission_rate_percent::text||':'||updated_by_account_id, ',' ORDER BY branch_location_id) FROM branch_settings`).Scan(&settings); err != nil || settings != "2:0.00:1,3:4.50:1,4:3.00:1,5:0.00:1,6:3.00:1,7:3.00:1" {
		t.Fatalf("branch settings %q (%v)", settings, err)
	}
	if err := bootstrap.Check(ctx, p); err != nil {
		t.Fatal(err)
	}
}

package auth_test

import (
	"context"
	"testing"
	"time"

	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/config"
	"luson/api/internal/testpg"
)

// TestAccountNameResolvesTheIssuingAccount pins the one read the certificate makes to name the
// account that issued a sale (S8): the display name of the account, the username when the account
// states no display name, and the empty string when the account does not resolve at all.
//
// An account retired (soft-deleted) is indistinguishable from an account that never existed, which is
// exactly the absence the paper prints as no user line: the read is of live accounts only.
func TestAccountNameResolvesTheIssuingAccount(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	p := testpg.Open(t)
	if bootstrap.Initialize(ctx, p, config.LocalTrial) != nil {
		t.Fatal("fixture initialization failed")
	}
	creds := make([]bootstrap.Credentials, 3)
	for i := range creds {
		creds[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if bootstrap.Provision(ctx, p, creds) != nil {
		t.Fatal("fixture provisioning failed")
	}
	service, err := auth.New(p, nil)
	if err != nil {
		t.Fatal("service failed")
	}
	// The bootstrap writes no display name at all, so an account named only by its username is the
	// state a fresh installation really is in.
	name, err := service.AccountName(ctx, 2)
	if err != nil {
		t.Fatalf("the issuing account must resolve: %v", err)
	}
	if name != creds[1].Username {
		t.Fatalf("an account without a display name must answer its username: %q want %q",
			name, creds[1].Username)
	}

	// A stated display name is the name the paper prints.
	if _, err = p.Exec(ctx, `UPDATE auth_accounts SET display_name=$2 WHERE id=$1`, 3,
		"Sebastián Velasquez"); err != nil {
		t.Fatal("display name fixture failed")
	}
	if name, err = service.AccountName(ctx, 3); err != nil || name != "Sebastián Velasquez" {
		t.Fatalf("the stated display name must resolve as it is: %q %v", name, err)
	}
	// A display name of blanks states nothing, so the username is the name of the account.
	if _, err = p.Exec(ctx, `UPDATE auth_accounts SET display_name='   ' WHERE id=3`); err != nil {
		t.Fatal("blank display name fixture failed")
	}
	if name, err = service.AccountName(ctx, 3); err != nil || name != creds[2].Username {
		t.Fatalf("a blank display name must fall back to the username: %q %v", name, err)
	}

	// Retirement is not a name: a soft-deleted account answers nothing at all.
	if _, err = p.Exec(ctx, `UPDATE auth_accounts SET display_name='Retired Person',
		enabled=false,deleted_at=CURRENT_TIMESTAMP WHERE id=3`); err != nil {
		t.Fatal("retirement fixture failed")
	}
	if name, err = service.AccountName(ctx, 3); err != nil || name != "" {
		t.Fatalf("a retired account must name nobody: %q %v", name, err)
	}
	// Neither is an id no account ever had.
	if name, err = service.AccountName(ctx, 999999); err != nil || name != "" {
		t.Fatalf("an unknown account must name nobody: %q %v", name, err)
	}
	// The read writes nothing: the live account it resolved a moment ago is unchanged and still
	// resolves.
	if name, err = service.AccountName(ctx, 2); err != nil || name != creds[1].Username {
		t.Fatalf("the read must not change the account it read: %q %v", name, err)
	}
}

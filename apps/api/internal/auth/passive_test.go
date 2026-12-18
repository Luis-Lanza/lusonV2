package auth_test

import (
	"context"
	"errors"
	"fmt"
	"reflect"
	"testing"
	"time"

	"luson/api/internal/auth"
	"luson/api/internal/bootstrap"
	"luson/api/internal/config"
	"luson/api/internal/testpg"
)

func TestR03PeekPostgres(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	p := testpg.Open(t)
	if bootstrap.Initialize(ctx, p, config.LocalTrial) != nil {
		t.Fatal("passive fixture initialization failed")
	}
	creds := make([]bootstrap.Credentials, 3)
	for i := range creds {
		creds[i] = bootstrap.Credentials{Username: "u" + testpg.Random(t)[:20], Password: testpg.Random(t)}
	}
	if bootstrap.Provision(ctx, p, creds) != nil {
		t.Fatal("passive fixture provisioning failed")
	}
	now := time.Date(2026, 1, 1, 12, 0, 0, 0, time.UTC)
	start := now
	svc, err := auth.New(p, func() time.Time { return now })
	if err != nil {
		t.Fatal("passive service failed")
	}
	tokens := make([]string, 3)
	sessions := make([]auth.Session, 3)
	for i, c := range creds {
		sessions[i], tokens[i], err = svc.Login(ctx, c.Username, c.Password, fmt.Sprintf("127.0.0.%d", i+1), "")
		if err != nil {
			t.Fatal("passive assigned login failed")
		}
	}
	type state struct {
		seen    time.Time
		revoked *time.Time
	}
	snapshot := func(account int) state {
		t.Helper()
		var row state
		if p.QueryRow(ctx, "SELECT last_seen_at,revoked_at FROM auth_sessions WHERE account_id=$1", account).Scan(&row.seen, &row.revoked) != nil {
			t.Fatal("passive state snapshot failed")
		}
		return row
	}
	expectFailure := func(service *auth.Service, context context.Context, token string, want error) {
		t.Helper()
		session, deadline, err := service.Peek(context, token)
		if !errors.Is(err, want) || !reflect.DeepEqual(session, auth.Session{}) || !deadline.IsZero() {
			t.Fatal("Peek failure not sanitized and zero")
		}
	}
	for i := range tokens {
		t.Run(fmt.Sprintf("live_account_%d", i+1), func(t *testing.T) {
			before := snapshot(i + 1)
			for probe := 0; probe < 5; probe++ {
				got, deadline, err := svc.Peek(ctx, tokens[i])
				if err != nil || got.Identity != sessions[i].Identity || !deadline.IsZero() {
					t.Fatal("live non-touch session validation unavailable")
				}
			}
			if !reflect.DeepEqual(before, snapshot(i+1)) {
				t.Fatal("Peek modified session state")
			}
		})
	}
	t.Run("repeated_probes_do_not_renew_and_time_does_not_expire", func(t *testing.T) {
		before := snapshot(2)
		for _, elapsed := range []time.Duration{auth.TouchInterval, 5 * time.Minute, 30 * time.Minute, 8 * time.Hour, 30 * 24 * time.Hour} {
			now = start.Add(elapsed)
			got, deadline, err := svc.Peek(ctx, tokens[1])
			if err != nil || got.Identity != sessions[1].Identity || !deadline.IsZero() || !reflect.DeepEqual(before, snapshot(2)) {
				t.Fatal("Peek changed activity or a time rule expired the session")
			}
		}
	})
	t.Run("ordinary_current_still_records_activity", func(t *testing.T) {
		now = start.Add(auth.TouchInterval)
		before := snapshot(1)
		session, err := svc.Current(ctx, tokens[0])
		after := snapshot(1)
		if err != nil || session.Identity != sessions[0].Identity || !after.seen.Equal(now) || before.seen.Equal(after.seen) || !reflect.DeepEqual(before.revoked, after.revoked) {
			t.Fatalf("ordinary Current activity record changed: err=%v before=%+v after=%+v now=%v", err, before, after, now)
		}
		got, deadline, err := svc.Peek(ctx, tokens[0])
		if err != nil || got.Identity != session.Identity || !deadline.IsZero() || !reflect.DeepEqual(after, snapshot(1)) {
			t.Fatal("Peek changed recorded activity")
		}
	})
	t.Run("logout_and_revoke", func(t *testing.T) {
		now = start.Add(2 * time.Minute)
		if svc.Logout(ctx, tokens[2]) != nil {
			t.Fatal("passive test logout failed")
		}
		before := snapshot(3)
		expectFailure(svc, ctx, tokens[2], auth.ErrSession)
		if !reflect.DeepEqual(before, snapshot(3)) || before.revoked == nil {
			t.Fatal("revoked authority/state changed")
		}
	})
	t.Run("session_persists_past_legacy_time_ceilings", func(t *testing.T) {
		for _, elapsed := range []time.Duration{30*time.Minute + time.Second, 8*time.Hour + time.Second, 365 * 24 * time.Hour} {
			now = start.Add(elapsed)
			session, err := svc.Current(ctx, tokens[0])
			if err != nil || session.Identity != sessions[0].Identity {
				t.Fatalf("live session expired by time: elapsed=%v err=%v session=%+v want=%+v", elapsed, err, session, sessions[0])
			}
			got, deadline, err := svc.Peek(ctx, tokens[0])
			if err != nil || got.Identity != sessions[0].Identity || !deadline.IsZero() {
				t.Fatal("live passive session expired by time")
			}
		}
	})
	t.Run("authority_changes_still_close", func(t *testing.T) {
		if _, err := p.Exec(ctx, "UPDATE auth_accounts SET authority_version=authority_version+1 WHERE id=2"); err != nil {
			t.Fatal("authority change setup failed")
		}
		expectFailure(svc, ctx, tokens[1], auth.ErrSession)
		if _, err := svc.Current(ctx, tokens[1]); err != auth.ErrSession {
			t.Fatalf("stale authority accepted after version change: err=%v", err)
		}
		if _, err := p.Exec(ctx, "UPDATE auth_accounts SET enabled=false WHERE id=2"); err != nil {
			t.Fatal("account disable setup failed")
		}
		expectFailure(svc, ctx, tokens[1], auth.ErrSession)
	})
	t.Run("dependencies_and_invalid_tokens", func(t *testing.T) {
		empty, _ := auth.New(nil, nil)
		var missing *auth.Service
		expectFailure(missing, ctx, tokens[0], auth.ErrUnavailable)
		expectFailure(empty, ctx, tokens[0], auth.ErrUnavailable)
		expectFailure(&auth.Service{}, ctx, tokens[0], auth.ErrUnavailable)
		expectFailure(svc, nil, tokens[0], auth.ErrUnavailable)
		for _, token := range []string{"", "invalid", tokens[0] + "="} {
			expectFailure(svc, ctx, token, auth.ErrSession)
		}
		unissued, err := auth.RandomToken()
		if err != nil {
			t.Fatal("unissued token generation failed")
		}
		expectFailure(svc, ctx, unissued, auth.ErrSession)
	})
	t.Run("cancellation_and_unavailable", func(t *testing.T) {
		now = start.Add(2 * time.Minute)
		canceled, stop := context.WithCancel(ctx)
		stop()
		expectFailure(svc, canceled, tokens[0], context.Canceled)
		expired, stop := context.WithDeadline(ctx, time.Unix(1, 0))
		defer stop()
		expectFailure(svc, expired, tokens[0], context.DeadlineExceeded)
		closed := testpg.Open(t)
		closed.Close()
		unavailable, err := auth.New(closed, nil)
		if err != nil {
			t.Fatal("closed-pool service fixture failed")
		}
		expectFailure(unavailable, ctx, tokens[0], auth.ErrUnavailable)
	})
}

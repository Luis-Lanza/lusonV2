package auth

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

const (
	TouchInterval  = time.Minute
	ThrottleWindow = time.Minute
	IPLimit        = 10
	UserLimit      = 10
	GlobalLimit    = 60
)

var (
	ErrCredentials = errors.New("invalid credentials")
	ErrSession     = errors.New("session unavailable")
	ErrLimited     = errors.New("login rate limited")
)

type Location struct {
	ID   int    `json:"id"`
	Name string `json:"name"`
}
type Identity struct {
	DisplayName        string   `json:"display_name"`
	MustChangePassword bool     `json:"must_change_password"`
	AccountID          int      `json:"account_id"`
	Username           string   `json:"username"`
	Location           Location `json:"location"`
}
type Session struct {
	Identity Identity
}
type Service struct {
	pool    *pgxpool.Pool
	now     func() time.Time
	dummy   string
	hashing chan struct{}
}

func New(pool *pgxpool.Pool, clock func() time.Time) (*Service, error) {
	if clock == nil {
		clock = time.Now
	}
	secret, err := RandomToken()
	if err != nil {
		return nil, err
	}
	dummy, err := HashPassword(secret)
	if err != nil {
		return nil, err
	}
	return &Service{pool: pool, now: clock, dummy: dummy, hashing: make(chan struct{}, 2)}, nil
}

func RandomToken() (string, error) {
	b := make([]byte, 32)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return base64.RawURLEncoding.EncodeToString(b), nil
}
func validToken(token string) bool {
	b, err := base64.RawURLEncoding.Strict().DecodeString(token)
	return err == nil && len(b) == 32 && len(token) == 43
}
func tokenHash(token string) []byte { sum := sha256.Sum256([]byte(token)); return sum[:] }

// CSRF is derived from a secret cookie, never from caller identity/location.
// Domain separation keeps it distinct from the database session hash.
func CSRF(token string) string {
	sum := sha256.Sum256([]byte("luson-csrf-v1:" + token))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func bucket(value string, offset int) int {
	sum := sha256.Sum256([]byte(value))
	return int(binary.BigEndian.Uint32(sum[:4])%4096) + offset
}

// Fixed cardinality and transaction serialization bound database limiter state.
// Collisions fail conservatively; counters are persisted across process restarts.
func (s *Service) limit(ctx context.Context, ip, user string, now time.Time) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(context.WithoutCancel(ctx))
	for _, item := range []struct{ id, max int }{{-1, GlobalLimit}, {bucket(ip, 0), IPLimit}, {bucket(user, 4096), UserLimit}} {
		var attempts int
		err := tx.QueryRow(ctx, `INSERT INTO auth_throttle(bucket,window_start,attempts) VALUES($1,$2,1)
   ON CONFLICT(bucket) DO UPDATE SET
   window_start=CASE WHEN auth_throttle.window_start <= $2-$3::interval THEN $2 ELSE auth_throttle.window_start END,
   attempts=CASE WHEN auth_throttle.window_start <= $2-$3::interval THEN 1 ELSE auth_throttle.attempts+1 END
   WHERE auth_throttle.window_start <= $2-$3::interval OR auth_throttle.attempts<$4
   RETURNING attempts`, item.id, now, "60 seconds", item.max).Scan(&attempts)
		if errors.Is(err, pgx.ErrNoRows) {
			return ErrLimited
		}
		if err != nil {
			return err
		}
	}
	return tx.Commit(ctx)
}

func (s *Service) Login(ctx context.Context, user, password, ip, previous string) (Session, string, error) {
	now := s.now().UTC()
	if err := s.limit(ctx, ip, user, now); err != nil {
		return Session{}, "", err
	}
	// Additional process-local concurrency cap; reject rather than queue hashes.
	select {
	case s.hashing <- struct{}{}:
		defer func() { <-s.hashing }()
	default:
		return Session{}, "", ErrLimited
	}
	var identity Identity
	var encoded string
	var version int64
	err := s.pool.QueryRow(ctx, `SELECT a.id,a.username,l.id,l.name,a.display_name,a.must_change_password,a.password_hash,a.authority_version
 FROM auth_accounts a JOIN locations l ON l.id=a.location_id WHERE a.username=$1 AND a.enabled`, user).Scan(&identity.AccountID, &identity.Username, &identity.Location.ID, &identity.Location.Name, &identity.DisplayName, &identity.MustChangePassword, &encoded, &version)
	if err != nil && !errors.Is(err, pgx.ErrNoRows) {
		return Session{}, "", err
	}
	found := err == nil
	if !found {
		encoded = s.dummy
	}
	// Even missing or invalid credentials perform the same bounded dummy hash.
	candidate := password
	valid := ValidCredentials(user, password)
	if !valid {
		candidate = "invalid bounded credential"
		encoded = s.dummy
	}
	verified := VerifyPassword(encoded, candidate)
	if !found || !valid || !verified {
		return Session{}, "", ErrCredentials
	}
	token, err := RandomToken()
	if err != nil {
		return Session{}, "", err
	}
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Session{}, "", err
	}
	defer tx.Rollback(context.WithoutCancel(ctx))
	// Serialize against account lifecycle changes after the expensive verification.
	var latestHash string
	var latestVersion int64
	var enabled bool
	err = tx.QueryRow(ctx, `SELECT password_hash,authority_version,enabled FROM auth_accounts WHERE id=$1 FOR UPDATE`, identity.AccountID).Scan(&latestHash, &latestVersion, &enabled)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && (!enabled || latestHash != encoded || latestVersion != version)) {
		return Session{}, "", ErrCredentials
	}
	if err != nil {
		return Session{}, "", err
	}
	if validToken(previous) {
		if _, err := tx.Exec(ctx, "UPDATE auth_sessions SET revoked_at=$2 WHERE token_hash=$1 AND revoked_at IS NULL", tokenHash(previous), now); err != nil {
			return Session{}, "", err
		}
	}
	// Expired sessions no longer exist: closing authority is explicit and never by time.
	if _, err := tx.Exec(ctx, `INSERT INTO auth_sessions(token_hash,account_id,created_at,last_seen_at,authority_version) VALUES($1,$2,$3,$3,$4)`, tokenHash(token), identity.AccountID, now, version); err != nil {
		return Session{}, "", err
	}
	if err := tx.Commit(ctx); err != nil {
		return Session{}, "", err
	}
	return Session{identity}, token, nil
}

func (s *Service) Current(ctx context.Context, token string) (Session, error) {
	if !validToken(token) {
		return Session{}, ErrSession
	}
	now := s.now().UTC()
	var session Session
	// One conditional statement: logout cannot be undone by an activity touch.
	// Sessions never expire by time; only revocation, account state or authority version closes them.
	err := s.pool.QueryRow(ctx, `WITH live AS (
 UPDATE auth_sessions SET
 last_seen_at=CASE WHEN last_seen_at <= $2::timestamptz - $3::interval THEN $2::timestamptz ELSE last_seen_at END
 WHERE token_hash=$1 AND revoked_at IS NULL
 AND EXISTS (SELECT 1 FROM auth_accounts a WHERE a.id=auth_sessions.account_id AND a.enabled AND a.authority_version=auth_sessions.authority_version)
 RETURNING account_id)
 SELECT a.id,a.username,l.id,l.name,a.display_name,a.must_change_password FROM live
 JOIN auth_accounts a ON a.id=live.account_id JOIN locations l ON l.id=a.location_id`, tokenHash(token), now, "60 seconds").Scan(&session.Identity.AccountID, &session.Identity.Username, &session.Identity.Location.ID, &session.Identity.Location.Name, &session.Identity.DisplayName, &session.Identity.MustChangePassword)
	if errors.Is(err, pgx.ErrNoRows) {
		return Session{}, ErrSession
	}
	return session, err
}

// ErrUnavailable hides connection/driver details from passive callers.
var ErrUnavailable = errors.New("authentication unavailable")

// Peek validates without renewing activity. Sessions have no time deadline, so the
// second return value is always the zero time; this statement does not promise atomic
// authorization with a later concurrent logout.
func (s *Service) Peek(ctx context.Context, token string) (Session, time.Time, error) {
	if s == nil || ctx == nil || s.pool == nil || s.now == nil {
		return Session{}, time.Time{}, ErrUnavailable
	}
	if !validToken(token) {
		return Session{}, time.Time{}, ErrSession
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var session Session
	err := s.pool.QueryRow(ctx, `SELECT a.id,a.username,l.id,l.name,a.display_name,a.must_change_password
 FROM auth_sessions s JOIN auth_accounts a ON a.id=s.account_id
 JOIN locations l ON l.id=a.location_id
 WHERE s.token_hash=$1 AND s.revoked_at IS NULL
 AND a.enabled AND a.authority_version=s.authority_version`, tokenHash(token)).Scan(
		&session.Identity.AccountID, &session.Identity.Username, &session.Identity.Location.ID,
		&session.Identity.Location.Name, &session.Identity.DisplayName, &session.Identity.MustChangePassword)
	if errors.Is(err, pgx.ErrNoRows) {
		return Session{}, time.Time{}, ErrSession
	}
	if err != nil {
		if ctx.Err() != nil {
			return Session{}, time.Time{}, ctx.Err()
		}
		return Session{}, time.Time{}, ErrUnavailable
	}
	return session, time.Time{}, nil
}

func (s *Service) Logout(ctx context.Context, token string) error {
	if !validToken(token) {
		return nil
	}
	_, err := s.pool.Exec(ctx, "UPDATE auth_sessions SET revoked_at=$2 WHERE token_hash=$1 AND revoked_at IS NULL", tokenHash(token), s.now().UTC())
	return err
}

type identityKey struct{}

func IdentityFrom(ctx context.Context) (Identity, bool) {
	identity, ok := ctx.Value(identityKey{}).(Identity)
	return identity, ok
}

// Middleware provides reusable server-resolved identity for later inventory.
// Future mutation handlers must additionally apply the HTTP origin/CSRF guard.
func (s *Service) Middleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		cookies := r.CookiesNamed("luson_session")
		if len(cookies) != 1 {
			http.Error(w, "unauthenticated", 401)
			return
		}
		session, err := s.Current(r.Context(), cookies[0].Value)
		if err != nil {
			if errors.Is(err, ErrSession) {
				http.Error(w, "unauthenticated", 401)
			} else {
				http.Error(w, "service unavailable", 503)
			}
			return
		}
		if session.Identity.MustChangePassword {
			http.Error(w, "password change required", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), identityKey{}, session.Identity)))
	})
}

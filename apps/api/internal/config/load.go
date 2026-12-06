package config

import (
	"errors"
	"io"
	"os"
	"strconv"
	"strings"
	"syscall"

	"github.com/jackc/pgx/v5/pgxpool"
)

const maxDatabaseURLBytes = 4096

// maxSecretBytes bounds every private secret file this package reads. It is a bound
// on the read, not the policy of a value: the password rules are authentication's.
const maxSecretBytes = 4096

// Admin is the first administrator's login. The username comes from the
// environment; the password only ever comes from a private file.
type Admin struct {
	Username string
	Password string
}

func privateOwner(uid uint32) bool { return uid == uint32(os.Getuid()) }

// LoadEnv accepts exactly one PRESENT provider. Errors intentionally contain
// neither paths, URLs, file contents nor driver diagnostics. Environment DSNs
// remain compatible with generated tests; deployments use private file secrets.
func LoadEnv() (Config, error) {
	fail := func() (Config, error) {
		return Config{}, errors.New("invalid database configuration")
	}
	raw, direct := os.LookupEnv("LUSON_DATABASE_URL")
	path, file := os.LookupEnv("LUSON_DATABASE_URL_FILE")
	if direct == file {
		return fail()
	}
	for _, identity := range []struct {
		key    string
		actual int
	}{{"LUSON_APP_UID", os.Getuid()}, {"LUSON_APP_GID", os.Getgid()}} {
		if value, present := os.LookupEnv(identity.key); present {
			parsed, err := strconv.ParseUint(value, 10, 32)
			if err != nil || parsed == 0 || parsed != uint64(identity.actual) {
				return fail()
			}
		}
	}
	if file {
		data, err := readPrivateSecret(path, maxDatabaseURLBytes)
		if err != nil {
			return fail()
		}
		raw = strings.TrimSuffix(string(data), "\n")
	}
	if len(raw) == 0 || len(raw) > maxDatabaseURLBytes || strings.ContainsAny(raw, "\r\n\x00") || strings.TrimSpace(raw) != raw {
		return fail()
	}
	cfg, err := Parse(raw, os.Getenv("LUSON_PROFILE"))
	if err != nil {
		// The one refusal this loader does not flatten: an operator has to be told
		// which field a production URL is missing. It names a parameter, never a
		// path, a value or a driver diagnostic.
		if errors.Is(err, ErrMissingSSLMode) {
			return Config{}, ErrMissingSSLMode
		}
		return fail()
	}
	// The URL parser alone does not validate PostgreSQL connection options.
	if _, err := pgxpool.ParseConfig(raw); err != nil {
		return fail()
	}
	return cfg, nil
}

// LoadAdmin reads the first administrator of a first installation: the username from
// LUSON_ADMIN_USERNAME and the password from the private file
// LUSON_ADMIN_PASSWORD_FILE. There is no environment password provider, because an
// environment value is readable from `docker inspect`, a process listing and a crash
// dump, and the administrator of a deployment is the credential that matters most.
//
// Errors carry neither the path, the contents nor the environment value, the same way
// the database configuration refuses them.
func LoadAdmin() (Admin, error) {
	fail := func() (Admin, error) {
		return Admin{}, errors.New("invalid administrator configuration")
	}
	username, present := os.LookupEnv("LUSON_ADMIN_USERNAME")
	if !present || username == "" || strings.TrimSpace(username) != username {
		return fail()
	}
	path, present := os.LookupEnv("LUSON_ADMIN_PASSWORD_FILE")
	if !present || path == "" {
		return fail()
	}
	data, err := readPrivateSecret(path, maxSecretBytes)
	if err != nil {
		return fail()
	}
	// One terminal newline is the editor's, not the password's. Any other control
	// character or surrounding whitespace makes the file ambiguous, and an operator
	// cannot see a hidden password to notice it.
	password := strings.TrimSuffix(string(data), "\n")
	if password == "" || len(password) > maxSecretBytes || strings.TrimSpace(password) != password || strings.ContainsAny(password, "\r\n\x00") {
		return fail()
	}
	return Admin{username, password}, nil
}

// readPrivateSecret reads one bounded secret from a private file: a regular,
// unswappable, current-UID-owned file with exactly 0600 permission bits.
func readPrivateSecret(path string, limit int) ([]byte, error) {
	refused := errors.New("private provider refused")
	before, err := os.Lstat(path)
	if err != nil || !before.Mode().IsRegular() {
		return nil, refused
	}
	// NOFOLLOW prevents last-component substitution; NONBLOCK avoids hanging on
	// a FIFO swapped in between lstat/open. Validate the opened inode, not just path.
	fd, err := syscall.Open(path, syscall.O_RDONLY|syscall.O_NOFOLLOW|syscall.O_NONBLOCK|syscall.O_CLOEXEC, 0)
	if err != nil {
		return nil, refused
	}
	f := os.NewFile(uintptr(fd), "private configuration")
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() || info.Mode().Perm() != 0600 || info.Mode()&(os.ModeSetuid|os.ModeSetgid|os.ModeSticky) != 0 || !os.SameFile(before, info) || info.Size() < 1 || info.Size() > int64(limit) {
		return nil, refused
	}
	owner, ok := info.Sys().(*syscall.Stat_t)
	if !ok || !privateOwner(owner.Uid) {
		return nil, refused
	}
	data, err := io.ReadAll(io.LimitReader(f, int64(limit)+1))
	if err != nil || len(data) > limit || int64(len(data)) != info.Size() {
		return nil, refused
	}
	return data, nil
}

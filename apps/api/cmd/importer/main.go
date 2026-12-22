// Command importer is the documented first installation of a clean deployment: the
// versioned places, the versioned catalog (76 batteries and 5 complementary products)
// with its branch and wholesale prices and zero balance matrix, the provenance of the
// import, and the first administrator. It creates no listener and no route; the first
// login is the existing authenticated route's act.
package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/bootstrap"
	"luson/api/internal/catalog"
	"luson/api/internal/config"
	"luson/api/internal/db"
)

// budget bounds the whole command: the schema application of an empty database plus one
// transaction. It is deliberately more than the server's own default startup budget
// (`config.DefaultStartupBudget`, 90 s), because this is the one step nobody races: no
// listener is waiting for it. It is not read from the environment: an operator tuning the
// server's startup budget must not silently shorten the act that installs the schema.
const budget = 5 * time.Minute

func main() { os.Exit(execute(os.Args[1:], os.Stdout, os.Stderr)) }

// execute is the whole command, so its exit code and its exact messages are testable
// without a process. Exit 2 refuses usage or configuration before anything is attempted;
// exit 1 refuses the installation itself.
func execute(args []string, stdout, stderr io.Writer) int {
	if len(args) != 0 {
		fmt.Fprintln(stderr, "usage: importer")
		return 2
	}
	settings, err := config.LoadEnv()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	admin, err := config.LoadAdmin()
	if err != nil {
		fmt.Fprintln(stderr, err)
		return 2
	}
	// The versioned source is embedded at build time, so a defect here is a defect of the
	// binary and is reported before any connection is opened.
	source, err := catalog.LoadSource()
	if err != nil {
		fmt.Fprintln(stderr, "the versioned source is invalid")
		return 1
	}
	ctx, cancel := context.WithTimeout(context.Background(), budget)
	defer cancel()
	pool, err := pgxpool.New(ctx, settings.DatabaseURL)
	if err != nil {
		fmt.Fprintln(stderr, "database configuration could not be opened")
		return 1
	}
	defer pool.Close()
	if err := db.Apply(ctx, pool); err != nil {
		// Driver errors can contain connection data or SQL values. Do not echo them.
		fmt.Fprintln(stderr, "schema application failed; verify connectivity and migration tracking privately")
		return 1
	}
	err = bootstrap.Import(ctx, pool, source, bootstrap.Admin{Username: admin.Username, Password: admin.Password})
	switch {
	case err == nil:
		fmt.Fprintln(stdout, "first installation completed")
		return 0
	case errors.Is(err, bootstrap.ErrAccountsExist), errors.Is(err, bootstrap.ErrAdminCredentials):
		// The two named refusals: they say which fact of the deployment is wrong and carry
		// neither a value nor a diagnostic.
		fmt.Fprintln(stderr, err)
		return 1
	default:
		fmt.Fprintln(stderr, "installation refused; verify the versioned source and the database state privately")
		return 1
	}
}

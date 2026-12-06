package main

// A startup that exhausts its declared budget must say so, and say where it was,
// without turning into a driver report. Only these steps touch PostgreSQL long
// enough to run out of a budget, so only these carry a stage name; every other
// failure keeps the fixed text the caller already reports.

import (
	"context"
	"errors"
	"fmt"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/bootstrap"
	"luson/api/internal/config"
)

const (
	// stageConnect is the pool's first connection: DNS, TCP, TLS and login.
	stageConnect = "connect"
	// stageInitialize is the schema transaction of the profile, which is the one
	// step whose cost grows with the number of pending migrations.
	stageInitialize = "initialize"
)

// errStartupBudgetExhausted is the named failure of a spent budget. It is
// deliberately not a wrapped context deadline: a bare "context deadline exceeded"
// reaches an operator as an unexplained exit status 1, inside an image that has
// no shell to investigate in.
var errStartupBudgetExhausted = errors.New("startup timeout exhausted")

// startupError names the spent budget and the stage it was in, and passes every
// other failure through untouched: a working database that refuses an
// installation must never look like a timeout.
func startupError(ctx context.Context, stage string, budget time.Duration, err error) error {
	if ctx.Err() == nil {
		return err
	}
	return fmt.Errorf("%w: %s stage did not finish within %s", errStartupBudgetExhausted, stage, budget)
}

// startDatabase spends the declared budget on the two startup steps that need
// PostgreSQL. The budget is the only owner of that context, so no later phase
// inherits a deadline it did not ask for, and every waited-on step reports the
// budget it was given instead of a generic deadline.
//
// Connecting is the pool's own `Ping`, which adopts a connection for the life of
// the pool; without it the first connection would happen inside the schema
// transaction, and a database that is not there yet would be reported as a slow
// migration instead of as an unreachable database.
func startDatabase(ctx context.Context, databaseURL string, profile config.Profile, budget time.Duration) (*pgxpool.Pool, error) {
	pool, err := pgxpool.New(ctx, databaseURL)
	if err != nil {
		return nil, startupError(ctx, stageConnect, budget, errors.New("database unavailable"))
	}
	if err := pool.Ping(ctx); err != nil {
		pool.Close()
		return nil, startupError(ctx, stageConnect, budget, errors.New("database unavailable"))
	}
	if err := bootstrap.Initialize(ctx, pool, profile); err != nil {
		pool.Close()
		return nil, startupError(ctx, stageInitialize, budget, errors.New("database initialization refused"))
	}
	return pool, nil
}

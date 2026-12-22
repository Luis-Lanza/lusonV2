// Package db applies embedded schema versions atomically under a shared lock.
package db

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"strconv"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/migrations"
)

// InitializationLock serializes schema and seed transactions across processes.
// Transaction-scoped: PostgreSQL releases it on commit, rollback or disconnect.
const InitializationLock int64 = 0x4c55534f4e3031

func Locked(ctx context.Context, pool *pgxpool.Pool, fn func(pgx.Tx) error) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(context.WithoutCancel(ctx))
	if _, err := tx.Exec(ctx, "SELECT pg_advisory_xact_lock($1)", InitializationLock); err != nil {
		return err
	}
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

type migration struct {
	version             int
	name, sql, checksum string
}

func versions() ([]migration, error) {
	files, err := migrations.Files.ReadDir(".")
	if err != nil {
		return nil, err
	}
	result := []migration{}
	for _, file := range files {
		if !strings.HasSuffix(file.Name(), ".sql") {
			continue
		}
		prefix, _, ok := strings.Cut(file.Name(), "_")
		version, err := strconv.Atoi(prefix)
		if !ok || err != nil || version != len(result)+1 {
			return nil, errors.New("migration versions must be contiguous")
		}
		sql, err := migrations.Files.ReadFile(file.Name())
		if err != nil {
			return nil, err
		}
		hash := sha256.Sum256(sql)
		result = append(result, migration{version, file.Name(), string(sql), hex.EncodeToString(hash[:])})
	}
	return result, nil
}

func Apply(ctx context.Context, pool *pgxpool.Pool) error {
	all, err := versions()
	if err != nil {
		return err
	}
	return Locked(ctx, pool, func(tx pgx.Tx) error {
		return apply(ctx, tx, all)
	})
}

// RebuildSchema wipes the public schema of the database and reapplies every
// embedded migration, then runs fn inside the same transaction under the same
// initialization lock as db.Apply. The wipe drops every object owned by the current
// role in schema public (the equivalent of dropping and recreating the schema for
// the documented application role, which is not the owner of public) instead of
// DELETE or TRUNCATE on any table, so the row and truncate guards stay untouched.
// The wipe, the migrations and fn are one transaction: a refusal or failure rolls
// back to the exact database that existed before, never a half-built one.
func RebuildSchema(ctx context.Context, pool *pgxpool.Pool, fn func(pgx.Tx) error) error {
	all, err := versions()
	if err != nil {
		return err
	}
	return Locked(ctx, pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, wipePublicSchemaSQL); err != nil {
			return fmt.Errorf("schema reset failed: %w", err)
		}
		if err := apply(ctx, tx, all); err != nil {
			return err
		}
		return fn(tx)
	})
}

func apply(ctx context.Context, tx pgx.Tx, all []migration) error {
	if _, err := tx.Exec(ctx, `CREATE TABLE IF NOT EXISTS schema_migrations (
   version integer PRIMARY KEY CHECK (version > 0),
   name text NOT NULL,
   checksum text NOT NULL,
   applied_at timestamptz NOT NULL DEFAULT now()
  )`); err != nil {
		return err
	}
	applied, err := readApplied(ctx, tx, all)
	if err != nil {
		return err
	}
	for _, m := range all[applied:] {
		if _, err := tx.Exec(ctx, m.sql); err != nil {
			return fmt.Errorf("migration %d failed: %w", m.version, err)
		}
		if _, err := tx.Exec(ctx, "INSERT INTO schema_migrations(version,name,checksum) VALUES($1,$2,$3)", m.version, m.name, m.checksum); err != nil {
			return err
		}
	}
	return nil
}

// wipePublicSchemaSQL drops every object owned by the current role in schema
// public, in dependency order (views, tables, sequences, routines, types), then
// proves no user object was left behind. Catalog names are formatted with %I, so
// the statement is built from identifiers the catalog itself supplies.
const wipePublicSchemaSQL = `DO $wipe$
DECLARE
    rec record;
    owner_oid oid := (SELECT oid FROM pg_roles WHERE rolname = current_user);
BEGIN
    FOR rec IN
        SELECT c.relname, c.relkind
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relowner = owner_oid
          AND c.relkind IN ('v', 'm')
        ORDER BY c.relname
    LOOP
        IF rec.relkind = 'v' THEN
            EXECUTE format('DROP VIEW IF EXISTS public.%I CASCADE', rec.relname);
        ELSE
            EXECUTE format('DROP MATERIALIZED VIEW IF EXISTS public.%I CASCADE', rec.relname);
        END IF;
    END LOOP;

    FOR rec IN
        SELECT c.relname, c.relkind
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relowner = owner_oid
          AND c.relkind IN ('r', 'p', 'f')
        ORDER BY c.relname
    LOOP
        IF rec.relkind = 'f' THEN
            EXECUTE format('DROP FOREIGN TABLE IF EXISTS public.%I CASCADE', rec.relname);
        ELSE
            EXECUTE format('DROP TABLE IF EXISTS public.%I CASCADE', rec.relname);
        END IF;
    END LOOP;

    FOR rec IN
        SELECT c.relname
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relowner = owner_oid
          AND c.relkind = 'S'
        ORDER BY c.relname
    LOOP
        EXECUTE format('DROP SEQUENCE IF EXISTS public.%I CASCADE', rec.relname);
    END LOOP;

    FOR rec IN
        SELECT p.proname, p.prokind,
               pg_get_function_identity_arguments(p.oid) AS args
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public' AND p.proowner = owner_oid
        ORDER BY p.proname, p.oid
    LOOP
        IF rec.prokind = 'p' THEN
            EXECUTE format('DROP PROCEDURE IF EXISTS public.%I(%s) CASCADE', rec.proname, rec.args);
        ELSIF rec.prokind = 'a' THEN
            EXECUTE format('DROP AGGREGATE IF EXISTS public.%I(%s) CASCADE', rec.proname, rec.args);
        ELSE
            EXECUTE format('DROP FUNCTION IF EXISTS public.%I(%s) CASCADE', rec.proname, rec.args);
        END IF;
    END LOOP;

    FOR rec IN
        SELECT t.typname
        FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public' AND t.typowner = owner_oid
          AND t.typelem = 0
          AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid)
        ORDER BY t.typname
    LOOP
        EXECUTE format('DROP TYPE IF EXISTS public.%I CASCADE', rec.typname);
    END LOOP;

    IF EXISTS (
        SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f', 'i', 'I')
    ) OR EXISTS (
        SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
    ) OR EXISTS (
        SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
        WHERE n.nspname = 'public' AND t.typelem = 0
          AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid)
    ) THEN
        RAISE EXCEPTION 'schema reset incomplete: objects remain in schema public';
    END IF;
END
$wipe$`

// Check verifies tracking without applying missing versions or modifying data.
func Check(ctx context.Context, pool *pgxpool.Pool) error {
	all, err := versions()
	if err != nil {
		return err
	}
	return Locked(ctx, pool, func(tx pgx.Tx) error {
		applied, err := readApplied(ctx, tx, all)
		if err != nil {
			return err
		}
		if applied != len(all) {
			return errors.New("schema migrations are incomplete")
		}
		return nil
	})
}
func readApplied(ctx context.Context, tx pgx.Tx, all []migration) (int, error) {
	rows, err := tx.Query(ctx, "SELECT version,name,checksum FROM schema_migrations ORDER BY version")
	if err != nil {
		return 0, err
	}
	defer rows.Close()
	count := 0
	for rows.Next() {
		var version int
		var name, checksum string
		if err := rows.Scan(&version, &name, &checksum); err != nil {
			return 0, err
		}
		if count >= len(all) || version != all[count].version || name != all[count].name || checksum != all[count].checksum {
			return 0, errors.New("migration tracking differs from embedded schema")
		}
		count++
	}
	return count, rows.Err()
}

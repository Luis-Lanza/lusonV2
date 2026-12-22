package bootstrap

import (
	"context"
	"errors"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"luson/api/internal/auth"
	"luson/api/internal/catalog"
	"luson/api/internal/db"
)

// Admin is the first administrator of an installation: the account 1 of the warehouse,
// the only account a procedure that builds a database may create. The username comes from
// configuration and the password only ever from a private file; every later operator is
// created by the authenticated administration contract.
type Admin struct {
	Username string
	Password string
}

// ErrAccountsExist is the named refusal of a database that already holds accounts. An
// account is the record that this installation already ran, or that an operator
// administers the deployment: the procedure writes nothing beside one, so a second run
// neither duplicates a row nor overwrites the account it finds.
var ErrAccountsExist = errors.New("existing accounts present; installation refused")

// ErrAdminCredentials is the named refusal of a login the authentication contract would
// not accept, so the operator learns which of the two inputs is wrong without a database
// round trip and without the value being echoed.
var ErrAdminCredentials = errors.New("administrator credentials are invalid")

// ErrResetConfirmation is the named refusal of the destructive reset route when the
// operator did not type the target database's name as the confirmation word. It is
// checked before any connection or transaction, so a wrong or missing confirmation
// leaves the database untouched.
var ErrResetConfirmation = errors.New("reset refused: the confirmation did not name the database")

// Import is the documented first installation of a clean deployment, in one transaction:
// the versioned places, the versioned catalog (batteries and complementary products),
// the branch and wholesale prices, the zero balance matrix this procedure writes itself,
// the provenance of the import and the first administrator.
//
// It opens no listener and creates no route: the first login is the existing authenticated
// route's act. Only the schema has to exist (db.Apply); every other fact is decided here.
// A refusal -- a source the versioned file would not admit, an existing account, a partial
// dataset, a database error -- leaves zero rows behind, so a refused installation is
// retried by fixing the cause, never by cleaning up after it.
func Import(ctx context.Context, pool *pgxpool.Pool, source catalog.Source, admin Admin) error {
	// The source first: an installation is the versioned file's catalog and places, and a
	// source that file would refuse is refused before a connection is asked for anything.
	if err := source.Validate(); err != nil {
		return err
	}
	if !auth.ValidCredentials(admin.Username, admin.Password) {
		return ErrAdminCredentials
	}
	// The expensive hash runs before the lock, so the transaction holds it only for SQL.
	hash, err := auth.HashPassword(admin.Password)
	if err != nil {
		return ErrAdminCredentials
	}
	return db.Locked(ctx, pool, func(tx pgx.Tx) error {
		return importTx(ctx, tx, source, hash, admin.Username)
	})
}

// ResetAndImport is the documented destructive reset-and-seed route: it wipes the
// public schema and reapplies every embedded migration, then loads the real initial
// dataset through the same first-installation transaction as Import. The confirmation
// word must be the target database's name; a wrong or missing word is refused by name
// before any database work. The wipe, the migrations and the dataset are one
// transaction, so a failure leaves neither a half-installed schema nor rows behind.
func ResetAndImport(ctx context.Context, pool *pgxpool.Pool, source catalog.Source, admin Admin, confirmation, database string) error {
	if database == "" || confirmation == "" || confirmation != database {
		return ErrResetConfirmation
	}
	if err := source.Validate(); err != nil {
		return err
	}
	if !auth.ValidCredentials(admin.Username, admin.Password) {
		return ErrAdminCredentials
	}
	hash, err := auth.HashPassword(admin.Password)
	if err != nil {
		return ErrAdminCredentials
	}
	return db.RebuildSchema(ctx, pool, func(tx pgx.Tx) error {
		return importTx(ctx, tx, source, hash, admin.Username)
	})
}

// importTx is the one transaction of a first installation: the versioned places and
// catalog, the zero balance matrix, the import provenance and the first administrator.
func importTx(ctx context.Context, tx pgx.Tx, source catalog.Source, hash, username string) error {
	// The accounts come first and by name: an existing one is the record of a previous
	// run, or of an operator this procedure must not touch.
	var accounts int
	if err := tx.QueryRow(ctx, "SELECT count(*) FROM auth_accounts").Scan(&accounts); err != nil {
		return err
	}
	if accounts != 0 {
		return ErrAccountsExist
	}
	// The dataset, before touching it: empty here means empty everywhere.
	initialized, err := state(ctx, tx, source, stockOriginImport)
	if err != nil {
		return err
	}
	if initialized {
		return errors.New("a complete installation is already present; installation refused")
	}
	// The locations first: the insert trigger that fans out a branch's zero balances is
	// inert while the installation metadata is absent, so nothing is written behind the
	// statements below and the matrix is this procedure's own.
	for _, location := range source.Locations {
		if _, err := tx.Exec(ctx, "INSERT INTO locations(id,name) VALUES($1,$2)", location.ID, location.Name); err != nil {
			return err
		}
	}
	for _, entry := range source.Catalog.Entries {
		switch entry.Kind {
		case catalog.BatteryKind:
			if _, err := tx.Exec(ctx, "INSERT INTO catalog_entries(id,kind,brand,model,capacity_ah) VALUES($1,'battery',$2,$3,$4::numeric)", entry.ID, entry.Brand, entry.Model, string(entry.Capacity)); err != nil {
				return err
			}
		case catalog.OtherKind:
			if _, err := tx.Exec(ctx, "INSERT INTO catalog_entries(id,kind,name) VALUES($1,'other',$2)", entry.ID, entry.Name); err != nil {
				return err
			}
		default:
			return errors.New("invalid catalog entry kind")
		}
	}
	for _, variant := range source.Catalog.Variants() {
		var polarity any
		if variant.Polarity != "" {
			polarity = string(variant.Polarity)
		}
		if _, err := tx.Exec(ctx, "INSERT INTO catalog_variants(id,catalog_entry_id,polarity) VALUES($1,$2,$3)", variant.ID, variant.CatalogID, polarity); err != nil {
			return err
		}
		for _, location := range source.Locations {
			// Zero is stated, never omitted: a missing pair is invisible to the
			// inventory reads, and an invented quantity is what the trial states.
			if _, err := tx.Exec(ctx, "INSERT INTO inventory_balances(location_id,variant_id,existing,reserved) VALUES($1,$2,0,0)", location.ID, variant.ID); err != nil {
				return err
			}
		}
	}
	if _, err := tx.Exec(ctx, "INSERT INTO initialization_metadata(id,source_sha256,fixture_sha256,stock_origin) VALUES(1,$1,$2,$3)", source.Catalog.SourceSHA, catalog.FixtureSHA256(), stockOriginImport); err != nil {
		return err
	}
	// The first administrator is the warehouse's account: the trigger allocates the
	// identity, the same way the administration contract states every later operator,
	// and an empty table makes it 1, which is the only identity the warehouse admits.
	var id int64
	if err := tx.QueryRow(ctx, `INSERT INTO auth_accounts(username,location_id,password_hash,must_change_password,enabled)
 VALUES($1,$2,$3,true,true) RETURNING id`, username, source.Locations[0].ID, hash).Scan(&id); err != nil {
		return err
	}
	if id != int64(source.Locations[0].ID) {
		return errors.New("the first administrator must be the warehouse account")
	}
	// Prices come last because both tables audit the warehouse account they were
	// written by: branch prices only on active branches 2..7, and wholesale prices
	// only for batteries. The warehouse (location 1) never holds a branch price.
	for _, entry := range source.Catalog.Entries {
		suggested, err := entry.SuggestedPriceText()
		if err != nil {
			return err
		}
		minimum, err := entry.MinPriceText()
		if err != nil {
			return err
		}
		for _, location := range source.Locations {
			if location.ID == source.Locations[0].ID {
				continue
			}
			if _, err := tx.Exec(ctx, `INSERT INTO branch_prices(branch_location_id,catalog_entry_id,min_price,suggested_price,updated_by_account_id)
 VALUES($1,$2,$3,$4,$5)`, int16(location.ID), entry.ID, minimum, suggested, id); err != nil {
				return err
			}
		}
		if entry.Kind == catalog.BatteryKind {
			wholesale, err := entry.WholesalePriceText()
			if err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `INSERT INTO wholesale_prices(catalog_entry_id,price,updated_by_account_id)
 VALUES($1,$2,$3)`, entry.ID, wholesale, id); err != nil {
				return err
			}
		}
	}
	// The installation verifies itself with the check every later startup runs, so a
	// dataset this procedure produced is accepted by `migrate check` and by the server.
	_, err = state(ctx, tx, source, stockOriginImport)
	return err
}

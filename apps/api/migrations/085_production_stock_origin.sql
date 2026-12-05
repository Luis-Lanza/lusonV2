-- 085 -- an installation says how its stock was seeded, and a real one is not fictional
--
-- `initialization_metadata.stock_origin` (001) is the record of how the stock of this
-- installation came to be, and it admitted exactly one value: `fictional-local-trial-v1`,
-- the provenance of the invented local trial. That was right while the trial was the only
-- procedure that could write a catalog, and it stopped being right when the first
-- installation of a deployment became an import: a database built by `cmd/importer` from
-- the files this repository versions has to state that fact, and the only alternative was
-- to record a fiction in the record of audit -- the one thing this column exists to
-- prevent. A system that cannot say how its stock was initialized is not ready for
-- production.
--
-- The intent does not move. The column still answers "how was this stock seeded?", and
-- each value names that act and its version, never a customer, a branch, an operator or a
-- date: those are not the origin of stock, and a value carrying them would make two
-- installations of the same procedure describe themselves differently.
--
--   * `fictional-local-trial-v1` -- the trial quantities of the seed:
--     `(variant_id*7 + location_id*11) mod 31`, invented by the repository and honest only
--     for an installation that says it is a trial.
--   * `versioned-catalog-import-v1` -- the import of the battery catalog and the locations
--     this repository versions (source SHA-256 of the spreadsheet
--     b48e97ce1abf24304951831cc07498098391a12c3587cda6448fa7aea8faeacf, fingerprint of
--     `fixtures/catalog.json` and `internal/catalog/locations.json`) with the zero balance
--     matrix the importer writes. Nothing was observed and nothing was invented: every
--     quantity starts at zero, and the physical count that makes it real is a later,
--     audited operation. The value names the import, because the import is what seeded it.
--
-- Widening, not rewriting: the same constraint with the same intent admits one more value,
-- so every installation already recorded keeps its exact provenance, no row is written and
-- no applied file is touched. A third procedure adds its own version to this list the same
-- way, and the Go side (`internal/bootstrap`) refuses an origin this CHECK does not know.
ALTER TABLE initialization_metadata
    DROP CONSTRAINT initialization_metadata_stock_origin_check;
ALTER TABLE initialization_metadata
    ADD CONSTRAINT initialization_metadata_stock_origin_check
    CHECK (stock_origin IN ('fictional-local-trial-v1', 'versioned-catalog-import-v1'));

COMMENT ON COLUMN initialization_metadata.stock_origin IS
    'How the stock of this installation was seeded, and the version of that act: fictional-local-trial-v1 for the invented trial quantities, versioned-catalog-import-v1 for the zero matrix an import of the versioned catalog and locations writes. Never a customer, a branch, an operator or a date.';

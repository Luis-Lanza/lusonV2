-- The wholesale price (precio mayorista): the warehouse's own price for one sellable
-- battery, stored beside branch_prices and never inside it (S2). One row per catalogue entry
-- of kind 'battery' -- the same unit 026 moved the branch list to -- so the two polarities of
-- one battery can never hold different wholesale prices, because there is only one row to
-- hold them.
--
-- No floor and no comparison with any branch's list: «este precio lo decidira el propio
-- almacen», so this file never reads branch_prices and states no minimum. Nothing here is
-- branch-scoped either: the table carries no location column and no view publishes it, so a
-- branch-scoped read cannot reach the amount even by accident. The price is administered with
-- who and when, exactly like a branch price, and it is replaced in place and never deleted,
-- so what the warehouse was selling at stays in the record (the guard of 024).
--
-- Money is numeric(12,2), never a binary float, exactly like branch_prices, sales and
-- proformas: the application reads the canonical decimal text and keeps its own arithmetic
-- in integer cents (S16).
--
-- The vertical states its refusals with one SQLSTATE prefix the repository did not use
-- before (the applied versions hold LC, LF, LG, LP, LS, LV and LW). The prefix is `LM`
-- (mayorista) and one code means one cause, named where it is raised. Every code the
-- vertical raises is declared here, in the header of its first file, so a later version of
-- the family cannot borrow a number silently:
--
--   The wholesale price, this file:
--   LM001  a wholesale price is a battery's.
--   LM002  a wholesale price belongs to an active battery.
--   LM003  wholesale prices are replaced, never deleted.
--   LM004  a wholesale price is administered by the warehouse administrator: account 1 at
--          location 1, the predicate warehouseAdmin() applies to the session. Whether that
--          session must still change its password is the session's own rule (S17), which a
--          row cannot see.
--
--   The business registry (089):
--   LM011  a business keeps its identity and its origin.
--   LM012  a retired business keeps its record, and it is retired once.
--   LM013  retiring a business states nothing but the retirement.
--   LM014  a business is retired, never deleted.
--   LM015  a business with an outstanding balance is not retired.
--
--   The wholesale sale (089):
--   LM020  a wholesale sale is born issued and uncancelled.
--   LM021  a wholesale sale requires an active warehouse location.
--   LM022  a wholesale sale is issued only by the account of the warehouse.
--   LM023  a wholesale sale names a registered business.
--   LM024  a wholesale sale names an active business.
--   LM025  the series of the warehouse is exhausted.
--   LM026  a wholesale sale carries at least one line.
--   LM027  the total of a wholesale sale is the money of its lines.
--   LM028  the money of a line or of a document leaves numeric(12,2).
--   LM029  an issued wholesale sale keeps its number, its business and its money.
--   LM030  a wholesale sale is cancelled once.
--   LM031  the only transition of a wholesale sale is issued to cancelled.
--   LM032  a cancellation states its motive.
--   LM033  a wholesale sale with collections is never cancelled.
--   LM034  cancelling a wholesale sale requires an existing balance row.
--   LM035  a wholesale sale is never deleted.
--
--   The lines (089):
--   LM040  a line belongs to a persisted wholesale sale.
--   LM041  a cancelled sale receives no line.
--   LM042  a wholesale sale line states no price of its own.
--   LM043  a line names an active battery.
--   LM044  the battery has no wholesale price: it is not sellable wholesale.
--   LM045  the warehouse cannot cover the sale. This is the cause the product already
--          publishes as insufficient_stock (S8): the API maps LM045 to it, exactly as it maps
--          the sale's own LV005.
--   LM046  a wholesale sale line is frozen once issued.
--
--   The collections (089):
--   LM050  a collection requires a persisted wholesale sale.
--   LM051  a cancelled wholesale sale takes no collection.
--   LM052  a collection cannot exceed the outstanding balance of its sale.
--   LM053  a collection is never rewritten nor removed.
--
-- No realtime code is required here: the wholesale catalogue is read on navigation, and no
-- scope of realtime_revisions describes it.

CREATE TABLE wholesale_prices (
    -- The price is the battery's: one row per catalogue entry, never one per polarity.
    catalog_entry_id integer PRIMARY KEY REFERENCES catalog_entries(id),
    price numeric(12,2) NOT NULL CHECK (price > 0 AND price <> 'NaN'::numeric),
    updated_by_account_id integer NOT NULL REFERENCES auth_accounts(id),
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- The amount is written where it is judged: only a battery is sellable wholesale (S5), and
-- only an active one, because a retired battery is not sold at all. This runs on insert and
-- on replace, so a battery retired between two writes cannot still receive a price.
CREATE FUNCTION admit_wholesale_price() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    entry_kind text;
    entry_retired timestamptz;
    owner_location smallint;
    owner_active boolean;
BEGIN
    SELECT e.kind,e.deleted_at INTO entry_kind,entry_retired
    FROM catalog_entries e WHERE e.id=NEW.catalog_entry_id;
    IF NOT FOUND OR entry_kind <> 'battery' THEN
        RAISE EXCEPTION USING ERRCODE='LM001', MESSAGE='A wholesale price belongs to a battery',
            DETAIL=NEW.catalog_entry_id::text;
    END IF;
    IF entry_retired IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE='LM002',
            MESSAGE='A wholesale price belongs to an active battery',
            DETAIL=NEW.catalog_entry_id::text;
    END IF;
    -- LM004: the amount belongs to the warehouse administrator and to nobody else (S17). The
    -- authority is the account row: account 1 at location 1, exactly the account
    -- warehouseAdmin() admits from a session. A branch account can neither set the amount nor
    -- take over one the warehouse set.
    SELECT account.location_id,account.deleted_at IS NULL INTO owner_location,owner_active
    FROM auth_accounts account WHERE account.id=NEW.updated_by_account_id;
    IF NOT FOUND OR NOT owner_active
        OR NEW.updated_by_account_id <> 1
        OR owner_location <> 1 THEN
        RAISE EXCEPTION USING ERRCODE='LM004',
            MESSAGE='A wholesale price is administered by the warehouse administrator',
            DETAIL=NEW.updated_by_account_id::text;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER admit_wholesale_price BEFORE INSERT OR UPDATE ON wholesale_prices
FOR EACH ROW EXECUTE FUNCTION admit_wholesale_price();

-- Prices are replaced, never deleted: the stored amount is the record of what the warehouse
-- was selling at, and an issued sale must be able to say which amount it was issued with.
CREATE FUNCTION reject_wholesale_price_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE='LM003', MESSAGE='Wholesale prices are replaced, never deleted';
END;
$$;
CREATE TRIGGER protect_wholesale_prices BEFORE DELETE ON wholesale_prices
FOR EACH ROW EXECUTE FUNCTION reject_wholesale_price_deletion();
CREATE TRIGGER protect_wholesale_prices_truncate BEFORE TRUNCATE ON wholesale_prices
EXECUTE FUNCTION reject_wholesale_price_deletion();

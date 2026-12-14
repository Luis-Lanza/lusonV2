-- The global low stock threshold pair (S1, S3, S10).
--
-- "Stock bajo" needs one number per class, and the user chose a single global pair instead of a
-- per-branch setting: one threshold for batteries and one for every other product, the same at the
-- warehouse, at Sucursal A and at Sucursal B (S1). The product also states the two numbers the
-- installation starts with -- three and three -- and that each of them is an integer greater than or
-- equal to zero (S3). This migration is that pair and nothing else: two counters, their seed, the
-- authority that writes them, the refusal to lose them, and the invalidation that publishes a change.
--
-- The pair is ONE row and the row is enforced twice: the identity is the constant 1, so a second
-- row is an identity the table does not hold and the identity it does hold is already taken --
-- exactly like `initialization_metadata` states its own single row in 001. Nothing deletes it,
-- because a deployment without thresholds cannot answer what low stock means, so a DELETE and a
-- TRUNCATE are refused the way 088 refuses to lose the amount it was selling at.
--
-- The author of a change is the warehouse administrator and nobody else (S2): the trigger below
-- reads the account row and requires account 1 at location 1, active -- the account
-- `auth.Service.Administrator` admits a session for (014) and the one 088 already judges a written
-- amount against. It stamps the instant itself, so a client never states when it wrote, and it keeps
-- the identity of the row. `updated_by_account_id` is nullable for exactly one reason: the seed is
-- the installation's own act, written before the first account exists, and every UPDATE afterwards
-- must name the administrator -- so the only row without an author is the one this file writes.
--
-- No new realtime scope is required (S10). A threshold change does not move a balance: it moves what
-- the inventory screen and the panel's counter MEAN, and both already refresh on the `inventory`
-- scope 004 installs and on the broker that publishes it. A write of the pair therefore bumps that
-- counter and notifies it inside the same transaction, exactly like `invalidate_inventory_balance`
-- does for a balance, and a restatement of the same two numbers is silent, exactly like a no-op
-- balance update.

CREATE TABLE low_stock_thresholds (
    -- One pair for the whole installation: the warehouse and every branch read this row.
    id smallint PRIMARY KEY CHECK (id = 1),
    -- The physical stock (`existing`) at or below which a battery is low stock (S1, S3). Zero is a
    -- legitimate value: an entry that is physically out of stock is low stock.
    battery_threshold integer NOT NULL CHECK (battery_threshold >= 0),
    -- The same threshold for every product whose kind is not a battery (S1, S3).
    other_threshold integer NOT NULL CHECK (other_threshold >= 0),
    -- The account that wrote the pair, and the instant the database wrote it. The account is null
    -- only on the seed, because the installation writes it before the first account exists.
    updated_by_account_id integer REFERENCES auth_accounts(id),
    updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE low_stock_thresholds IS
    'The global low stock threshold pair (S1): one row, one threshold per class, the same at every location.';
COMMENT ON COLUMN low_stock_thresholds.battery_threshold IS
    'The physical stock at or below which a battery is low stock (S1, S3). Never compared against available.';
COMMENT ON COLUMN low_stock_thresholds.other_threshold IS
    'The physical stock at or below which a product that is not a battery is low stock (S1, S3).';
COMMENT ON COLUMN low_stock_thresholds.updated_by_account_id IS
    'The warehouse administrator that wrote the pair. Null only on the row the installation seeds.';

-- The declared installation values (S3): three for batteries and three for other products. The
-- author is left absent on purpose and the instant is the database's own.
INSERT INTO low_stock_thresholds(id, battery_threshold, other_threshold) VALUES (1, 3, 3);

-- The pair is written by the warehouse administrator, never by a branch and never by a caller that
-- states its own author: the authority is the account row, exactly like the wholesale amount (088).
CREATE FUNCTION admit_low_stock_thresholds() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_location smallint; owner_active boolean;
BEGIN
    IF NEW.id <> OLD.id THEN
        RAISE EXCEPTION USING ERRCODE='LT003',
            MESSAGE='The low stock thresholds keep their identity';
    END IF;
    SELECT account.location_id, account.enabled AND account.deleted_at IS NULL
      INTO owner_location, owner_active
      FROM auth_accounts account WHERE account.id = NEW.updated_by_account_id;
    IF NOT FOUND OR NOT owner_active
        OR NEW.updated_by_account_id <> 1
        OR owner_location <> 1 THEN
        RAISE EXCEPTION USING ERRCODE='LT001',
            MESSAGE='The low stock thresholds are administered by the warehouse administrator',
            DETAIL=coalesce(NEW.updated_by_account_id::text, 'no author');
    END IF;
    NEW.updated_at := now();
    RETURN NEW;
END;
$$;
CREATE TRIGGER admit_low_stock_thresholds BEFORE UPDATE ON low_stock_thresholds
FOR EACH ROW EXECUTE FUNCTION admit_low_stock_thresholds();

-- The pair is replaced, never deleted: a deployment without thresholds cannot say what low stock
-- means, and an absent row would make every listing answer a question it was not asked.
CREATE FUNCTION reject_low_stock_threshold_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE='LT002',
        MESSAGE='The low stock thresholds are replaced, never deleted';
END;
$$;
CREATE TRIGGER protect_low_stock_thresholds BEFORE DELETE ON low_stock_thresholds
FOR EACH ROW EXECUTE FUNCTION reject_low_stock_threshold_deletion();
CREATE TRIGGER protect_low_stock_thresholds_truncate BEFORE TRUNCATE ON low_stock_thresholds
EXECUTE FUNCTION reject_low_stock_threshold_deletion();

-- A change of the pair reaches every screen that answers with it without a reload (S10). It is the
-- `inventory` scope and no other: that counter exists since 004, the broker already publishes it,
-- and a threshold only changes what an inventory read means. The counter is read under its own row
-- lock first, and a missing row returns silently, because a reader that received a hint of a scope
-- the counters do not hold would fail closed on it. A restatement of the same two numbers is silent.
CREATE FUNCTION invalidate_low_stock_thresholds() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.battery_threshold = OLD.battery_threshold
        AND NEW.other_threshold = OLD.other_threshold THEN
        RETURN NULL;
    END IF;
    PERFORM scope FROM realtime_revisions WHERE scope = 'inventory' FOR UPDATE;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    UPDATE realtime_revisions SET revision = revision + 1 WHERE scope = 'inventory';
    PERFORM pg_notify('luson_realtime', 'inventory:0');
    RETURN NULL;
END;
$$;
CREATE TRIGGER invalidate_low_stock_thresholds_write AFTER UPDATE ON low_stock_thresholds
FOR EACH ROW EXECUTE FUNCTION invalidate_low_stock_thresholds();

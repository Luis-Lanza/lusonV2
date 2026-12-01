-- 083 -- the live serial is a fact of the database
--
-- A serial belongs to at most one live sale. Since 080 that fact has been decided by reading it:
-- `admit_sale_unit` counts the units no return names while it holds the serial's own advisory lock
-- (080's version of 056), and 081 added a second authority at the end of the statement --
-- `refuse_repeated_live_serial`, over a transition table -- because a BEFORE ROW trigger cannot see
-- the rows of its own statement. Both are reads, and a read answers with the snapshot its statement
-- started with. That is sound at the isolation level this system writes in, which is the whole
-- reason it has held: every writing transaction of the API is `ReadCommitted`, so the next statement
-- of the second seller sees what the first one committed. It is not sound as a rule. A writer at
-- `REPEATABLE READ` or `SERIALIZABLE` keeps the snapshot it started with, both doors read the world
-- as it was before the other sale, both admit a row, and the schema then holds two live rows of one
-- battery with nothing to refuse them. That is `F7` of the closing verification and `L22` of the
-- task file: the uniqueness of the serial is a guarantee of the database, not of the application.
--
-- The index that 080 retired had no such weakness, and it is worth saying why. A unique index is
-- not a read: it is a structure the engine maintains on every insert, so it sees the rows of its own
-- statement, it waits for the row another transaction is committing, it refuses at every isolation
-- level, and it cannot forget. What it could no longer state is "one serial, once, ever", because
-- since 080 a returned battery is sellable again (S6). What the system holds now is "at most one
-- live sale per serial", and liveness is a row of `sale_return_units` -- a predicate over another
-- table, which no unique index can carry. This file therefore moves the fact to where an index can
-- state it: onto a projection of its own.
--
-- The projection. `sale_live_serials` has one row per live sold unit. The unit is the key -- the
-- primary key of `sale_units`, so a row cannot name a unit this table does not have, and one unit
-- cannot be live twice -- and the serial travels as `serial_key`, the expression every door of the
-- serial already compares: `upper(btrim(serial_number))`. That key is unique, so the rule is enforced by the engine: the
-- insert of a second live unit of one battery waits for the first, fails, and fails inside one
-- statement, across statements, and at any isolation level. Nothing about the door changes from the
-- counter's side: the row door still refuses first, holding the serial's own lock, and the index is
-- what makes that refusal true.
--
-- The backfill. Before this vertical every unit was live, because there was nothing that could make
-- one stop being live: `sale_units` is written once, at the counter, and never edited (031). So the
-- units no return names are exactly the live ones, and the projection starts as that set -- no
-- pre-existing behaviour changes, and no returned unit enters it. A database that already holds the
-- state this file exists to make unrepresentable -- two live units of one battery, which only a
-- writer outside this system at a stricter isolation level could have stored -- cannot be migrated:
-- the backfill's own unique key refuses it, `Apply` rolls the whole file back, and that is the
-- correct answer, because no rule in the schema says which of the two rows is the live one.
--
-- Maintained by trigger, and only by trigger. The insertion of a sold unit registers its serial and
-- the insertion of a returned unit releases it, each in the transaction that states the fact, so a
-- rollback leaves nothing behind in either direction. The projection is derived state and no client
-- writes it: the triggers state the marker `luson.sale_live_serial` (set to the serial they are
-- stating) and the row runs at the depth only a trigger reaches, which is the pair 045, 054 and 081
-- already use for rows that a system writes and a client must not -- the warranty phase, the load of
-- a branch's funds and the money of a return. A bare insertion, update, delete or truncate of the
-- table therefore runs at depth 1 with no marker and is refused with `LV034`.
--
-- The refusal keeps its shape. A duplicate live serial is refused with `LV009`,
-- `MESSAGE='Serial number was already sold'` and the serial in the `DETAIL`, whenever it is caught:
-- by the row door first, while it holds the serial's own lock, and by the projection otherwise. Which
-- means the engine's own `23505` never reaches the counter: the trigger that writes the projection
-- catches `unique_violation` and states the domain's refusal, naming the serial of the unit it was
-- registering. Only a collision of the projection with itself -- a row that exists where the unit
-- that owns it is being registered for the first time -- is re-raised as it came, because that is not
-- a fact the counter can act on.
--
-- What the index makes redundant. `081`'s `refuse_repeated_live_serial` and the expression index
-- `sale_units_serial_live` existed to compensate for the retired index: the statement-level door was
-- a second opinion about liveness, and the expression index was the read the two doors needed after
-- the unique one left. With a physical authority both are redundant, and a second opinion can only
-- ever disagree with the first -- so both leave. The projection is strictly stronger than either: it
-- covers a multi-row insert (the fact 081's door was added for) and it covers every isolation level
-- (the fact no snapshot read can state), because a unique key is not a decision anybody makes. The
-- restated row door reads the projection instead of reading liveness out of two tables, which is the
-- same indexed read: the door can no longer disagree with the index, it can only state the refusal
-- first, holding the lock. `sale_return_units_once` (080) stays: it states that a unit comes back
-- once, which is a different fact, and not a second opinion about the serial. One reader of the
-- folded expression is left -- `admit_warranty_case` (081), which resolves the sale of a claimed
-- serial once per claim, not once per sale -- and it reads `sale_units` through a scan rather than
-- through a second index over the same expression that could answer differently from the first.
--
-- The invariant, stated for whoever writes the next door. The projection is true because two
-- triggers maintain it, and nothing in this schema can stop a future door from inserting a sold unit
-- or a returned unit without them: the one risk a projection carries is drift, a row that stops
-- describing the units it projects. The rule is therefore stated here, where a reader of the schema
-- will look for it: the rows of `sale_live_serials` are exactly the rows of `sale_units` that no row
-- of `sale_return_units` names, each carrying `upper(btrim(serial_number))` of its own unit. Every
-- door that writes those two tables is a door of this invariant; the test of this file walks a mixed
-- sequence of sales and returns and proves the projection is the live set, and that the key refuses
-- the second live row of one battery even when the row door is blind.
--
--   S6 a returned unit frees its serial, and the freed serial is sellable again
--   S15 a sale's units come back one by one, and the schema states which are live
--
-- Nothing of 001-082 is rewritten in place: this file adds one table, its unique key, its backfill,
-- the two guards that keep a client from writing it and the two triggers that maintain it, retires
-- one function, one trigger and one index of 081, and restates one function whole --
-- `admit_sale_unit` -- because a checksummed migration is never edited and its duplicate read now
-- has an authority to ask.

-- The liveness of a sold unit, stated once per unit. The unit is the key, so a unit cannot be live
-- twice, and the foreign key makes a row about a unit that does not exist unrepresentable.
CREATE TABLE sale_live_serials (
    sale_id bigint NOT NULL,
    variant_id integer NOT NULL,
    unit_ordinal integer NOT NULL,
    -- The serial as every door of the domain compares it, and bounded like the serial itself (031).
    serial_key text NOT NULL CHECK (char_length(serial_key) BETWEEN 1 AND 64),
    PRIMARY KEY (sale_id, variant_id, unit_ordinal),
    FOREIGN KEY (sale_id, variant_id, unit_ordinal)
        REFERENCES sale_units(sale_id, variant_id, unit_ordinal)
);

-- The whole of the rule, as a structure: at most one live sale per serial. It is named because two
-- readers name it -- the trigger below tells this collision from a collision of the projection with
-- itself, and the store publishes this one as the already-sold refusal -- so renaming it silently
-- would change what the counter answers.
CREATE UNIQUE INDEX sale_live_serials_serial_key ON sale_live_serials (serial_key);

-- The backfill: every unit no return names was live before this file existed, and that is the state
-- the projection starts in. Nothing is invented (a unit no return names is a unit that was sold and
-- not returned) and nothing is dropped (a returned unit is not live, and 080 already says so).
INSERT INTO sale_live_serials(sale_id, variant_id, unit_ordinal, serial_key)
SELECT unit.sale_id, unit.variant_id, unit.unit_ordinal, upper(btrim(unit.serial_number))
  FROM sale_units unit
 WHERE NOT EXISTS (
        SELECT 1 FROM sale_return_units returned
         WHERE returned.sale_id=unit.sale_id
           AND returned.variant_id=unit.variant_id
           AND returned.unit_ordinal=unit.unit_ordinal);

-- The projection is written by the two triggers below and by nobody else. The marker names the serial
-- the trigger is stating, and the depth is the one only a trigger reaches, so a client statement with
-- a bare `set_config` is refused here exactly as the money of a return is refused by 081 and the
-- phase of a battery case by 045. The backfill above is the one statement that runs without either:
-- it is the migration itself, before these triggers exist.
CREATE FUNCTION guard_sale_live_serial() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF coalesce(current_setting('luson.sale_live_serial', true), '') = ''
       OR pg_trigger_depth() < 2 THEN
        RAISE EXCEPTION USING ERRCODE='LV034',
            MESSAGE='The live serials are written by the sold and returned units';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$$;

-- An UPDATE is guarded with the insertion and the deletion even though nothing in this schema
-- updates a row of the projection: a column that could be edited is a serial that could be freed by
-- hand, and the guard is what makes the columns of this table unwritable in practice.
CREATE TRIGGER guard_sale_live_serial BEFORE INSERT OR UPDATE OR DELETE ON sale_live_serials
FOR EACH ROW EXECUTE FUNCTION guard_sale_live_serial();
CREATE TRIGGER guard_sale_live_serial_truncate BEFORE TRUNCATE ON sale_live_serials
FOR EACH STATEMENT EXECUTE FUNCTION guard_sale_live_serial();

-- The insertion of a sold unit registers its serial, in the transaction that states the sale. The
-- serial's own key is the authority here, so the collision is the engine's `23505` and the refusal
-- must be the domain's: a `23505` is not this domain's refusal (080), and the counter reads `LV009`
-- with the serial in its detail like every other refusal of a sold serial. A collision of the unit's
-- key is re-raised as it came: the projection has a row for a unit that is being registered for the
-- first time, which is the projection disagreeing with itself and not a fact the counter can act on.
CREATE FUNCTION register_live_serial() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    serial_key text := upper(btrim(NEW.serial_number));
    refused_constraint text;
BEGIN
    PERFORM set_config('luson.sale_live_serial', serial_key, true);
    INSERT INTO sale_live_serials(sale_id, variant_id, unit_ordinal, serial_key)
    VALUES (NEW.sale_id, NEW.variant_id, NEW.unit_ordinal, serial_key);
    PERFORM set_config('luson.sale_live_serial', '', true);
    RETURN NULL;
EXCEPTION WHEN unique_violation THEN
    GET STACKED DIAGNOSTICS refused_constraint = CONSTRAINT_NAME;
    IF refused_constraint = 'sale_live_serials_serial_key' THEN
        RAISE EXCEPTION USING ERRCODE='LV009',
            MESSAGE='Serial number was already sold',
            DETAIL=NEW.serial_number;
    END IF;
    RAISE;
END;
$$;

CREATE TRIGGER register_live_serial AFTER INSERT ON sale_units
FOR EACH ROW EXECUTE FUNCTION register_live_serial();

-- The insertion of a returned unit releases its serial, in the transaction that states the return:
-- the battery is on the shelf again (S2) and sellable to somebody else (S6). The serial is read from
-- the sold unit and never from the caller, exactly as 081 reads it for the claim of a unit, and a
-- release that finds no row is not an error: a unit that is not in the projection was not live, and
-- there is nothing to free.
CREATE FUNCTION release_live_serial() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    serial_key text;
BEGIN
    SELECT upper(btrim(unit.serial_number)) INTO serial_key
      FROM sale_units unit
     WHERE unit.sale_id=NEW.sale_id
       AND unit.variant_id=NEW.variant_id
       AND unit.unit_ordinal=NEW.unit_ordinal;
    PERFORM set_config('luson.sale_live_serial', coalesce(serial_key, ''), true);
    DELETE FROM sale_live_serials
     WHERE sale_id=NEW.sale_id
       AND variant_id=NEW.variant_id
       AND unit_ordinal=NEW.unit_ordinal;
    PERFORM set_config('luson.sale_live_serial', '', true);
    RETURN NULL;
END;
$$;

CREATE TRIGGER release_live_serial AFTER INSERT ON sale_return_units
FOR EACH ROW EXECUTE FUNCTION release_live_serial();

-- The row door, restated whole from 080 with one statement moved: what counts as sold is no longer
-- a read of two tables but the projection, which is the indexed authority that makes the answer
-- true. Everything else of 080 stays exactly as it was -- the line lookup under its lock, the product
-- line's refusal, the ordinal's bound, the advisory lock taken before the read, and `LV009` as the
-- domain's refusal rather than the index's `23505`. The lock stays because it is what lets this door
-- refuse first, naming the serial, before any index has to.
CREATE OR REPLACE FUNCTION admit_sale_unit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    line sale_lines%ROWTYPE;
    parent_kind text;
BEGIN
    SELECT * INTO line FROM sale_lines
    WHERE sale_id=NEW.sale_id AND variant_id=NEW.variant_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LV010', MESSAGE='Sale unit requires a persisted sale line';
    END IF;
    SELECT entry.kind INTO parent_kind
    FROM catalog_variants variant
    JOIN catalog_entries entry ON entry.id=variant.catalog_entry_id
    WHERE variant.id=NEW.variant_id;
    IF parent_kind = 'other' THEN
        RAISE EXCEPTION USING ERRCODE='LV014',
            MESSAGE='A product line carries no sold units',
            DETAIL=NEW.serial_number;
    END IF;
    IF NEW.unit_ordinal > line.quantity THEN
        RAISE EXCEPTION USING ERRCODE='LV011', MESSAGE='Sale unit ordinal exceeds the quantity of its line';
    END IF;
    -- The duplicate check must not be a bare read: two sellers charging the same battery would both
    -- pass it, so the serial's own lock serializes them and the second writer is refused here with
    -- the domain's code. The lock is not the authority any more -- the projection's unique key is,
    -- and it holds at any isolation level, which no read does.
    PERFORM pg_advisory_xact_lock(hashtext('sale_units:' || upper(btrim(NEW.serial_number))));
    -- What counts as sold (083): a row of `sale_live_serials`, which is the unit while no return
    -- names it. A serial that came back to the shelf is sellable again and has no row here.
    IF EXISTS (
        SELECT 1 FROM sale_live_serials live
        WHERE live.serial_key = upper(btrim(NEW.serial_number))
    ) THEN
        RAISE EXCEPTION USING ERRCODE='LV009', MESSAGE='Serial number was already sold',
            DETAIL=NEW.serial_number;
    END IF;
    RETURN NEW;
END;
$$;

-- 081's second authority leaves, with the fact it was compensating for: a statement-level trigger can
-- see the rows of one statement, which is a weaker statement of what the projection's key states at
-- every isolation level and across statements too. Keeping it would be a second opinion about
-- liveness, and a second opinion can only disagree with the first.
DROP TRIGGER refuse_repeated_live_serial ON sale_units;
DROP FUNCTION refuse_repeated_live_serial();

-- The expression index 081 added goes with it. Both doors of the serial are served after this file
-- -- the door above reads the projection's unique key, and the trigger below writes the same key --
-- so the only reader left of the folded expression is `admit_warranty_case` (081), which resolves the
-- sale of a claimed serial once per claim and reads through a scan of `sale_units`. A second index
-- over the same expression would answer nothing this file does not already answer, and it would be
-- one more thing to keep true.
DROP INDEX sale_units_serial_live;

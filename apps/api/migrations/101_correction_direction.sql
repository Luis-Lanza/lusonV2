-- The direction of a purchase fund correction (T4, S4, S8): a correction states the new value of
-- the movement it answers, and the server writes the compensating row as a `reduce` (the opposite
-- effect of the answered movement, the only direction 048-100 ever wrote) or an `increase` (the
-- same effect as the answered movement). The application computes `|new_amount - net|` and its
-- direction under the branch lock (340251), but the book's own rules still decide what the database
-- admits:
--
--   1. `branch_fund_movements.direction` states `reduce` or `increase` for a `correccion` and NULL
--      for every other kind. Every correction written before this version (up to 100) becomes
--      `reduce`, which is the direction its signed effect already carried, so no historical effect
--      and no balance moves.
--   2. `branch_fund_effective` and `purchase_fund_ledger` take the correction's direction: `reduce`
--      negates the signed direction of the answered movement and `increase` keeps it (the legacy
--      negative `reposicion` of 051 is still read by the answered row's own amount, as 053 taught).
--   3. `admit_branch_fund_movement` restates 054 whole with the correction's new rule: a `reduce`
--      may never take the answered movement's net below zero (`LF002` with the net and the requested
--      amount), while an `increase` has no tope of its own; the fund never goes negative under the
--      branch lock (`LF003`) and every other rule of 048-054 -- actor, founding, backfill, load,
--      closure shape, freeze (`LC001`) and target shape (`LF001`) -- is kept statement by statement.
--   4. The purchase reversal of 050 writes its correction with direction `reduce`, so returning a
--      purchase still returns its money.
--
-- 001-100 are applied and checksummed, so 050 is restated here (its trigger keeps calling the name
-- it already has) instead of edited. The immutability guard of 048 is disabled only for the one
-- backfill UPDATE and enabled again before this transaction can commit, the window 097 used for its
-- own backfill of historical rows.

ALTER TABLE branch_fund_movements ADD COLUMN direction text;

ALTER TABLE branch_fund_movements DISABLE TRIGGER protect_branch_fund_movements;
UPDATE branch_fund_movements SET direction = 'reduce' WHERE kind = 'correccion';
ALTER TABLE branch_fund_movements ENABLE TRIGGER protect_branch_fund_movements;

ALTER TABLE branch_fund_movements ADD CONSTRAINT branch_fund_movements_direction_shape CHECK (
    (kind = 'correccion' AND direction IN ('reduce','increase'))
    OR (kind <> 'correccion' AND direction IS NULL)
);

COMMENT ON COLUMN branch_fund_movements.direction IS
    'The direction of a `correccion` (S4, 101): `reduce` carries the opposite effect of the movement it answers, `increase` the same effect as that movement. NULL for every movement that is not a correction, and every historical correction is `reduce`.';

-- The signed effect of one row, told the correction's direction and the answered row's kind and
-- amount (S4, S8). A row that is not a correction carries the direction of its kind, exactly as
-- 048/052 read it; a correction carries its own amount with the direction its `reduce`/`increase`
-- states relative to the effect of the answered movement, which that row's amount and direction
-- decide (053), so a legacy negative `reposicion` is still answered by the direction it took.
CREATE FUNCTION branch_fund_effective(kind text, amount numeric, direction text,
    answered_kind text, answered_amount numeric)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT CASE
        WHEN kind <> 'correccion' AND kind IN ('aporte','reposicion') THEN amount
        WHEN kind <> 'correccion' THEN -amount
        WHEN answered_kind IS NULL THEN amount
        WHEN direction = 'increase' THEN amount * sign(CASE WHEN answered_kind IN ('aporte','reposicion') THEN answered_amount
                                                             ELSE -answered_amount END)
        ELSE -amount * sign(CASE WHEN answered_kind IN ('aporte','reposicion') THEN answered_amount
                                 ELSE -answered_amount END)
    END
$$;

-- The ledger as money (S5, S7, S8), restated from 053 with the correction's direction in the one
-- expression. Every existing column keeps its shape; the signed reading is what moves.
CREATE OR REPLACE VIEW purchase_fund_ledger AS
SELECT movement.id, movement.branch_location_id, movement.kind, movement.amount,
       movement.description, movement.occurred_at, movement.created_by_account_id,
       movement.corrects_id,
       CASE WHEN movement.kind = 'correccion' THEN corrected.kind ELSE movement.kind END
           AS effect_kind,
       branch_fund_effective(movement.kind, movement.amount, movement.direction,
           CASE WHEN movement.kind = 'correccion' THEN corrected.kind END,
           CASE WHEN movement.kind = 'correccion' THEN corrected.amount END) AS effective
  FROM branch_fund_movements movement
  LEFT JOIN branch_fund_movements corrected ON corrected.id = movement.corrects_id;

-- The admission of the fund's ledger, restated whole from 054 with the correction direction and its
-- two rules in it, and every other rule of 048-054 kept statement by statement: the load of the two
-- funds, the closure's statement, the devolucion only a closure writes, the movement of the period
-- that names no settlement, the founding, the backfill, the actor, the freeze (LC001), the target
-- shape (LF001), the new net bound of a reduce (LF002), the one signed expression and the balance
-- that never goes negative under the lock (340251, LF003).
CREATE OR REPLACE FUNCTION admit_branch_fund_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    actor auth_accounts%ROWTYPE; corrected branch_fund_movements%ROWTYPE;
    funded branch_closings%ROWTYPE; -- named apart from the `settlement` alias of 048's backfill
    balance numeric(12,2); effect numeric(12,2); net numeric(12,2); delta numeric(12,2);
    by_closing boolean := false;
    founding text := nullif(current_setting('luson.branch_founding', true), ''); closing text := nullif(current_setting('luson.closing_fund', true), '');
    load_funds text := nullif(current_setting('luson.branch_funds', true), '');
BEGIN
    SELECT * INTO actor FROM auth_accounts WHERE id=NEW.created_by_account_id;
    IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='A fund movement requires a known account'; END IF;
    -- The direction belongs to a correction and to nothing else (S4, 101).
    IF (NEW.kind = 'correccion') <> (NEW.direction IS NOT NULL)
       OR (NEW.direction IS NOT NULL AND NEW.direction NOT IN ('reduce','increase')) THEN
        RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='Only a correction states whether it reduces or increases the movement';
    END IF;
    -- The load of the funds of a branch that already exists (054, S1-S6): the warehouse states the fund
    -- of a branch it did not found, and the act that states it -- its marker and its depth -- is the proof.
    IF load_funds IS NOT NULL AND NEW.kind = 'aporte' AND NEW.corrects_id IS NULL
       AND NEW.closing_id IS NULL THEN
        IF load_funds <> NEW.branch_location_id::text THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='The load of funds writes no movement of another branch'; END IF;
        IF pg_trigger_depth() < 2 THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='A load of funds is written by the act that states it'; END IF;
        PERFORM assert_load_of_branch_funds(NEW.branch_location_id, NEW.created_by_account_id);
        RETURN NEW;
    END IF;
    -- The fund of a settlement (051, 052, S9): the marker names it and the row is read back from it.
    IF closing IS NOT NULL THEN
        IF closing !~ '^[0-9]{1,18}$' THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='The closing of a settlement states the fund it leaves'; END IF;
        IF NEW.kind NOT IN ('reposicion','devolucion') OR NEW.corrects_id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='The closing of a settlement states only the fund it leaves'; END IF;
        SELECT * INTO funded FROM branch_closings WHERE id=closing::bigint;
        IF NOT FOUND OR funded.branch_location_id <> NEW.branch_location_id OR funded.status <> 'proposed' THEN
            RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='The closing states the fund of a settlement it is closing of its own branch'; END IF;
        IF pg_trigger_depth() < 2 THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='The fund of a settlement is written by its closure'; END IF;
        IF NEW.created_by_account_id <> funded.opened_by_account_id THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='The fund of a settlement is stated by the settlement''s own opener'; END IF;
        IF NEW.closing_id IS DISTINCT FROM funded.id THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='The fund of a settlement names the settlement it is closing'; END IF;
        by_closing := true;
    END IF;
    IF NOT by_closing THEN
        IF NEW.kind = 'devolucion' THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='Only the closing of a settlement takes money out of the fund'; END IF;
        IF NEW.closing_id IS NOT NULL THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='A movement of the period belongs to no settlement'; END IF;
        IF NEW.kind = 'aporte' AND NEW.corrects_id IS NULL THEN
            IF founding IS NOT NULL AND founding <> NEW.branch_location_id::text THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='The founding of a branch writes no movement of another branch'; END IF;
            IF founding = NEW.branch_location_id::text THEN
                IF NOT EXISTS (SELECT 1 FROM locations WHERE id = NEW.branch_location_id AND xmin = pg_current_xact_id()::xid) THEN
                    RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='The opening of a fund is written by the transaction that creates its branch'; END IF;
                PERFORM assert_branch_not_frozen(NEW.branch_location_id);
                RETURN NEW;
            END IF;
            IF current_setting('luson.fund_backfill', true) = 'on' THEN
                -- This admission is restated by later versions, so the backfill predicates must travel with it.
                IF NOT EXISTS (
                    SELECT 1 FROM branch_closings settlement
                    JOIN locations branch ON branch.id = settlement.branch_location_id
                    WHERE settlement.branch_location_id = NEW.branch_location_id AND settlement.branch_location_id > 1
                      AND branch.deleted_at IS NULL AND settlement.status = 'closed'
                      AND settlement.purchase_fund_cash IS NOT NULL AND settlement.purchase_fund_cash > 0
                      AND settlement.purchase_fund_cash = NEW.amount AND settlement.closed_at = NEW.occurred_at
                      AND settlement.opened_by_account_id = NEW.created_by_account_id
                      AND settlement.closed_at = (SELECT max(later.closed_at) FROM branch_closings later
                          WHERE later.branch_location_id = NEW.branch_location_id AND later.status = 'closed')) THEN
                    RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='The opening of a fund states its last closed settlement';
                END IF;
                IF EXISTS (SELECT 1 FROM branch_fund_movements WHERE branch_location_id = NEW.branch_location_id) THEN
                    RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='A branch receives the opening of its fund once'; END IF;
                PERFORM assert_branch_not_frozen(NEW.branch_location_id);
                RETURN NEW;
            END IF;
        END IF;
        IF actor.location_id <> NEW.branch_location_id THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='Only the branch records its own fund movements'; END IF;
        PERFORM assert_branch_not_frozen(NEW.branch_location_id);
        IF NEW.kind = 'correccion' THEN
            SELECT * INTO corrected FROM branch_fund_movements WHERE id=NEW.corrects_id FOR UPDATE;
            IF NOT FOUND THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='A correction names a movement of the fund ledger'; END IF;
            IF corrected.branch_location_id <> NEW.branch_location_id THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='A correction names a movement of its own branch'; END IF;
            IF corrected.kind = 'correccion' THEN RAISE EXCEPTION USING ERRCODE='LF001', MESSAGE='A correction is not corrected'; END IF;
            -- The net value of the answered movement in its own direction: its magnitude plus the
            -- corrections already answering it -- an increase adds to it, a reduce takes from it.
            SELECT coalesce(sum(CASE WHEN direction = 'increase' THEN amount ELSE -amount END),0) INTO delta
                FROM branch_fund_movements WHERE corrects_id = corrected.id;
            net := abs(corrected.amount) + delta;
            -- A reduce never takes the answered movement below zero (LF002); an increase has no cap.
            IF NEW.direction = 'reduce' AND NEW.amount > net THEN
                RAISE EXCEPTION USING ERRCODE='LF002', MESSAGE='A correction never takes the movement below zero: ' || net
                    || ' in it, ' || NEW.amount || ' requested';
            END IF;
        END IF;
    END IF;
    -- The effect of this row, from the one expression the view publishes: a correction follows its
    -- own direction (reduce opposite, increase same) in the answered movement's signed direction.
    effect := branch_fund_effective(NEW.kind, NEW.amount, NEW.direction, CASE WHEN NEW.kind = 'correccion' THEN corrected.kind END,
        CASE WHEN NEW.kind = 'correccion' THEN corrected.amount END);
    -- "El fondo de compras nunca queda negativo" lives here and nowhere else (S8): the balance is the
    -- signed sum of this ledger, under the key of 044 and of the closure of this branch (340251), so no
    -- movement reads a fund the closure is replacing in the same instant.
    PERFORM pg_advisory_xact_lock(340251, NEW.branch_location_id::integer);
    SELECT coalesce(sum(effective),0) INTO balance FROM purchase_fund_ledger WHERE branch_location_id = NEW.branch_location_id;
    IF balance + effect < 0 THEN
        RAISE EXCEPTION USING ERRCODE='LF003', MESSAGE='The purchase fund never goes negative: ' || balance
            || ' in it, ' || NEW.amount || ' requested';
    END IF;
    RETURN NEW;
END;
$$;

-- The purchase reversal of 050 writes its correction with direction `reduce` (S4, T4), so the money
-- of a reversed purchase still comes back. Everything else of 050 is kept statement by statement.
CREATE OR REPLACE FUNCTION write_purchase_fund_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    bought text;
    original branch_fund_movements%ROWTYPE;
    description text;
    movement_id bigint;
BEGIN
    SELECT string_agg(item, ', ' ORDER BY item) INTO bought FROM (
        SELECT material.name AS item
          FROM purchase_scrap_lines line
          JOIN materials material ON material.id = line.material_id
         WHERE line.purchase_id = NEW.id
        UNION
        SELECT line.model FROM purchase_used_lines line WHERE line.purchase_id = NEW.id
    ) items;
    IF NEW.reverses_purchase_id IS NOT NULL THEN
        SELECT movement.* INTO original
          FROM purchase_fund_writes writes
          JOIN branch_fund_movements movement ON movement.id = writes.movement_id
         WHERE writes.purchase_id = NEW.reverses_purchase_id
           AND movement.kind = 'compra';
        IF NOT FOUND THEN
            RETURN NULL;
        END IF;
        description := 'Corrección ' || NEW.id || ' de la compra ' || NEW.reverses_purchase_id
            || ': ' || coalesce(bought,'sin líneas');
        INSERT INTO branch_fund_movements(branch_location_id,kind,amount,description,
            created_by_account_id,corrects_id,direction)
        VALUES(NEW.location_id,'correccion',original.amount,left(description,500),
            NEW.created_by_account_id,original.id,'reduce')
        RETURNING id INTO movement_id;
        INSERT INTO purchase_fund_writes(purchase_id,movement_id) VALUES(NEW.id,movement_id);
        RETURN NULL;
    END IF;
    IF NEW.paid_cash <= 0 THEN
        RETURN NULL;
    END IF;
    description := 'Compra ' || NEW.id || ': ' || coalesce(bought,'sin líneas');
    INSERT INTO branch_fund_movements(branch_location_id,kind,amount,description,
        created_by_account_id)
    VALUES(NEW.location_id,'compra',NEW.paid_cash,left(description,500),
        NEW.created_by_account_id)
    RETURNING id INTO movement_id;
    INSERT INTO purchase_fund_writes(purchase_id,movement_id) VALUES(NEW.id,movement_id);
    RETURN NULL;
END;
$$;

-- The expression of 053 took no direction, so a caller reaching it by name gets the withdrawn answer.
DROP FUNCTION branch_fund_effective(text,numeric,text,numeric);

COMMENT ON FUNCTION branch_fund_effective(text,numeric,text,text,numeric) IS
    'The signed effect of one movement of the fund (S4, S8, 101): the direction of its kind (money in for aporte and reposicion, out for compra and devolucion) and, for a correccion, its own amount in the direction its reduce/increase states relative to the effect of the row it answers. purchase_fund_ledger publishes it as effective and admit_branch_fund_movement measures with it, so the guard and the book cannot disagree.';
COMMENT ON FUNCTION write_purchase_fund_movement() IS
    'Writes the movement of the fund a purchase states (a compra of the cash it paid, or the correccion with direction reduce that answers the compra of the document it reverses), described with the document and the material it bought and signed by the purchase''s own account. The tope is the ledger''s admission (LF003), which reads sum(effective) of purchase_fund_ledger and nothing else.';
COMMENT ON FUNCTION admit_branch_fund_movement() IS
    'The admission of the purchase fund ledger (S4, S8, 101): who signs a movement, the shape and direction of a correction, a reduce that never takes the answered movement below zero (LF002), an increase without a tope of its own, the direction a kind carries, and that the fund never goes negative under the lock of the branch (LF003). A `reposicion` or a `devolucion` written by the closure of a settlement is admitted through the marker luson.closing_fund, the trigger depth, the settlement''s own opener and the settlement the row names.';

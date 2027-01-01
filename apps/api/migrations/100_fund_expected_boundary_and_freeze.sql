-- The purchase fund's first-period boundary, its boundary/legacy rule and its frozen expectation
-- (S9, S11). Three defects share one place: the derivation of the `Fondo esperado` of a
-- settlement.
--
--   1. The first period starts at the branch's earliest activity (039), but 039 read only sales
--      and the operational drawer. A branch that only registered an `aporte` of its purchase fund
--      before its first rendición opened with `period_start = cut_at`, so the aporte fell outside
--      the window and the expectation read 0.00 while the book held it. `admit_branch_closing` is
--      restated whole with the fund ledger's earliest `occurred_at` added to the same LEAST, and
--      every other rule of 039 kept statement by statement.
--
--   2. Migration 048 backfilled the opening fund of an existing branch as an `aporte` dated at
--      the previous closure's `closed_at` with `closing_id` NULL. Every period after a closure
--      starts at that very instant, so a window `[period_start, cut_at)` that included the lower
--      boundary counted the opening row once more as a movement of the new period and doubled the
--      expectation. The rule is the boundary one: a movement occurring exactly at `period_start`
--      is the opening itself and not a movement of the window when a closed settlement exists
--      with `closed_at = period_start`. The first period has no previous closure at its first
--      activity instant, so the same `>=` boundary still includes the movement that defines that
--      instant. Both the SQL helper below and the store's derivation apply this one rule.
--
--   3. Historical closed/rejected actas were recalculated when the expectation formula changed
--      from the old `opening - purchases_cash` to the signed effect of the period's non-closing
--      movements. The settlement state machine already freezes its offer when the warehouse
--      proposes (034/044). This version adds one nullable column, `purchase_fund_expected`, and
--      freezes the new formula there on the transition to `proposed` (and again at `closed` when
--      the row already carries a frozen value), so new proposed/rejected/closed settlements keep
--      their frozen expectation. A row from before this version carries NULL: for a non-open
--      legacy row the store keeps the expectation it published under the old formula
--      (`opening - purchases_cash`), so a closed acta is never recalculated and a rejected one
--      keeps the offer the branch answered.
--
-- The helper reads the same two facts the store reads: the opening by `settled_purchase_fund`
-- (052) and the signed effect from `purchase_fund_ledger` (048/052/053), filtered by
-- `closing_id IS NULL` through the ledger table because the view does not publish that column.

ALTER TABLE branch_closings
    ADD COLUMN purchase_fund_expected numeric(12,2);

COMMENT ON COLUMN branch_closings.purchase_fund_expected IS
    'The frozen purchase fund expectation of a proposed/rejected/closed settlement (S9, 100). NULL on an open settlement, and NULL on a historical live row that keeps the previous opening-minus-purchases formula: a closed or rejected acta is never recalculated.';

-- The purchase fund expectation of one window, in the one arithmetic the store uses: the opening
-- from `settled_purchase_fund` plus the signed effect of the non-closing movements of
-- `[period_start, cut_at)`. A movement exactly at `period_start` is excluded only when a closed
-- settlement closed at that exact boundary, which is the legacy 048 opening/backfill row; the
-- first period (no previous closure at its first activity instant) keeps the inclusive boundary.
CREATE FUNCTION purchase_fund_expected_at(target_branch smallint, window_start timestamptz,
    window_end timestamptz) RETURNS numeric LANGUAGE plpgsql STABLE AS $$
DECLARE
    opening numeric(12,2);
    effect numeric(12,2);
BEGIN
    SELECT coalesce((
        SELECT settled_purchase_fund(target_branch, previous.closed_at)
          FROM branch_closings previous
         WHERE previous.branch_location_id = target_branch
           AND previous.status = 'closed'
           AND previous.closed_at <= window_start
         ORDER BY previous.closed_at DESC LIMIT 1), 0)
    INTO opening;
    SELECT coalesce((
        SELECT sum(ledger.effective)
          FROM purchase_fund_ledger ledger
          JOIN branch_fund_movements movement ON movement.id = ledger.id
         WHERE ledger.branch_location_id = target_branch
           AND movement.closing_id IS NULL
           AND ledger.occurred_at >= window_start
           AND ledger.occurred_at < window_end
           AND NOT (ledger.occurred_at = window_start
               AND EXISTS (SELECT 1 FROM branch_closings boundary
                    WHERE boundary.branch_location_id = target_branch
                      AND boundary.status = 'closed'
                      AND boundary.closed_at = window_start))), 0)
    INTO effect;
    RETURN opening + effect;
END;
$$;

-- The expectation is frozen with the offer at the proposal (and at the closure when the row
-- already has a frozen value), exactly like the period totals and the two envelope columns.
-- Historical non-open rows carry NULL and keep the previous formula in the store's read; an open
-- row carries NULL and is previewed live. No client value survives: the column is overwritten
-- from the formula or preserved from the frozen row.
CREATE FUNCTION record_branch_closing_fund_expected() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        NEW.purchase_fund_expected := NULL;
        RETURN NEW;
    END IF;
    IF OLD.purchase_fund_expected IS NULL AND OLD.status <> 'open' THEN
        NEW.purchase_fund_expected := NULL;
        RETURN NEW;
    END IF;
    IF NEW.status = 'proposed' AND OLD.status <> 'proposed' THEN
        NEW.purchase_fund_expected := purchase_fund_expected_at(NEW.branch_location_id,
            NEW.period_start, NEW.cut_at);
    ELSIF NEW.status = 'closed' AND OLD.status = 'proposed'
          AND OLD.purchase_fund_expected IS NOT NULL THEN
        NEW.purchase_fund_expected := purchase_fund_expected_at(NEW.branch_location_id,
            NEW.period_start, NEW.cut_at);
    ELSE
        NEW.purchase_fund_expected := OLD.purchase_fund_expected;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER record_branch_closing_fund_expected BEFORE INSERT OR UPDATE ON branch_closings
FOR EACH ROW EXECUTE FUNCTION record_branch_closing_fund_expected();

COMMENT ON FUNCTION purchase_fund_expected_at(smallint,timestamptz,timestamptz) IS
    'The purchase fund expectation of one window (S9): settled_purchase_fund opening plus the signed effect of non-closing fund movements in [period_start, cut_at), excluding the boundary movement only when a previous closure closed at that instant (the 048 backfill opening).';
COMMENT ON FUNCTION record_branch_closing_fund_expected() IS
    'Freezes purchase_fund_expected with the proposal/closure of a settlement (S9, 100); historical non-open rows keep NULL so the store preserves the expectation they published under the previous formula.';

-- The opening of a branch, restated whole from 039 with one activity source added: the first
-- period now also starts at the earliest movement of the branch's purchase fund ledger. Every
-- guard and semantic of 039 (the LC002 refusals, LC017, the cut instant, the advisory lock, the
-- previous closure boundary, the opening cash and the empty-period fallback) is kept statement by
-- statement.
CREATE OR REPLACE FUNCTION admit_branch_closing() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    actor auth_accounts%ROWTYPE;
    previous timestamptz;
    first_activity timestamptz;
BEGIN
    SELECT * INTO actor FROM auth_accounts WHERE id=NEW.opened_by_account_id;
    IF NOT FOUND OR actor.id <> 1 OR actor.location_id <> 1 THEN
        RAISE EXCEPTION USING ERRCODE='LC002',
            MESSAGE='Only the warehouse settles a branch account';
    END IF;
    IF NEW.branch_location_id = 1 THEN
        RAISE EXCEPTION USING ERRCODE='LC002',
            MESSAGE='Account settlements belong to branches, not to the warehouse';
    END IF;
    IF EXISTS (SELECT 1 FROM locations
        WHERE id=NEW.branch_location_id AND deleted_at IS NOT NULL) THEN
        RAISE EXCEPTION USING ERRCODE='LC017',
            MESSAGE='A retired branch is not settled';
    END IF;
    NEW.status := 'open';
    NEW.closed_at := NULL;
    NEW.cut_at := now();
    NEW.commission_rate_percent := NULL;
    -- A closure of the same branch may commit between this read and the unique index wait,
    -- and the snapshot below would then inherit a period, a fund and a cut instant that are
    -- already obsolete. The branch is locked for the rest of the transaction, and every path
    -- that reads or writes the settlement of a branch takes the same lock: the closure
    -- itself, and the freeze guards of 035 (R4-001). Taking it before the reads below is what
    -- makes the earliest activity a sale committed a moment ago still visible here.
    PERFORM pg_advisory_xact_lock(340251, NEW.branch_location_id::integer);
    SELECT max(closed_at) INTO previous FROM branch_closings
    WHERE branch_location_id = NEW.branch_location_id AND status = 'closed';
    IF previous IS NOT NULL THEN
        -- Every period after the first is the closure instant of the previous settlement of
        -- the same branch, exactly as 034 states it (S2). This version does not move it.
        NEW.period_start := previous;
    ELSE
        -- The first period covers what the branch did before the warehouse arrived. LEAST
        -- ignores a NULL input, so a branch that only sold, only paid out of its till or only
        -- registered a purchase fund movement starts at whichever of the three happened first,
        -- and a branch with none of them stays NULL here.
        SELECT least(
            (SELECT min(sale.created_at) FROM sales sale
             WHERE sale.branch_location_id = NEW.branch_location_id),
            (SELECT min(movement.occurred_at) FROM branch_cash_movements movement
             WHERE movement.branch_location_id = NEW.branch_location_id),
            (SELECT min(fund.occurred_at) FROM branch_fund_movements fund
             WHERE fund.branch_location_id = NEW.branch_location_id))
        INTO first_activity;
        -- A branch that has done nothing yet opens an empty period at its own cut instant:
        -- no sale, so no commission, and a drawer fed only by the contribution the admin
        -- declares when the settlement closes (S11).
        NEW.period_start := coalesce(first_activity, NEW.cut_at);
    END IF;
    NEW.opening_cash := coalesce((
        SELECT closing_cash FROM branch_closings
        WHERE branch_location_id = NEW.branch_location_id AND status = 'closed'
        ORDER BY closed_at DESC LIMIT 1), 0);
    RETURN NEW;
END;
$$;

COMMENT ON FUNCTION admit_branch_closing() IS
    'Opens a settlement with the database''s period boundary: the previous closed settlement''s closed_at, or for the first period the earliest activity among sales, operational drawer movements and purchase fund movements, falling back to the cut instant (034, 039, 100).';

-- 082 -- the money of a return is final
--
-- 080 gave the schema its first document that undoes a sale and 081 corrected the guards around it,
-- and between them the document's own door, its lines, its units, the serial and the till are all
-- stated. One hole was left standing, and it is not in the return: it is in the correction of the
-- till that answers it.
--
-- The admission of a movement of the period (046, restated by 062 and again by 081) refuses a
-- correction of a correction, of a settled window, of the transfer of a settlement and one above
-- the amount it corrects -- and nothing of it looks at the kind of the row it answers. A correction
-- whose target is a `devolucion` was therefore admitted: the branch corrected the very movement the
-- return wrote, the money went back into the till, the stock stayed on the shelf and the warranty of
-- the returned units stayed cancelled. The sale was then undone in two places that do not know about
-- each other, and no second document states what the branch did with the customer's battery.
--
-- A return is a document, not a row to be edited back (S16). Its money moves because the document
-- that states it moves it, and the only way to answer a return is another return of what still
-- stands (S15) -- the same rule the purchases reverse already lives under (S10), where a
-- counter-document is also the answer and an edit is never one. So the admission refuses a
-- correction that answers a `devolucion` movement, and the refusal is stated in the family of the
-- shape of a correction rather than in the bound of its amount: `LC030`, the code 046 owns for "a
-- correction names a movement it may not answer", which the correction route already publishes as
-- `400 correction_target_invalid`. `LC031` is the amount of the corrections, and a return refused
-- for its kind has no amount to argue with.
--
-- `admit_branch_cash_movement` is restated whole from 081, statement by statement, with one block
-- added and nothing else: every code, every message and every precedence the branch and the
-- warehouse already read is unchanged, and the new refusal sits beside the one that refuses a
-- correction of a correction, because both answer the kind of the row being corrected. Nothing else
-- of 001-081 is touched: no table, no trigger, no index and no other function is written here, and
-- the money of a return keeps leaving the till through the document that states it.
CREATE OR REPLACE FUNCTION admit_branch_cash_movement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    actor auth_accounts%ROWTYPE;
    -- The corrected movement, one column at a time: the row of the ledger carries the bytes of a
    -- receipt since 062, and a row variable would copy them into every correction of the branch.
    corrected_branch smallint;
    corrected_kind text;
    corrected_closing bigint;
    corrected_occurred timestamptz;
    corrected_amount numeric(12,2);
    corrected_id bigint;
    used numeric(12,2);
    founding text := nullif(current_setting('luson.branch_founding', true), '');
    load_funds text := nullif(current_setting('luson.branch_funds', true), '');
BEGIN
    SELECT * INTO actor FROM auth_accounts WHERE id=NEW.created_by_account_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LC011', MESSAGE='Cash movement requires a known account';
    END IF;
    -- The load of the funds of a branch that already exists (054, S1-S6): the movement of a till its
    -- own branch cannot sign, because the warehouse states it, and the act that states it is the
    -- proof. See the header of this migration: the marker names the branch and the row runs at the
    -- depth only a trigger reaches, so a client statement with a bare set_config is refused here.
    IF load_funds IS NOT NULL AND NEW.kind = 'aporte' AND NEW.corrects_id IS NULL
       AND NEW.closing_id IS NULL THEN
        IF load_funds <> NEW.branch_location_id::text THEN
            RAISE EXCEPTION USING ERRCODE='LC011',
                MESSAGE='The load of funds writes no movement of another branch';
        END IF;
        IF pg_trigger_depth() < 2 THEN
            RAISE EXCEPTION USING ERRCODE='LC011',
                MESSAGE='A load of funds is written by the act that states it';
        END IF;
        PERFORM assert_load_of_branch_funds(NEW.branch_location_id, NEW.created_by_account_id);
        RETURN NEW;
    END IF;
    IF NEW.closing_id IS NOT NULL THEN
        -- The money of a settlement is the warehouse's: it moves in the till of the branch that
        -- settlement belongs to, and never by an account of the branch.
        IF actor.id <> 1 OR actor.location_id <> 1 THEN
            RAISE EXCEPTION USING ERRCODE='LC011',
                MESSAGE='Only the warehouse moves the money of a settlement';
        END IF;
        -- A settlement transfer is written once, by the closure itself, while the row still reads
        -- as proposed. Anything else -- in particular appending money to a closed settlement -- is
        -- refused: that history is fixed by an approved correction, never by a new ledger row.
        IF NOT EXISTS (SELECT 1 FROM branch_closings
            WHERE id=NEW.closing_id AND branch_location_id=NEW.branch_location_id
              AND status = 'proposed') THEN
            RAISE EXCEPTION USING ERRCODE='LC011',
                MESSAGE='A cash movement belongs to a proposed settlement of its own branch';
        END IF;
        IF EXISTS (SELECT 1 FROM branch_cash_movements
            WHERE closing_id=NEW.closing_id AND kind=NEW.kind) THEN
            RAISE EXCEPTION USING ERRCODE='LC011',
                MESSAGE='A settlement states its transfer once';
        END IF;
        -- Provenance, checked last so the shape of the row is answered first: the row exists
        -- because the closure of this very settlement is writing it, right now, from inside its
        -- own trigger.
        IF current_setting('luson.closing_ledger', true) IS DISTINCT FROM NEW.closing_id::text
           OR pg_trigger_depth() < 2 THEN
            RAISE EXCEPTION USING ERRCODE='LC020',
                MESSAGE='A cash movement of a settlement is written by its closure';
        END IF;
        -- S6: the closure states the money of the acta, and the acta's own checks govern it. The
        -- drawer's bound is about what a branch spends during the period, not about what a
        -- settlement transfers out of it.
        RETURN NEW;
    END IF;
    -- The founding of a branch (S4, S12), the one movement of a till its own branch cannot sign:
    -- the creator is the warehouse administrator and the branch has no account yet. It is
    -- admitted only when the marker names this branch AND the branch's own `locations` row was
    -- written by this transaction, which is what a client with a bare set_config cannot state.
    -- See the header of this migration: the depth of a founding insert is 1, so it cannot be the
    -- proof here, the way it is for a settlement transfer.
    IF NEW.kind = 'aporte' AND NEW.corrects_id IS NULL THEN
        IF founding IS NOT NULL AND founding <> NEW.branch_location_id::text THEN
            RAISE EXCEPTION USING ERRCODE='LC011',
                MESSAGE='The founding of a branch writes no movement of another branch';
        END IF;
        IF founding = NEW.branch_location_id::text THEN
            IF NOT EXISTS (SELECT 1 FROM locations
                WHERE id = NEW.branch_location_id AND xmin = pg_current_xact_id()::xid) THEN
                RAISE EXCEPTION USING ERRCODE='LC011',
                    MESSAGE='The opening contribution of a branch is written by the transaction that creates it';
            END IF;
            PERFORM assert_branch_not_frozen(NEW.branch_location_id);
            RETURN NEW;
        END IF;
    END IF;
    -- The money of a return (A4, S3, S17). The row exists because the document that states it is
    -- writing it right now, and that is the whole of its provenance: the marker names the branch of
    -- the document and the row runs at the depth only a trigger reaches, so a client statement with
    -- a bare set_config, and a marker of another branch, are refused here. Nothing of the return is
    -- admitted by this block: it answers its provenance and falls through to the period below, where
    -- the branch, the freeze and the drawer answer as they answer every other movement.
    IF NEW.kind = 'devolucion' THEN
        IF current_setting('luson.sale_return', true) IS DISTINCT FROM NEW.branch_location_id::text
           OR pg_trigger_depth() < 2 THEN
            RAISE EXCEPTION USING ERRCODE='LV033',
                MESSAGE='A sale return is written by the document that states it';
        END IF;
    END IF;
    -- A movement of the period states the branch and the actor together: only an account of that
    -- branch writes its own till, and the warehouse has no till of its own to write.
    IF actor.location_id <> NEW.branch_location_id THEN
        RAISE EXCEPTION USING ERRCODE='LC011',
            MESSAGE='Only the branch records its own cash movements';
    END IF;
    PERFORM assert_branch_not_frozen(NEW.branch_location_id);
    IF NEW.kind <> 'correccion' THEN
        -- The one rule of this migration (S1): a movement of the period is admitted only when the
        -- till still holds what it spends.
        PERFORM assert_branch_drawer_holds(NEW.branch_location_id, NEW.kind, NULL, NEW.amount);
        RETURN NEW;
    END IF;
    -- The lock comes first: the sum below decides whether this correction still fits, and two
    -- corrections of the same movement must not read the same total.
    SELECT movement.branch_location_id,
           movement.kind,
           movement.closing_id,
           movement.occurred_at,
           movement.amount,
           movement.id
      INTO corrected_branch, corrected_kind, corrected_closing, corrected_occurred,
           corrected_amount, corrected_id
      FROM branch_cash_movements movement WHERE movement.id=NEW.corrects_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LC030',
            MESSAGE='A correction names a movement of the ledger';
    END IF;
    IF corrected_branch <> NEW.branch_location_id THEN
        RAISE EXCEPTION USING ERRCODE='LC030',
            MESSAGE='A correction names a movement of its own branch';
    END IF;
    IF corrected_kind = 'correccion' THEN
        RAISE EXCEPTION USING ERRCODE='LC030', MESSAGE='A correction is not corrected';
    END IF;
    -- The money of a return is final (S16, S15). A return of the till is a document, not a row that
    -- is edited back: the money left the till because that document stated it, and the stock, the
    -- serial and the warranty of the returned units moved with it. Answering it here would undo the
    -- money alone and leave the rest of the document standing, with no second document to state
    -- what happened to the battery; the answer to a return is another return of what still stands.
    -- It is the shape of the correction that is refused, not its amount, so the code is the one 046
    -- owns for a target the book may not answer (LC030) -- never LC031, which bounds the sum.
    IF corrected_kind = 'devolucion' THEN
        RAISE EXCEPTION USING ERRCODE='LC030',
            MESSAGE='A return of the till is not corrected here';
    END IF;
    IF corrected_closing IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE='LC030',
            MESSAGE='The transfer of a settlement is corrected in the settlement';
    END IF;
    -- The windows of closed settlements tile the branch's timeline: a movement inside one of them
    -- is already signed in an acta, and an acta is never recalculated (S7).
    IF EXISTS (SELECT 1 FROM branch_closings closing
        WHERE closing.branch_location_id = corrected_branch
          AND closing.status = 'closed'
          AND corrected_occurred >= closing.period_start
          AND corrected_occurred < closing.cut_at) THEN
        RAISE EXCEPTION USING ERRCODE='LC030',
            MESSAGE='A movement of a settled period is corrected in the settlement';
    END IF;
    SELECT coalesce(sum(amount),0) INTO used FROM branch_cash_movements
        WHERE corrects_id = corrected_id;
    IF used + NEW.amount > corrected_amount THEN
        RAISE EXCEPTION USING ERRCODE='LC031',
            MESSAGE='A correction never exceeds the movement it corrects';
    END IF;
    -- A correction answers the direction it corrects, so correcting an `aporte` takes money out of
    -- the till and obeys the same bound (S1). It answers last, after the refusals of its target (S5).
    PERFORM assert_branch_drawer_holds(NEW.branch_location_id, NEW.kind, corrected_kind, NEW.amount);
    RETURN NEW;
END;
$$;

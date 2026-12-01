-- 081 -- the guards 080 left open
--
-- 080 gave the schema its first document that undoes a sale. This file states the corrections of
-- that delivery, and it is a file of its own because a checksummed migration is never edited in
-- place: 080 stays exactly as it was applied, and every correction is stated here, beside the fact
-- it fixes.
--
-- The serial, twice (A1, A2). 080 retired the global unique index `sale_units_serial_number` and
-- left `admit_sale_unit` as the single authority: the trigger counts the units no return names and
-- refuses a serial that is live twice. A BEFORE ROW trigger is not supposed to see the rows of its
-- own statement -- its reads see the snapshot the statement started with -- so two rows of one
-- `INSERT ... VALUES (..),(..)` state the same serial, both pass the check, and both are stored;
-- and the serial's own advisory lock is re-entrant inside one transaction, so the lock that
-- serialises two sellers does not serialise two rows of one seller's statement. The case the
-- retired index used to cover is closed here by a second authority at the level where a whole
-- statement is a fact: an AFTER STATEMENT trigger over a transition table, which refuses a serial
-- that is live more than once once every row of the statement is written. The row trigger and its
-- lock stay exactly as they are: this is the second authority, not a replacement.
--
-- What that second authority does and does not prove. On this server the row door happens to refuse
-- the batch already, and not by the rule it states: `PERFORM pg_advisory_xact_lock(...)` is a
-- volatile statement run through SPI, and finishing it advances the command counter, which makes the
-- row the statement wrote a moment earlier visible to the next row's read. That is an accident of the
-- implementation of one line, not a rule of the schema -- the moment the lock is taken differently
-- the row door is blind again -- so the statement's own end is the authority that does not depend on
-- it, and it is what the test that sells two distinct serials in one statement guards against: a
-- real batch is admitted, and only a repeated serial is refused.
--
-- Retiring that unique index also retired the only index on the expression `admit_sale_unit()`
-- compares, so every sold battery has been a sequential scan of `sale_units` since 080. The
-- expression gets a non-unique index of its own: the fact is no longer "one row per serial" -- a
-- returned serial may be sold again -- but the read is still "the live units of this serial", and
-- both doors above ask it on every sale.
--
-- The claim, twice (B3, B2). 080 refused the return of a sale when any unit of that sale had an
-- open claim, which is one rule too wide: the human's rule is about the unit, so a sale of one
-- clean battery and one claimed battery returns the clean one and refuses the claimed one, naming
-- the serial it refuses. The check therefore leaves the document's door and lives in the door of
-- the unit, where the unit and its serial are known; the sale-wide refusal named no serial because
-- at that level there was none to name.
--
-- The same claim bound itself to the wrong sale (065). A claim resolves its sale from the serial
-- with an unordered read of `sale_units`, and since 080 a returned serial may be sold again, so
-- with a returned unit and its resale both present the read could answer the dead sale: the case
-- stated the wrong sale, counted its term from the date of a document that came back -- refusing a
-- valid claim as expired -- and promised the term of that document. `admit_warranty_case` is
-- restated whole from 065, the newest version of it, with one predicate added: the unit a claim
-- answers is the live sold unit, the one no return names. When a serial exists and no live unit is
-- left, the answer is the one a serial never sold already gets (LW002): there is nothing to claim
-- against.
--
-- The money, once (A4). 080 writes the movement of kind `devolucion` itself, from the document's
-- own trigger, and sets the marker `luson.sale_return` before it -- but the admission of the till
-- (062) never read that marker, so a bare `INSERT ... kind='devolucion'` paid cash out of the till
-- with no document behind it, which is the hole the load of the funds and the transfers of a
-- settlement already close the same way. `admit_branch_cash_movement` is restated whole from 062,
-- statement by statement, with one block added: a `devolucion` states the branch of the document
-- that writes it and runs at the depth only a trigger reaches, and then falls through to the
-- ordinary path of the period -- its own branch, a branch that is not frozen, and a drawer that
-- holds it. Nothing else of the function changes, and every code and every message the branch
-- already reads keeps its precedence.
--
-- Nothing of 001-080 is rewritten: four functions are replaced in place (the document's door, the
-- unit's door, the claim's door and the admission of the till), and one function, one trigger and
-- one index are new.

-- The statement's own end is the earliest instant the whole of one statement is a fact (A1). The
-- trigger only looks at the serials this statement wrote -- a statement that brings a returned
-- serial back to the shelf writes one and no number is repeated -- and it counts live rows, the
-- ones no return names, so a resale of a returned unit is one live row and never two. The serial's
-- own lock is not taken again: the statement's rows are already written and this reads them,
-- committed or not, inside the same transaction.
CREATE FUNCTION refuse_repeated_live_serial() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    repeated text;
BEGIN
    SELECT upper(btrim(live.serial_number)) INTO repeated
      FROM sale_units live
     WHERE upper(btrim(live.serial_number)) IN (
               SELECT upper(btrim(written.serial_number))
                 FROM inserted written)
       AND NOT EXISTS (
               SELECT 1 FROM sale_return_units returned
               WHERE returned.sale_id=live.sale_id
                 AND returned.variant_id=live.variant_id
                 AND returned.unit_ordinal=live.unit_ordinal)
     GROUP BY upper(btrim(live.serial_number))
    HAVING count(*) > 1
     LIMIT 1;
    IF FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LV009',
            MESSAGE='Serial number was already sold',
            DETAIL=repeated;
    END IF;
    RETURN NULL;
END;
$$;

CREATE TRIGGER refuse_repeated_live_serial AFTER INSERT ON sale_units
REFERENCING NEW TABLE AS inserted
FOR EACH STATEMENT EXECUTE FUNCTION refuse_repeated_live_serial();

-- The expression both serial doors read on every sale (A2). It is not unique: a serial that came
-- back may be sold again, and what is live is a fact about `sale_return_units`. It is the same
-- expression 031 indexed and 080 left unindexed, so no read of the repository changes shape.
CREATE INDEX sale_units_serial_live ON sale_units (upper(btrim(serial_number)));

-- The document's door, restated whole from 080 with the claim gone (B3). The claim is a rule of the
-- unit -- the door below states it, where the serial is known -- and every other rule of the
-- document is here statement by statement: the account, the sale, the branch that sold it, the
-- month, the cashier of that branch, the frozen branch, the sale with lines, the sale issued before
-- the sold units, and the cancellation that is the only answer of its sale.
CREATE OR REPLACE FUNCTION admit_sale_return() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    actor auth_accounts%ROWTYPE;
    sold sales%ROWTYPE;
    returns_before bigint;
BEGIN
    SELECT * INTO actor FROM auth_accounts WHERE id=NEW.created_by_account_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LV020',
            MESSAGE='A sale return requires a known account';
    END IF;
    SELECT * INTO sold FROM sales WHERE id=NEW.sale_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LV020',
            MESSAGE='A sale return answers an existing sale';
    END IF;
    IF sold.branch_location_id <> NEW.branch_location_id THEN
        RAISE EXCEPTION USING ERRCODE='LV021',
            MESSAGE='A sale is returned by the branch that sold it';
    END IF;
    -- The window (S1 of the human's answers): a month after the sale, and the month is the
    -- server's, counted from the document's own clock against the sale's.
    IF NEW.created_at > sold.created_at + interval '30 days' THEN
        RAISE EXCEPTION USING ERRCODE='LV024',
            MESSAGE='A sale is returned inside the month it was sold',
            DETAIL=to_char(sold.created_at, 'YYYY-MM-DD"T"HH24:MI:SSOF');
    END IF;
    -- Only the branch's own cashier: the till that hands the money over is the one that signs, and
    -- the warehouse has no counter and returns nothing. Administration is refused by the same rule.
    IF actor.location_id <> NEW.branch_location_id THEN
        RAISE EXCEPTION USING ERRCODE='LV021',
            MESSAGE='Only the branch returns the sales of its own counter';
    END IF;
    PERFORM assert_branch_not_frozen(NEW.branch_location_id);
    -- A sale issued before the sold units existed has no unit to put back on a shelf: it is refused
    -- instead of inventing a serial it never recorded (S8).
    IF NOT EXISTS (
        SELECT 1 FROM sale_lines line
        WHERE line.sale_id = NEW.sale_id
    ) THEN
        RAISE EXCEPTION USING ERRCODE='LV022',
            MESSAGE='A sale return answers a sale with lines';
    END IF;
    IF EXISTS (
        SELECT 1
        FROM sale_lines line
        JOIN catalog_variants variant ON variant.id = line.variant_id
        JOIN catalog_entries entry ON entry.id = variant.catalog_entry_id
        WHERE line.sale_id = NEW.sale_id
          AND entry.kind <> 'other'
          AND NOT EXISTS (
              SELECT 1 FROM sale_units unit
              WHERE unit.sale_id = line.sale_id AND unit.variant_id = line.variant_id)
    ) THEN
        RAISE EXCEPTION USING ERRCODE='LV027',
            MESSAGE='A sale issued before the sold units is not returned';
    END IF;
    SELECT count(*) INTO returns_before FROM sale_returns WHERE sale_id = NEW.sale_id;
    -- A cancellation is the whole sale coming back at once: it is the first answer and the only one
    IF NEW.kind = 'cancelacion' AND returns_before > 0 THEN
        RAISE EXCEPTION USING ERRCODE='LV023',
            MESSAGE='A cancellation is the only return of its sale';
    END IF;
    RETURN NEW;
END;
$$;

-- One returned unit, restated whole from 080 with the claim of the unit added (B3). The unit is
-- still taken FOR UPDATE before the read and still comes back once (LV032), and now the serial of
-- the unit being returned is read from the sale -- never from the caller -- and a claim open on it
-- refuses this unit alone, naming it. The predicate is the one 076 indexed: the open claim of a
-- serial is `origin='warranty_claim'` and a phase that is not closed.
CREATE OR REPLACE FUNCTION admit_sale_return_unit() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    returned_serial text;
BEGIN
    SELECT serial_number INTO returned_serial FROM sale_units
     WHERE sale_id=NEW.sale_id AND variant_id=NEW.variant_id AND unit_ordinal=NEW.unit_ordinal
     FOR UPDATE;
    IF EXISTS (
        SELECT 1 FROM sale_return_units returned
        WHERE returned.sale_id=NEW.sale_id
          AND returned.variant_id=NEW.variant_id
          AND returned.unit_ordinal=NEW.unit_ordinal
    ) THEN
        RAISE EXCEPTION USING ERRCODE='LV032',
            MESSAGE='A returned unit comes back once';
    END IF;
    -- The battery in custody for repair is not the battery the counter buys back (S7), and the
    -- batteries sold beside it are: the claim answers one serial, so one unit is refused.
    IF EXISTS (
        SELECT 1 FROM warranty_cases claim
        WHERE claim.origin = 'warranty_claim'
          AND claim.phase <> 'closed'
          AND upper(btrim(claim.serial_number)) = upper(btrim(returned_serial))
    ) THEN
        RAISE EXCEPTION USING ERRCODE='LV026',
            MESSAGE='A unit under an open warranty claim is not returned',
            DETAIL=returned_serial;
    END IF;
    RETURN NEW;
END;
$$;

-- The claim's door, restated whole from 065 -- the newest version of it, since no migration between
-- 065 and here wrote it again -- with one predicate added: the solution of the serial is the live
-- sold unit, the one no return names (B2). Every other rule of the door is here statement by
-- statement: the branch that owns a case, the active branch, the account of that branch, the
-- correlative and its printed form, the phase a case is born in, the three answers of the serial --
-- never sold, sold without a term, expired -- the sale and the variant read from the serial, the
-- battery-only rule, and the frozen facts and the phase of an existing row.
CREATE OR REPLACE FUNCTION admit_warranty_case() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    active boolean;
    owner_location smallint;
    owner_enabled boolean;
    next_sequence bigint;
    variant_kind text;
    claimed sale_units%ROWTYPE;
    sold_at timestamptz;
BEGIN
    -- A case is a document of its branch, and of nobody else (S19): the warehouse owns no client
    -- and answers to none, and the account that opens it belongs to the branch that owes the
    -- answer.
    IF TG_OP = 'INSERT' THEN
        IF NEW.branch_location_id <= 1 THEN
            RAISE EXCEPTION USING ERRCODE='LW001',
                MESSAGE='A battery case belongs to a branch: the warehouse never owns one';
        END IF;
        SELECT deleted_at IS NULL INTO active FROM locations
        WHERE id=NEW.branch_location_id FOR UPDATE;
        IF NOT FOUND OR NOT active THEN
            RAISE EXCEPTION USING ERRCODE='LW001',
                MESSAGE='A battery case requires an active branch';
        END IF;
        SELECT location_id,enabled INTO owner_location,owner_enabled
        FROM auth_accounts WHERE id=NEW.created_by_account_id;
        IF NOT FOUND OR NOT owner_enabled
           OR owner_location IS DISTINCT FROM NEW.branch_location_id THEN
            RAISE EXCEPTION USING ERRCODE='LW001',
                MESSAGE='A battery case is opened only by the account of its own branch';
        END IF;
        -- The correlative of this branch, under the row locked above.
        SELECT coalesce(max(case_row.branch_sequence),0)+1 INTO next_sequence
        FROM warranty_cases case_row WHERE case_row.branch_location_id=NEW.branch_location_id;
        IF next_sequence > 999999999 THEN
            RAISE EXCEPTION USING ERRCODE='LW013',
                MESSAGE='Case correlative exhausted for this branch';
        END IF;
        NEW.branch_sequence := next_sequence;
        NEW.case_number := 'C-' || NEW.branch_location_id::text || '-' || lpad(next_sequence::text,6,'0');
        -- A case is born received at its branch, whatever the caller promised: the first tramo is
        -- the counter that took the battery in (S1).
        NEW.phase := 'received';
        NEW.verdict := NULL;
        -- The claim is judged against the sale (S2). The serial is the identity the client
        -- brings, so the sale and the variant are read from it and the caller never states them.
        -- The quantity is not read from anywhere: a claim is one battery, so a claim that states
        -- one is refused by the shape of the row below and never silently corrected.
        --
        -- The sale a serial answers is its live sale (B2): a unit that came back and was sold
        -- again is one serial with two rows of `sale_units`, and the one the client holds is the
        -- one no return names. Answering the returned row would state the wrong sale, count the
        -- term from a document that came back, and refuse a valid claim as expired.
        IF NEW.origin = 'warranty_claim' THEN
            SELECT unit.* INTO claimed
            FROM sale_units unit
            WHERE upper(btrim(unit.serial_number))=upper(btrim(NEW.serial_number))
              AND NOT EXISTS (
                  SELECT 1 FROM sale_return_units returned
                  WHERE returned.sale_id=unit.sale_id
                    AND returned.variant_id=unit.variant_id
                    AND returned.unit_ordinal=unit.unit_ordinal);
            IF NOT FOUND THEN
                RAISE EXCEPTION USING ERRCODE='LW002',
                    MESSAGE='The claimed serial number was never sold',
                    DETAIL=NEW.serial_number;
            END IF;
            -- A unit sold without a term is a recorded decision, not missing data (031): there is
            -- no coverage to claim against and the claim is not merely early.
            IF claimed.warranty_months IS NULL THEN
                RAISE EXCEPTION USING ERRCODE='LW003',
                    MESSAGE='The claimed unit was sold without a warranty term',
                    DETAIL=NEW.serial_number;
            END IF;
            SELECT sale.created_at INTO sold_at FROM sales sale WHERE sale.id=claimed.sale_id;
            -- A term counts from the sale's own date and never restarts (S3).
            IF sold_at + claimed.warranty_months * interval '1 month' <= now() THEN
                RAISE EXCEPTION USING ERRCODE='LW004',
                    MESSAGE='The warranty term of the claimed unit has expired',
                    DETAIL=NEW.serial_number;
            END IF;
            NEW.sale_id := claimed.sale_id;
            NEW.variant_id := claimed.variant_id;
        END IF;
        -- This vertical is about batteries and about nothing else (a product is counted, never
        -- serialized, and never comes back under warranty), and it is judged after the claim, so
        -- a claim is checked on the variant the sale states and never on the caller's.
        SELECT entry.kind INTO variant_kind
        FROM catalog_variants variant
        JOIN catalog_entries entry ON entry.id=variant.catalog_entry_id
        WHERE variant.id=NEW.variant_id;
        IF variant_kind IS DISTINCT FROM 'battery' THEN
            RAISE EXCEPTION USING ERRCODE='LW005',
                MESSAGE='A battery case names a battery',
                DETAIL=coalesce(NEW.variant_id::text,'');
        END IF;
        RETURN NEW;
    END IF;
    -- From here on the row exists: what the case is about is frozen and the phase moves only
    -- through the events of this very case (LW009, LW010).
    IF NEW.branch_location_id IS DISTINCT FROM OLD.branch_location_id
       OR NEW.branch_sequence IS DISTINCT FROM OLD.branch_sequence
       OR NEW.case_number IS DISTINCT FROM OLD.case_number
       OR NEW.origin IS DISTINCT FROM OLD.origin
       OR NEW.sale_id IS DISTINCT FROM OLD.sale_id
       OR NEW.variant_id IS DISTINCT FROM OLD.variant_id
       OR NEW.serial_number IS DISTINCT FROM OLD.serial_number
       OR NEW.quantity IS DISTINCT FROM OLD.quantity
       OR NEW.declared_failure IS DISTINCT FROM OLD.declared_failure
       OR NEW.created_by_account_id IS DISTINCT FROM OLD.created_by_account_id
       OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION USING ERRCODE='LW010',
            MESSAGE='What a battery case is about is frozen',
            DETAIL=OLD.case_number;
    END IF;
    -- The stored phase is a copy of the last event, never a second authority: the marker names
    -- the case whose event is running, and a client statement runs at trigger depth 1 and can
    -- neither reach this depth nor promise the marker (045 proves the same provenance).
    IF NEW.phase IS DISTINCT FROM OLD.phase
       AND (current_setting('luson.warranty_case_event', true) IS DISTINCT FROM NEW.id::text
            OR pg_trigger_depth() < 2) THEN
        RAISE EXCEPTION USING ERRCODE='LW009',
            MESSAGE='A battery case moves phase only with its own event',
            DETAIL=NEW.phase;
    END IF;
    RETURN NEW;
END;
$$;

-- The admission of the till, restated whole from 062 with one block added (A4). Everything of 062
-- is here statement by statement -- the load of the two funds, the settlement transfer of 035, the
-- founding of a branch, the actor of a movement of the period, the freeze, the four refusals of a
-- correction and the bound of the drawer -- so every code and every message the branch and the
-- warehouse already read is unchanged, and every refusal keeps its precedence. What 080 wrote and
-- nothing read is read here: the movement that pays a return is written by the document that
-- states it, and a bare insertion of that kind is refused. The row then follows the ordinary path
-- of a movement of the period, which is what a return is.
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
    -- the till and obeys the same bound (S1). It answers last, after its own four refusals (S5).
    PERFORM assert_branch_drawer_holds(NEW.branch_location_id, NEW.kind, corrected_kind, NEW.amount);
    RETURN NEW;
END;
$$;

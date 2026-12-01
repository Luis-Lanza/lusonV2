-- 084 -- the claim reads the live serial where the live serial is stated
--
-- The last reader of the folded serial (083). `admit_warranty_case` resolves the sold unit a claim
-- answers by folding the serial it was handed -- `upper(btrim(serial_number))` -- off `sale_units`,
-- and 083 retired the expression index `sale_units_serial_live` that fold was served by. What the
-- door does on every claim since then is a sequential scan of the whole sold-units table, on a
-- table that only grows. It is the defect class this branch has been paying for since its first
-- file: a fixed number copied where the data grows. The door is hot -- every battery that comes
-- back under warranty walks through it -- and the cost of answering it was set by the shape of a
-- table instead of by the one fact it asks.
--
-- The fact is already stated, as a row. `sale_live_serials` (083) holds one row per live sold unit,
-- keyed by the unit and carrying the folded serial under the unique index `sale_live_serials_serial_key`.
-- Liveness is not something a claim has to decide: it is the state of the projection, and the
-- projection is what the counter itself is refused by. So the read moves onto that unique key and
-- joins back to `sale_units` for what the claim states -- the term, the sale and the variant -- and
-- it becomes a key probe plus a primary-key join, indexed by construction. Reading it is also the
-- more truthful of the two: a claim is asking whether a serial is live, and after this file it
-- cannot answer that question differently from the door that sells.
--
-- The meaning of the door does not move with the read. A serial that is not live is not a sold unit
-- the claim can answer, and the projection holds exactly the live ones, so both cases of the fact
-- end in the same refusal, with the same code, the same message and the serial in the same DETAIL:
--
--   * a serial nobody sold has no row in the projection, and answers `LW002`
--     ('The claimed serial number was never sold'), which is the answer 065 already gave it;
--   * a serial whose unit came back -- and nobody rebought -- has no row either, because 080 and
--     083 released it when the return was written, and it answers `LW002` as well: a returned unit
--     is on the shelf, not sold, and a battery the branch bought back is not claimable as a sale
--     the branch owes a term on. That is what 081 already answered for this case, since its
--     exclusion of `sale_return_units` left the claim with no live row and the refusal of the
--     serial never sold.
--
-- What 065 did with the second case is worth stating, because it is the bed this file is replacing.
-- 065 read `sale_units` with no exclusion and no order, so a serial that came back was still a row
-- there: the claim was admitted, and it bound itself to the sale the battery had come back from --
-- an unordered `SELECT INTO` over two rows once the serial was sold again (the defect 081 fixed as
-- B2). 081 added `AND NOT EXISTS` over `sale_return_units` and the two-row read became one row or
-- none; this file does not re-decide that exclusion per claim, it reads the projection, which is
-- the exclusion written down once and maintained in the transaction that states the fact. The
-- unique key also removes the reason 065 needed an order and never had one: there is exactly one
-- live unit per folded serial, so there is nothing left to choose between.
--
-- Every refusal of the door stays exactly where it was: the branch and the account that own the
-- case, the correlative of the branch and its printed form, the phase a case is born in, the three
-- answers of the serial -- never sold, sold without a term, expired -- the sale and the variant
-- read from the serial, the battery-only rule, and the frozen facts and the phase of an existing
-- row. Each one keeps its SQLSTATE, its order and its message; a restatement that lost one would be
-- a silently weaker door, and 081 is read beside this file for exactly that reason.
--
-- Nothing else changes: this file states no table, no index and no trigger. The projection's unique
-- key already serves the read, and the two triggers of 083 already maintain it.
--
--   S6  a returned unit frees its serial: until somebody sells it again, the claim of that serial
--       answers LW002 like a serial nobody ever sold
--   S7  the claim this door opens is the one a return is refused by, and no rule of the return
--       moves here
--
-- Nothing of 001-083 is rewritten in place: one function is replaced whole, because a checksummed
-- migration is never edited and this door's read now has the authority it should have asked.

-- The claim's door, restated whole from 081 -- the newest version of it -- with one statement
-- changed: the sold unit is read through the projection by its folded key instead of folding the
-- serial over every sold unit. The unit row is still what the claim is judged against, so the join
-- brings back the same `sale_units` row the scan used to find, and every answer below it is the
-- answer 081 gave. Nothing of the door's shape moves: it is still BEFORE INSERT OR UPDATE on the
-- case (its trigger is 065's and stays), it still reads the serial the client brought and never the
-- sale the caller might have typed.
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
        -- The unit is the live one of the serial (083, this file): `sale_live_serials` is one row
        -- per sold unit no return names, its folded serial is unique, and the join brings back the
        -- unit row the claim is judged against. A serial that was never sold and a serial whose
        -- unit came back have no row here, so both answer LW002 below -- a battery the branch
        -- bought back is on the shelf, not sold, and carries no term to claim against.
        IF NEW.origin = 'warranty_claim' THEN
            SELECT unit.* INTO claimed
            FROM sale_live_serials live
            JOIN sale_units unit
              ON unit.sale_id=live.sale_id
             AND unit.variant_id=live.variant_id
             AND unit.unit_ordinal=live.unit_ordinal
            WHERE live.serial_key=upper(btrim(NEW.serial_number));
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

-- 080 -- the sale that comes back
--
-- Until now nothing in the schema could undo a sale. `sales` and `sale_lines` are immutable by
-- trigger (025), the balance only moves through documents, and the only door that put a sold unit
-- back on a shelf was a warranty verdict (069) -- which returns the battery and no money. This file
-- adds the missing document: a sale comes back, the units return to the branch's sellable stock,
-- the warranty of those units dies, and the cash walks out of the drawer of the day.
--
-- One document, two words, because the counter has two words. A `cancelacion` is the whole sale
-- coming back at once and it can only be the sale's only return. A `devolucion` is part of it, and
-- a sale may be returned in parts until nothing is left. Both state the reason, both carry their
-- operation key, and neither touches the sale they answer: the sale is history, the return is the
-- fact that corrects it.
--
-- The money. A sale is not an entry of the ledger: it is four columns that the settlement of its
-- period sums (`cash_amount`, `card_amount`, `transfer_amount`, `qr_amount`). The return is the
-- opposite kind of fact -- money the branch hands over at the counter -- so it is written where
-- every other movement of the till is written, as a `branch_cash_movements` row of its own kind.
-- The sign of that kind needs no new arithmetic: `branch_cash_effective` reads every kind that is
-- not `aporte` as money out, so the expectation of the drawer already subtracts a return, and
-- `assert_branch_drawer_holds` (060) already refuses a return the till cannot pay for. The period's
-- expense report reads `effect_kind = 'gasto'` and therefore never counts a return as an expense.
-- The window is not the sale's: the cash leaves today, so it is the open period that absorbs it and
-- a closed settlement is never recalculated.
--
-- The serial. Since 031 a serial is sold once, ever, and the unique index `sale_units_serial_number`
-- was the last authority behind the trigger's own lock. A unit that comes back must be sellable
-- again -- that is the whole point of returning it to the sellable stock -- and "at most one live
-- sale per serial" is a fact about a row of another table, which no unique index can state. So the
-- index leaves and the trigger stays as the single authority: it already takes the serial's own
-- lock before reading, so two sellers of one returned battery still serialise, the second one still
-- reads the first one's committed row, and it is still refused with LV009. What changed is only
-- which rows the trigger counts as sold: the ones no return names.
--
-- The warranty. A returned unit states no warranty because it is no longer sold to anyone: the PDF
-- of a returned unit is answered as gone by the reader (T3), and the claim that was open on it is
-- not resolved here -- a unit under an open claim is refused with LV026 and the branch closes the
-- claim first, because a repair in custody and a return of money are two different conversations
-- with the same client.
--
--   S1 a sale comes back whole (`cancelacion`) or in parts (`devolucion`)
--   S2 the units return to the sellable stock of the branch that sold them
--   S3 the money leaves the drawer of the open period, as a movement of its own kind
--   S4 what is returned is what it was sold for, never today's price
--   S5 nothing of a sale is spent twice: lines, quantities and units are bounded by what the sale
--      still holds
--   S6 a unit is returned once, and a serial that came back can be sold again
--   S7 a unit under an open warranty claim is not returned here
--   S8 a sale issued before the sold units existed is not returned
--   S9 a closed settlement is never rewritten by a return
--   S10 a unit comes back once, and its refusal is the domain's, not the index's
--
-- Nothing of 001-079 is rewritten: this file adds three tables, their guards, the two doors that
-- move stock and money, and restates one function whole -- `admit_sale_unit` -- because a
-- checksummed migration cannot be edited in place. The sale, its lines and its units are untouched.

-- The document. One row per return, whole or partial, with the key that makes an uncertain retry
-- replay instead of double, and the reason the counter is asked for: a return without a motive is
-- money leaving with no story attached.
CREATE TABLE sale_returns (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    operation_key text NOT NULL UNIQUE CHECK (operation_key ~ '^[A-Za-z0-9_-]{16,128}$'),
    sale_id bigint NOT NULL REFERENCES sales(id),
    branch_location_id smallint NOT NULL REFERENCES locations(id),
    kind text NOT NULL CHECK (kind IN ('cancelacion','devolucion')),
    amount numeric(12,2) NOT NULL CHECK (amount > 0 AND amount <> 'NaN'::numeric),
    reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
    created_by_account_id integer NOT NULL REFERENCES auth_accounts(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    -- The lines of a return are read with the return's own sale, so the pair is the key they need.
    UNIQUE (id, sale_id),
    -- The branch of a return is the branch of its sale, stated as a fact of the row and checked by
    -- the door below; this foreign key is what lets the unit table name one pair and not two.
    UNIQUE (id, sale_id, branch_location_id)
);

-- The returns of one sale, read in the order they were written, on every door that asks what is
-- still left to return.
CREATE INDEX sale_returns_of_sale ON sale_returns(sale_id, id);
CREATE INDEX sale_returns_branch ON sale_returns(branch_location_id, created_at);

-- One line of a return: how many units of one variant come back. The line names the sale line it
-- answers and never restates it -- quantity is bounded by what is left (the door) and the price is
-- the price of the sale, refused when it differs (S4).
CREATE TABLE sale_return_lines (
    return_id bigint NOT NULL,
    sale_id bigint NOT NULL,
    variant_id integer NOT NULL,
    quantity bigint NOT NULL CHECK (quantity > 0),
    unit_price numeric(12,2) NOT NULL CHECK (unit_price >= 0 AND unit_price <> 'NaN'::numeric),
    PRIMARY KEY (return_id, sale_id, variant_id),
    FOREIGN KEY (return_id, sale_id) REFERENCES sale_returns(id, sale_id),
    FOREIGN KEY (sale_id, variant_id) REFERENCES sale_lines(sale_id, variant_id)
);

-- One row per physical battery that comes back, named by the ordinal the sale gave it. The serial is
-- not the identity here for the same reason it is not one there: two batteries of one line can state
-- it in any order, and what the return must be able to prove is exactly which units of the shelf are
-- live again.
CREATE TABLE sale_return_units (
    return_id bigint NOT NULL,
    sale_id bigint NOT NULL,
    variant_id integer NOT NULL,
    unit_ordinal integer NOT NULL CHECK (unit_ordinal BETWEEN 1 AND 1000000),
    PRIMARY KEY (return_id, sale_id, variant_id, unit_ordinal),
    FOREIGN KEY (return_id, sale_id, variant_id)
        REFERENCES sale_return_lines(return_id, sale_id, variant_id),
    FOREIGN KEY (sale_id, variant_id, unit_ordinal)
        REFERENCES sale_units(sale_id, variant_id, unit_ordinal)
);

-- A unit comes back once: this is the fact the serial trigger reads to decide that a serial is live
-- again, and the fact that stops a sale from being returned twice unit by unit.
CREATE UNIQUE INDEX sale_return_units_once
    ON sale_return_units(sale_id, variant_id, unit_ordinal);

-- The three tables of a document are history the moment they exist (S5, and the house rule of every
-- other document): the correction of a return is another return, never an edit of this one.
CREATE TRIGGER protect_sale_returns BEFORE UPDATE OR DELETE ON sale_returns
FOR EACH ROW EXECUTE FUNCTION protect_pending_request();
CREATE TRIGGER protect_sale_returns_truncate BEFORE TRUNCATE ON sale_returns
FOR EACH STATEMENT EXECUTE FUNCTION protect_pending_request();
CREATE TRIGGER protect_sale_return_lines BEFORE UPDATE OR DELETE ON sale_return_lines
FOR EACH ROW EXECUTE FUNCTION protect_pending_request();
CREATE TRIGGER protect_sale_return_lines_truncate BEFORE TRUNCATE ON sale_return_lines
FOR EACH STATEMENT EXECUTE FUNCTION protect_pending_request();
CREATE TRIGGER protect_sale_return_units BEFORE UPDATE OR DELETE ON sale_return_units
FOR EACH ROW EXECUTE FUNCTION protect_pending_request();
CREATE TRIGGER protect_sale_return_units_truncate BEFORE TRUNCATE ON sale_return_units
FOR EACH STATEMENT EXECUTE FUNCTION protect_pending_request();

-- The door of the document. Everything a return must state about itself is answered here, before a
-- line exists: the sale it answers, the branch that returns it, the account that signs it, the
-- month it lives in, the sale it can answer at all, and the claim that owns a unit. The lines'
-- quantities are answered by their own door, and what the sale still holds as a total is answered
-- at commit, when every line of the document has been written.
CREATE FUNCTION admit_sale_return() RETURNS trigger LANGUAGE plpgsql AS $$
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
    -- The claim that owns a unit comes first (S7): a battery in custody for repair is not a battery
    -- the counter can buy back, and the two conversations end differently.
    IF EXISTS (
        SELECT 1
        FROM sale_units unit
        JOIN warranty_cases claim
          ON upper(btrim(claim.serial_number)) = upper(btrim(unit.serial_number))
        WHERE unit.sale_id = NEW.sale_id
          AND claim.origin = 'warranty_claim'
          AND claim.phase <> 'closed'
    ) THEN
        RAISE EXCEPTION USING ERRCODE='LV026',
            MESSAGE='A sale under a warranty claim is not returned';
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

CREATE TRIGGER admit_sale_return BEFORE INSERT ON sale_returns
FOR EACH ROW EXECUTE FUNCTION admit_sale_return();

-- One line. The line must be a line of the sale it names, the price must be the price it was sold
-- for (S4), and what it returns must fit in what the sale still holds (S5) -- read under the sale
-- line's own lock, so two returns of one line cannot both fit in the same remainder.
CREATE FUNCTION admit_sale_return_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    sold_quantity bigint;
    sold_price numeric(12,2);
    already_returned bigint;
BEGIN
    SELECT quantity, unit_price INTO sold_quantity, sold_price
      FROM sale_lines
     WHERE sale_id=NEW.sale_id AND variant_id=NEW.variant_id
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LV022',
            MESSAGE='A sale return names a line of the sale it answers';
    END IF;
    IF NEW.unit_price <> sold_price THEN
        RAISE EXCEPTION USING ERRCODE='LV028',
            MESSAGE='A sale is returned for what it was sold for',
            DETAIL=to_char(sold_price, 'FM999999999990.00');
    END IF;
    SELECT coalesce(sum(quantity), 0) INTO already_returned
      FROM sale_return_lines
     WHERE sale_id=NEW.sale_id AND variant_id=NEW.variant_id;
    IF already_returned + NEW.quantity > sold_quantity THEN
        RAISE EXCEPTION USING ERRCODE='LV025',
            MESSAGE='A sale return exceeds what the sale still holds',
            DETAIL=to_char(sold_quantity - already_returned, 'FM9999999999990');
    END IF;
    RETURN NEW;
END;
$$;

-- The rules answer before the balance moves: BEFORE triggers fire in name order and `admit` sorts
-- before `apply`, so a refused line never touched a shelf.
CREATE TRIGGER admit_sale_return_line BEFORE INSERT ON sale_return_lines
FOR EACH ROW EXECUTE FUNCTION admit_sale_return_line();

-- The units come back to the shelf of the branch that sold them (S2). The idiom is the one every
-- stock door uses (021, 022, 069): the balance row is taken FOR UPDATE, a missing one is refused
-- rather than created, the sum is taken in numeric so nothing wraps, and `existing` moves while
-- `reserved` is never written. 004 invalidates the branch's realtime stock from that update, so no
-- new realtime code is needed here.
CREATE FUNCTION apply_sale_return_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    branch smallint;
    balance inventory_balances%ROWTYPE;
    total numeric;
BEGIN
    SELECT branch_location_id INTO branch FROM sale_returns WHERE id = NEW.return_id;
    SELECT * INTO balance FROM inventory_balances
     WHERE location_id=branch AND variant_id=NEW.variant_id
     FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LV029',
            MESSAGE='A sale return requires an existing balance row';
    END IF;
    total := balance.existing::numeric + NEW.quantity::numeric;
    IF total > 9223372036854775807 THEN
        RAISE EXCEPTION USING ERRCODE='LV029',
            MESSAGE='The returned stock overflows the balance of the branch';
    END IF;
    UPDATE inventory_balances SET existing=total::bigint
     WHERE location_id=branch AND variant_id=NEW.variant_id;
    RETURN NEW;
END;
$$;

CREATE TRIGGER apply_sale_return_line BEFORE INSERT ON sale_return_lines
FOR EACH ROW EXECUTE FUNCTION apply_sale_return_line();

-- One returned unit. The unit must belong to a line of this same return, and it must not have come
-- back before (S6): the unit is taken FOR UPDATE before the read, so two returns of one battery
-- serialise on its own row and the second one is refused with LV032 instead of colliding on the
-- unique index with a 23505 the contract never promised.
CREATE FUNCTION admit_sale_return_unit() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM 1 FROM sale_units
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
    RETURN NEW;
END;
$$;

CREATE TRIGGER admit_sale_return_unit BEFORE INSERT ON sale_return_units
FOR EACH ROW EXECUTE FUNCTION admit_sale_return_unit();

-- What the document says at commit, when every line and every unit is written: the money equals the
-- lines (S4, S5), every battery line brings back exactly the units it states -- one row of
-- `sale_return_units` per battery, none for a product -- and a cancellation leaves nothing standing
-- (S1). Deferred, because a document is written in more than one statement and only the whole of it
-- states a fact.
CREATE FUNCTION require_sale_return_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    stated numeric(12,2);
    computed numeric(12,2);
    remaining bigint;
BEGIN
    SELECT coalesce(sum(line.quantity * line.unit_price), 0) INTO computed
      FROM sale_return_lines line WHERE line.return_id = NEW.id;
    IF computed <> NEW.amount THEN
        RAISE EXCEPTION USING ERRCODE='LV030',
            MESSAGE='A sale return states the money of its lines',
            DETAIL=to_char(computed, 'FM999999999990.00');
    END IF;
    -- A battery line comes back with its units, a product line with none: the return must be able
    -- to prove which batteries are live again, and the sale's own kind decides which is which.
    IF EXISTS (
        SELECT 1
          FROM sale_return_lines line
          LEFT JOIN sale_return_units unit
            ON unit.return_id = line.return_id
           AND unit.sale_id = line.sale_id
           AND unit.variant_id = line.variant_id
          JOIN catalog_variants variant ON variant.id = line.variant_id
          JOIN catalog_entries entry ON entry.id = variant.catalog_entry_id
         WHERE line.return_id = NEW.id
         GROUP BY line.return_id, line.sale_id, line.variant_id, line.quantity, entry.kind
        HAVING count(unit.unit_ordinal) <> CASE WHEN entry.kind = 'other' THEN 0 ELSE line.quantity END
    ) THEN
        RAISE EXCEPTION USING ERRCODE='LV031',
            MESSAGE='A sale return brings back one unit per battery and none per product';
    END IF;
    IF NEW.kind <> 'cancelacion' THEN
        RETURN NULL;
    END IF;
    -- A cancellation returns the sale whole: every line of it, up to its own quantity.
    SELECT count(*) INTO remaining
      FROM sale_lines line
     WHERE line.sale_id = NEW.sale_id
       AND line.quantity > coalesce((
            SELECT sum(returned.quantity) FROM sale_return_lines returned
             WHERE returned.sale_id = line.sale_id AND returned.variant_id = line.variant_id), 0);
    IF remaining > 0 THEN
        RAISE EXCEPTION USING ERRCODE='LV023',
            MESSAGE='A cancellation returns every line of its sale';
    END IF;
    RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER require_sale_return_total AFTER INSERT ON sale_returns
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW EXECUTE FUNCTION require_sale_return_total();

-- The money walks out of the drawer of the day (S3). One row per return, written by the document
-- itself and not by the caller, with the provenance marker the other system-written ledgers use:
-- the row runs at a depth only a trigger reaches. The kind is the new one, and nothing else in the
-- ledger changes: `branch_cash_effective` already signs every kind that is not an `aporte` as money
-- out, so the expectation of the drawer subtracts it and the bound of 060 refuses it when the till
-- cannot pay for it.
CREATE FUNCTION write_sale_return_cash() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    sequence bigint;
BEGIN
    SELECT branch_sequence INTO sequence FROM sales WHERE id = NEW.sale_id;
    PERFORM set_config('luson.sale_return', NEW.branch_location_id::text, true);
    INSERT INTO branch_cash_movements(
        branch_location_id, closing_id, kind, amount, description, created_by_account_id)
    VALUES (
        NEW.branch_location_id, NULL, 'devolucion', NEW.amount,
        CASE WHEN NEW.kind = 'cancelacion'
             THEN 'Cancelación de la venta ' ELSE 'Devolución de la venta ' END
            || coalesce(lpad(sequence::text, 6, '0'), NEW.sale_id::text),
        NEW.created_by_account_id);
    PERFORM set_config('luson.sale_return', '', true);
    RETURN NULL;
END;
$$;

CREATE TRIGGER write_sale_return_cash AFTER INSERT ON sale_returns
FOR EACH ROW EXECUTE FUNCTION write_sale_return_cash();

-- The fifth kind of the till's book. 046 dropped this CHECK by name to add its four, so this file
-- drops the same name and adds the five. A `devolucion` is a movement of the period like a `gasto`:
-- its own branch signs it, a frozen branch refuses it, and the till must hold it.
ALTER TABLE branch_cash_movements
    DROP CONSTRAINT IF EXISTS branch_cash_movements_kind_check;
ALTER TABLE branch_cash_movements
    ADD CONSTRAINT branch_cash_movements_kind_check
    CHECK (kind IN ('gasto','recaudacion','aporte','correccion','devolucion'));

-- The serial, restated whole: a serial belongs to at most one live sale, and the rows a return
-- names are not live. Everything else of 056 stays exactly as it was -- the line lookup under its
-- lock, the product line's refusal, the ordinal's bound, the advisory lock taken before the read,
-- and LV009 as the domain's refusal rather than the index's 23505.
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
    -- The duplicate check must not be a bare read: two sellers charging the same
    -- battery would both pass it and then collide on the unique index below, whose
    -- 23505 is not this domain's refusal. The serial's own lock serializes them, so
    -- the second writer waits here, its next statement sees the committed row, and it
    -- is refused with LV009 as documented. Relying on an unrelated lock to serialize
    -- this would be an accident, not a rule.
    PERFORM pg_advisory_xact_lock(hashtext('sale_units:' || upper(btrim(NEW.serial_number))));
    -- What counts as sold (080): the units no return names. A serial that came back to the shelf
    -- is sellable again, and this trigger -- holding the serial's own lock across the read and the
    -- insert -- is now the only authority that says so.
    IF EXISTS (
        SELECT 1 FROM sale_units sold
        WHERE upper(btrim(sold.serial_number))=upper(btrim(NEW.serial_number))
          AND NOT EXISTS (
              SELECT 1 FROM sale_return_units returned
              WHERE returned.sale_id=sold.sale_id
                AND returned.variant_id=sold.variant_id
                AND returned.unit_ordinal=sold.unit_ordinal)
    ) THEN
        RAISE EXCEPTION USING ERRCODE='LV009', MESSAGE='Serial number was already sold',
            DETAIL=NEW.serial_number;
    END IF;
    RETURN NEW;
END;
$$;

-- The index leaves because the fact it stated stopped being a fact of this table: "a serial is sold
-- once in the life of the system" became "a serial belongs to at most one live sale", and liveness
-- is a row of `sale_return_units`. No unique index can state a predicate over another table, so the
-- trigger above, under the serial's own advisory lock, states it whole. The column, its CHECK and
-- the NOT NULL stay: the serial is still recorded, trimmed and bounded.
DROP INDEX sale_units_serial_number;

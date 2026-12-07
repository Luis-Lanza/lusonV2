-- Two guards of the quote document are completed here, forward-only: 086 is applied and
-- checksummed on the databases that already carry it, and a guard is never worth a
-- divergence between the file and the schema. Nothing of this version is a new document
-- or a new table: it states the same two rules of 086 from the direction they were missing.
--
-- 1. The document's money rule only fired when a header was inserted. A line inserted
--    into an already-issued quote committed, and the document then said total=96000.00
--    while its lines summed 97200.00: every read of it failed closed (an internal failure
--    on the wire) and it could no longer be annulled, because the annulment reads the
--    document back. The rule now also fires for the lines themselves, deferred to the
--    commit of the transaction that changed them, so the only way to change a document's
--    lines is a transaction that also satisfies total = sum(lines). The total of an issued
--    document is frozen by 086 (LV131), so no such transaction exists: LV122 states the
--    same refusal, and the refusal a person can never reach is still a refusal.
--
-- 2. The floor of a line was read from branch_prices without a lock, so a price raise
--    committing between that read and the commit of the quote left a stored line under
--    the live floor. The read now takes FOR SHARE on the quoted branch's price row, so a
--    concurrent price change waits for the quote to commit or roll back, exactly the shape
--    025 takes on the balance a sale decrements. Ready and committed quotes are untouched:
--    the share lock is held only for the transaction that inserts a line.
--
-- No product path reaches either hole: the store writes a document's lines only in the
-- transaction that creates it, and it never raises a price inside that transaction. These
-- guards are here because a schema that only holds while nobody touches it is not a guard.

-- The floor read is the same statement with the share lock it deserves. A concurrent
-- update of the quoted branch's price row waits until this transaction ends, so the price
-- a line was judged against is still the price that is live when the line commits.
CREATE OR REPLACE FUNCTION apply_proforma_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    header proformas%ROWTYPE;
    branch_min numeric(12,2);
    -- The product is held in an unconstrained numeric on purpose: the guard below compares it
    -- before it can reach the column, so an out-of-range line is refused by this contract
    -- (LV115) instead of by a numeric field overflow of an intermediate variable.
    line_money numeric;
BEGIN
    -- LV111: a line belongs to a persisted document of the same transaction.
    SELECT * INTO header FROM proformas WHERE id=NEW.proforma_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LV111', MESSAGE='A proforma line requires a persisted proforma';
    END IF;
    -- LV112: an annulled quote is closed; it never receives another line.
    IF header.status <> 'issued' THEN
        RAISE EXCEPTION USING ERRCODE='LV112', MESSAGE='An annulled proforma receives no new line';
    END IF;
    -- LV113: an entry without a price in the quoted branch has no real list price to print.
    -- The row is read FOR SHARE, so the floor of this line is the floor that is live when
    -- the line commits: a concurrent price change waits instead of slipping underneath.
    SELECT min_price INTO branch_min FROM branch_prices
    WHERE branch_location_id=header.quoted_branch_location_id AND catalog_entry_id=NEW.catalog_entry_id
    FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LV113', MESSAGE='Catalogue entry has no price in the quoted branch',
            DETAIL=NEW.catalog_entry_id::text;
    END IF;
    -- LV114: the stated price never goes under the quoted branch's floor. Both sides are
    -- numeric(12,2), so the comparison is exact.
    IF NEW.unit_price < branch_min THEN
        RAISE EXCEPTION USING ERRCODE='LV114', MESSAGE='Proforma price is below the minimum of the quoted branch',
            DETAIL=NEW.catalog_entry_id::text;
    END IF;
    -- LV115: the money of a line stays inside numeric(12,2). The product is exact numeric
    -- arithmetic and it is compared before it is assigned to the column, so the refusal names
    -- this contract instead of a numeric field overflow.
    line_money := NEW.unit_price * NEW.quantity;
    IF line_money > 9999999999.99 THEN
        RAISE EXCEPTION USING ERRCODE='LV115', MESSAGE='Proforma line money exceeds the money of this contract',
            DETAIL=NEW.catalog_entry_id::text;
    END IF;
    NEW.min_price := branch_min;
    NEW.subtotal := line_money;
    RETURN NEW;
END;
$$;

-- The money of one document, judged from the side that changed. The constraint trigger of
-- 086 only sees a header insert; this one is queued by every line insert, update or delete
-- and runs at commit, after every statement of the transaction, so a document's lines and
-- its frozen total are compared exactly once per changed document. An update of a line is
-- already refused by LV143 and a delete by LV142, so the statement that reaches this guard
-- today is the insert -- which is the one that used to commit.
CREATE FUNCTION require_proforma_lines_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    document_id bigint;
    header_total numeric(12,2);
    -- Unconstrained on purpose, exactly like the header guard: the sum is compared before it
    -- could overflow the column's own type.
    lines_total numeric := 0;
    changed record;
BEGIN
    -- A deleted line is gone, so its own header is the only record of the document it left.
    IF TG_OP = 'DELETE' THEN
        document_id := OLD.proforma_id;
    ELSE
        document_id := NEW.proforma_id;
    END IF;
    -- A document is never deleted (LV141), so a missing header is not a state this schema
    -- can reach; the guard stays silent instead of inventing a refusal for it.
    SELECT total INTO header_total FROM proformas WHERE id=document_id;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    FOR changed IN SELECT subtotal FROM proforma_lines WHERE proforma_id=document_id LOOP
        lines_total := lines_total + changed.subtotal;
        IF lines_total > 9999999999.99 THEN
            RAISE EXCEPTION USING ERRCODE='LV115', MESSAGE='Proforma money exceeds the money of this contract';
        END IF;
    END LOOP;
    -- LV122: the total of a document is the money of its lines. The total is frozen at issue,
    -- so no transaction can add a line to a persisted quote and still satisfy this rule.
    IF lines_total IS DISTINCT FROM header_total THEN
        RAISE EXCEPTION USING ERRCODE='LV122', MESSAGE='Proforma total must equal the money of its lines';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER require_proforma_lines_total
AFTER INSERT OR UPDATE OR DELETE ON proforma_lines
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_proforma_lines_total();

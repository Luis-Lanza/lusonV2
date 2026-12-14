-- A guard is worth exactly the statement it judges. The rule of the sold units -- a battery
-- line carries exactly one unit per sold piece, and a product line carries none -- was stated
-- in 031 and restated in 056, and both times it hung on the sale header: require_sale_units is
-- a deferred constraint trigger over the insert of a sale, so it was queued once, in the
-- transaction that creates the document, and never again. A line inserted into an
-- already-committed sale was therefore stored with no serial at all and deducted stock with
-- nothing to refuse it: the header said the document had been judged, and the document had
-- changed since. No counter path reaches that hole today -- the store writes a sale's lines
-- and units only inside the transaction that creates the sale -- and the hole is closed
-- anyway, because a schema that only holds while nobody touches it is not a guard. 087 did
-- the same for a quote and 089 for a wholesale sale; this is the same door for a sale.
--
-- The rule is stated once and reached from both sides instead of being copied. One function,
-- check_sale_units, carries the three refusals of 031 and 056 word for word: LV012 for a
-- battery line that does not carry one unit per sold piece, LV014 for a product line that
-- carries any, and the LV013 bound on the number of units of one document. require_sale_units
-- keeps its name and stays the header's door; require_sale_line_units is the new door of the
-- lines, deferred to the commit of the transaction that changed them, so the only way to
-- change the lines of a sale is a transaction that leaves the document satisfying the rule.
--
-- Nothing else of the sale moves. A product line still carries no unit and still sells by
-- quantity, the stock still falls at the insert of a line, the price is still judged against
-- the branch's floor, the sold document is still immutable, and a serial returned by 080 is
-- still sellable because of 083. The total of the document (require_sale_total, 025) is
-- deliberately out of scope: it is another rule of the same document, with its own door and
-- its own refusals, and this version restates no part of it. Whoever writes the next door of
-- this document owns the same question this version answered for the units: which statements
-- can change it after its own door has already run.

-- The rule of the units, judged from a sale id instead of from a trigger row, so that both
-- doors below reach the identical rule and no refusal lives in two places. It hangs on the
-- document and not on the unit, because a deferred trigger on sale_units would never run for
-- a sale that inserted no unit at all -- the case this function is here for. A sale is
-- all-or-nothing, and the total number of units stays reachable by the documented body limit.
CREATE OR REPLACE FUNCTION check_sale_units(p_sale_id bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    mismatched integer;
    with_units integer;
    units_total bigint;
BEGIN
    -- LV012: every piece of a battery is one identified object, so a line of three can never
    -- be stored with two serials and a line of one can never be stored with none.
    SELECT count(*) INTO mismatched
    FROM sale_lines line
    JOIN catalog_variants variant ON variant.id=line.variant_id
    JOIN catalog_entries entry ON entry.id=variant.catalog_entry_id
    WHERE line.sale_id=p_sale_id
      AND entry.kind = 'battery'
      AND line.quantity <> (
          SELECT count(*) FROM sale_units unit
          WHERE unit.sale_id=line.sale_id AND unit.variant_id=line.variant_id
      );
    IF mismatched > 0 THEN
        RAISE EXCEPTION USING ERRCODE='LV012', MESSAGE='Every battery line requires one unit per sold piece';
    END IF;
    -- LV014: a product is counted, not identified, so the seller cannot type a serial that
    -- does not exist and a bottle never carries one.
    SELECT count(*) INTO with_units
    FROM sale_lines line
    JOIN catalog_variants variant ON variant.id=line.variant_id
    JOIN catalog_entries entry ON entry.id=variant.catalog_entry_id
    WHERE line.sale_id=p_sale_id
      AND entry.kind = 'other'
      AND EXISTS (
          SELECT 1 FROM sale_units unit
          WHERE unit.sale_id=line.sale_id AND unit.variant_id=line.variant_id
      );
    IF with_units > 0 THEN
        RAISE EXCEPTION USING ERRCODE='LV014', MESSAGE='A product line carries no sold units';
    END IF;
    -- LV013: one document never carries more pieces than the printed body admits.
    SELECT coalesce(sum(quantity),0) INTO units_total
    FROM sale_lines WHERE sale_id=p_sale_id;
    IF units_total > 1000 THEN
        RAISE EXCEPTION USING ERRCODE='LV013', MESSAGE='Sale exceeds one thousand units';
    END IF;
END;
$$;

-- The header's door of 031, kept under its own name and delegating: the constraint trigger
-- that already points at it is not replaced, because a function body belongs to the version
-- that states it and a trigger of a checksummed version does not.
CREATE OR REPLACE FUNCTION require_sale_units() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM check_sale_units(NEW.id);
    RETURN NULL;
END;
$$;

-- The lines' door. The document is named by the side of the event that changed it: an inserted
-- or updated line names its own sale, and a deleted line is already gone, so OLD is the only
-- record of the document it left. A sale is never deleted (it is immutable), so a missing
-- header is not a state this schema can reach and the door invents no refusal for it; the
-- foreign key of a line already names a persisted sale.
CREATE OR REPLACE FUNCTION require_sale_line_units() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    document_id bigint;
BEGIN
    IF TG_OP = 'DELETE' THEN
        document_id := OLD.sale_id;
    ELSE
        document_id := NEW.sale_id;
    END IF;
    PERFORM check_sale_units(document_id);
    RETURN NULL;
END;
$$;
-- Deferred, so a document is judged once at the commit of the transaction that changed it,
-- after every line and every unit of that transaction is written. The three events are
-- declared on purpose: the insert is the hole of today, and an update or a delete is the hole
-- of a schema that admits one later. The immutability guard of 025 answers both of those
-- first today, and this door is what keeps the rule true if that answer ever changes.
CREATE CONSTRAINT TRIGGER require_sale_line_units
AFTER INSERT OR UPDATE OR DELETE ON sale_lines
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_sale_line_units();

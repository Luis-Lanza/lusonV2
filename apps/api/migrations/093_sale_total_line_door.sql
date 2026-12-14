-- A guard is worth exactly the statement it judges. The rule of the total -- a sale carries at
-- least one line and its total is exactly the sum of its subtotals -- was stated in 025 and it
-- hung on the sale header: require_sale_total is a deferred constraint trigger over the insert
-- of a sale, so it was queued once, in the transaction that creates the document, and never
-- again. A line inserted into an already-committed sale was therefore stored while the header
-- went on stating money its lines no longer summed: at the counter the document said one thing
-- and its own lines said another, and nothing refused it. The units of that same document had
-- the same shape and 092 closed it; this is the same door for the total, and 087 did it for a
-- quote and 089 for a wholesale sale.
--
-- A sold document is immutable, so the total is not recalculated. A line added to a committed
-- sale is refused, not absorbed: the header of 025, the lines and the units of that header are
-- all frozen, so the only way to correct a sale is the document that answers it, a return
-- (080). Recomputing the header here would be an edit of a document that is history, and the
-- sale's own number, its warranty number and the money the drawer collected were already
-- printed against the total it states.
--
-- The rule is stated once and reached from both sides instead of being copied. One function,
-- check_sale_total, carries the two refusals of 025 word for word: LV006 for a document with no
-- line and LV007 for a total that is not the money of the lines. require_sale_total keeps its
-- name and stays the header's door, because the constraint trigger of 025 points at it and a
-- trigger of a checksummed version is not replaced; require_sale_lines_total is the new door of
-- the lines, deferred to the commit of the transaction that changed them, so the only way to
-- change the lines of a sale is a transaction that leaves the document satisfying the rule.
--
-- The invariant for whoever writes the next door of this document is the question this version
-- answered: a door on the header judges the instant the document is created, and every rule of
-- a document needs a door on every table that can still change that rule after the header door
-- has run. The units and the total are those tables today; a later version that adds another
-- fact of the document out of a table of its own owes the same second door.
--
-- The order of the doors is deliberate. The trigger is named require_sale_lines_total so it
-- fires after require_sale_line_units of 092, because a document that breaks both rules at once
-- -- a battery line added with no serial at all -- is answered with the more specific rule of
-- the sold units, exactly as this schema answered it before the total had a door of its own.
--
-- A cancellation keeps working, and it is the case that decides whether this door is sound. A
-- `cancelacion` (080) writes a return document of its own: the return, its lines, its units and
-- the movement of the till, and it edits neither the sale nor its lines -- the sale is read, its
-- units are named by ordinal, and the document that corrects it is a different document. The
-- lines of the sale and the total of its header are therefore unchanged when this door runs at
-- the commit of a cancellation, the document still satisfies its own rule, and nothing new is
-- refused. A cancellation that reached this door with a different sum would be a broken ledger,
-- not a return.
--
-- Nothing else of the sale moves. The units rule of 092, the price floor, the stock deduction
-- and the immutability guards of the header and its lines stay exactly as they are, and a
-- serial returned by 080 is still sellable because of 083.

-- The rule of the total, judged from a sale id instead of from a trigger row, so that both doors
-- below reach the identical rule and no refusal lives in two places. It hangs on the document
-- and not on the line, because the rule is a sum over the lines and only the document knows the
-- money it states.
CREATE OR REPLACE FUNCTION check_sale_total(p_sale_id bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    header_total numeric(12,2);
    line_count integer;
    lines_total numeric(12,2);
BEGIN
    -- A sale is never deleted (025 keeps it immutable), so a missing header is not a state this
    -- schema can reach and the door invents no refusal for it; the foreign key of a line already
    -- names a persisted sale.
    SELECT total INTO header_total FROM sales WHERE id=p_sale_id;
    IF NOT FOUND THEN
        RETURN;
    END IF;
    -- LV006: a sale is the money of its lines, so a document with no line states nothing.
    SELECT count(*),coalesce(sum(subtotal),0) INTO line_count,lines_total
    FROM sale_lines WHERE sale_id=p_sale_id;
    IF line_count < 1 THEN
        RAISE EXCEPTION USING ERRCODE='LV006', MESSAGE='Sale requires at least one line';
    END IF;
    -- LV007: the total the counter charged is the sum of the lines it stored, never a number the
    -- caller stated, and the subtotal of every line was derived by the line's own door.
    IF lines_total IS DISTINCT FROM header_total THEN
        RAISE EXCEPTION USING ERRCODE='LV007', MESSAGE='Sale total must equal the sum of its lines';
    END IF;
END;
$$;

-- The header's door of 025, kept under its own name and delegating: the constraint trigger that
-- already points at it is not replaced, because a function body belongs to the version that
-- states it and a trigger of a checksummed version does not.
CREATE OR REPLACE FUNCTION require_sale_total() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM check_sale_total(NEW.id);
    RETURN NULL;
END;
$$;

-- The lines' door. The document is named by the side of the event that changed it: an inserted
-- or updated line names its own sale, and a deleted line is already gone, so OLD is the only
-- record of the document it left.
CREATE OR REPLACE FUNCTION require_sale_lines_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    document_id bigint;
BEGIN
    IF TG_OP = 'DELETE' THEN
        document_id := OLD.sale_id;
    ELSE
        document_id := NEW.sale_id;
    END IF;
    PERFORM check_sale_total(document_id);
    RETURN NULL;
END;
$$;
-- Deferred, so a document is judged once at the commit of the transaction that changed it, after
-- every line of that transaction is written. The three events are declared on purpose: the insert
-- is the hole of today, and an update or a delete is the hole of a schema that admits one later.
-- The immutability guard of 025 answers both of those first today, and this door is what keeps
-- the rule true if that answer ever changes.
CREATE CONSTRAINT TRIGGER require_sale_lines_total
AFTER INSERT OR UPDATE OR DELETE ON sale_lines
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_sale_lines_total();

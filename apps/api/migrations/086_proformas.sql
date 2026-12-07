-- Proforma (cotización): a printed quote document that names the products and the prices
-- of one branch and moves nothing. It never decrements or reserves stock, never writes a
-- price list, never opens a drawer and never touches cash, the fund ledger, a purchase or a
-- closing: it is paper (S4, S11). The document is born issued and immutable: only the void
-- columns of the header may ever be written, and exactly one transition is admitted --
-- issued to voided, once -- so a quote that was printed can never be repriced (S7) and an
-- annulled quote stays visible as annulled instead of disappearing (S14).
--
-- Money is the house contract of this schema and nothing else: total, unit_price, min_price
-- and subtotal are numeric(12,2), never a binary float and exactly like sales and
-- branch_prices (024/025/026), so a report that joins a quote with a sale adds the same kind
-- of number. The database owns the arithmetic: the floor is the quoted branch's own stored
-- min_price, resolved through the entry the line quotes, and both the frozen minimum and the
-- derived subtotal are written by the line trigger, never by a caller. Numeric is compared
-- with numeric here -- no cents ever reach a trigger -- and the application keeps its own
-- arithmetic in integer cents, converting only at the store's boundary. A quote freezes the
-- prices it was printed with, so a later change of the list can never rewrite it. The quoted
-- item is the catalogue entry (026 moved the price to the battery or the product), so a
-- quote never picks a polarity, never carries a serial number and never states a warranty
-- term: nothing was sold (S10).
--
-- Numbering is the origin's own series and never the sale's (S13): a quote is numbered
-- PF-<origin>-<six digits>, allocated under the origin location row lock exactly like
-- admit_sale() allocates a branch correlative, so one writer at a time takes
-- coalesce(max(seq),0)+1 from the origin's own history and the numbers of two branches can
-- never collide. A sale number is <branch>-<digits>, so no quote number is ever readable as
-- a sale number.
--
-- No realtime code is required here: a quote is read on navigation and no scope of
-- realtime_revisions describes it, so this version adds no statement of its own to that
-- contract.
--
-- Every refusal of this document has its own SQLSTATE in the LV1xx family of this vertical,
-- because the store publishes them as its sentinels and a caller that only knows the class
-- still recognises them. One code per refusal, named where it is raised:
--
--   LV101  the origin of a document is an active location.
--   LV102  a document is issued only by the account of its own origin.
--   LV103  the warehouse keeps no sale price, so it is never the quoted branch.
--   LV104  a retired branch has no prices to quote.
--   LV105  the series of an origin is exhausted.
--   LV106  a document is born issued, never voided by its creator.
--   LV111  a line belongs to a persisted document of the same transaction.
--   LV112  an annulled document receives no new line.
--   LV113  the quoted branch holds no price for the entry.
--   LV114  the stated price is under the quoted branch's floor.
--   LV115  the money of a line or of a document leaves numeric(12,2).
--   LV121  a document carries at least one line.
--   LV122  the total of a document is the money of its lines.
--   LV123  the lines of a document are numbered 1..n without a gap.
--   LV131  an issued document keeps its prices, its client and its money.
--   LV132  a document is annulled once.
--   LV133  the only transition of a document is issued to voided.
--   LV134  an annulment states its motive, its actor and its time.
--   LV141  a document is never deleted, neither by DELETE nor by TRUNCATE.
--   LV142  a line is never deleted, neither by DELETE nor by TRUNCATE.
--   LV143  a line is frozen once issued.

CREATE TABLE proformas (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- The origin is who issued the document and it owns the numbering; the quoted branch is
    -- whose prices the document prints. A branch clerk states neither of them: its own
    -- branch is both. The warehouse administrator (account 1 at location 1) quotes an active
    -- branch it names and never quotes itself.
    origin_location_id smallint NOT NULL REFERENCES locations(id),
    quoted_branch_location_id smallint NOT NULL REFERENCES locations(id),
    -- Both the sequence and the number are allocated by admit_proforma() from the origin's
    -- own history: the caller never chooses a correlative.
    origin_sequence bigint NOT NULL DEFAULT 0 CHECK (origin_sequence BETWEEN 1 AND 999999),
    number text NOT NULL DEFAULT ''
        CHECK (number ~ '^PF-[1-9][0-9]{0,4}-[0-9]{6}$'),
    -- The issue time and the expiry are the database's own: the client states how many days
    -- the quote lives and the trigger derives both from its own clock (S9).
    issued_at timestamptz NOT NULL DEFAULT now(),
    valid_days smallint NOT NULL CHECK (valid_days BETWEEN 1 AND 365),
    valid_until timestamptz NOT NULL,
    -- The client the quote is written for: a mandatory name and two optional data (S6),
    -- stored exactly as trimmed, because the printed paper carries them.
    customer_name text NOT NULL CHECK (customer_name = btrim(customer_name)
        AND char_length(customer_name) BETWEEN 1 AND 120),
    customer_phone text NOT NULL DEFAULT '' CHECK (customer_phone = btrim(customer_phone)
        AND char_length(customer_phone) <= 40),
    customer_document text NOT NULL DEFAULT '' CHECK (customer_document = btrim(customer_document)
        AND char_length(customer_document) <= 40),
    total numeric(12,2) NOT NULL DEFAULT 0 CHECK (total > 0 AND total <> 'NaN'::numeric),
    -- The state of the document: born issued, at most once voided.
    status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','voided')),
    void_motive text NOT NULL DEFAULT '' CHECK (void_motive = btrim(void_motive)
        AND char_length(void_motive) <= 200),
    void_note text NOT NULL DEFAULT '' CHECK (void_note = btrim(void_note)
        AND char_length(void_note) <= 500),
    voided_at timestamptz,
    voided_by_account_id bigint REFERENCES auth_accounts(id),
    created_by_account_id bigint NOT NULL REFERENCES auth_accounts(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (origin_location_id, origin_sequence),
    UNIQUE (number),
    -- A quote always expires, and its life is one to 365 days from its issue.
    CONSTRAINT proformas_validity_window CHECK (
        valid_until >= issued_at + interval '1 day'
        AND valid_until <= issued_at + interval '365 days'
    ),
    -- A live quote carries no annulment data at all and an annulled one carries all of it,
    -- so "annulled" is never a half-written state.
    CONSTRAINT proformas_void_shape CHECK (
        (status = 'issued'
            AND void_motive = '' AND void_note = ''
            AND voided_at IS NULL AND voided_by_account_id IS NULL)
        OR
        (status = 'voided'
            AND char_length(void_motive) BETWEEN 1 AND 200
            AND voided_at IS NOT NULL AND voided_by_account_id IS NOT NULL)
    )
);

-- The history is read newest-first: the branch reads the documents it issued, the warehouse
-- reads every document and filters by the quoted branch, so both prefixes are indexed with
-- the ordering the page states.
CREATE INDEX proformas_origin_history ON proformas(origin_location_id, issued_at DESC, id DESC);
CREATE INDEX proformas_quoted_history ON proformas(quoted_branch_location_id, issued_at DESC, id DESC);
CREATE INDEX proformas_issued_history ON proformas(issued_at DESC, id DESC);

-- The origin, the quoted branch, the issuing account, the number and the dates are database
-- authority, not a caller promise, and the origin row stays locked for the rest of the
-- transaction, so the series of an origin is allocated by one writer at a time and a branch
-- retired concurrently cannot still receive a quote.
CREATE FUNCTION admit_proforma() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    origin_active boolean;
    owner_location smallint;
    owner_active boolean;
    quoted_active boolean;
    next_sequence bigint;
BEGIN
    -- LV106: a quote is born issued; no client claims the voided state of a document it is
    -- creating.
    IF NEW.status IS DISTINCT FROM 'issued' OR NEW.void_motive <> '' OR NEW.void_note <> ''
        OR NEW.voided_at IS NOT NULL OR NEW.voided_by_account_id IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE='LV106', MESSAGE='A proforma is born issued and unvoided';
    END IF;
    -- LV101: the origin of a document is an active location, and it stays locked here so
    -- the series below is allocated by one writer at a time.
    SELECT deleted_at IS NULL INTO origin_active FROM locations WHERE id=NEW.origin_location_id FOR UPDATE;
    IF NOT FOUND OR NOT origin_active THEN
        RAISE EXCEPTION USING ERRCODE='LV101', MESSAGE='A proforma requires an active issuing location';
    END IF;
    -- LV102: the issuing account is the account of the origin location, never a claim. The
    -- warehouse administrator is account 1 at location 1, so this one rule covers both
    -- admitted authorities.
    SELECT location_id,deleted_at IS NULL INTO owner_location,owner_active
    FROM auth_accounts WHERE id=NEW.created_by_account_id;
    IF NOT FOUND OR NOT owner_active OR owner_location IS DISTINCT FROM NEW.origin_location_id THEN
        RAISE EXCEPTION USING ERRCODE='LV102', MESSAGE='A proforma is issued only by the account of its own origin';
    END IF;
    -- LV103: the warehouse keeps no sale price, so it is never the branch whose prices a
    -- quote prints.
    IF NEW.quoted_branch_location_id = 1 THEN
        RAISE EXCEPTION USING ERRCODE='LV103', MESSAGE='The warehouse is never the quoted branch';
    END IF;
    -- LV104: a retired branch has no prices to quote.
    SELECT deleted_at IS NULL INTO quoted_active FROM locations WHERE id=NEW.quoted_branch_location_id;
    IF NOT FOUND OR NOT quoted_active THEN
        RAISE EXCEPTION USING ERRCODE='LV104', MESSAGE='A proforma quotes the prices of an active branch';
    END IF;
    -- The origin's own series: never the sale's, and never a number the caller states. LV105
    -- is the series exhausted, which the six digits of the number make unreachable beyond it.
    SELECT coalesce(max(p.origin_sequence),0)+1 INTO next_sequence
    FROM proformas p WHERE p.origin_location_id=NEW.origin_location_id;
    IF next_sequence > 999999 THEN
        RAISE EXCEPTION USING ERRCODE='LV105', MESSAGE='Proforma number exhausted for this origin';
    END IF;
    NEW.origin_sequence := next_sequence;
    NEW.number := 'PF-' || NEW.origin_location_id::text || '-' || lpad(next_sequence::text,6,'0');
    -- The quote is issued and expires on the database's own clock, never on a client's.
    NEW.issued_at := now();
    NEW.valid_until := NEW.issued_at + make_interval(days => NEW.valid_days::int);
    NEW.created_at := now();
    RETURN NEW;
END;
$$;
CREATE TRIGGER admit_proforma BEFORE INSERT ON proformas
FOR EACH ROW EXECUTE FUNCTION admit_proforma();

-- One line per quoted catalogue entry: the item, the quantity, the price the operator states
-- and, frozen here, the branch minimum and the derived subtotal. The two frozen columns carry
-- a placeholder default that this trigger always overwrites before the checks run.
CREATE TABLE proforma_lines (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    proforma_id bigint NOT NULL REFERENCES proformas(id),
    ordinal smallint NOT NULL CHECK (ordinal BETWEEN 1 AND 190),
    catalog_entry_id integer NOT NULL REFERENCES catalog_entries(id),
    quantity bigint NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
    unit_price numeric(12,2) NOT NULL CHECK (unit_price > 0 AND unit_price <> 'NaN'::numeric),
    min_price numeric(12,2) NOT NULL DEFAULT 0 CHECK (min_price > 0 AND min_price <> 'NaN'::numeric),
    subtotal numeric(12,2) NOT NULL DEFAULT 0 CHECK (subtotal > 0 AND subtotal <> 'NaN'::numeric),
    -- One entry is quoted once in one document, and one position holds one line. The position
    -- bound above is also what makes a document of more than 190 lines impossible.
    UNIQUE (proforma_id, catalog_entry_id),
    UNIQUE (proforma_id, ordinal),
    -- The stated price is never under the frozen floor it was admitted against.
    CONSTRAINT proforma_lines_price_floor CHECK (unit_price >= min_price)
);

-- The floor is the quoted branch's own stored pair, resolved through the entry the line
-- quotes (026 keyed the price by the battery or the product), and it is frozen exactly as the
-- list holds it. A caller that states its own minimum or subtotal is overwritten here, and a
-- line the quoted branch holds no price for is not quotable at all.
CREATE FUNCTION apply_proforma_line() RETURNS trigger LANGUAGE plpgsql AS $$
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
    SELECT min_price INTO branch_min FROM branch_prices
    WHERE branch_location_id=header.quoted_branch_location_id AND catalog_entry_id=NEW.catalog_entry_id;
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
CREATE TRIGGER apply_proforma_line BEFORE INSERT ON proforma_lines
FOR EACH ROW EXECUTE FUNCTION apply_proforma_line();

-- The document is judged at commit, after every line of it was inserted or not: a quote
-- carries at least one line, its lines are numbered 1..n without a gap, its total is exactly
-- the money of its subtotals. The header is immutable, so a total can never be corrected
-- afterwards. The sum is exact numeric arithmetic in the same type the column holds, with its
-- own bound check, so the document's total is never a rounded figure.
CREATE FUNCTION require_proforma_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    line record;
    line_count integer := 0;
    highest smallint := 0;
    -- Unconstrained on purpose, exactly like the line guard: the sum is compared before it
    -- could overflow the column's own type.
    lines_total numeric := 0;
BEGIN
    FOR line IN SELECT ordinal,subtotal FROM proforma_lines WHERE proforma_id=NEW.id LOOP
        line_count := line_count + 1;
        highest := greatest(highest,line.ordinal);
        lines_total := lines_total + line.subtotal;
        IF lines_total > 9999999999.99 THEN
            RAISE EXCEPTION USING ERRCODE='LV115', MESSAGE='Proforma money exceeds the money of this contract';
        END IF;
    END LOOP;
    -- LV121, LV123 and LV122 judge the whole document, in that order: it exists, it is
    -- numbered without a gap and its money is the money of its lines.
    IF line_count < 1 THEN
        RAISE EXCEPTION USING ERRCODE='LV121', MESSAGE='A proforma requires at least one line';
    END IF;
    IF highest <> line_count THEN
        RAISE EXCEPTION USING ERRCODE='LV123', MESSAGE='A proforma numbers its lines 1..n without a gap';
    END IF;
    IF lines_total IS DISTINCT FROM NEW.total THEN
        RAISE EXCEPTION USING ERRCODE='LV122', MESSAGE='Proforma total must equal the money of its lines';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER require_proforma_total AFTER INSERT ON proformas
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_proforma_total();

-- An issued quote is frozen: every commercial and identification column is refused on
-- update (LV131), a quote is annulled once (LV132), only issued to voided is a transition
-- (LV133) and an annulment states its motive, its actor and its time (LV134).
CREATE FUNCTION protect_proforma() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.number IS DISTINCT FROM OLD.number
        OR NEW.origin_location_id IS DISTINCT FROM OLD.origin_location_id
        OR NEW.quoted_branch_location_id IS DISTINCT FROM OLD.quoted_branch_location_id
        OR NEW.origin_sequence IS DISTINCT FROM OLD.origin_sequence
        OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
        OR NEW.valid_days IS DISTINCT FROM OLD.valid_days
        OR NEW.valid_until IS DISTINCT FROM OLD.valid_until
        OR NEW.customer_name IS DISTINCT FROM OLD.customer_name
        OR NEW.customer_phone IS DISTINCT FROM OLD.customer_phone
        OR NEW.customer_document IS DISTINCT FROM OLD.customer_document
        OR NEW.total IS DISTINCT FROM OLD.total
        OR NEW.created_by_account_id IS DISTINCT FROM OLD.created_by_account_id
        OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION USING ERRCODE='LV131',
            MESSAGE='An issued proforma keeps its prices, its client and its money';
    END IF;
    IF OLD.status = 'voided' THEN
        RAISE EXCEPTION USING ERRCODE='LV132', MESSAGE='A proforma is annulled once';
    END IF;
    IF NEW.status IS DISTINCT FROM 'voided' THEN
        RAISE EXCEPTION USING ERRCODE='LV133', MESSAGE='A proforma only moves from issued to voided';
    END IF;
    IF btrim(NEW.void_motive) = '' OR NEW.voided_at IS NULL OR NEW.voided_by_account_id IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='LV134',
            MESSAGE='Annulment states its motive, its actor and its time';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER protect_proformas BEFORE UPDATE ON proformas
FOR EACH ROW EXECUTE FUNCTION protect_proforma();

-- A quote is never deleted, neither is a line of it: an annulled document stays visible as
-- annulled, with its motive (S14), and its lines are frozen once issued.
-- LV141: the document is never deleted, and neither is the whole table.
CREATE FUNCTION reject_proforma_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE='LV141', MESSAGE='A proforma is never deleted';
END;
$$;
CREATE TRIGGER protect_proformas_delete BEFORE DELETE ON proformas
FOR EACH ROW EXECUTE FUNCTION reject_proforma_deletion();
CREATE TRIGGER protect_proformas_truncate BEFORE TRUNCATE ON proformas
EXECUTE FUNCTION reject_proforma_deletion();

-- LV143: a line of an issued document is frozen, exactly like the prices it carries.
CREATE FUNCTION protect_proforma_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE='LV143', MESSAGE='A proforma line is frozen once issued';
END;
$$;
CREATE TRIGGER protect_proforma_lines BEFORE UPDATE ON proforma_lines
FOR EACH ROW EXECUTE FUNCTION protect_proforma_line();

-- LV142: a line is never deleted, and neither is the whole table.
CREATE FUNCTION reject_proforma_line_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE='LV142', MESSAGE='A proforma line is never deleted';
END;
$$;
CREATE TRIGGER protect_proforma_lines_delete BEFORE DELETE ON proforma_lines
FOR EACH ROW EXECUTE FUNCTION reject_proforma_line_deletion();
CREATE TRIGGER protect_proforma_lines_truncate BEFORE TRUNCATE ON proforma_lines
EXECUTE FUNCTION reject_proforma_line_deletion();

-- The wholesale sale (venta mayorista): a document of its own, issued by the warehouse to a
-- business of its registry, that decrements the warehouse's stock and keeps a current account
-- per business (S1, S6, S7, S8, S9, S10, S13, S14, S16).
--
-- It is never a branch sale. It does not live in sales, sale_lines or sale_units, it carries
-- no branch_sequence and no warranty number, and it shares no guard with the point of sale:
-- admit_sale() already refuses any sale from location 1 (025, LV001), so this document cannot
-- be a sale row without breaking a rule that is already proven. Nothing here writes a
-- branch's cash, a branch's closing, a branch's fund or the ledger either, and no branch's
-- counter catalogue changes (S12).
--
-- The price is never the caller's: it is the wholesale price of the battery the line sells
-- (088), copied into the line at issue and frozen there (S3), and a stated price is refused
-- instead of overwritten, because the sale has no price field. The stock that falls is
-- inventory_balances.existing of location 1, under the balance row lock and inside the
-- document's own transaction, with the guards a branch sale already applies: never below
-- zero, never below reserved, and reserved is never written (S8). Selling more than the
-- warehouse holds is refused with LM045, which is the cause the product already publishes as
-- insufficient_stock.
--
-- Money is numeric(12,2) end to end and the sums are exact numeric arithmetic in the type the
-- columns hold, never a binary float: the application keeps its own arithmetic in integer
-- cents and converts only at its boundary (S16). One place derives the money -- the views
-- wholesale_sale_balances and business_balances -- and both the API and the guards of this
-- file read that one place, so a screen and a refusal can never disagree.
--
-- Numbering is the warehouse's own series and never a sale's: VM-<location>-<six digits>,
-- allocated under the location row lock from this document's own history, exactly as
-- admit_proforma() allocates a quote's (S9). A sale number is <branch>-<digits> and a quote's
-- is PF-<origin>-<digits>, so no wholesale number is ever readable as either.
--
-- Every refusal of this file states its own LM code, declared in the header of 088.
--
-- No realtime code is required here: 004 already installs invalidate_balance_change on
-- inventory_balances, so every line applied by these triggers invalidates the 'inventory'
-- scope inside the same transaction.

-- 1. The business registry (S7). A business is a record with a name, a phone, a document and
-- an address -- the bounds a sale's customer already carries -- that accumulates a balance
-- across sales. It is created, edited and retired, never deleted, and a retired business keeps
-- its record readable.
CREATE TABLE businesses (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
    phone text NOT NULL DEFAULT '' CHECK (phone = btrim(phone) AND char_length(phone) <= 40),
    document text NOT NULL DEFAULT '' CHECK (document = btrim(document) AND char_length(document) <= 40),
    address text NOT NULL DEFAULT '' CHECK (address = btrim(address) AND char_length(address) <= 200),
    created_by_account_id integer NOT NULL REFERENCES auth_accounts(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    -- Retirement is a fact with who and when, never a deletion and never a half-written state.
    retired_at timestamptz,
    retired_by_account_id integer REFERENCES auth_accounts(id),
    CONSTRAINT businesses_retirement_shape CHECK (
        (retired_at IS NULL AND retired_by_account_id IS NULL)
        OR
        (retired_at IS NOT NULL AND retired_by_account_id IS NOT NULL))
);

-- The registry is read by name, and a retired business stays in the same listing.
CREATE INDEX businesses_active_name ON businesses(lower(name)) WHERE retired_at IS NULL;

-- The record is edited, retired once and never re-identified: the identity, the account that
-- created it and its origin are the database's, and a retired business keeps what it was.
CREATE FUNCTION guard_business() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.created_by_account_id IS DISTINCT FROM OLD.created_by_account_id
        OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
        RAISE EXCEPTION USING ERRCODE='LM011', MESSAGE='A business keeps its identity and its origin';
    END IF;
    IF OLD.retired_at IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE='LM012', MESSAGE='A retired business keeps its record';
    END IF;
    IF NEW.retired_at IS NOT NULL THEN
        -- Retirement is one transition and it states nothing but itself: the record is edited
        -- before it is retired, never in the same statement.
        IF (to_jsonb(NEW)-'retired_at'-'retired_by_account_id')
            IS DISTINCT FROM (to_jsonb(OLD)-'retired_at'-'retired_by_account_id') THEN
            RAISE EXCEPTION USING ERRCODE='LM013',
                MESSAGE='Retiring a business states nothing but the retirement';
        END IF;
        -- The moment of the retirement is the database's clock, never a caller's date.
        NEW.retired_at := now();
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER guard_businesses BEFORE UPDATE ON businesses
FOR EACH ROW EXECUTE FUNCTION guard_business();

-- A business is retired, never deleted, and neither is the whole table: a business with sales
-- keeps a history a report has to be able to read.
CREATE FUNCTION reject_business_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE='LM014', MESSAGE='A business is retired, never deleted';
END;
$$;
CREATE TRIGGER protect_businesses BEFORE DELETE ON businesses
FOR EACH ROW EXECUTE FUNCTION reject_business_deletion();
CREATE TRIGGER protect_businesses_truncate BEFORE TRUNCATE ON businesses
EXECUTE FUNCTION reject_business_deletion();

-- 2. The document (S1, S6, S9). The location is written as a rule and not implied, the number
-- belongs to the warehouse's own series, the business is a row of the registry, and the money
-- is numeric(12,2) like the rest of the schema.
CREATE TABLE wholesale_sales (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- The document is the warehouse's: location 1, stated by the schema.
    location_id smallint NOT NULL DEFAULT 1 REFERENCES locations(id) CHECK (location_id = 1),
    -- Both the sequence and the number are allocated by admit_wholesale_sale() from this
    -- location's own history: the caller never chooses a correlative (S9).
    location_sequence bigint NOT NULL DEFAULT 0 CHECK (location_sequence BETWEEN 1 AND 999999),
    number text NOT NULL DEFAULT '' CHECK (number ~ '^VM-[1-9][0-9]{0,4}-[0-9]{6}$'),
    -- The business this sale is made to, chosen from the registry and never typed (S6).
    business_id bigint NOT NULL REFERENCES businesses(id),
    total numeric(12,2) NOT NULL DEFAULT 0 CHECK (total > 0 AND total <> 'NaN'::numeric),
    -- What the business paid on the spot: zero is a decision that was recorded, not missing
    -- data (S10).
    collected_at_issue numeric(12,2) NOT NULL DEFAULT 0
        CHECK (collected_at_issue >= 0 AND collected_at_issue <> 'NaN'::numeric),
    issued_by_account_id integer NOT NULL REFERENCES auth_accounts(id),
    issued_at timestamptz NOT NULL DEFAULT now(),
    -- Born issued, at most once cancelled: a cancelled sale keeps its rows and its number (S14).
    status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued','cancelled')),
    cancelled_at timestamptz,
    cancellation_motive text NOT NULL DEFAULT ''
        CHECK (cancellation_motive = btrim(cancellation_motive)
            AND char_length(cancellation_motive) <= 200),
    UNIQUE (location_id, location_sequence),
    UNIQUE (number),
    -- What was collected at issue never exceeds the document.
    CONSTRAINT wholesale_sales_collected_at_issue CHECK (collected_at_issue <= total),
    -- A live sale carries no cancellation data at all and a cancelled one carries all of it,
    -- so "cancelled" is never a half-written state.
    CONSTRAINT wholesale_sales_cancellation_shape CHECK (
        (status = 'issued'
            AND cancellation_motive = '' AND cancelled_at IS NULL)
        OR
        (status = 'cancelled'
            AND char_length(cancellation_motive) BETWEEN 1 AND 200
            AND cancelled_at IS NOT NULL))
);

-- The warehouse reads its own history newest-first, and one business reads its account.
CREATE INDEX wholesale_sales_history ON wholesale_sales(issued_at DESC, id DESC);
CREATE INDEX wholesale_sales_business_history ON wholesale_sales(business_id, issued_at DESC, id DESC);

-- The location, the issuing account, the business and the number are database authority, not
-- a caller promise, and the location row stays locked for the rest of the transaction, so the
-- series of the warehouse is allocated by one writer at a time.
CREATE FUNCTION admit_wholesale_sale() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    active boolean;
    owner_location smallint;
    owner_active boolean;
    business_retired timestamptz;
    next_sequence bigint;
BEGIN
    -- LM020: the document is born issued; no client claims the cancelled state of a document
    -- it is creating.
    IF NEW.status IS DISTINCT FROM 'issued' OR NEW.cancelled_at IS NOT NULL
        OR NEW.cancellation_motive <> '' THEN
        RAISE EXCEPTION USING ERRCODE='LM020',
            MESSAGE='A wholesale sale is born issued and uncancelled';
    END IF;
    -- LM021: the location exists, is active and stays locked here, so the series below is
    -- allocated by one writer at a time.
    SELECT deleted_at IS NULL INTO active FROM locations WHERE id=NEW.location_id FOR UPDATE;
    IF NOT FOUND OR NOT active THEN
        RAISE EXCEPTION USING ERRCODE='LM021',
            MESSAGE='A wholesale sale requires an active warehouse location';
    END IF;
    -- LM022: the issuing account is the account of location 1, never a claim. The warehouse
    -- administrator is account 1 at location 1, so this one rule covers the authority S17
    -- names, and whether that session must still change its password stays the session's own
    -- rule: a row cannot see a session.
    SELECT location_id,deleted_at IS NULL INTO owner_location,owner_active
    FROM auth_accounts WHERE id=NEW.issued_by_account_id;
    IF NOT FOUND OR NOT owner_active OR owner_location IS DISTINCT FROM NEW.location_id THEN
        RAISE EXCEPTION USING ERRCODE='LM022',
            MESSAGE='A wholesale sale is issued only by the account of the warehouse';
    END IF;
    -- LM023, LM024: the header names a registered business and a live one, and the row is read
    -- FOR SHARE so a retirement committing concurrently waits for this sale: a business with a
    -- balance can never be retired with its debt unseen.
    SELECT retired_at INTO business_retired FROM businesses WHERE id=NEW.business_id FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LM023',
            MESSAGE='A wholesale sale names a registered business', DETAIL=NEW.business_id::text;
    END IF;
    IF business_retired IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE='LM024',
            MESSAGE='A wholesale sale names an active business', DETAIL=NEW.business_id::text;
    END IF;
    -- LM025: the warehouse's own series, taken from the document's own history.
    SELECT coalesce(max(sale.location_sequence),0)+1 INTO next_sequence
    FROM wholesale_sales sale WHERE sale.location_id=NEW.location_id;
    IF next_sequence > 999999 THEN
        RAISE EXCEPTION USING ERRCODE='LM025',
            MESSAGE='Wholesale sale number exhausted for this location';
    END IF;
    NEW.location_sequence := next_sequence;
    NEW.number := 'VM-' || NEW.location_id::text || '-' || lpad(next_sequence::text,6,'0');
    NEW.issued_at := now();
    RETURN NEW;
END;
$$;
CREATE TRIGGER admit_wholesale_sale BEFORE INSERT ON wholesale_sales
FOR EACH ROW EXECUTE FUNCTION admit_wholesale_sale();

-- 3. The lines (S3, S5, S13). One line per variant of one sale, with a quantity: what is sold
-- wholesale is a battery by the piece, never one row per battery, so there is no serial
-- number, no warranty term and no per-piece table. The two money columns are written by the
-- trigger below and never by a caller, so the price column arrives NULL and a stated price is
-- refused instead of overwritten.
CREATE TABLE wholesale_sale_lines (
    sale_id bigint NOT NULL REFERENCES wholesale_sales(id),
    variant_id integer NOT NULL REFERENCES catalog_variants(id),
    quantity bigint NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
    unit_price numeric(12,2) NOT NULL CHECK (unit_price > 0 AND unit_price <> 'NaN'::numeric),
    subtotal numeric(12,2) NOT NULL CHECK (subtotal > 0 AND subtotal <> 'NaN'::numeric),
    PRIMARY KEY (sale_id, variant_id)
);

-- The price is the battery's wholesale price, copied here and frozen (S3); the item is a
-- battery and a live one (S5); the subtotal is derived here; and the stock of the warehouse
-- falls under the balance row lock, never below zero and never below reserved, with reserved
-- never written (S8). A battery without a wholesale price is not sellable wholesale (S4).
CREATE FUNCTION apply_wholesale_sale_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    header wholesale_sales%ROWTYPE;
    entry_id integer;
    entry_kind text;
    entry_retired timestamptz;
    stored_price numeric(12,2);
    -- The money is held in an unconstrained numeric on purpose: the guard below compares it
    -- before it could reach the column, so an out-of-range line is refused by this contract
    -- (LM028) instead of by a numeric field overflow of an intermediate variable.
    line_money numeric;
    balance inventory_balances%ROWTYPE;
    total numeric;
BEGIN
    -- LM040: a line belongs to a persisted document of the same transaction.
    SELECT * INTO header FROM wholesale_sales WHERE id=NEW.sale_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LM040',
            MESSAGE='A wholesale sale line requires a persisted sale';
    END IF;
    -- LM041: a cancelled document is closed and receives no line.
    IF header.status <> 'issued' THEN
        RAISE EXCEPTION USING ERRCODE='LM041',
            MESSAGE='A cancelled wholesale sale receives no line';
    END IF;
    -- LM042: the sale has no price field (S3). The price of a line is the catalogue's, copied
    -- here and frozen, so a stated price is a refusal and never a silent overwrite.
    IF NEW.unit_price IS NOT NULL OR NEW.subtotal IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE='LM042',
            MESSAGE='A wholesale sale line states no price of its own',
            DETAIL=NEW.variant_id::text;
    END IF;
    -- LM043: the line names an active battery, resolved through the sold variant exactly as a
    -- branch sale resolves its price through the battery of the variant (026).
    SELECT variant.catalog_entry_id INTO entry_id FROM catalog_variants variant
    WHERE variant.id=NEW.variant_id;
    SELECT entry.kind,entry.deleted_at INTO entry_kind,entry_retired
    FROM catalog_entries entry WHERE entry.id=entry_id;
    IF entry_kind IS DISTINCT FROM 'battery' OR entry_retired IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE='LM043',
            MESSAGE='A wholesale sale line names an active battery',
            DETAIL=NEW.variant_id::text;
    END IF;
    -- LM044: a battery without a wholesale price is not sellable wholesale (S4). The row is
    -- read FOR SHARE, so the price this line is issued with is the price that is live when the
    -- document commits.
    SELECT wholesale.price INTO stored_price FROM wholesale_prices wholesale
    WHERE wholesale.catalog_entry_id=entry_id FOR SHARE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LM044',
            MESSAGE='The battery has no wholesale price: it is not sellable wholesale',
            DETAIL=NEW.variant_id::text;
    END IF;
    -- LM028: the money of a line stays inside numeric(12,2), compared before it is assigned.
    line_money := stored_price * NEW.quantity;
    IF line_money > 9999999999.99 THEN
        RAISE EXCEPTION USING ERRCODE='LM028',
            MESSAGE='Wholesale money exceeds the money of this contract',
            DETAIL=NEW.variant_id::text;
    END IF;
    NEW.unit_price := stored_price;
    NEW.subtotal := line_money;
    -- LM045: the stock of the warehouse, under the balance row lock. numeric arithmetic keeps
    -- the bound checks exact before any bigint cast.
    SELECT * INTO balance FROM inventory_balances
    WHERE location_id=header.location_id AND variant_id=NEW.variant_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LM045',
            MESSAGE='A wholesale sale requires an existing balance row',
            DETAIL=NEW.variant_id::text;
    END IF;
    total := balance.existing::numeric - NEW.quantity::numeric;
    IF total < 0 THEN
        RAISE EXCEPTION USING ERRCODE='LM045',
            MESSAGE='The wholesale sale exceeds the stock of the warehouse',
            DETAIL=NEW.variant_id::text;
    END IF;
    IF total < balance.reserved THEN
        RAISE EXCEPTION USING ERRCODE='LM045',
            MESSAGE='The wholesale sale requires covered existing stock',
            DETAIL=NEW.variant_id::text;
    END IF;
    UPDATE inventory_balances SET existing=total::bigint
    WHERE location_id=header.location_id AND variant_id=NEW.variant_id;
    RETURN NEW;
END;
$$;
CREATE TRIGGER apply_wholesale_sale_line BEFORE INSERT ON wholesale_sale_lines
FOR EACH ROW EXECUTE FUNCTION apply_wholesale_sale_line();

-- LM026, LM027, LM028: the document is judged at commit, after every line of it was inserted
-- or not. It carries at least one line and its total is exactly the money of its lines. The
-- same rule is queued by the lines themselves, deferred to the commit of the transaction that
-- changed them, so the only way to change a document's lines is a transaction that also
-- satisfies total = sum(lines) -- and the header is frozen, so no such transaction exists
-- after issue.
CREATE FUNCTION require_wholesale_sale_total() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    document_id bigint;
    header_total numeric(12,2);
    line_count integer := 0;
    -- Unconstrained on purpose, exactly like the line guard: the sum is compared before it
    -- could overflow the column's own type.
    lines_total numeric := 0;
    line record;
BEGIN
    IF TG_TABLE_NAME = 'wholesale_sale_lines' THEN
        IF TG_OP = 'DELETE' THEN
            document_id := OLD.sale_id;
        ELSE
            document_id := NEW.sale_id;
        END IF;
    ELSE
        document_id := NEW.id;
    END IF;
    -- A document is never deleted (LM035), so a missing header is not a state this schema can
    -- reach; the guard stays silent instead of inventing a refusal for it.
    SELECT total INTO header_total FROM wholesale_sales WHERE id=document_id;
    IF NOT FOUND THEN
        RETURN NULL;
    END IF;
    FOR line IN SELECT subtotal FROM wholesale_sale_lines WHERE sale_id=document_id LOOP
        line_count := line_count + 1;
        lines_total := lines_total + line.subtotal;
        IF lines_total > 9999999999.99 THEN
            RAISE EXCEPTION USING ERRCODE='LM028',
                MESSAGE='Wholesale money exceeds the money of this contract';
        END IF;
    END LOOP;
    IF line_count < 1 THEN
        RAISE EXCEPTION USING ERRCODE='LM026',
            MESSAGE='A wholesale sale requires at least one line';
    END IF;
    IF lines_total IS DISTINCT FROM header_total THEN
        RAISE EXCEPTION USING ERRCODE='LM027',
            MESSAGE='Wholesale sale total must equal the money of its lines';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER require_wholesale_sale_total AFTER INSERT ON wholesale_sales
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_wholesale_sale_total();
CREATE CONSTRAINT TRIGGER require_wholesale_sale_lines_total
AFTER INSERT OR UPDATE OR DELETE ON wholesale_sale_lines
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_wholesale_sale_total();

-- 4. The collections (S10). One row per payment against one named sale, with the method the
-- product already names -- cash, card or transfer, never a mixed payment -- and the database's
-- own clock. A collection is written once and never rewritten nor removed.
CREATE TABLE wholesale_collections (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    -- A collection names its sale, so the sale, the paper and the business agree and nobody
    -- has to invent an allocation across documents.
    sale_id bigint NOT NULL REFERENCES wholesale_sales(id),
    amount numeric(12,2) NOT NULL CHECK (amount > 0 AND amount <> 'NaN'::numeric),
    method text NOT NULL CHECK (method IN ('cash','card','transfer')),
    collected_at timestamptz NOT NULL DEFAULT now(),
    registered_by_account_id integer NOT NULL REFERENCES auth_accounts(id)
);

-- The payments of one sale are read together, so the sale is the leading key.
CREATE INDEX wholesale_collections_by_sale ON wholesale_collections(sale_id, id);

-- The header row is locked for the rest of the transaction, so the collections of one sale are
-- serialised and two payments can never spend the same money. A cancelled sale takes no
-- collection at all (S14), and the balance is read from the one place the API reads it too.
CREATE FUNCTION admit_wholesale_collection() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    header wholesale_sales%ROWTYPE;
    outstanding numeric(12,2);
BEGIN
    -- LM050: the collection names a persisted sale of the same transaction.
    SELECT * INTO header FROM wholesale_sales WHERE id=NEW.sale_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LM050',
            MESSAGE='A collection requires a persisted wholesale sale';
    END IF;
    -- LM051: a cancelled sale left the business's books, so its debt is never collected.
    IF header.status <> 'issued' THEN
        RAISE EXCEPTION USING ERRCODE='LM051',
            MESSAGE='A cancelled wholesale sale takes no collection', DETAIL=NEW.sale_id::text;
    END IF;
    -- LM052: no payment exceeds the outstanding balance of its own sale.
    SELECT balance INTO outstanding FROM wholesale_sale_balances WHERE sale_id=NEW.sale_id;
    IF NEW.amount > outstanding THEN
        RAISE EXCEPTION USING ERRCODE='LM052',
            MESSAGE='A collection cannot exceed the outstanding balance of its sale',
            DETAIL=NEW.sale_id::text || ': amount ' || NEW.amount::text ||
                ' balance ' || outstanding::text;
    END IF;
    -- The moment of a payment is the database's clock, never a client's date.
    NEW.collected_at := now();
    RETURN NEW;
END;
$$;
CREATE TRIGGER admit_wholesale_collection BEFORE INSERT ON wholesale_collections
FOR EACH ROW EXECUTE FUNCTION admit_wholesale_collection();

-- LM053: a collection is written once, exactly like a cash movement: it is never corrected in
-- place nor removed, and neither is the whole table.
CREATE FUNCTION reject_wholesale_collection_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE='LM053', MESSAGE='A collection is written once and never rewritten';
END;
$$;
CREATE TRIGGER protect_wholesale_collections BEFORE UPDATE OR DELETE ON wholesale_collections
FOR EACH ROW EXECUTE FUNCTION reject_wholesale_collection_change();
CREATE TRIGGER protect_wholesale_collections_truncate BEFORE TRUNCATE ON wholesale_collections
EXECUTE FUNCTION reject_wholesale_collection_change();

-- 5. The money, in one place (S10, S16). What was collected at issue plus every payment, and
-- what is left, both numeric(12,2): the API reads these rows and the collection guard above
-- reads the same row, so a screen and a refusal can never disagree.
CREATE VIEW wholesale_sale_balances AS
SELECT sale.id AS sale_id,
    sale.number,
    sale.business_id,
    sale.status,
    sale.total,
    (sale.collected_at_issue + coalesce(collected.paid,0))::numeric(12,2) AS collected,
    (sale.total - sale.collected_at_issue - coalesce(collected.paid,0))::numeric(12,2) AS balance,
    sale.issued_at,
    sale.cancelled_at,
    sale.cancellation_motive
FROM wholesale_sales sale
LEFT JOIN (
    SELECT payment.sale_id, sum(payment.amount) AS paid
    FROM wholesale_collections payment
    GROUP BY payment.sale_id
) collected ON collected.sale_id = sale.id;

-- A business's balance is the sum of its live sales (S10). A cancelled sale is not debt (S14),
-- so it is excluded here: cancelling refuses any sale with a collection registered, which is
-- why its own row states the same total and the same collection forever.
CREATE VIEW business_balances AS
SELECT business.id AS business_id,
    business.name,
    business.retired_at,
    coalesce(live.balance,0)::numeric(12,2) AS balance
FROM businesses business
LEFT JOIN (
    SELECT sale_balance.business_id, sum(sale_balance.balance) AS balance
    FROM wholesale_sale_balances sale_balance
    WHERE sale_balance.status <> 'cancelled'
    GROUP BY sale_balance.business_id
) live ON live.business_id = business.id;

-- 6. Retirement is refused while the business owes money (S7, Resolved 9.1): retiring it would
-- leave its debt with no door to be collected through. The refusal names the business and its
-- balance, and the balance is read from the one place the API reads it. This runs beside
-- guard_business() and not inside it, so each rule keeps one authority.
CREATE FUNCTION refuse_business_retirement() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    outstanding numeric(12,2);
BEGIN
    IF OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL THEN
        SELECT balance INTO outstanding FROM business_balances WHERE business_id=NEW.id;
        IF outstanding IS DISTINCT FROM 0 THEN
            RAISE EXCEPTION USING ERRCODE='LM015',
                MESSAGE='Business ' || NEW.id::text || ' cannot be retired: outstanding balance ' || outstanding::text,
                DETAIL=NEW.id::text;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER refuse_business_balance_retirement BEFORE UPDATE ON businesses
FOR EACH ROW EXECUTE FUNCTION refuse_business_retirement();

-- 7. The cancellation (S14). It states its motive and its moment once, it returns the quantity
-- to the warehouse's stock without touching reserved, and it leaves that sale's pending debt
-- at zero, because a cancelled sale is no longer summed in the business's balance. It is
-- refused once a collection exists: this vertical models no refund, and giving that money back
-- would need a till it does not have (S12, L7). The document keeps its rows, its number and its
-- paper.
CREATE FUNCTION cancel_wholesale_sale() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    line record;
    balance inventory_balances%ROWTYPE;
    issued_collections integer;
BEGIN
    -- LM029: an issued document keeps its number, its business and its money. The only
    -- transition the header accepts is the cancellation of the sale (S3, S9).
    IF NEW.id IS DISTINCT FROM OLD.id
        OR NEW.location_id IS DISTINCT FROM OLD.location_id
        OR NEW.location_sequence IS DISTINCT FROM OLD.location_sequence
        OR NEW.number IS DISTINCT FROM OLD.number
        OR NEW.business_id IS DISTINCT FROM OLD.business_id
        OR NEW.total IS DISTINCT FROM OLD.total
        OR NEW.collected_at_issue IS DISTINCT FROM OLD.collected_at_issue
        OR NEW.issued_by_account_id IS DISTINCT FROM OLD.issued_by_account_id
        OR NEW.issued_at IS DISTINCT FROM OLD.issued_at THEN
        RAISE EXCEPTION USING ERRCODE='LM029',
            MESSAGE='An issued wholesale sale keeps its number, its business and its money';
    END IF;
    -- LM030: cancelled once.
    IF OLD.status = 'cancelled' THEN
        RAISE EXCEPTION USING ERRCODE='LM030', MESSAGE='A wholesale sale is cancelled once';
    END IF;
    -- LM031: the only transition is issued to cancelled.
    IF NEW.status IS DISTINCT FROM 'cancelled' THEN
        RAISE EXCEPTION USING ERRCODE='LM031',
            MESSAGE='A wholesale sale only moves from issued to cancelled';
    END IF;
    -- LM032: the motive is stated, inside the bound a quote is annulled with.
    IF btrim(NEW.cancellation_motive) = ''
        OR char_length(btrim(NEW.cancellation_motive)) > 200 THEN
        RAISE EXCEPTION USING ERRCODE='LM032',
            MESSAGE='Cancelling a wholesale sale states its motive';
    END IF;
    -- LM033: this vertical cannot give the money back (S14, L7).
    SELECT count(*) INTO issued_collections FROM wholesale_collections WHERE sale_id=OLD.id;
    IF issued_collections > 0 THEN
        RAISE EXCEPTION USING ERRCODE='LM033',
            MESSAGE='A wholesale sale with collections is never cancelled',
            DETAIL=OLD.id::text;
    END IF;
    -- The motive is stored as the operator stated it, trimmed, and the moment is the database's.
    NEW.cancellation_motive := btrim(NEW.cancellation_motive);
    NEW.cancelled_at := now();
    -- The quantity comes back to the warehouse per sold variant, in ascending variant order,
    -- under the same balance row lock the sale took to decrement it, and reserved is never
    -- written (S8, S14).
    FOR line IN SELECT sold.variant_id,sold.quantity FROM wholesale_sale_lines sold
        WHERE sold.sale_id=OLD.id ORDER BY sold.variant_id LOOP
        SELECT * INTO balance FROM inventory_balances
        WHERE location_id=OLD.location_id AND variant_id=line.variant_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='LM034',
                MESSAGE='Cancelling a wholesale sale requires an existing balance row',
                DETAIL=line.variant_id::text;
        END IF;
        UPDATE inventory_balances SET existing=existing+line.quantity
        WHERE location_id=OLD.location_id AND variant_id=line.variant_id;
    END LOOP;
    RETURN NEW;
END;
$$;
CREATE TRIGGER cancel_wholesale_sale BEFORE UPDATE ON wholesale_sales
FOR EACH ROW EXECUTE FUNCTION cancel_wholesale_sale();

-- 8. Nothing of this document is ever deleted, in the style the repository already uses and
-- including TRUNCATE: an issued sale keeps its lines, its number and the paper that carries it.
CREATE FUNCTION reject_wholesale_sale_deletion() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE='LM035', MESSAGE='A wholesale sale is never deleted';
END;
$$;
CREATE TRIGGER protect_wholesale_sales BEFORE DELETE ON wholesale_sales
FOR EACH ROW EXECUTE FUNCTION reject_wholesale_sale_deletion();
CREATE TRIGGER protect_wholesale_sales_truncate BEFORE TRUNCATE ON wholesale_sales
EXECUTE FUNCTION reject_wholesale_sale_deletion();

-- LM046: a line of an issued document is frozen, exactly like the price it carries.
CREATE FUNCTION protect_wholesale_sale_line() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE='LM046', MESSAGE='A wholesale sale line is frozen once issued';
END;
$$;
CREATE TRIGGER protect_wholesale_sale_lines BEFORE UPDATE OR DELETE ON wholesale_sale_lines
FOR EACH ROW EXECUTE FUNCTION protect_wholesale_sale_line();
CREATE TRIGGER protect_wholesale_sale_lines_truncate BEFORE TRUNCATE ON wholesale_sale_lines
EXECUTE FUNCTION protect_wholesale_sale_line();

-- Chatarra y usadas del almacén: el documento de venta CH-<seis dígitos>, sus líneas de
-- chatarra por kilo y de baterías usadas por unidad, el contradocumento negativo único con
-- motivo, el saldo real de chatarra del almacén y el término de ventas del saldo real de
-- usadas (S1-S11, S14).
--
-- El documento pertenece al almacén (location 1) y lo emite el administrador del almacén
-- (cuenta 1 asignada a location 1). No es una venta de sucursal: no toca `sales`,
-- `sale_lines`, `sale_units`, caja, fondo ni ledger, y no tiene comprador libre: nombra un
-- registro de `scrap_buyers` por llave foránea.
--
-- La serie CH-<seis dígitos> se asigna bajo el candado de la fila del almacén desde la
-- propia historia de documentos originales: un correlativo nunca se reutiliza. El
-- contradocumento no consume serie: su número es el del original con el sufijo `-C`
-- (CH-000001-C), comparte su `location_sequence` y se emite una sola vez por venta.
--
-- La chatarra se vende por kilogramos con tres decimales y precio por kilo; el importe es
-- `round(kg * price_per_kg, 2)`, medio hacia arriba, exactly como 032. Las usadas se venden
-- por unidad entera contra el saldo real del almacén: el modelo es la clave canónica de
-- `used_battery_stock()` (`upper(btrim(model))`) y el importe es `units * price_per_unit`,
-- exacto a dos decimales. Un documento mezcla ambos tipos y su total es la suma exacta de
-- sus líneas.
--
-- El saldo de chatarra del almacén es sólo lo entregado por rendiciones cerradas
-- (`closing_material_delivery.delivered_quantity`, ya con las correcciones aceptadas)
-- menos la suma neta de las líneas de venta (las ventas positivas y los contradocumentos
-- negados tal como se guardan). Vender más de lo disponible se rechaza con LX077 nombrando
-- la clave: material o modelo. El saldo de usadas extiende `used_battery_stock()` con el
-- término `sold` del almacén, que resta de `available`; las cinco columnas publicadas
-- conservan su forma y su significado, y el guardián de préstamos LW033 sigue leyendo la
-- misma función.
--
-- La familia LX propia de la vertical de chatarra declara aquí su bloque (el prefijo LM
-- pertenece a la vertical mayorista, 088/089):
--   LX070  una venta de chatarra es del almacén y la emite el administrador del almacén.
--   LX071  una venta original es positiva y un contradocumento niega su total.
--   LX072  la serie de ventas del almacén se agotó.
--   LX073  un documento de venta tiene al menos una línea y como máximo 190 de cada tipo.
--   LX074  el total de la venta es exactamente la suma de los importes de sus líneas.
--   LX075  la línea sigue el signo del documento, su importe cabe en numeric(12,2) y su
--          cantidad no es cero.
--   LX076  el contradocumento nombra una venta original del almacén y la refleja entera.
--   LX077  la venta excede el saldo del almacén. Es la causa que el producto publica como
--          insufficient_stock; el detalle nombra material o modelo y los números.
--   LX078  un contradocumento exige una venta original guardada del almacén y su motivo.
--   LX080  una venta se corrige una sola vez y un contradocumento no se corrige.
--
-- No se añade realtime: la sección se relee al navegar, como el registro de compradores.

CREATE TABLE scrap_sales (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    operation_key text NOT NULL UNIQUE CHECK (operation_key ~ '^[A-Za-z0-9_-]{16,128}$'),
    location_id smallint NOT NULL DEFAULT 1 REFERENCES locations(id) CHECK (location_id = 1),
    location_sequence bigint NOT NULL DEFAULT 0 CHECK (location_sequence BETWEEN 0 AND 999999),
    number text NOT NULL DEFAULT '' CHECK (number ~ '^CH-[0-9]{6}(-C)?$'),
    buyer_id bigint NOT NULL REFERENCES scrap_buyers(id),
    total numeric(12,2) NOT NULL DEFAULT 0 CHECK (total <> 0 AND total <> 'NaN'::numeric),
    reverses_sale_id bigint REFERENCES scrap_sales(id),
    motive text NOT NULL DEFAULT '' CHECK (motive = btrim(motive) AND char_length(motive) <= 500),
    issued_by_account_id integer NOT NULL REFERENCES auth_accounts(id),
    issued_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (number),
    CHECK (reverses_sale_id IS NULL OR reverses_sale_id <> id),
    CHECK ((reverses_sale_id IS NULL AND motive = '')
        OR (reverses_sale_id IS NOT NULL AND char_length(motive) BETWEEN 1 AND 500))
);

-- The originals' series per warehouse (location 1) and the single reversal per sale.
CREATE UNIQUE INDEX scrap_sales_original_sequence ON scrap_sales(location_id, location_sequence)
WHERE reverses_sale_id IS NULL;
CREATE UNIQUE INDEX scrap_sales_single_reversal ON scrap_sales(reverses_sale_id)
WHERE reverses_sale_id IS NOT NULL;
CREATE INDEX scrap_sales_history ON scrap_sales(issued_at DESC, id DESC);

CREATE TABLE scrap_sale_scrap_lines (
    sale_id bigint NOT NULL REFERENCES scrap_sales(id),
    material_id smallint NOT NULL REFERENCES materials(id),
    kg numeric(12,3) NOT NULL CHECK (kg <> 0 AND kg <> 'NaN'::numeric),
    price_per_kg numeric(12,2) NOT NULL CHECK (price_per_kg > 0 AND price_per_kg <> 'NaN'::numeric),
    amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (amount <> 'NaN'::numeric),
    PRIMARY KEY (sale_id, material_id)
);

CREATE TABLE scrap_sale_used_lines (
    sale_id bigint NOT NULL REFERENCES scrap_sales(id),
    model text NOT NULL CHECK (model = upper(btrim(model)) AND model ~ '^[A-Z0-9][A-Z0-9 .,_/-]{0,39}$'),
    units bigint NOT NULL CHECK (units <> 0),
    price_per_unit numeric(12,2) NOT NULL CHECK (price_per_unit > 0 AND price_per_unit <> 'NaN'::numeric),
    amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (amount <> 'NaN'::numeric),
    PRIMARY KEY (sale_id, model)
);

CREATE INDEX scrap_sale_scrap_lines_by_material ON scrap_sale_scrap_lines(material_id, sale_id);
CREATE INDEX scrap_sale_used_lines_by_model ON scrap_sale_used_lines(model, sale_id);

-- Documentation of the delivery read for the scrap balance: only a CLOSED settlement
-- delivers (`branch_closings.status='closed'`), through the view that already folds the
-- accepted material corrections, and the net sold term subtracts the negated counters.
CREATE FUNCTION admit_scrap_sale() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    active boolean;
    owner_location smallint;
    owner_active boolean;
    buyer_found boolean;
    target scrap_sales%ROWTYPE;
    next_sequence bigint;
BEGIN
    -- LX070: the document is the warehouse's and only its administrator (account 1 at
    -- location 1) issues it. The location row stays locked for the rest of the
    -- transaction, so the series below is allocated by one writer at a time.
    IF NEW.location_id IS DISTINCT FROM 1 THEN
        RAISE EXCEPTION USING ERRCODE='LX070',
            MESSAGE='A scrap sale is issued only by the warehouse administrator';
    END IF;
    SELECT linked.deleted_at IS NULL INTO active FROM locations linked WHERE linked.id=NEW.location_id FOR UPDATE;
    IF NOT FOUND OR NOT active THEN
        RAISE EXCEPTION USING ERRCODE='LX070',
            MESSAGE='A scrap sale requires an active warehouse location';
    END IF;
    SELECT account.location_id,account.deleted_at IS NULL INTO owner_location,owner_active
    FROM auth_accounts account WHERE account.id=NEW.issued_by_account_id;
    IF NOT FOUND OR NOT owner_active OR NEW.issued_by_account_id <> 1
        OR owner_location <> 1 THEN
        RAISE EXCEPTION USING ERRCODE='LX070',
            MESSAGE='A scrap sale is issued only by the warehouse administrator',
            DETAIL=NEW.issued_by_account_id::text;
    END IF;
    SELECT EXISTS(SELECT 1 FROM scrap_buyers buyer WHERE buyer.id=NEW.buyer_id) INTO buyer_found;
    IF NOT buyer_found THEN
        RAISE EXCEPTION USING ERRCODE='LX070',
            MESSAGE='A scrap sale names a registered buyer',
            DETAIL=NEW.buyer_id::text;
    END IF;
    IF NEW.reverses_sale_id IS NULL THEN
        -- LX071: an original sale is positive and carries no motive.
        IF NEW.total <= 0 THEN
            RAISE EXCEPTION USING ERRCODE='LX071',
                MESSAGE='An original scrap sale has a positive total';
        END IF;
        -- LX072: the warehouse's own series, taken from the originals' own history.
        SELECT coalesce(max(sale.location_sequence),0)+1 INTO next_sequence
        FROM scrap_sales sale WHERE sale.location_id=NEW.location_id
          AND sale.reverses_sale_id IS NULL;
        IF next_sequence > 999999 THEN
            RAISE EXCEPTION USING ERRCODE='LX072',
                MESSAGE='Scrap sale number exhausted for this warehouse';
        END IF;
        NEW.location_sequence := next_sequence;
        NEW.number := 'CH-' || lpad(next_sequence::text,6,'0');
        NEW.issued_at := now();
        NEW.motive := '';
    ELSE
        -- LX078 / LX080: the counter-document mirrors one original of the same warehouse
        -- and buyer, states its motive, and is emitted at most once.
        NEW.motive := btrim(NEW.motive);
        IF NEW.motive = '' THEN
            RAISE EXCEPTION USING ERRCODE='LX078',
                MESSAGE='A counter-document states its motive';
        END IF;
        SELECT * INTO target FROM scrap_sales sale
        WHERE sale.id=NEW.reverses_sale_id FOR UPDATE;
        IF NOT FOUND OR target.location_id IS DISTINCT FROM NEW.location_id THEN
            RAISE EXCEPTION USING ERRCODE='LX078',
                MESSAGE='A counter-document must mirror an original scrap sale of the warehouse';
        END IF;
        IF target.reverses_sale_id IS NOT NULL THEN
            RAISE EXCEPTION USING ERRCODE='LX080',
                MESSAGE='A counter-document is never corrected';
        END IF;
        IF EXISTS (SELECT 1 FROM scrap_sales counter
            WHERE counter.reverses_sale_id=NEW.reverses_sale_id) THEN
            RAISE EXCEPTION USING ERRCODE='LX080',
                MESSAGE='A scrap sale is corrected at most once';
        END IF;
        IF NEW.buyer_id IS DISTINCT FROM target.buyer_id THEN
            RAISE EXCEPTION USING ERRCODE='LX078',
                MESSAGE='A counter-document must mirror an original scrap sale of the warehouse';
        END IF;
        IF NEW.total >= 0 THEN
            RAISE EXCEPTION USING ERRCODE='LX071',
                MESSAGE='A counter-document negates the total of its original';
        END IF;
        NEW.location_sequence := target.location_sequence;
        NEW.number := target.number || '-C';
        NEW.issued_at := now();
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER admit_scrap_sale BEFORE INSERT ON scrap_sales
FOR EACH ROW EXECUTE FUNCTION admit_scrap_sale();

-- LX075: a scrap line follows the document's sign, its amount is rounded half up to the
-- cent, and an original line can never exceed the warehouse's closed-delivery balance.
-- The header's location row lock serialises the sales of the warehouse.
CREATE FUNCTION apply_scrap_sale_scrap_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    header scrap_sales%ROWTYPE;
    amount numeric;
    inflow numeric;
    net_sold numeric;
    available numeric;
BEGIN
    SELECT * INTO header FROM scrap_sales WHERE id=NEW.sale_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LX070',
            MESSAGE='A scrap sale line requires a persisted sale';
    END IF;
    IF header.reverses_sale_id IS NULL THEN
        IF NEW.kg <= 0 THEN
            RAISE EXCEPTION USING ERRCODE='LX075',
                MESSAGE='Original scrap sale lines are positive';
        END IF;
    ELSE
        IF NEW.kg >= 0 THEN
            RAISE EXCEPTION USING ERRCODE='LX075',
                MESSAGE='Counter-document scrap lines are negative';
        END IF;
    END IF;
    IF NEW.kg * NEW.price_per_kg > 9999999999.99
        OR NEW.kg * NEW.price_per_kg < -9999999999.99 THEN
        RAISE EXCEPTION USING ERRCODE='LX075',
            MESSAGE='Scrap sale line amount exceeds the admitted money range';
    END IF;
    amount := round(NEW.kg * NEW.price_per_kg, 2);
    NEW.amount := amount;
    -- LX077: the warehouse's scrap balance is only closed settlement deliveries (through
    -- the view that already folds accepted corrections) minus the net sold of every line.
    IF header.reverses_sale_id IS NULL THEN
        SELECT coalesce(sum(sheet.delivered_quantity),0) INTO inflow
        FROM closing_material_delivery sheet
        JOIN branch_closings closing ON closing.id=sheet.closing_id
        WHERE closing.status='closed' AND sheet.kind='scrap'
          AND sheet.material_id=NEW.material_id
          AND sheet.delivered_quantity IS NOT NULL;
        SELECT coalesce(sum(line.kg),0) INTO net_sold
        FROM scrap_sale_scrap_lines line WHERE line.material_id=NEW.material_id;
        available := inflow - net_sold;
        IF NEW.kg > available THEN
            RAISE EXCEPTION USING ERRCODE='LX077',
                MESSAGE='The scrap sale exceeds the warehouse balance',
                DETAIL='scrap:' || NEW.material_id::text || ':' || available::text
                    || ':' || NEW.kg::text;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER apply_scrap_sale_scrap_line BEFORE INSERT ON scrap_sale_scrap_lines
FOR EACH ROW EXECUTE FUNCTION apply_scrap_sale_scrap_line();

-- LX075 / LX077: a used line is a whole positive number of units on the original and its
-- negative on the counter-document, its amount is exact, and the sale can never exceed
-- the warehouse's real used balance. The advisory lock is the same key the loan guard
-- LW033 takes for the warehouse, so a sale and a loan cannot consume the same unit.
CREATE FUNCTION apply_scrap_sale_used_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    header scrap_sales%ROWTYPE;
    amount numeric;
    available bigint;
BEGIN
    SELECT * INTO header FROM scrap_sales WHERE id=NEW.sale_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LX070',
            MESSAGE='A scrap sale line requires a persisted sale';
    END IF;
    IF header.reverses_sale_id IS NULL THEN
        IF NEW.units < 1 THEN
            RAISE EXCEPTION USING ERRCODE='LX075',
                MESSAGE='Original used sale lines are positive whole units';
        END IF;
    ELSE
        IF NEW.units > -1 THEN
            RAISE EXCEPTION USING ERRCODE='LX075',
                MESSAGE='Counter-document used lines are negative whole units';
        END IF;
    END IF;
    amount := NEW.units::numeric * NEW.price_per_unit;
    IF amount > 9999999999.99 OR amount < -9999999999.99 THEN
        RAISE EXCEPTION USING ERRCODE='LX075',
            MESSAGE='Used sale line amount exceeds the admitted money range';
    END IF;
    NEW.amount := amount;
    IF header.reverses_sale_id IS NULL THEN
        PERFORM pg_advisory_xact_lock(340252, hashtext('1:' || NEW.model));
        SELECT stock.available INTO available FROM used_battery_stock() stock
        WHERE stock.location_id=1 AND stock.model=NEW.model;
        IF coalesce(available,0) < NEW.units THEN
            RAISE EXCEPTION USING ERRCODE='LX077',
                MESSAGE='The used sale exceeds the warehouse balance',
                DETAIL='used:' || NEW.model || ':' || coalesce(available,0)::text
                    || ':' || NEW.units::text;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER apply_scrap_sale_used_line BEFORE INSERT ON scrap_sale_used_lines
FOR EACH ROW EXECUTE FUNCTION apply_scrap_sale_used_line();

-- LX073 / LX074 / LX076: the document is judged at commit, after both line kinds were
-- inserted or not: at least one line, at most 190 per kind, total equals the sum of the
-- lines, and a counter-document mirrors its original line by line, price by price and
-- amount by amount.
CREATE FUNCTION require_scrap_sale_document() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    used_count integer;
    scrap_count integer;
    lines_total numeric;
    target scrap_sales%ROWTYPE;
BEGIN
    SELECT count(*) INTO used_count FROM scrap_sale_used_lines WHERE sale_id=NEW.id;
    SELECT count(*) INTO scrap_count FROM scrap_sale_scrap_lines WHERE sale_id=NEW.id;
    IF used_count + scrap_count < 1 THEN
        RAISE EXCEPTION USING ERRCODE='LX073',
            MESSAGE='A scrap sale requires at least one line';
    END IF;
    IF used_count > 190 OR scrap_count > 190 THEN
        RAISE EXCEPTION USING ERRCODE='LX073',
            MESSAGE='A scrap sale admits at most one hundred ninety lines per kind';
    END IF;
    IF NEW.reverses_sale_id IS NOT NULL THEN
        SELECT * INTO target FROM scrap_sales WHERE id=NEW.reverses_sale_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='LX078',
                MESSAGE='A counter-document requires a persisted original scrap sale';
        END IF;
        IF NEW.buyer_id IS DISTINCT FROM target.buyer_id
            OR NEW.total IS DISTINCT FROM -target.total THEN
            RAISE EXCEPTION USING ERRCODE='LX078',
                MESSAGE='A counter-document must mirror the original scrap sale';
        END IF;
        IF EXISTS (
            SELECT 1 FROM scrap_sale_used_lines original
            WHERE original.sale_id=NEW.reverses_sale_id
            AND NOT EXISTS (
                SELECT 1 FROM scrap_sale_used_lines counter
                WHERE counter.sale_id=NEW.id AND counter.model=original.model
                AND counter.units=-original.units
                AND counter.price_per_unit=original.price_per_unit
            )
        ) OR EXISTS (
            SELECT 1 FROM scrap_sale_used_lines counter
            WHERE counter.sale_id=NEW.id
            AND NOT EXISTS (
                SELECT 1 FROM scrap_sale_used_lines original
                WHERE original.sale_id=NEW.reverses_sale_id AND original.model=counter.model
            )
        ) OR EXISTS (
            SELECT 1 FROM scrap_sale_scrap_lines original
            WHERE original.sale_id=NEW.reverses_sale_id
            AND NOT EXISTS (
                SELECT 1 FROM scrap_sale_scrap_lines counter
                WHERE counter.sale_id=NEW.id AND counter.material_id=original.material_id
                AND counter.kg=-original.kg
                AND counter.price_per_kg=original.price_per_kg
            )
        ) OR EXISTS (
            SELECT 1 FROM scrap_sale_scrap_lines counter
            WHERE counter.sale_id=NEW.id
            AND NOT EXISTS (
                SELECT 1 FROM scrap_sale_scrap_lines original
                WHERE original.sale_id=NEW.reverses_sale_id
                AND original.material_id=counter.material_id
            )
        ) THEN
            RAISE EXCEPTION USING ERRCODE='LX076',
                MESSAGE='A counter-document must mirror every line of its original';
        END IF;
    END IF;
    SELECT coalesce((SELECT sum(amount) FROM scrap_sale_used_lines WHERE sale_id=NEW.id),0)
         + coalesce((SELECT sum(amount) FROM scrap_sale_scrap_lines WHERE sale_id=NEW.id),0)
    INTO lines_total;
    IF lines_total IS DISTINCT FROM NEW.total THEN
        RAISE EXCEPTION USING ERRCODE='LX074',
            MESSAGE='Scrap sale total must equal the sum of its lines';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER require_scrap_sale_document AFTER INSERT ON scrap_sales
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION require_scrap_sale_document();

CREATE FUNCTION guard_scrap_sale_line() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    header scrap_sales%ROWTYPE;
    lines_total numeric;
BEGIN
    SELECT * INTO header FROM scrap_sales WHERE id=NEW.sale_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE='LX070',
            MESSAGE='A scrap sale line requires a persisted sale';
    END IF;
    SELECT coalesce((SELECT sum(amount) FROM scrap_sale_used_lines WHERE sale_id=NEW.sale_id),0)
         + coalesce((SELECT sum(amount) FROM scrap_sale_scrap_lines WHERE sale_id=NEW.sale_id),0)
    INTO lines_total;
    IF lines_total IS DISTINCT FROM header.total THEN
        RAISE EXCEPTION USING ERRCODE='LX074',
            MESSAGE='Scrap sale total must equal the sum of its lines';
    END IF;
    RETURN NULL;
END;
$$;
CREATE CONSTRAINT TRIGGER guard_scrap_sale_scrap_line AFTER INSERT ON scrap_sale_scrap_lines
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_scrap_sale_line();
CREATE CONSTRAINT TRIGGER guard_scrap_sale_used_line AFTER INSERT ON scrap_sale_used_lines
DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION guard_scrap_sale_line();

-- Immutable documents and immutable lines, including TRUNCATE: an issued sale is
-- corrected only by its negative counter-document, never rewritten or deleted.
CREATE TRIGGER protect_scrap_sales BEFORE UPDATE OR DELETE ON scrap_sales
FOR EACH ROW EXECUTE FUNCTION protect_pending_request();
CREATE TRIGGER protect_scrap_sales_truncate BEFORE TRUNCATE ON scrap_sales
EXECUTE FUNCTION protect_pending_request();
CREATE TRIGGER protect_scrap_sale_scrap_lines BEFORE UPDATE OR DELETE ON scrap_sale_scrap_lines
FOR EACH ROW EXECUTE FUNCTION protect_pending_request();
CREATE TRIGGER protect_scrap_sale_scrap_lines_truncate BEFORE TRUNCATE ON scrap_sale_scrap_lines
EXECUTE FUNCTION protect_pending_request();
CREATE TRIGGER protect_scrap_sale_used_lines BEFORE UPDATE OR DELETE ON scrap_sale_used_lines
FOR EACH ROW EXECUTE FUNCTION protect_pending_request();
CREATE TRIGGER protect_scrap_sale_used_lines_truncate BEFORE TRUNCATE ON scrap_sale_used_lines
EXECUTE FUNCTION protect_pending_request();

-- The real stock of used batteries (071, restated over the corrected delivery by 078)
-- restated whole with the warehouse's sales term. The five published terms keep their
-- exact meaning and shape (purchased, factory_returns, loans_returned, delivered,
-- loans_given); `sold` is the internal sixth term that subtracts from `available` at
-- location 1, and the counter-documents are stored negated so they restore by themselves.
-- LW033 and the warranty HTTP read keep selecting their own columns by name, and the
-- published JSON shape of GET /api/warranty-cases/used-stock does not change.
-- The return table gains the internal sold term, so the function is recreated (a
-- CREATE OR REPLACE cannot change the RETURNS TABLE shape); no database object holds a
-- dependency on it, because its readers select it by name at run time.
DROP FUNCTION used_battery_stock();
CREATE FUNCTION used_battery_stock()
RETURNS TABLE (
    location_id smallint,
    model text,
    purchased bigint,
    factory_returns bigint,
    loans_returned bigint,
    delivered bigint,
    loans_given bigint,
    sold bigint,
    available bigint
) LANGUAGE sql AS $$
    SELECT flow.loc AS location_id, flow.code AS model,
           sum(flow.bought)::bigint AS purchased,
           sum(flow.returned)::bigint AS factory_returns,
           sum(flow.back)::bigint AS loans_returned,
           (sum(flow.out) + sum(flow.into))::bigint AS delivered,
           sum(flow.lent)::bigint AS loans_given,
           sum(flow.sold)::bigint AS sold,
           (sum(flow.bought) + sum(flow.returned) + sum(flow.back) + sum(flow.into)
             - sum(flow.out) - sum(flow.lent) - sum(flow.sold))::bigint AS available
    FROM (
        -- What each location bought of a model, counter-documents included as they are
        -- stored: their quantity is negated, so a reversal subtracts by itself.
        SELECT purchase.location_id AS loc, upper(btrim(line.model)) AS code,
               line.quantity AS bought, 0::bigint AS returned, 0::bigint AS back,
               0::bigint AS out, 0::bigint AS into, 0::bigint AS lent,
               0::bigint AS sold
        FROM purchase_used_lines line
        JOIN purchases purchase ON purchase.id = line.purchase_id
        UNION ALL
        -- What the factory refused and sent back to the used pool: the warehouse's.
        SELECT 1::smallint AS loc, upper(btrim(entry.model)) AS code,
               0::bigint AS bought, coalesce(case_row.quantity, 1)::bigint AS returned,
               0::bigint AS back, 0::bigint AS out, 0::bigint AS into, 0::bigint AS lent,
               0::bigint AS sold
        FROM warranty_cases case_row
        JOIN catalog_variants variant ON variant.id = case_row.variant_id
        JOIN catalog_entries entry ON entry.id = variant.catalog_entry_id
        WHERE case_row.verdict = 'not_covered'
          AND case_row.reported_destination = 'stock'
          AND upper(btrim(entry.model)) ~ '^[A-Z0-9][A-Z0-9 .,_/-]{0,39}$'
        UNION ALL
        -- What each closed settlement delivered of a used line: the branch delivered it,
        -- so it leaves the branch...
        SELECT closing.branch_location_id AS loc, upper(btrim(sheet.model)) AS code,
               0::bigint AS bought, 0::bigint AS returned, 0::bigint AS back,
               sheet.delivered_quantity::bigint AS out, 0::bigint AS into, 0::bigint AS lent,
               0::bigint AS sold
        FROM closing_material_delivery sheet
        JOIN branch_closings closing ON closing.id = sheet.closing_id
        WHERE closing.status = 'closed' AND sheet.kind = 'used'
          AND sheet.delivered_quantity > 0
        UNION ALL
        -- ...and enters the warehouse, with the same delivered quantity.
        SELECT 1::smallint AS loc, upper(btrim(sheet.model)) AS code,
               0::bigint AS bought, 0::bigint AS returned, 0::bigint AS back,
               0::bigint AS out, sheet.delivered_quantity::bigint AS into, 0::bigint AS lent,
               0::bigint AS sold
        FROM closing_material_delivery sheet
        JOIN branch_closings closing ON closing.id = sheet.closing_id
        WHERE closing.status = 'closed' AND sheet.kind = 'used'
          AND sheet.delivered_quantity > 0
        UNION ALL
        -- What each location lent, and what came back to it.
        SELECT loan.source_location_id AS loc, upper(btrim(loan.model)) AS code,
               0::bigint AS bought, 0::bigint AS returned, 0::bigint AS back,
               0::bigint AS out, 0::bigint AS into, loan.quantity AS lent,
               0::bigint AS sold
        FROM warranty_case_loans loan
        UNION ALL
        SELECT loan.source_location_id AS loc, upper(btrim(loan.model)) AS code,
               0::bigint AS bought, 0::bigint AS returned, loan.quantity AS back,
               0::bigint AS out, 0::bigint AS into, 0::bigint AS lent,
               0::bigint AS sold
        FROM warranty_case_loans loan
        WHERE loan.fate = 'returned'
        UNION ALL
        -- What the warehouse sold of a model from the chatarra vertical (S9, S11). The
        -- counter-document is stored negated, so a correction restores by itself.
        SELECT 1::smallint AS loc, upper(btrim(line.model)) AS code,
               0::bigint AS bought, 0::bigint AS returned, 0::bigint AS back,
               0::bigint AS out, 0::bigint AS into, 0::bigint AS lent,
               line.units AS sold
        FROM scrap_sale_used_lines line
        JOIN scrap_sales sale ON sale.id = line.sale_id
    ) flow
    GROUP BY flow.loc, flow.code
$$;

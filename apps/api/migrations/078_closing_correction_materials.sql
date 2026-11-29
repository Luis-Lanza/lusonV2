-- 078_closing_correction_materials.sql
--
-- The material sheet, corrected. 036 applies a correction of a closed settlement as a journal of
-- deltas and 040 adds the fourth value it left out, the cash the branch counted; the four books a
-- settlement signs are then the count sheet, the commission, the fund and the drawer. The material
-- sheet -- the used batteries and the scrap the branch delivers to the warehouse -- is the fifth,
-- and until this version a miscounted line of it stayed signed forever (S1).
--
-- What a reader of S4 needs to know before reading the file. The delivered quantity of one line is
--
--   counted_quantity + the sum of the material_quantity_delta of every accepted correction of that key
--
-- and it is read by the three readers that read the sheet's delivery today: the expectation of the
-- next period (the used pool and the scrap, the seed below), `used_battery_stock()` and the purchases
-- balance of `internal/purchases`. The arithmetic of that sum is stated once, in the view
-- `closing_material_delivery`, and the three readers select from it: a second sum beside it would be a
-- second source of truth for the same delivery. A delta is signed and it flips nothing: the value
-- those readers fold is the delivered quantity, bigger or smaller.
--
-- What this version deliberately does not move: the period metrics of `internal/closings/metrics.go`
-- report what a period signed, which is history, so a correction is documented there as a later
-- balance movement and the metrics are not rewired to the view (S4). The acta itself is history too:
-- `closing_material_lines.counted_quantity` keeps its value and the guard of 045 (LC025) untouched,
-- and the correction of the sheet is the delta of the journal, exactly like the corrected stock count
-- of 036 is.
--
-- What the contract of S7 states, and this file restates where the next reader looks for it: the
-- fifth value, the `materials` effect, who folds the delta (the view and the three readers) and the
-- metrics non-goal are rewritten in `apps/api/docs/closings.md` in the same change, so a reviewer
-- reads one decision and not two.
--
-- Why a delta and not a rewritten count. Updating the counted quantity of a closed settlement is
-- refused by the guard 045 installed, and rewriting a signed acta is the one thing the project
-- forbids (S1, LC025). Every reader of the delivery derives its balances from that column, so a delta
-- folded by those readers is the only shape that reaches the stock, the next expectation and the
-- purchases balance without a second truth about the same sheet.
--
-- Why the payload carries absolute quantities. S2 states the corrected quantity of a material line
-- exactly as the corrected counted quantity of the stock: the operator states what the count should
-- have been, not the difference, and the delta is derived against the delivery the sheet has now --
-- its counted quantity plus every delta already accepted for that key. Successive corrections
-- therefore converge on the stated quantity instead of applying the same difference twice (S5).
--
-- The shape of the fifth value (S2), on top of the four 040 restated, and the effect one acceptance
-- publishes per corrected line (S3):
--
--   {
--     "counted_quantities": [{"variant_id": 1, "counted_quantity": 8}],
--     "material_quantities": [{"kind": "used", "model": "12N5_3B", "counted_quantity": "12"},
--                             {"kind": "scrap", "material_id": 7, "counted_quantity": "2.500"}],
--     "counted_cash":       "120.00",
--     "commission_amount":  "516.27",
--     "closing_cash":       "60.00"
--   }
--
--   material_quantities -- the corrected lines of the material sheet, in the sheet's own line shape:
--     the kind, the one key that kind names (`model` for a used line, `material_id` for a scrap one)
--     and the count as the canonical text of that kind's unit -- whole units for a battery, three
--     decimals for a kilogram. A key the closed settlement's sheet does not carry has no counted
--     quantity to take a difference against, so it is refused (LC021) exactly as a variant the count
--     sheet never counted is; a key stated twice is refused by the guard and its unique index, so a
--     correction moves each key once (S5).
--
-- What is restated and what is left where it is. The payload guard of 040 is restated whole, because
-- a field a correction carries is judged at the door and nowhere else; the application of 036 and the
-- counted-cash application of 040 are untouched and keep the single owner of the kinds they apply. The
-- fifth kind gets its own function, named to fire after `apply_closing_correction` on the same
-- acceptance: PostgreSQL runs the AFTER ROW triggers of one table in name order, and the correction's
-- marker (`luson.closing_correction`, LC023) plus the per-branch lock are the ones that function took,
-- so this one sorts after it and honours the same marker. The seed of the sheet (071) and the stock
-- read (071) are restated whole over the view, because both of them read the delivered quantity and
-- this is the one place that states how it is read.
--
-- Additive only: no applied migration is edited, no row of any table is inserted, updated or deleted
-- by this file, and the settlement that is already closed keeps exactly the sheet it signed. What the
-- file changes is the shape of the journal (a fifth kind and its own columns), its shape checks -- all
-- of them restated, since 036 declared two of them without a name -- its once-per-key index, one
-- guard, one application with its trigger, one view and the two readers of the delivery.
--
-- Codes (S1-S5). LC021 the payload is not a correction this domain reads -- including a material line
-- whose key the settlement's sheet does not carry, or the same key twice; LC012 only a closed
-- settlement is corrected; LC013 a decided correction is final; LC014 only an enabled account of the
-- branch decides; LC022 the fund of a settlement is corrected before the next period starts; LC023 a
-- correction effect is written by the acceptance of its own correction; LC025 the material sheet of a
-- closed settlement is history and only its counted quantity ever moved while the warehouse held it.
-- This version states no code of its own: the refusals it adds are the ones the flow already maps.

-- Every shape check of the journal is restated, and the drop is by discovery instead of by a guessed
-- name: 036 declared its two unit-split checks without naming them, so PostgreSQL derived their names,
-- and a restatement that read a derived name would either fail on an installation where it differs or
-- -- worse -- silently leave a rule behind that refuses the material rows. The count is asserted
-- because leaving one behind is exactly the defect this version cannot afford.
DO $$
DECLARE
    targets text[];
    target text;
    dropped integer := 0;
BEGIN
    -- The names are read first and the statements run afterwards: a DDL statement executed while a
    -- cursor scans the catalogue it changes is not a read this file needs.
    SELECT coalesce(array_agg(conname::text), '{}'::text[]) INTO targets
    FROM pg_constraint
    WHERE conrelid = 'closing_correction_effects'::regclass AND contype = 'c';
    FOREACH target IN ARRAY targets LOOP
        EXECUTE format('ALTER TABLE closing_correction_effects DROP CONSTRAINT %I', target);
        dropped := dropped + 1;
    END LOOP;
    IF dropped <> 5 THEN
        RAISE EXCEPTION 'closing_correction_effects states five shape checks before 078, dropped %',
            dropped;
    END IF;
END $$;

-- The material shape of a delta: the unit of the line, the one key that unit names and the quantity
-- in thousandths, which is the scale the sheet of 045 already stores for both of its units.
ALTER TABLE closing_correction_effects
    ADD COLUMN material_kind text,
    ADD COLUMN material_model text,
    ADD COLUMN material_id smallint REFERENCES materials(id),
    ADD COLUMN material_quantity_delta numeric(12,3);

-- The whole shape of the journal, restated: the fifth kind, the three non-zero deltas, and the unit
-- split of 036 widened so that every row written before this version still passes it unchanged -- a
-- stock effect is still its variant and its whole quantity with no money, money is still its amount
-- with no key of any sheet, and the material effect is its key and its own quantity with neither the
-- stock integer nor an amount.
ALTER TABLE closing_correction_effects
    ADD CONSTRAINT closing_correction_effects_kind_check
        CHECK (kind IN ('stock','commission','fund','counted_cash','materials')),
    ADD CONSTRAINT closing_correction_effects_quantity_delta_check CHECK (quantity_delta <> 0),
    ADD CONSTRAINT closing_correction_effects_amount_delta_check CHECK (amount_delta <> 0),
    ADD CONSTRAINT closing_correction_effects_material_quantity_delta_check
        CHECK (material_quantity_delta <> 0),
    ADD CONSTRAINT closing_correction_effects_unit_split_stock CHECK (
        kind <> 'stock'
        OR (variant_id IS NOT NULL AND quantity_delta IS NOT NULL AND amount_delta IS NULL
            AND material_kind IS NULL AND material_model IS NULL AND material_id IS NULL
            AND material_quantity_delta IS NULL)),
    ADD CONSTRAINT closing_correction_effects_unit_split_money CHECK (
        kind IN ('stock','materials')
        OR (variant_id IS NULL AND quantity_delta IS NULL AND amount_delta IS NOT NULL
            AND material_kind IS NULL AND material_model IS NULL AND material_id IS NULL
            AND material_quantity_delta IS NULL)),
    ADD CONSTRAINT closing_correction_effects_unit_split_materials CHECK (
        kind <> 'materials'
        OR (variant_id IS NULL AND quantity_delta IS NULL AND amount_delta IS NULL
            AND material_kind IS NOT NULL AND material_quantity_delta IS NOT NULL
            AND ((material_kind = 'used' AND material_model IS NOT NULL AND material_id IS NULL)
              OR (material_kind = 'scrap' AND material_model IS NULL AND material_id IS NOT NULL)))),
    -- The key of a used line is the frozen model code the sheet of 045 stores, and the unit of a
    -- material is the reference table's row.
    ADD CONSTRAINT closing_correction_effects_material_kind_check
        CHECK (material_kind IS NULL OR material_kind IN ('used','scrap')),
    ADD CONSTRAINT closing_correction_effects_material_model_check
        CHECK (material_model IS NULL OR material_model ~ '^[A-Z0-9][A-Z0-9 .,_/-]{0,39}$'),
    -- A battery is not divisible: neither what the sheet counts nor what a correction moves of a
    -- used line is a fraction, exactly as 045 states it for the sheet.
    ADD CONSTRAINT closing_correction_effects_material_whole_units
        CHECK (material_kind <> 'used' OR material_quantity_delta = trunc(material_quantity_delta));

-- One delta per correction and key. The index of 036 keyed the correction, the kind and the optional
-- variant; the material key joins it so that two lines of one correction cannot move the same model
-- or the same material twice (S5), and every row written before this version keeps exactly the key it
-- had -- its material columns are null -- so the restated index validates the history unchanged.
DROP INDEX closing_correction_effects_once;
CREATE UNIQUE INDEX closing_correction_effects_once
    ON closing_correction_effects(correction_id, kind, coalesce(variant_id, 0),
        coalesce(material_kind, ''), coalesce(material_model, ''), coalesce(material_id, 0));

-- The payload guard of 040, restated whole with the fifth key. It is the whole shape contract of a
-- correction and it is restated rather than extended because a BEFORE INSERT trigger is the only place
-- the shape of a correction is judged: the warehouse holds the correction while it is proposed, and
-- the branch decides a shape this domain has already admitted.
--
-- The facts it reads from the closed settlement are the ones 036 and 040 read: the variant is on its
-- count sheet, the model or the material of a corrected line is on its material sheet, the corrected
-- fund does not exceed the drawer that was counted plus the contribution (LC006), and nothing else is
-- carried along. The arithmetic of the delivery is not its business: the base of a material delta is
-- the delivery at the moment the branch accepts, so it is answered by the application below.
CREATE OR REPLACE FUNCTION guard_closing_correction_payload() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    header branch_closings%ROWTYPE;
    field text;
    entry record;
    variant integer;
    corrected bigint;
    corrected_fund numeric(12,2);
    seen integer[] := '{}';
    excess numeric(12,2);
    unit text;
    line_model text;
    line_material integer;
    material_key text;
    seen_material text[] := '{}';
BEGIN
    IF jsonb_typeof(NEW.payload) IS DISTINCT FROM 'object' THEN
        RAISE EXCEPTION USING ERRCODE='LC021', MESSAGE='A correction payload is an object';
    END IF;
    -- Every field is one this domain applies: a correction that quietly carried a value
    -- nobody reads would be a correction the branch believed it accepted.
    FOR field IN SELECT jsonb_object_keys(NEW.payload) LOOP
        IF field NOT IN ('counted_quantities','material_quantities','counted_cash',
                'commission_amount','closing_cash') THEN
            RAISE EXCEPTION USING ERRCODE='LC021',
                MESSAGE='A correction has no field ' || field;
        END IF;
    END LOOP;
    IF NOT (NEW.payload ? 'counted_quantities' OR NEW.payload ? 'material_quantities'
            OR NEW.payload ? 'counted_cash' OR NEW.payload ? 'commission_amount'
            OR NEW.payload ? 'closing_cash') THEN
        RAISE EXCEPTION USING ERRCODE='LC021',
            MESSAGE='A correction states counted_quantities, material_quantities, counted_cash, commission_amount or closing_cash';
    END IF;
    SELECT * INTO header FROM branch_closings WHERE id = NEW.closing_id;
    IF NEW.payload ? 'counted_quantities' THEN
        IF jsonb_typeof(NEW.payload->'counted_quantities') <> 'array' THEN
            RAISE EXCEPTION USING ERRCODE='LC021',
                MESSAGE='The corrected quantities are an array of counted quantities';
        END IF;
        FOR entry IN SELECT jsonb_array_elements(NEW.payload->'counted_quantities') AS item LOOP
            IF jsonb_typeof(entry.item) <> 'object' THEN
                RAISE EXCEPTION USING ERRCODE='LC021',
                    MESSAGE='A corrected quantity states variant_id and counted_quantity';
            END IF;
            IF (SELECT count(*) FROM jsonb_object_keys(entry.item) AS key
                WHERE key NOT IN ('variant_id','counted_quantity')) <> 0 THEN
                RAISE EXCEPTION USING ERRCODE='LC021',
                    MESSAGE='A corrected quantity states variant_id and counted_quantity and nothing else';
            END IF;
            IF coalesce(entry.item->>'variant_id','') !~ '^[1-9][0-9]{0,8}$' THEN
                RAISE EXCEPTION USING ERRCODE='LC021',
                    MESSAGE='A corrected quantity names its variant by id';
            END IF;
            -- Shape first, cast second: the quantity is only turned into a number once the
            -- text is proven to be digits, so a refused payload can never surface as a
            -- cast error instead of the domain code the surface maps.
            IF coalesce(entry.item->>'counted_quantity','') !~ '^[0-9]{1,7}$' THEN
                RAISE EXCEPTION USING ERRCODE='LC021',
                    MESSAGE='A corrected quantity is a whole quantity between 0 and 1000000';
            END IF;
            variant := (entry.item->>'variant_id')::integer;
            corrected := (entry.item->>'counted_quantity')::bigint;
            IF corrected > 1000000 THEN
                RAISE EXCEPTION USING ERRCODE='LC021',
                    MESSAGE='A corrected quantity is a whole quantity between 0 and 1000000';
            END IF;
            IF variant = ANY(seen) THEN
                RAISE EXCEPTION USING ERRCODE='LC021',
                    MESSAGE='Variant ' || variant || ' is corrected once';
            END IF;
            seen := seen || variant;
            -- A variant the closed settlement never counted has no recorded quantity to
            -- take a difference against, so correcting it would invent stock.
            IF NOT EXISTS (SELECT 1 FROM closing_count_lines line
                WHERE line.closing_id = NEW.closing_id AND line.variant_id = variant) THEN
                RAISE EXCEPTION USING ERRCODE='LC021',
                    MESSAGE='Variant ' || variant || ' is not on the count sheet of this settlement';
            END IF;
        END LOOP;
    END IF;
    -- The corrected material sheet: the line shape of the sheet itself -- the kind, the one key that
    -- kind names and the count as the canonical text of its unit -- and one line per key.
    IF NEW.payload ? 'material_quantities' THEN
        -- A key that is present states at least one line: an empty list is not a corrected sheet and
        -- would be a correction the branch believed it accepted without anything of it applied.
        IF jsonb_typeof(NEW.payload->'material_quantities') <> 'array'
           OR jsonb_array_length(NEW.payload->'material_quantities') = 0 THEN
            RAISE EXCEPTION USING ERRCODE='LC021',
                MESSAGE='The corrected material quantities are a non-empty array of counted lines';
        END IF;
        FOR entry IN SELECT jsonb_array_elements(NEW.payload->'material_quantities') AS item LOOP
            IF jsonb_typeof(entry.item) <> 'object' THEN
                RAISE EXCEPTION USING ERRCODE='LC021',
                    MESSAGE='A corrected material line states kind, one key and counted_quantity';
            END IF;
            IF (SELECT count(*) FROM jsonb_object_keys(entry.item) AS key
                WHERE key NOT IN ('kind','model','material_id','counted_quantity')) <> 0
               OR (entry.item ? 'model') = (entry.item ? 'material_id') THEN
                RAISE EXCEPTION USING ERRCODE='LC021',
                    MESSAGE='A corrected material line states kind, one key and counted_quantity and nothing else';
            END IF;
            unit := coalesce(entry.item->>'kind','');
            line_model := NULL;
            line_material := NULL;
            IF unit = 'used' THEN
                IF coalesce(entry.item->>'model','') !~ '^[A-Z0-9][A-Z0-9 .,_/-]{0,39}$' THEN
                    RAISE EXCEPTION USING ERRCODE='LC021',
                        MESSAGE='A corrected used line names its model';
                END IF;
                -- A battery is a whole thing, and the whole range of numeric(12,3) without a
                -- fraction is the one the sheet of 045 stores.
                IF coalesce(entry.item->>'counted_quantity','') !~ '^(0|[1-9][0-9]{0,8})$' THEN
                    RAISE EXCEPTION USING ERRCODE='LC021',
                        MESSAGE='A corrected used quantity is a whole quantity between 0 and 999999999';
                END IF;
                line_model := entry.item->>'model';
            ELSIF unit = 'scrap' THEN
                IF coalesce(entry.item->>'material_id','') !~ '^[1-9][0-9]{0,8}$' THEN
                    RAISE EXCEPTION USING ERRCODE='LC021',
                        MESSAGE='A corrected scrap line names its material by id';
                END IF;
                line_material := (entry.item->>'material_id')::integer;
                IF line_material > 32767 THEN
                    RAISE EXCEPTION USING ERRCODE='LC021',
                        MESSAGE='A corrected scrap line names a material of the reference table';
                END IF;
                -- A weight keeps exactly the three decimals the column stores.
                IF coalesce(entry.item->>'counted_quantity','')
                    !~ '^(0|[1-9][0-9]{0,8})\.[0-9]{3}$' THEN
                    RAISE EXCEPTION USING ERRCODE='LC021',
                        MESSAGE='A corrected weighed quantity is a number with three decimals';
                END IF;
            ELSE
                RAISE EXCEPTION USING ERRCODE='LC021',
                    MESSAGE='A corrected material line is a used line or a scrap line';
            END IF;
            material_key := unit || '/' || coalesce(line_model, line_material::text);
            IF material_key = ANY(seen_material) THEN
                RAISE EXCEPTION USING ERRCODE='LC021',
                    MESSAGE='The material line ' || coalesce(line_model, line_material::text) || ' is corrected once';
            END IF;
            seen_material := seen_material || material_key;
            -- A key the closed settlement's sheet does not carry has no recorded quantity to take a
            -- difference against: correcting it would invent material the branch never had.
            IF unit = 'used' THEN
                IF NOT EXISTS (SELECT 1 FROM closing_material_lines line
                    WHERE line.closing_id = NEW.closing_id AND line.kind = 'used'
                      AND line.model = line_model) THEN
                    RAISE EXCEPTION USING ERRCODE='LC021',
                        MESSAGE='The model ' || line_model || ' is not on the material sheet of this settlement';
                END IF;
            ELSE
                IF NOT EXISTS (SELECT 1 FROM closing_material_lines line
                    WHERE line.closing_id = NEW.closing_id AND line.kind = 'scrap'
                      AND line.material_id = line_material) THEN
                    RAISE EXCEPTION USING ERRCODE='LC021',
                        MESSAGE='The material ' || line_material || ' is not on the material sheet of this settlement';
                END IF;
            END IF;
        END LOOP;
    END IF;
    -- The counted cash is the drawer as the branch read it: one canonical amount and nothing
    -- else. It is not compared with the fund or with the expected cash here, because the
    -- difference of a settlement is free to be any number (S8) and the corrected difference is
    -- what a reader derives, not a value this guard could bound.
    IF NEW.payload ? 'counted_cash' THEN
        PERFORM closing_correction_amount(NEW.payload->'counted_cash', 'counted cash');
    END IF;
    IF NEW.payload ? 'commission_amount' THEN
        PERFORM closing_correction_amount(NEW.payload->'commission_amount', 'commission');
    END IF;
    -- The fund is money that stays in the branch, so it never exceeds what the drawer held
    -- at the cut: the cash counted plus the contribution the warehouse made. The same bound
    -- the closure of 034 enforces, with the same code and the same sentence.
    IF NEW.payload ? 'closing_cash' THEN
        corrected_fund := closing_correction_amount(NEW.payload->'closing_cash', 'fund');
        excess := corrected_fund - header.counted_cash - header.contributed_cash;
        IF excess > 0 THEN
            RAISE EXCEPTION USING ERRCODE='LC006',
                MESSAGE='The corrected fund exceeds the cash counted plus the contribution by '
                    || excess;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

-- The material delta of an accepted correction. It runs on the same acceptance as
-- apply_closing_correction (036) and applies the one fact that function has no field for; the four
-- kinds it owns are untouched and stay where they are. One corrected line publishes one effect of
-- kind 'materials' (S3): its unit, the one key that unit names and the delta it applied, with the
-- stock integer and the amount of money at null, so an effect is never read as the wrong unit.
--
-- An acceptance is decided once (034's decision guard) and a decided correction can never reach an
-- UPDATE again (LC013), so this function sees a proposed -> accepted transition at most once per
-- correction. The marker it sets is the provenance rule of 036's journal: the effect of a correction
-- is written while its acceptance is being applied, at the trigger depth only a trigger reaches, and
-- a hand-written effect is refused by admit_closing_correction_effect.
CREATE FUNCTION apply_closing_correction_materials() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    header branch_closings%ROWTYPE;
    entry record;
    unit text;
    line_model text;
    line_material smallint;
    corrected bigint;
    recorded numeric(12,3);
    amended numeric(12,3);
    delta bigint;
BEGIN
    IF OLD.status <> 'proposed' OR NEW.status <> 'accepted' THEN
        RETURN NULL;
    END IF;
    IF NOT (NEW.payload ? 'material_quantities') THEN
        RETURN NULL;
    END IF;
    -- apply_closing_correction already refused a correction of a settlement that is not closed
    -- and already took the per-branch advisory lock of the opener; this read only needs the state
    -- and the delivery the sheet has now.
    SELECT * INTO header FROM branch_closings WHERE id = NEW.closing_id;
    IF NOT FOUND OR header.status <> 'closed' THEN
        RETURN NULL;
    END IF;
    PERFORM set_config('luson.closing_correction', NEW.id::text, true);
    FOR entry IN SELECT jsonb_array_elements(NEW.payload->'material_quantities') AS item LOOP
        unit := entry.item->>'kind';
        line_model := NULL;
        line_material := NULL;
        IF unit = 'used' THEN
            line_model := entry.item->>'model';
        ELSE
            line_material := (entry.item->>'material_id')::smallint;
        END IF;
        -- The base is the signed count plus the deltas already accepted for this key, so a second
        -- correction states a difference against the delivery as it reads after the first one. The
        -- column stores three decimals for both units, so the arithmetic is done in thousandths and
        -- the delta is written back in the canonical form of the line's unit.
        SELECT line.counted_quantity,
               coalesce((SELECT sum(effect.material_quantity_delta)
                   FROM closing_correction_effects effect
                   WHERE effect.closing_id = NEW.closing_id AND effect.kind = 'materials'
                     AND effect.material_kind = unit
                     AND effect.material_model IS NOT DISTINCT FROM line_model
                     AND effect.material_id IS NOT DISTINCT FROM line_material), 0)
          INTO recorded, amended
        FROM closing_material_lines line
        WHERE line.closing_id = NEW.closing_id AND line.kind = unit
          AND line.model IS NOT DISTINCT FROM line_model
          AND line.material_id IS NOT DISTINCT FROM line_material;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='LC021',
                MESSAGE='The corrected material line is not on the material sheet of this settlement';
        END IF;
        corrected := ((entry.item->>'counted_quantity')::numeric(12,3) * 1000)::bigint;
        delta := corrected - (coalesce(recorded,0)::numeric * 1000)::bigint
            - (coalesce(amended,0)::numeric * 1000)::bigint;
        -- A correction that states what the sheet already delivers applies no delta: re-stating a
        -- corrected quantity cannot apply the same difference twice.
        CONTINUE WHEN delta = 0;
        INSERT INTO closing_correction_effects(correction_id, closing_id, kind, material_kind,
            material_model, material_id, material_quantity_delta)
        VALUES (NEW.id, NEW.closing_id, 'materials', unit, line_model, line_material,
            (delta::numeric / 1000)::numeric(12,3));
    END LOOP;
    PERFORM set_config('luson.closing_correction', '', true);
    RETURN NULL;
END;
$$;
-- Named to fire after apply_closing_correction, which is the function that decides the acceptance
-- and sets the marker: PostgreSQL runs the AFTER ROW triggers of one table in name order, and
-- 'apply_closing_correction' sorts before 'apply_closing_correction_materials'.
CREATE TRIGGER apply_closing_correction_materials AFTER UPDATE ON closing_corrections
FOR EACH ROW EXECUTE FUNCTION apply_closing_correction_materials();

-- The delivered quantity of one line of the material sheet (S4): what the warehouse counted plus the
-- sum of the material deltas its accepted corrections applied to that key. It is one view and never a
-- stored column, for the same reason the closure's delivered quantity is derived on read: a copy
-- could disagree with the journal that produced it. A line nobody counted delivers nothing -- null,
-- exactly as the document publishes it -- and only a correction of that key states a delivery.
CREATE VIEW closing_material_delivery AS
SELECT line.closing_id, line.kind, line.model, line.material_id, line.counted_quantity,
       CASE
           WHEN line.counted_quantity IS NULL AND correction.delta IS NULL THEN NULL
           ELSE (coalesce(line.counted_quantity,0) + coalesce(correction.delta,0))::numeric(12,3)
       END AS delivered_quantity
FROM closing_material_lines line
LEFT JOIN (
    SELECT effect.closing_id, effect.material_kind, effect.material_model, effect.material_id,
           sum(effect.material_quantity_delta) AS delta
    FROM closing_correction_effects effect
    WHERE effect.kind = 'materials'
    GROUP BY effect.closing_id, effect.material_kind, effect.material_model, effect.material_id
) correction
  ON correction.closing_id = line.closing_id
 AND correction.material_kind = line.kind
 AND correction.material_model IS NOT DISTINCT FROM line.model
 AND correction.material_id IS NOT DISTINCT FROM line.material_id;

-- The seed of the material sheet (071, itself a rewrite of 066/047/045), restated whole over the
-- view: what the branch is expected to hold at its cut is what it bought minus what its closed
-- settlements delivered, and the delivered quantity is the corrected one. Every other term of 071 is
-- kept verbatim -- the counter-documents included as they are stored, the factory return as the
-- warehouse's and never the branch's (S27 of the warranty vertical), the loans given and returned, and
-- the scrap read of 047 -- because a material correction moves the delivery and nothing else.
CREATE OR REPLACE FUNCTION seed_closing_material_lines() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM set_config('luson.closing_material_seed', NEW.id::text, true);
    -- The used pool of this branch, per model: the flows of 071 that are the branch's, as one signed
    -- sum, and only a pool that holds something is a line of the sheet.
    INSERT INTO closing_material_lines(closing_id,kind,model,expected_quantity)
    SELECT NEW.id, 'used', flow.model, sum(flow.units)
    FROM (
        -- What the branch bought before this cut, counter-documents included as they are stored:
        -- their quantity is negated, so a reversal subtracts by itself (045, 047).
        SELECT line.model AS model, sum(line.quantity) AS units
        FROM purchase_used_lines line
        JOIN purchases purchase ON purchase.id = line.purchase_id
        WHERE purchase.location_id = NEW.branch_location_id
          AND purchase.created_at < NEW.cut_at
        GROUP BY line.model
        UNION ALL
        -- Minus what its closed settlements delivered of that model: what a closed settlement
        -- delivered is in the warehouse, and the delivery is the counted quantity plus every
        -- material correction the branch accepted for that line (S4).
        SELECT sheet.model AS model, -sum(sheet.delivered_quantity) AS units
        FROM closing_material_delivery sheet
        JOIN branch_closings closing ON closing.id = sheet.closing_id
        WHERE closing.branch_location_id = NEW.branch_location_id
          AND closing.status = 'closed'
          AND sheet.kind = 'used'
          AND sheet.delivered_quantity IS NOT NULL
        GROUP BY sheet.model
        UNION ALL
        -- Minus the used batteries this branch lent before this cut: they left the pool in the
        -- hands of a client, and the loan states where it came from (S6, S17).
        SELECT loan.model AS model, -sum(loan.quantity) AS units
        FROM warranty_case_loans loan
        WHERE loan.source_location_id = NEW.branch_location_id
          AND loan.given_at < NEW.cut_at
        GROUP BY loan.model
        UNION ALL
        -- Plus the ones that came back to this branch before the same cut: a battery returned to
        -- the branch is in the pool again, so its own outflow is undone by the instant 065 stamped
        -- on the fate -- a loan kept by the client, failed or lost has no such instant to read.
        SELECT loan.model AS model, sum(loan.quantity) AS units
        FROM warranty_case_loans loan
        WHERE loan.source_location_id = NEW.branch_location_id
          AND loan.fate = 'returned'
          AND loan.fate_decided_at < NEW.cut_at
        GROUP BY loan.model
    ) flow
    GROUP BY flow.model
    HAVING sum(flow.units) > 0;
    -- The same rule for scrap, in kilograms per material, exactly as 047 and 071 state it: the
    -- weighed materials are not the pool of used batteries and this version does not touch them,
    -- beyond reading the delivered quantity the view folds.
    INSERT INTO closing_material_lines(closing_id,kind,material_id,expected_quantity)
    SELECT NEW.id, 'scrap', pending.material_id, pending.quantity
    FROM (
        SELECT coalesce(bought.material_id, delivered.material_id) AS material_id,
               coalesce(bought.kg, 0) - coalesce(delivered.kg, 0) AS quantity
        FROM (
            SELECT line.material_id AS material_id, sum(line.kg) AS kg
            FROM purchase_scrap_lines line
            JOIN purchases purchase ON purchase.id = line.purchase_id
            WHERE purchase.location_id = NEW.branch_location_id
              AND purchase.created_at < NEW.cut_at
            GROUP BY line.material_id
        ) bought
        FULL OUTER JOIN (
            SELECT sheet.material_id AS material_id, sum(sheet.delivered_quantity) AS kg
            FROM closing_material_delivery sheet
            JOIN branch_closings closing ON closing.id = sheet.closing_id
            WHERE closing.branch_location_id = NEW.branch_location_id
              AND closing.status = 'closed'
              AND sheet.kind = 'scrap'
              AND sheet.delivered_quantity IS NOT NULL
            GROUP BY sheet.material_id
        ) delivered ON delivered.material_id = bought.material_id
    ) pending
    WHERE pending.quantity > 0;
    PERFORM set_config('luson.closing_material_seed', '', true);
    RETURN NULL;
END;
$$;

-- The stock of used batteries (071), restated whole over the view: the two terms that state what a
-- closed settlement delivered read the corrected delivery, so the warehouse receives exactly what the
-- sheet published after its corrections and the branch gives up exactly the same number. Every other
-- term and the shape of the read are 071's own, and the loan guard of that version keeps calling this
-- function by name.
CREATE OR REPLACE FUNCTION used_battery_stock()
RETURNS TABLE (
    location_id smallint,
    model text,
    purchased bigint,
    factory_returns bigint,
    loans_returned bigint,
    delivered bigint,
    loans_given bigint,
    available bigint
) LANGUAGE sql AS $$
    SELECT flow.loc AS location_id, flow.code AS model,
           sum(flow.bought)::bigint AS purchased,
           sum(flow.returned)::bigint AS factory_returns,
           sum(flow.back)::bigint AS loans_returned,
           (sum(flow.out) + sum(flow.into))::bigint AS delivered,
           sum(flow.lent)::bigint AS loans_given,
           (sum(flow.bought) + sum(flow.returned) + sum(flow.back) + sum(flow.into)
             - sum(flow.out) - sum(flow.lent))::bigint AS available
    FROM (
        -- What each location bought of a model, counter-documents included as they are stored: their
        -- quantity is negated, so a reversal subtracts by itself and no document is filtered out.
        SELECT purchase.location_id AS loc, upper(btrim(line.model)) AS code,
               line.quantity AS bought, 0::bigint AS returned, 0::bigint AS back,
               0::bigint AS out, 0::bigint AS into, 0::bigint AS lent
        FROM purchase_used_lines line
        JOIN purchases purchase ON purchase.id = line.purchase_id
        UNION ALL
        -- What the factory refused and sent back to the used pool: the warehouse's, because the
        -- warehouse shipped the battery and the warehouse receives it (S11, S27). A claim states no
        -- quantity and is the one battery it is about (065), exactly as 066 reads it.
        SELECT 1::smallint AS loc, upper(btrim(entry.model)) AS code,
               0::bigint AS bought, coalesce(case_row.quantity, 1)::bigint AS returned,
               0::bigint AS back, 0::bigint AS out, 0::bigint AS into, 0::bigint AS lent
        FROM warranty_cases case_row
        JOIN catalog_variants variant ON variant.id = case_row.variant_id
        JOIN catalog_entries entry ON entry.id = variant.catalog_entry_id
        WHERE case_row.verdict = 'not_covered'
          AND case_row.reported_destination = 'stock'
          AND upper(btrim(entry.model)) ~ '^[A-Z0-9][A-Z0-9 .,_/-]{0,39}$'
        UNION ALL
        -- What each closed settlement delivered of a used line -- the counted quantity plus every
        -- material correction the branch accepted for it (S4): the branch delivered it, so it leaves
        -- the branch...
        SELECT closing.branch_location_id AS loc, upper(btrim(sheet.model)) AS code,
               0::bigint AS bought, 0::bigint AS returned, 0::bigint AS back,
               sheet.delivered_quantity::bigint AS out, 0::bigint AS into, 0::bigint AS lent
        FROM closing_material_delivery sheet
        JOIN branch_closings closing ON closing.id = sheet.closing_id
        WHERE closing.status = 'closed' AND sheet.kind = 'used'
          AND sheet.delivered_quantity > 0
        UNION ALL
        -- ...and enters the warehouse, with the same delivered quantity: one delivery moves the units
        -- between the two rows and never states two different numbers (S24).
        SELECT 1::smallint AS loc, upper(btrim(sheet.model)) AS code,
               0::bigint AS bought, 0::bigint AS returned, 0::bigint AS back,
               0::bigint AS out, sheet.delivered_quantity::bigint AS into, 0::bigint AS lent
        FROM closing_material_delivery sheet
        JOIN branch_closings closing ON closing.id = sheet.closing_id
        WHERE closing.status = 'closed' AND sheet.kind = 'used'
          AND sheet.delivered_quantity > 0
        UNION ALL
        -- What each location lent, and what came back to it: the same battery crosses the sum twice,
        -- and only the fate 065 dates as `returned` is a battery in the location again (S17).
        SELECT loan.source_location_id AS loc, upper(btrim(loan.model)) AS code,
               0::bigint AS bought, 0::bigint AS returned, 0::bigint AS back,
               0::bigint AS out, 0::bigint AS into, loan.quantity AS lent
        FROM warranty_case_loans loan
        UNION ALL
        SELECT loan.source_location_id AS loc, upper(btrim(loan.model)) AS code,
               0::bigint AS bought, 0::bigint AS returned, loan.quantity AS back,
               0::bigint AS out, 0::bigint AS into, 0::bigint AS lent
        FROM warranty_case_loans loan
        WHERE loan.fate = 'returned'
    ) flow
    GROUP BY flow.loc, flow.code
$$;

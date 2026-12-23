-- Cheque as the third counterside payment of a sale: "quiero que ahora modifiques una y que
-- sean solamente. EFECTIVO, TRANSFERENCIA y CHEQUE". QR leaves the whole vertical and the
-- cheque takes its place as the fourth amount and the label of a sale. The sale still admits
-- four payment columns -- cash, card, transfer and cheque -- so a document can be settled
-- partly in cash and partly by cheque, and the four amounts still close against the total
-- exactly.
--
-- 001-096 are already applied and their checksums recorded, so every one of those files is
-- left exactly as it is. This migration changes the sale header, the settlement's fourth
-- total and the two functions whose bodies read those columns, whole, because a checksummed
-- migration cannot be edited in place. The generated label is rebuilt over the four amounts
-- with the vocabulary cash|card|transfer|cheque|mixed: card stays valid-but-unoffered as it
-- was, and 'qr' is gone. The bounds, the nonzero rule and the exact-sum constraint are
-- restated over the four amount columns with the new column's own name.
--
-- Backfill: the new cheque_amount is added NOT NULL DEFAULT 0, every existing value of
-- qr_amount is carried over into it, and then qr_amount leaves. The immutability guard of
-- 025 is disabled only for that one UPDATE and enabled again before this transaction can
-- commit, exactly the window 027 used to backfill the method amounts. No historical sale is
-- reclassified and branch_closings.qr_total keeps every value under its new name.

-- 1. The sale header speaks cheque. The label depends on the amount columns, so it leaves
-- before they move; the settlement constraints are rebuilt over the new four amounts.
ALTER TABLE sales DROP COLUMN payment_method;
ALTER TABLE sales DROP CONSTRAINT sales_payments_nonzero;
ALTER TABLE sales DROP CONSTRAINT sales_payments_total;
ALTER TABLE sales DROP CONSTRAINT sales_qr_amount_bounded;
ALTER TABLE sales DROP CONSTRAINT sales_cash_amount_bounded;
ALTER TABLE sales DROP CONSTRAINT sales_card_amount_bounded;
ALTER TABLE sales DROP CONSTRAINT sales_transfer_amount_bounded;

-- 2. The fourth amount, added with the honest zero of a sale that never used it, and every
-- recorded qr_amount value carried over before the old column is dropped.
ALTER TABLE sales ADD COLUMN cheque_amount numeric(12,2) NOT NULL DEFAULT 0;
ALTER TABLE sales DISABLE TRIGGER protect_sales;
UPDATE sales SET cheque_amount = qr_amount;
ALTER TABLE sales ENABLE TRIGGER protect_sales;
ALTER TABLE sales DROP COLUMN qr_amount;

-- 3. The settlement rules restated over the four amounts: no method holds a negative or NaN
-- amount, at least one method actually paid, and the four amounts close against the total
-- exactly. The new amount's bound names cheque.
ALTER TABLE sales ADD CONSTRAINT sales_cash_amount_bounded
CHECK (cash_amount >= 0 AND cash_amount <> 'NaN'::numeric);
ALTER TABLE sales ADD CONSTRAINT sales_card_amount_bounded
CHECK (card_amount >= 0 AND card_amount <> 'NaN'::numeric);
ALTER TABLE sales ADD CONSTRAINT sales_transfer_amount_bounded
CHECK (transfer_amount >= 0 AND transfer_amount <> 'NaN'::numeric);
ALTER TABLE sales ADD CONSTRAINT sales_cheque_amount_bounded
CHECK (cheque_amount >= 0 AND cheque_amount <> 'NaN'::numeric);
ALTER TABLE sales ADD CONSTRAINT sales_payments_nonzero
CHECK (cash_amount > 0 OR card_amount > 0 OR transfer_amount > 0 OR cheque_amount > 0);
ALTER TABLE sales ADD CONSTRAINT sales_payments_total
CHECK (cash_amount + card_amount + transfer_amount + cheque_amount = total);

-- 4. The label is derived by the database again over four amounts: 'mixed' when more than
-- one method paid with, otherwise cash, card, transfer or cheque. A client can read it,
-- filter by it and print it, but never write it.
ALTER TABLE sales ADD COLUMN payment_method text GENERATED ALWAYS AS (
    CASE
        WHEN (cash_amount > 0)::int + (card_amount > 0)::int + (transfer_amount > 0)::int + (cheque_amount > 0)::int > 1 THEN 'mixed'
        WHEN cash_amount > 0 THEN 'cash'
        WHEN card_amount > 0 THEN 'card'
        WHEN transfer_amount > 0 THEN 'transfer'
        ELSE 'cheque'
    END) STORED;

-- 5. The settlement's fourth reported total changes name with its values: qr_total becomes
-- cheque_total and its non-negative check follows it.
ALTER TABLE branch_closings RENAME COLUMN qr_total TO cheque_total;
ALTER TABLE branch_closings RENAME CONSTRAINT branch_closings_qr_total_check TO branch_closings_cheque_total_check;

-- 6. The offer of the settlement reports the cheque amount on its own. This is 064's
-- record_branch_closing_offer, redefined whole because 064 is applied and checksummed: the
-- period totals, the battery commission base, the frozen rate, the single rounding and the
-- immutability of the offer are unchanged, and the only difference is that cheque_total is
-- the cheque sum of the same window and the same sales. The cheque is reported beside the
-- cash, never added to it: the drawer only holds what was collected in cash.
CREATE OR REPLACE FUNCTION record_branch_closing_offer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    sold numeric(12,2);
    commission_sold numeric(12,2);
    payments record;
BEGIN
    IF NEW.status <> 'proposed' OR OLD.status = 'proposed' THEN
        RETURN NEW;
    END IF;
    IF NEW.commission_rate_percent IS NULL THEN
        RAISE EXCEPTION USING ERRCODE='LC003',
            MESSAGE='The branch has no commission rate configured';
    END IF;
    SELECT coalesce(sum(line.subtotal),0) INTO sold
    FROM sale_lines line
    JOIN sales sale ON sale.id = line.sale_id
    WHERE sale.branch_location_id = NEW.branch_location_id
      AND sale.created_at >= NEW.period_start
      AND sale.created_at < NEW.cut_at;
    SELECT coalesce(sum(line.subtotal),0) INTO commission_sold
    FROM sale_lines line
    JOIN sales sale ON sale.id = line.sale_id
    JOIN catalog_variants variant ON variant.id = line.variant_id
    JOIN catalog_entries entry ON entry.id = variant.catalog_entry_id
    WHERE sale.branch_location_id = NEW.branch_location_id
      AND sale.created_at >= NEW.period_start
      AND sale.created_at < NEW.cut_at
      AND entry.kind = 'battery';
    SELECT coalesce(sum(sale.cash_amount),0) AS cash,
           coalesce(sum(sale.card_amount),0) AS card,
           coalesce(sum(sale.transfer_amount),0) AS transfer,
           coalesce(sum(sale.cheque_amount),0) AS cheque
    INTO payments
    FROM sales sale
    WHERE sale.branch_location_id = NEW.branch_location_id
      AND sale.created_at >= NEW.period_start
      AND sale.created_at < NEW.cut_at;
    NEW.sales_total := sold;
    NEW.cash_sales := payments.cash;
    NEW.card_total := payments.card;
    NEW.transfer_total := payments.transfer;
    NEW.cheque_total := payments.cheque;
    NEW.commission_base := commission_sold;
    NEW.commission_amount := round(commission_sold * NEW.commission_rate_percent / 100, 2);
    RETURN NEW;
END;
$$;

-- 7. The transition and immutability guard of the settlement reads cheque_total. This is
-- 044's admit_branch_closing_transition, redefined whole because 044 is applied and
-- checksummed: every transition, lock, draft rule, offer freeze and closure instant is
-- unchanged, and the only difference is that the fourth reported total is cheque_total.
CREATE OR REPLACE FUNCTION admit_branch_closing_transition() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    configured numeric(5,2);
    latest record;
    pending integer;
    excess numeric(12,2);
BEGIN
    IF TG_OP = 'DELETE' THEN
        RAISE EXCEPTION USING ERRCODE='LC005',
            MESSAGE='Account settlements are never deleted';
    END IF;
    IF OLD.status = 'closed' THEN
        RAISE EXCEPTION USING ERRCODE='LC005',
            MESSAGE='A closed account settlement is not reopened; correct it';
    END IF;
    -- The identity is frozen at open: where and when the settlement settled, who opened
    -- it and the cash it inherited. (Its own id is an always-generated identity column,
    -- which PostgreSQL refuses to rewrite before any guard runs.)
    IF NEW.branch_location_id <> OLD.branch_location_id
       OR NEW.period_start <> OLD.period_start
       OR NEW.cut_at <> OLD.cut_at
       OR NEW.opened_by_account_id <> OLD.opened_by_account_id
       OR NEW.opening_cash <> OLD.opening_cash THEN
        RAISE EXCEPTION USING ERRCODE='LC005',
            MESSAGE='The identity of an account settlement is frozen at open';
    END IF;
    -- The closure instant is taken by this guard below, never by a caller.
    IF NEW.closed_at IS DISTINCT FROM OLD.closed_at THEN
        RAISE EXCEPTION USING ERRCODE='LC005',
            MESSAGE='The closure instant belongs to the closure';
    END IF;
    -- The fund never exceeds the drawer the admin declares: the cash counted plus the
    -- contribution. Checked on every live write, so the admin gets this message while
    -- typing instead of a bare constraint violation from the row CHECK.
    IF NEW.counted_cash IS NOT NULL AND NEW.closing_cash IS NOT NULL
       AND NEW.closing_cash - NEW.counted_cash - NEW.contributed_cash > 0 THEN
        RAISE EXCEPTION USING ERRCODE='LC006',
            MESSAGE='The fund left behind exceeds the cash counted plus the contribution by '
                || (NEW.closing_cash - NEW.counted_cash - NEW.contributed_cash);
    END IF;
    -- "Guardar y salir": while the settlement is open or rejected the admin may persist
    -- a draft of the money it typed and of its observation, and nothing else. The
    -- draftable fields are exactly cash_sales, cash_expenses, counted_cash,
    -- contributed_cash, closing_cash and observation: they are drafts because until the
    -- closure they are the admin's own reading of the branch, not a fact of the period.
    -- cash_sales is the only one that stops being a draft: 035 overwrites it at the
    -- proposal with the sum of the sale payments of the window, and from then on the
    -- offer rule below freezes it (R1-001).
    -- A proposed settlement is not editable at all, because the branch is deciding that
    -- very offer; the period totals and the commission rate are never drafts.
    IF NEW.status = OLD.status THEN
        IF OLD.status NOT IN ('open','rejected') THEN
            RAISE EXCEPTION USING ERRCODE='LC005',
                MESSAGE='Only an open or a rejected settlement is drafted';
        END IF;
        IF NEW.sales_total <> OLD.sales_total
           OR NEW.commission_amount <> OLD.commission_amount
           OR NEW.card_total <> OLD.card_total
           OR NEW.transfer_total <> OLD.transfer_total
           OR NEW.cheque_total <> OLD.cheque_total
           OR NEW.commission_rate_percent IS DISTINCT FROM OLD.commission_rate_percent THEN
            RAISE EXCEPTION USING ERRCODE='LC005',
                MESSAGE='The period totals and the commission rate are not drafts';
        END IF;
        RETURN NEW;
    END IF;
    IF NOT (
        (OLD.status = 'open' AND NEW.status = 'proposed')
        OR (OLD.status = 'proposed' AND NEW.status = 'rejected')
        OR (OLD.status = 'rejected' AND NEW.status = 'proposed')
        OR (OLD.status = 'proposed' AND NEW.status = 'closed')
    ) THEN
        RAISE EXCEPTION USING ERRCODE='LC005',
            MESSAGE='Unsupported account settlement transition';
    END IF;
    -- R1-001: the offer -- the five totals and the commission they pay -- is recorded
    -- when the settlement is proposed (035 computes it) and never rewritten afterwards.
    -- Neither a rejection nor the closure touches it: the branch is shown, decides and
    -- closes exactly the numbers the database recorded.
    IF NEW.status <> 'proposed'
       AND (NEW.sales_total <> OLD.sales_total
            OR NEW.cash_sales <> OLD.cash_sales
            OR NEW.commission_amount <> OLD.commission_amount
            OR NEW.card_total <> OLD.card_total
            OR NEW.transfer_total <> OLD.transfer_total
            OR NEW.cheque_total <> OLD.cheque_total) THEN
        RAISE EXCEPTION USING ERRCODE='LC005',
            MESSAGE='The offer of a settlement is recorded when it is proposed';
    END IF;
    IF NEW.status = 'proposed' THEN
        -- The rate is a fact of the proposal (S6): it is read from branch_settings when
        -- the warehouse proposes, and frozen from then on, so changing the configured
        -- rate never alters a proposed or a closed settlement.
        SELECT commission_rate_percent INTO configured FROM branch_settings
        WHERE branch_location_id = NEW.branch_location_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='LC003',
                MESSAGE='The branch has no commission rate configured';
        END IF;
        NEW.commission_rate_percent := configured;
        -- R3-001: a branch can never be offered a settlement whose count is incomplete.
        -- The refusal names the pending variant, exactly like the closure one does, so
        -- the admin knows which line of the count sheet is missing.
        SELECT variant_id INTO pending FROM closing_count_lines
        WHERE closing_id = OLD.id AND counted_quantity IS NULL ORDER BY variant_id LIMIT 1;
        IF pending IS NOT NULL THEN
            RAISE EXCEPTION USING ERRCODE='LC019',
                MESSAGE='Variant ' || pending || ' has no counted quantity';
        END IF;
        -- The offer is a round of the proposal (S14, S15): proposing opens one, so a
        -- settlement is never offered without the version that states it, and it can
        -- always be rejected because there is always a round to reject (R4-003).
        SELECT round, decision INTO latest FROM closing_proposals
        WHERE closing_id = OLD.id ORDER BY round DESC LIMIT 1;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='LC016',
                MESSAGE='The settlement has no proposal round to offer';
        END IF;
        IF latest.decision IS NOT NULL THEN
            RAISE EXCEPTION USING ERRCODE='LC016',
                MESSAGE='Proposal round ' || latest.round || ' is already decided';
        END IF;
    ELSIF NEW.commission_rate_percent IS DISTINCT FROM OLD.commission_rate_percent THEN
        RAISE EXCEPTION USING ERRCODE='LC005',
            MESSAGE='The commission rate is frozen when the settlement is proposed';
    END IF;
    -- The branch decides on the numbers it was shown: once proposed, the drawer fields
    -- are the offer, and closing or rejecting must apply exactly that offer. They are
    -- draftable only while the warehouse holds the settlement.
    IF OLD.status = 'proposed' AND NEW.status IN ('rejected','closed') THEN
        IF NEW.cash_sales IS DISTINCT FROM OLD.cash_sales
           OR NEW.cash_expenses IS DISTINCT FROM OLD.cash_expenses
           OR NEW.counted_cash IS DISTINCT FROM OLD.counted_cash
           OR NEW.contributed_cash IS DISTINCT FROM OLD.contributed_cash
           OR NEW.closing_cash IS DISTINCT FROM OLD.closing_cash
           OR NEW.purchase_fund_counted IS DISTINCT FROM OLD.purchase_fund_counted
           OR NEW.purchase_fund_cash IS DISTINCT FROM OLD.purchase_fund_cash
           OR NEW.observation IS DISTINCT FROM OLD.observation THEN
            RAISE EXCEPTION USING ERRCODE='LC005',
                MESSAGE='The drawer of a proposed settlement is the offer the branch decides';
        END IF;
    END IF;
    -- R4-003: a rejection is the branch's answer to a round, so the latest round must
    -- itself be rejected. A header-only update can never bypass an accepted round, and
    -- it can never return a settlement to the warehouse that the branch did not refuse.
    IF NEW.status = 'rejected' THEN
        SELECT round, decision INTO latest FROM closing_proposals
        WHERE closing_id = OLD.id ORDER BY round DESC LIMIT 1;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='LC016',
                MESSAGE='The settlement has no proposal round to reject';
        END IF;
        IF latest.decision IS DISTINCT FROM 'rejected' THEN
            RAISE EXCEPTION USING ERRCODE='LC016',
                MESSAGE='Proposal round ' || latest.round || ' is not rejected';
        END IF;
    END IF;
    -- Only an accepted round closes a settlement (S14): nothing is applied by an offer
    -- the branch has not accepted, and nothing closes over an undecided one.
    IF NEW.status = 'closed' THEN
        IF EXISTS (SELECT 1 FROM closing_proposals
            WHERE closing_id=OLD.id AND decision IS NULL) THEN
            RAISE EXCEPTION USING ERRCODE='LC016',
                MESSAGE='A proposal round is still undecided';
        END IF;
        SELECT round, decision INTO latest FROM closing_proposals
        WHERE closing_id=OLD.id ORDER BY round DESC LIMIT 1;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='LC016',
                MESSAGE='The settlement has no proposal round to accept';
        END IF;
        IF latest.decision <> 'accepted' THEN
            RAISE EXCEPTION USING ERRCODE='LC016',
                MESSAGE='Proposal round ' || latest.round || ' was rejected, not accepted';
        END IF;
    END IF;
    -- The closure instant is the database's, taken by this BEFORE trigger: an AFTER
    -- trigger writes it too late, and re-writing the row it watches re-enters this
    -- very guard with a closed OLD row and refuses every closure. The ledger rows of
    -- the closure are written by 035, which applies them under this same lock.
    IF NEW.status = 'closed' THEN
        -- A closure always states the money it counted, the contribution the warehouse
        -- made and the fund it leaves, and the fund never exceeds the drawer: the cash
        -- counted plus the contribution.
        IF NEW.counted_cash IS NULL OR NEW.closing_cash IS NULL THEN
            RAISE EXCEPTION USING ERRCODE='LC006',
                MESSAGE='A closure states the cash counted and the fund left behind';
        END IF;
        excess := NEW.closing_cash - NEW.counted_cash - NEW.contributed_cash;
        IF excess > 0 THEN
            RAISE EXCEPTION USING ERRCODE='LC006',
                MESSAGE='The fund left behind exceeds the cash counted plus the contribution by '
                    || excess;
        END IF;
        PERFORM pg_advisory_xact_lock(340251, NEW.branch_location_id::integer);
        NEW.closed_at := now();
    END IF;
    RETURN NEW;
END;
$$;

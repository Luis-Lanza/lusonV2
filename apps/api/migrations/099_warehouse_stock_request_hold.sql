-- Warehouse stock request hold (S1, S5, S6, S8): a branch that requests stock from the
-- Almacén reserves it at request creation while the request is still pending. The
-- direction is exactly kind='request_stock' with origin_location_id=1; the schema CHECK
-- of 015 already ties that direction to destination_location_id=creator_location_id and
-- approver_location_id=1. Every other direction keeps its existing timing: pending
-- send_to_warehouse and branch-to-branch request_stock own no allocations until approval,
-- and direct_shipment is created approved and reserves at creation.
--
-- 001-098 are applied and checksummed, so this migration is additive and edits no
-- historical file: it replaces the latest definitions of check_transfer_final_request()
-- and admit_transfer_decision() from 009 (the established way 009/010 replaced earlier
-- versions), keeping their triggers and every existing lifecycle arm. The new
-- release_pending_transfer_hold() helper is private to the header transition.
--
-- The pending hold is admitted only in that direction and only with symmetric coverage:
-- a pending request of the direction that owns any allocation must own exactly one active
-- allocation per item, matching the immutable item quantity and origin, with no release
-- or consumption marker. Any other pending, rejected or unapproved-cancelled request owns
-- no active allocations, and the existing 'Requests without approval cannot own
-- allocation history' refusal still applies to them. Rejected and unapproved-cancelled
-- requests of the hold direction keep their own released allocation history when there
-- was a hold, and own none when there was not (a legacy pending request). The existing
-- status-agnostic check_transfer_owned_balance() invariant still requires
-- reserved >= SUM(active allocations), now including the deliberate pending hold.
--
-- S5/S6 release is enforced by the schema, not left to the caller: rejecting a pending
-- hold (pending -> rejected) or cancelling one (pending -> cancelled) lowers the origin's
-- reserved by every allocated quantity, marks the request's own allocations released at
-- the transition timestamp with no physical stock movement, and sets the status. Because
-- the header statement lock holds the global advisory lock (714025,1) before the row
-- guard runs, the helper locks the source balances in ascending variant order under that
-- same invariant. The Go layer (T2) therefore needs only the status transition for
-- reject/cancel; it must not write balances or allocation release markers itself.
-- Approval (pending -> approved) is unchanged in SQL and does not reserve again or insert
-- a second allocation: it confirms the request's existing complete active set. Creation
-- (S2) must insert the pending header, its items, its complete active allocation set and
-- raise the origin's reserved by each item's quantity in one transaction before commit.
-- Dispatch still consumes active allocations and moves physical stock, receipt still
-- credits the destination, and approved cancellation still releases through its original
-- arm. The frozen-branch guards of 035 and 041 are untouched and not weakened.

CREATE OR REPLACE FUNCTION release_pending_transfer_hold(request_key bigint, source_id smallint,
    release_time timestamptz) RETURNS void LANGUAGE plpgsql AS $$
DECLARE allocation record;
BEGIN
    -- Only the header transition trigger may release a pending hold; a direct call has
    -- trigger depth zero and must not move a balance or allocation marker.
    IF pg_trigger_depth()<>1 THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Pending hold release belongs to a header transition';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM transfer_request_allocations WHERE request_id=request_key) THEN
        RETURN;
    END IF;
    IF EXISTS (
        SELECT 1 FROM transfer_request_items i LEFT JOIN transfer_request_allocations a USING(request_id,variant_id)
        WHERE i.request_id=request_key AND (a.request_id IS NULL OR a.quantity<>i.quantity
            OR a.origin_location_id<>source_id OR a.consumed_at IS NOT NULL OR a.released_at IS NOT NULL)
    ) THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Pending hold requires one active owned allocation per item';
    END IF;
    -- The statement trigger already holds (714025,1); lock source rows in variant order.
    PERFORM b.variant_id FROM inventory_balances b JOIN transfer_request_allocations a ON a.variant_id=b.variant_id
    WHERE a.request_id=request_key AND b.location_id=source_id ORDER BY b.variant_id FOR UPDATE OF b;
    FOR allocation IN SELECT * FROM transfer_request_allocations WHERE request_id=request_key ORDER BY variant_id LOOP
        UPDATE inventory_balances SET reserved=reserved-allocation.quantity
        WHERE location_id=source_id AND variant_id=allocation.variant_id AND reserved>=allocation.quantity;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Pending hold requires covered source reservations';
        END IF;
    END LOOP;
    UPDATE transfer_request_allocations SET released_at=release_time WHERE request_id=request_key;
END;
$$;

-- Preserve all existing approval/dispatch/receipt/cancellation effects and own the new
-- pending hold release too, so direct SQL cannot commit a header-only rejection or
-- cancellation that strands reserved stock or orphaned allocation history.
CREATE OR REPLACE FUNCTION admit_transfer_decision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE allocation record; receipt_line record;
BEGIN
    IF OLD.status IN ('pending','approved') AND NEW.status='cancelled' THEN
        IF (to_jsonb(NEW)-ARRAY['status','cancellation_location_id','cancelled_at'])
           IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','cancellation_location_id','cancelled_at'])
           OR (NEW.cancellation_location_id IS NOT NULL AND NEW.cancellation_location_id<>OLD.creator_location_id)
           OR (NEW.cancelled_at IS NOT NULL AND NEW.cancelled_at<>statement_timestamp()) THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Cancellation metadata must be server derived';
        END IF;
        NEW.cancellation_location_id:=OLD.creator_location_id;
        NEW.cancelled_at:=statement_timestamp();
        IF OLD.status='approved' THEN
            IF EXISTS (
                SELECT 1 FROM transfer_request_items i LEFT JOIN transfer_request_allocations a USING(request_id,variant_id)
                WHERE i.request_id=OLD.id AND (a.request_id IS NULL OR a.quantity<>i.quantity
                    OR a.origin_location_id<>OLD.origin_location_id OR a.consumed_at IS NOT NULL OR a.released_at IS NOT NULL)
            ) THEN
                RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Cancellation requires every active owned allocation';
            END IF;
            PERFORM b.variant_id FROM inventory_balances b JOIN transfer_request_allocations a ON a.variant_id=b.variant_id
            WHERE a.request_id=OLD.id AND b.location_id=OLD.origin_location_id ORDER BY b.variant_id FOR UPDATE OF b;
            FOR allocation IN SELECT * FROM transfer_request_allocations WHERE request_id=OLD.id ORDER BY variant_id LOOP
                UPDATE inventory_balances SET reserved=reserved-allocation.quantity
                WHERE location_id=OLD.origin_location_id AND variant_id=allocation.variant_id AND reserved>=allocation.quantity;
                IF NOT FOUND THEN
                    RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Cancellation requires covered source reservations';
                END IF;
            END LOOP;
            UPDATE transfer_request_allocations SET released_at=NEW.cancelled_at WHERE request_id=OLD.id;
        ELSIF OLD.kind='request_stock' AND OLD.origin_location_id=1 THEN
            PERFORM release_pending_transfer_hold(OLD.id,OLD.origin_location_id,NEW.cancelled_at);
        END IF;
        RETURN NEW;
    END IF;
    IF OLD.status='pending' AND NEW.status IN ('approved','rejected') THEN
        IF (to_jsonb(NEW)-ARRAY['status','decision_location_id','decided_at'])
           IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','decision_location_id','decided_at'])
           OR (NEW.decision_location_id IS NOT NULL AND NEW.decision_location_id<>OLD.approver_location_id)
           OR (NEW.decided_at IS NOT NULL AND NEW.decided_at<>statement_timestamp()) THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Decision metadata must be server derived';
        END IF;
        NEW.decision_location_id:=OLD.approver_location_id;
        NEW.decided_at:=statement_timestamp();
        IF NEW.status='rejected' AND OLD.kind='request_stock' AND OLD.origin_location_id=1 THEN
            PERFORM release_pending_transfer_hold(OLD.id,OLD.origin_location_id,NEW.decided_at);
        END IF;
        RETURN NEW;
    END IF;
    IF OLD.status='in_transit' AND NEW.status='received' THEN
        IF (to_jsonb(NEW)-ARRAY['status','receipt_location_id','received_at'])
           IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','receipt_location_id','received_at'])
           OR (NEW.receipt_location_id IS NOT NULL AND NEW.receipt_location_id<>OLD.destination_location_id)
           OR (NEW.received_at IS NOT NULL AND NEW.received_at<>statement_timestamp()) THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Receipt metadata must be server derived';
        END IF;
        PERFORM check_transfer_receipt_payload(OLD.id);
        PERFORM b.variant_id FROM inventory_balances b JOIN transfer_receipt_lines l ON l.variant_id=b.variant_id
        WHERE l.request_id=OLD.id AND l.expected_quantity>0 AND b.location_id=OLD.destination_location_id
        ORDER BY b.variant_id FOR UPDATE OF b;
        IF EXISTS (
            SELECT 1 FROM transfer_receipt_lines l LEFT JOIN inventory_balances b
            ON b.variant_id=l.variant_id AND b.location_id=OLD.destination_location_id
            WHERE l.request_id=OLD.id AND l.expected_quantity>0
            AND (b.variant_id IS NULL OR b.existing>9223372036854775807-l.available_quantity)
        ) THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Receipt destination balance would overflow';
        END IF;
        NEW.receipt_location_id:=OLD.destination_location_id;
        NEW.received_at:=statement_timestamp();
        FOR receipt_line IN SELECT * FROM transfer_receipt_lines WHERE request_id=OLD.id ORDER BY variant_id LOOP
            IF receipt_line.available_quantity>0 THEN
                UPDATE inventory_balances SET existing=existing+receipt_line.available_quantity
                WHERE location_id=OLD.destination_location_id AND variant_id=receipt_line.variant_id;
            END IF;
            IF receipt_line.actual_quantity<>receipt_line.expected_quantity THEN
                INSERT INTO transfer_receipt_exceptions(request_id,variant_id,kind,quantity)
                VALUES(OLD.id,receipt_line.variant_id,
                    CASE WHEN receipt_line.expected_quantity=0 THEN 'unexpected'
                    WHEN receipt_line.actual_quantity<receipt_line.expected_quantity THEN 'shortage' ELSE 'excess' END,
                    CASE WHEN receipt_line.expected_quantity=0 THEN receipt_line.actual_quantity
                    ELSE abs(receipt_line.actual_quantity-receipt_line.expected_quantity) END);
            END IF;
        END LOOP;
        RETURN NEW;
    END IF;
    IF OLD.status<>'approved' OR NEW.status<>'in_transit'
       OR (to_jsonb(NEW)-ARRAY['status','dispatch_location_id','dispatched_at'])
          IS DISTINCT FROM (to_jsonb(OLD)-ARRAY['status','dispatch_location_id','dispatched_at'])
       OR (NEW.dispatch_location_id IS NOT NULL AND NEW.dispatch_location_id<>OLD.origin_location_id)
       OR (NEW.dispatched_at IS NOT NULL AND NEW.dispatched_at<>statement_timestamp()) THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Only immutable lifecycle transitions are admitted';
    END IF;
    IF EXISTS (
        SELECT 1 FROM transfer_request_items i LEFT JOIN transfer_request_allocations a USING(request_id,variant_id)
        WHERE i.request_id=OLD.id AND (a.request_id IS NULL OR a.quantity<>i.quantity
            OR a.origin_location_id<>OLD.origin_location_id OR a.consumed_at IS NOT NULL OR a.released_at IS NOT NULL)
    ) THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Dispatch requires every active owned allocation';
    END IF;
    PERFORM b.variant_id FROM inventory_balances b JOIN transfer_request_allocations a ON a.variant_id=b.variant_id
    WHERE a.request_id=OLD.id AND b.location_id=OLD.origin_location_id ORDER BY b.variant_id FOR UPDATE OF b;
    NEW.dispatch_location_id:=OLD.origin_location_id;
    NEW.dispatched_at:=statement_timestamp();
    FOR allocation IN SELECT * FROM transfer_request_allocations WHERE request_id=OLD.id ORDER BY variant_id LOOP
        UPDATE inventory_balances SET existing=existing-allocation.quantity,reserved=reserved-allocation.quantity
        WHERE location_id=OLD.origin_location_id AND variant_id=allocation.variant_id
            AND existing>=allocation.quantity AND reserved>=allocation.quantity;
        IF NOT FOUND THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Dispatch requires covered source stock';
        END IF;
    END LOOP;
    UPDATE transfer_request_allocations SET consumed_at=NEW.dispatched_at WHERE request_id=OLD.id;
    RETURN NEW;
END;
$$;

-- Final ownership admission: approved/in_transit/received and approved-cancelled keep the
-- exact lifecycle check; the pending hold direction may own one active allocation per item
-- while pending, one released allocation per item after rejection or unapproved
-- cancellation, and still owns no active allocations for every other approval-less
-- request. The owned-balance invariant is enforced below for every allocation of the
-- request, including the deliberate pending hold.
CREATE OR REPLACE FUNCTION check_transfer_final_request() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE request_key bigint; outcome text; source_id smallint; request_kind text; item_id integer;
        dispatch_time timestamptz; release_time timestamptz; decision_time timestamptz;
BEGIN
    IF TG_TABLE_NAME='transfer_requests' THEN request_key:=NEW.id; ELSE request_key:=NEW.request_id; END IF;
    SELECT status,origin_location_id,kind,dispatched_at,cancelled_at,decided_at
    INTO outcome,source_id,request_kind,dispatch_time,release_time,decision_time
    FROM transfer_requests WHERE id=request_key;
    IF outcome IN ('approved','in_transit','received') OR (outcome='cancelled' AND decision_time IS NOT NULL) THEN
        IF EXISTS (
            SELECT 1 FROM transfer_request_items i LEFT JOIN transfer_request_allocations a USING(request_id,variant_id)
            WHERE i.request_id=request_key AND (a.request_id IS NULL OR a.quantity<>i.quantity
                OR a.origin_location_id<>source_id OR a.consumed_at IS DISTINCT FROM dispatch_time
                OR a.released_at IS DISTINCT FROM CASE WHEN outcome='cancelled' THEN release_time ELSE NULL END)
        ) THEN
            RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Lifecycle allocation history must match every item';
        END IF;
    ELSIF outcome='pending' AND request_kind='request_stock' AND source_id=1 THEN
        IF EXISTS (SELECT 1 FROM transfer_request_allocations WHERE request_id=request_key) THEN
            IF EXISTS (
                SELECT 1 FROM transfer_request_items i LEFT JOIN transfer_request_allocations a USING(request_id,variant_id)
                WHERE i.request_id=request_key AND (a.request_id IS NULL OR a.quantity<>i.quantity
                    OR a.origin_location_id<>source_id OR a.consumed_at IS NOT NULL OR a.released_at IS NOT NULL)
            ) THEN
                RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Pending hold requires one active owned allocation per item';
            END IF;
        END IF;
    ELSIF outcome='rejected' AND request_kind='request_stock' AND source_id=1 AND decision_time IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM transfer_request_allocations WHERE request_id=request_key) THEN
            IF EXISTS (
                SELECT 1 FROM transfer_request_items i LEFT JOIN transfer_request_allocations a USING(request_id,variant_id)
                WHERE i.request_id=request_key AND (a.request_id IS NULL OR a.quantity<>i.quantity
                    OR a.origin_location_id<>source_id OR a.consumed_at IS NOT NULL
                    OR a.released_at IS DISTINCT FROM decision_time)
            ) THEN
                RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Rejected pending hold requires complete released allocation history';
            END IF;
        END IF;
    ELSIF outcome='cancelled' AND decision_time IS NULL
          AND request_kind='request_stock' AND source_id=1 THEN
        IF EXISTS (SELECT 1 FROM transfer_request_allocations WHERE request_id=request_key) THEN
            IF release_time IS NULL OR EXISTS (
                SELECT 1 FROM transfer_request_items i LEFT JOIN transfer_request_allocations a USING(request_id,variant_id)
                WHERE i.request_id=request_key AND (a.request_id IS NULL OR a.quantity<>i.quantity
                    OR a.origin_location_id<>source_id OR a.consumed_at IS NOT NULL
                    OR a.released_at IS DISTINCT FROM release_time)
            ) THEN
                RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Cancelled pending hold requires complete released allocation history';
            END IF;
        END IF;
    ELSIF EXISTS (SELECT 1 FROM transfer_request_allocations WHERE request_id=request_key) THEN
        RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Requests without approval cannot own allocation history';
    END IF;
    FOR item_id IN SELECT variant_id FROM transfer_request_allocations WHERE request_id=request_key LOOP
        PERFORM check_transfer_owned_balance(source_id,item_id);
    END LOOP;
    RETURN NULL;
END;
$$;

-- The warehouse's scrap-buyer registry (compradores de chatarra): the people and
-- businesses that buy the warehouse's scrap and used batteries. A buyer is a record with
-- a mandatory name and an optional contact, created and edited by the warehouse
-- administrator and never deleted: a later sale document names one buyer through a
-- foreign key, and editing a buyer's contact never rewrites a sale already issued.
--
-- The registry is the warehouse's, like the wholesale customer book: it carries no
-- branch, no money, no retirement and no history of its own.
--
-- The chatarra vertical states its refusals under its own `LX` family, distinct from the
-- `LM` family of the wholesale vertical (088/089), with its block declared here so a later
-- version cannot borrow a number silently:
--   LX060  a scrap buyer keeps its identity and its origin.
--   LX061  a scrap buyer is administered by the warehouse administrator: account 1 at
--          location 1, the predicate WarehouseAdmin() applies to the session.
--   LX062  a scrap buyer is edited, never deleted.
--
-- No realtime code is required: the registry is re-read on navigation.

CREATE TABLE scrap_buyers (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    name text NOT NULL CHECK (name = btrim(name) AND char_length(name) BETWEEN 1 AND 120),
    contact text NOT NULL DEFAULT '' CHECK (contact = btrim(contact) AND char_length(contact) <= 200),
    created_by_account_id integer NOT NULL REFERENCES auth_accounts(id),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_by_account_id integer NOT NULL REFERENCES auth_accounts(id),
    updated_at timestamptz NOT NULL DEFAULT now()
);

-- The list is ordered by name ignoring case, with the identity as its tie-break.
CREATE INDEX scrap_buyers_name ON scrap_buyers(lower(name), id);

-- Admission and audit are database authority, not a caller promise: only the warehouse
-- administrator creates or edits a buyer, a buyer keeps its identity and its origin, and
-- the moment of an edit is the database's clock.
CREATE FUNCTION admit_scrap_buyer() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    creator_location smallint;
    creator_active boolean;
    editor_location smallint;
    editor_active boolean;
BEGIN
    SELECT account.location_id,account.deleted_at IS NULL INTO creator_location,creator_active
    FROM auth_accounts account WHERE account.id=NEW.created_by_account_id;
    IF NOT FOUND OR NOT creator_active
        OR NEW.created_by_account_id <> 1 OR creator_location <> 1 THEN
        RAISE EXCEPTION USING ERRCODE='LX061',
            MESSAGE='A scrap buyer is administered by the warehouse administrator',
            DETAIL=NEW.created_by_account_id::text;
    END IF;
    SELECT account.location_id,account.deleted_at IS NULL INTO editor_location,editor_active
    FROM auth_accounts account WHERE account.id=NEW.updated_by_account_id;
    IF NOT FOUND OR NOT editor_active
        OR NEW.updated_by_account_id <> 1 OR editor_location <> 1 THEN
        RAISE EXCEPTION USING ERRCODE='LX061',
            MESSAGE='A scrap buyer is administered by the warehouse administrator',
            DETAIL=NEW.updated_by_account_id::text;
    END IF;
    IF TG_OP = 'UPDATE' THEN
        IF NEW.id IS DISTINCT FROM OLD.id
            OR NEW.created_by_account_id IS DISTINCT FROM OLD.created_by_account_id
            OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
            RAISE EXCEPTION USING ERRCODE='LX060',
                MESSAGE='A scrap buyer keeps its identity and its origin';
        END IF;
        NEW.updated_at := now();
    ELSE
        NEW.updated_at := now();
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER admit_scrap_buyer BEFORE INSERT OR UPDATE ON scrap_buyers
FOR EACH ROW EXECUTE FUNCTION admit_scrap_buyer();

-- A buyer is edited, never deleted, and neither is the whole table: a later sale keeps
-- naming the buyer it was issued to.
CREATE FUNCTION protect_scrap_buyer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    RAISE EXCEPTION USING ERRCODE='LX062', MESSAGE='A scrap buyer is edited, never deleted';
END;
$$;
CREATE TRIGGER protect_scrap_buyers BEFORE DELETE ON scrap_buyers
FOR EACH ROW EXECUTE FUNCTION protect_scrap_buyer();
CREATE TRIGGER protect_scrap_buyers_truncate BEFORE TRUNCATE ON scrap_buyers
EXECUTE FUNCTION protect_scrap_buyer();

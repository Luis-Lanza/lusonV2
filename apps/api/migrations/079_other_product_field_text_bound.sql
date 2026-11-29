-- 079_other_product_field_text_bound.sql
--
-- The bound of a free-text field value, stated by the schema instead of by one caller. 055 created
-- catalog_entry_fields admitting a text field's value by "not empty" and nothing more, while the only
-- writer -- the other-product route -- admits 1-200 bytes and preserves the value exactly, never
-- trimming it (internal/otherproducts, maxText). The bound therefore lived in one caller: a repair, an
-- import or any future writer could store a value no reader expects, and the documents said so
-- ("the schema does not bound text_value length", odd/tasks/other-products-catalog.md).
--
-- This version states the same rule where the data lives, counted in bytes exactly as the server
-- counts them: 100 two-byte characters are 200 bytes and are admitted, 201 bytes are refused. Applied
-- versions are immutable, so 055 keeps its own constraint and this one is added beside it rather than
-- restating the shape of 055.
--
-- Added NOT VALID and then validated. Both statements run inside the one transaction `db.Apply` wraps a
-- pending migration in, so the lock is held until that transaction commits and the scan runs inside it:
-- the NOT VALID form buys clarity, not a shorter lock. What it does buy is the failure: the validation
-- scans the stored rows, so a database that already holds an out-of-bound value fails this migration
-- loudly, with SQLSTATE 23514 and this constraint's name, and the whole migration rolls back instead of
-- leaving a bound that the table does not hold. A value written after the validation is checked on
-- write like any other constraint.
--
-- What it does not touch: the numeric side (`number_value numeric(18,6)`, 055), the name bound (1-40),
-- the unit bound (1-8) and every existing row. NULL stays admissible, which is what keeps the check
-- compatible with kind='number': 055 already requires `text_value IS NULL` for that kind.

ALTER TABLE catalog_entry_fields
    ADD CONSTRAINT catalog_entry_fields_text_bound
    CHECK (text_value IS NULL OR octet_length(text_value) BETWEEN 1 AND 200) NOT VALID;

ALTER TABLE catalog_entry_fields VALIDATE CONSTRAINT catalog_entry_fields_text_bound;

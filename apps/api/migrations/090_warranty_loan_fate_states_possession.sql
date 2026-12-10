-- The fate of a loan states possession and never quality (S3, S5). What the counter records is what
-- became of the used battery it handed over: it came back, the client kept it, it was lost. Whether
-- that battery still serves is the counter's judgement of the unit, taken later and elsewhere -- a
-- used battery that comes back broken comes back, it enters the pool like any other one and the
-- business discards it when it decides to (S2) -- so `failed` is no fate of this vertical and this
-- version removes it.
--
-- One mapping and nothing else (S4): every historic row written as `failed` becomes `returned`, and
-- the instant the fate was decided is the row's own `fate_decided_at`, which the mapping reads and
-- never writes. The pair `(fate = 'open') = (fate_decided_at IS NULL)` of 065 therefore keeps holding
-- on the converted rows: a converted row is a decided return with the date it was decided on, and the
-- used pool of 066 and 071 counts it as the unit that came back (S5). No other column, no other table
-- and no other rule of the vertical moves.
--
-- The guard of 065 makes a decided fate final, so this rewrite is the one write that moves a decided
-- fate of an applied table: it states itself as the exception by disabling that guard for its own
-- statement and enabling it again, and the rule is untouched for every write after this transaction.
ALTER TABLE warranty_case_loans
    DISABLE TRIGGER guard_warranty_case_loan;

UPDATE warranty_case_loans SET fate='returned' WHERE fate='failed';

ALTER TABLE warranty_case_loans
    ENABLE TRIGGER guard_warranty_case_loan;

-- The CHECK is the inline constraint of 065, which PostgreSQL named after its column. It is dropped
-- under that name and re-added under the same stable name, now admitting exactly the four fates of
-- S3: the `open` a loan is born with and the three that name what happened to the unit.
ALTER TABLE warranty_case_loans
    DROP CONSTRAINT warranty_case_loans_fate_check;

ALTER TABLE warranty_case_loans
    ADD CONSTRAINT warranty_case_loans_fate_check
    CHECK (fate IN ('open','returned','kept_by_customer','lost'));

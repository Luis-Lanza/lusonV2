# Pending items of November 2026: the frozen sale, the preflight, and the debt

Session work unit: close the open pending list of the local map (`luson/pendientes/mapa-2026-11`)
without touching the material-sheet correction, which has its own document
(`odd/tasks/correccion-materiales.md`) because it changes the schema.

## Specs

S1. A branch that is being settled does not sell, and the counter says why. The freeze is LC001
(the trigger `admit_frozen_branch_sale` of migration 035) and it is published as `409 branch_frozen`,
the same refusal the purchase, transfer, administration, closing and adjustment stores already
publish. It is never `503 service_unavailable`: that reads as a dead server and the operator cannot
act on it.

S2. The screen states the cause with this exact text, and keeps the sale in hand (the line, its
serial and the settlement stay as the seller wrote them):

```
La sucursal está congelada por una rendición abierta: no se vende hasta que la rendición se cierre. No se registró nada.
```

S3. The refusal writes nothing: no sale, no line, no unit. The browser proof asserts that the
branch's history gains no sale with the client the run typed.

S4. Migration 076 must not abort a deployment by surprise. The read-only preflight
(`scripts/preflight-warranty-open-claims.sql`) answers, before migrating, whether any serial carries
two open claims — the only state that makes the unique index refuse and the server exit with
`database initialization refused`. The procedure is the one `scripts/README.md` already states; what
this unit owes is the measurement against the local database and the explicit confirmation of what
stays open (the production run itself, which needs production access).

S5. The remaining Tier 3 debt is triaged with its impact measured, and only the items with a real
effect are fixed here. The rest are left written down in this document with the reason they wait.

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 | S1-S3 | inline | `16eaf30` `fix(sales): a frozen branch refuses a sale instead of reading as an outage` |
| T2 | S4 | inline | `64d47be` (with this document): the preflight ran against the local database at migration 77 — 361 settlements, 574 warranty cases, 384 open claims, **zero serials with two open claims** — so the script works and the local data is clean; the production run stays open and only matters if production has not applied 076 yet |
| T3 | S5 | inline | `96bcec9` for item 8 (`expenseMaxRows`), `64d47be` for this triage — measured and written below (`## Debt triage (S5)`). Item 8 fixed: the number `expenseMaxRows = 190` is gone from `apps/web/src/closingsAPI.ts` and the reader keeps every per-row rule, with the test `reads the whole expense list of a window the branch filled past 190 rows (S13)` (`apps/web/src/closingsAPI.test.ts`, RED `Respuesta inválida del servidor.` from `expensesOf`, GREEN 191 rows read whole) and the contract note in `apps/api/docs/closings.md`. Items 1 and 4 wait on the human; 5 and 6 are moot; 2, 3 and 7 are written down with their reason |

## Debt triage (S5)

Measured against the tree at `16eaf30` plus the working tree, not against the map. Each heading is the
map's own wording; one line each: verdict, the measured reason, and the evidence.

1. **the Go→TypeScript seam check is opt-in and never runs in `verify.yml`** — RESOLVED: read below and in
   L3; `verify.yml` runs `make test-pg-seam` in the `go-postgresql` job and the strict web half beside it. Measured: the web half skips unless the capture variable is set
   (`apps/web/src/transferUnifiedReconciliationSeam.test.ts:11-12`, `describe.skipIf(!output)`), the Go
   half skips unless the export flag is set
   (`apps/api/internal/httpapi/transfer_unified_reconciliations_seam_test.go:17-18`), and the frontend
   job of `verify.yml` never supplies the capture (`.github/workflows/verify.yml:39-42`, and the
   go-postgresql job's note at `:105-110`: "still reports as skipped, because the capture it wants would
   have to be transported out of this job as an artifact"). **The paragraph that used to close this item
   — "it is the human's decision and not this unit's: wiring it is a delivery change in `.github/`…" —
   was written before L3 and is void.** The human decided, and L3 wired it: `make test-pg-seam` runs the
   export inside the `go-postgresql` job, where the fixture is live, so no capture ever crosses jobs and
   the frontend job keeps its own strict half. Nothing in this item waits on anyone.

2. **`legacy_writer_test.go` is alive in transfers, and 151 test setups do not re-seed** — still true,
   closed as not worth paying: test-only, no product effect. Measured: the file is present with its
   exit condition still stated (`apps/api/internal/transfers/legacy_writer_test.go:1-27`, condition at `:25`), and the six
   moved entrypoints are called from 151 places in 19 sibling test files today
   (`grep -rn 'ProposeCount\|ProposeRestitution\|ProposeDispatchReconciliation\|DecideCount\|DecideRestitution\|DecideDispatchReconciliation' apps/api/internal --include=*_test.go`,
   excluding the file itself: 151 lines, `restitution_test.go` 39 and `correction_test.go` 23 at the
   top). It waits because paying it is a test refactor of 19 files with no behavior to prove — the file
   is `*_test.go`, so no product path, handler or binary can reach it — and deleting it without moving
   its callers would delete the coverage those setups buy. Re-measured at the close of the
   sale-returns vertical: unchanged, and still not worth a 19-file refactor with nothing to assert.

3. **identifier validations without a type predicate in the other-products catalogue** — waits: no
   wrong type is accepted today, so there is no crash and no mis-keyed record to fix. Measured: every
   validator refuses a non-string on its own (`apps/web/src/catalogOtherProductsModel.ts:201`, `:205`,
   `:209`, `:216`, each starting with `typeof value === 'string'`), so every `as string` cast follows a
   successful guard (`:249`, `:253`, `:260`, `:269`, `:371`, `:383`), and the one cast used before a
   method call (`:383`, `(field.name as string).trim()`) is reached only after
   `admittable(() => canonicalFieldName(field.name))` has run the same validator. The debt is a typing
   nit — `boolean` instead of `value is string` on three exported validators — with no observable
   effect; changing the signatures with nothing to assert would be a refactor with no test behind it.

4. **`text_value` has no bound in the schema** — RESOLVED
   (`apps/api/migrations/079_other_product_field_text_bound.sql`). Measured before: the column was
   plain `text` (`apps/api/migrations/055_other_product_catalog.sql:124`) and its CHECK required only a
   non-empty value (`:132-135`), while every neighbour of that table was bounded in the schema itself —
   `name` 1..40 (`:129`), `unit` 1..8 (`:137-139`), `number_value numeric(18,6)` (`:123`) — and the
   200-byte bound lived only in the application (`apps/api/internal/otherproducts/otherproducts.go:53`,
   enforced at `:239`). The bound the schema states now is the product rule the documents already
   published (`apps/api/docs/other-products.md`: "1-200 bytes"), counted in bytes exactly as the server
   counts them: constraint `catalog_entry_fields_text_bound`,
   `octet_length(text_value) BETWEEN 1 AND 200`, added `NOT VALID` and then validated, so 055 keeps its
   checksum and an applied version is never rewritten. Evidence:
   `TestOtherProductCatalog/a_field_text_has_the_server_bound_in_the_schema` admits 200 bytes as 100
   two-byte characters, refuses 300 bytes written as 150 two-byte characters — the case that tells a
   byte bound from a character bound — refuses 201 bytes and a stored 200-byte row updated to 300, leaves
   the bytes untouched after the refused update, and asserts the constraint is `convalidated`; RED was
   observed before the migration and GREEN after. The only database holds 103 text values, the longest
   19 bytes, so the validation scans nothing out of bounds, and 079 applied and validated on a fresh
   `CREATE DATABASE … TEMPLATE` copy of it.

   The independent verifier found three things worth keeping. First, the original version of that test
   could not tell bytes from characters: its admitted case was exactly 200 bytes *and* 100 characters,
   so a `char_length` bound would have passed it; the 300-byte case exists for that. Second, `NOT VALID`
   before `VALIDATE` buys the loud failure and the full rollback, not a shorter lock: `db.Apply` wraps
   the pending migration in one transaction, so the lock is held through the scan. Third, the docs may
   claim only the length: the route also refuses control characters, which the column admits.

5. **the `043` backfill has no advisory lock per branch** — moot: it has already run everywhere and it
   never runs again. Measured: the backfill is one plain `UPDATE` with no advisory lock
   (`apps/api/migrations/043_closing_count_sheet_seeding.sql:98-103`), but migrations are not applied
   per branch or per statement: the whole embedded set runs in one transaction under one
   transaction-scoped advisory lock (`apps/api/internal/db/db.go:18-36` `InitializationLock`,
   `:67-95` `Apply`), called by `bootstrap.Initialize` before the server serves
   (`apps/api/internal/bootstrap/seed.go:25-37`). The embedded set is at head (`078`), so `043` ran on
   every database that reached this version, and a migration never executes twice; the lock cannot be
   added to it either, because the file's checksum is now part of the contract (`db.go:114-137`
   `readApplied` refuses "migration tracking differs from embedded schema" when an applied file
   changes). A backfill that no future deployment will run has no defect to fix.

6. **the purchases screen cut (`dae74ce`) was merged without its own native review** — moot as a defect,
   waits as process: the review lifecycle is the parent's, and a review cannot be applied to a merge that
   already happened. Measured: the three defects a review would have caught on that cut were found and
   fixed later on the same files — `1a50be6` (a window total read as the net it is), `0f1a3ad` (the fund's
   refusal read as an invalid response) and `4cb3228` (the pending balance's own bound), all on
   `apps/web/src/purchasesAPI.ts` — and the cut carries 30 cases in `apps/web/src/Purchases.test.tsx` and
   33 in `apps/web/src/purchasesAPI.test.ts`. What remains is the history of one merge, not a defect in
   the tree; the gap is recorded here and in `odd/tasks/compras-por-periodo.md:53`.

7. **the cash book has no period route of its own (it borrows `/api/metrics`)** — already fixed for the
   book; what remains is not a defect. Measured: the ledger publishes its own window on its own route
   (`apps/api/internal/httpapi/closings.go:78` `closingsCashLedgerPath`, registered at `:202`, handler
   `:3377-3407`, query decoded at `:3751-3778` with only `from` and `to` admitted and anything else
   refused; client builder at `apps/web/src/cashAPI.ts:708`), and that window support landed after the
   map (commit `3f1a5b1`, 2026-11-16). Only the list of selectable periods is still read from
   `/api/metrics` (`apps/web/src/Cash.tsx:185`), and that is the selector the Compras contract already
   publishes under the same identity the ledger uses (`closings.go:3382` and `metrics.go:80` both call
   `a.inventoryIdentity`): the borrow costs no permission and no wrong number, and a route of its own
   would duplicate the selector the branch already has. Nothing to fix.

8. **`expenseMaxRows = 190` in the closings client** — still true when measured, fixed here: the client
   was stricter than the server. Measured: the server publishes the whole ledger of the window with no
   row limit (`apps/api/internal/closings/store.go:2895-2905`, `loadExpenses`, no `LIMIT`) and the acta
   copies every row (`apps/api/internal/httpapi/closings.go:2355-2356`), while the reader refused a list
   longer than 190 (`apps/web/src/closingsAPI.ts:836` the constant, `:889` the check, before the fix). A
   period with 191 expenses therefore answered `Respuesta inválida del servidor.` and the branch could not
   read its settlement. Fixed exactly like the material sheet's copied number (`6b9e2bc`): the number is
   gone from the reader, which keeps every per-row rule and the ascending-id order. Test:
   `reads the whole expense list of a window the branch filled past 190 rows (S13)` in
   `apps/web/src/closingsAPI.test.ts` (RED `Respuesta inválida del servidor.` from `expensesOf`, GREEN
   191 rows read whole and frozen), contract note in `apps/api/docs/closings.md` under "The acta's expense
   list is the ledger it totals". The `190`s that remain in `apps/web/src/transferModel.ts:142,183,359`
   and `apps/web/src/transferCart.ts:149` are not this debt: they mirror the server's documented 1..190
   of `transfer_request_items` (migration 003), a bound the server really has.

## Closure (2026-12-05)

Written so that nothing above reads as a live front. The triage's eight items are disposed, not pending:

- **1 and 4 — resolved.** The seam runs in `verify.yml` (L3: `make test-pg-seam` inside the
  `go-postgresql` job, where the fixture is live) and `text_value` carries its byte bound in the schema
  (079).
- **5 and 6 — no defect.** `043` has run on every database at head and its checksum freezes it; the
  `dae74ce` merge is history, and the three defects a review would have caught were found and fixed later
  on the same files.
- **2, 3 and 7 — closed, deliberately not paid.** Each reason is still true and none has a product
  effect: a 19-file test refactor with nothing to assert, three signatures that would go from `boolean` to
  `value is string` where every validator already refuses a non-string, and a period selector whose borrow
  costs no permission and no wrong number. Reopening any of them means paying for a refactor, not fixing a
  bug; the measurement that justifies leaving them is item by item above.
- **T2 / S4 — closed for lack of a target, not for lack of an answer.** The preflight ran on 2026-11-29
  against the only database that exists — development, migration 77, with `076` already applied — and
  reported `nothing to report`: 384 open claims over 500 distinct serials, zero serials folding into one.
  There is no production database with real data (the human confirmed "etapa de desarrollo, no
  producción"), so there is nothing left to run the file against. It reopens the day a database holding
  real rows has not applied `076` yet; the procedure is already written where the script lives —
  `scripts/README.md`, "A serial with two open claims" — and a second copy is not created on purpose: one
  authority per rule.

Nothing in this file waits on the parent.

## Log

L1 (verbatim): «okey comencemos a corregir todos, con sus respectivos test y playwright»

L2: the human authorized, in one instruction, every item of the pending list presented in the prior
turn: the material-sheet correction, the 076 preflight, the `409 branch_frozen` refusal of a frozen
sale, and the Tier 3 debt. The first three keep the priority the impact ranking gave them; the
material correction is large and moves to its own feature document.

L3: the Tier 3 debt triaged against the tree as it is, not against the map, one line per item in
`## Debt triage (S5)`. Three claims were stale. "the cash book has no period route of its own (it
borrows `/api/metrics`)" is false since `3f1a5b1` (2026-11-16): `closingsCashLedgerPath` reads its own
`from`/`to` window. "the `043` backfill has no advisory lock per branch" is moot: migrations run as one
set under `pg_advisory_xact_lock` (`db.go:18-36`, `:67-95`) before the server serves, `043` has already
run on every database at head `078`, and its checksum freezes it. "the purchases screen cut (`dae74ce`)
was merged without its own native review" has no outstanding defect: the three defects a review would
have caught were found and fixed later on the same files (`1a50be6`, `0f1a3ad`, `4cb3228`), and a review
of a merge that already happened is the parent's call, not a code change. Two items that waited on the human are now closed, both in the request that produced the ends of this
file. "the Go→TypeScript seam check is opt-in and never runs in `verify.yml`" is RESOLVED:
`make test-pg-seam` exports the capture in one fixture cycle, and `verify.yml` runs that export plus
`apps/web/src/transferUnifiedReconciliationSeam.test.ts` in the `go-postgresql` job, where the fixture
lives, instead of handing an artifact to the frontend job and making it wait for the database suite.
Measured on the exact CI command: capture present exits 0, capture missing exits 1 (the spec is strict,
never a silent skip), capture unset exits 0 with the spec reported as skipped. The independent verifier
found two holes and both are closed: `make test-pg-seam` used to report success over a capture with no
`LUSON_UNIFIED_SEAM=` line (a silently skipped Go half exits 0), so the target now asserts the line and
delets the file otherwise; and the workflow set the capture's mode with `sudo chmod`, which
dereferences a symlink at a predictable path, so the mode is now set by the uid-1000 identity that owns
the file and no root `chmod` remains. "`text_value` has no bound in the schema (needs a migration)" is RESOLVED by 079, item 4 above: the schema now refuses what
the server refuses, in bytes, and 055 keeps its checksum. "`legacy_writer_test.go` is alive in
transfers, and 151 test setups do not re-seed" is still true (151 call sites in 19 test files, counted
today) and waits: test-only, a 19-file refactor with no behavior to prove. "identifier validations
without a type predicate in the other-products catalogue" has no runtime effect: every validator
already refuses a non-string itself, so every `as string` cast follows a successful guard and no wrong
type can be accepted, crash, or mis-key a record; changing three signatures with nothing to assert is
not a fix. One is a real defect and was fixed: "`expenseMaxRows = 190` in the closings client".
Measured first — the server publishes the whole ledger of the window with no row limit
(`store.go:2895-2905`) and the client refused more than 190 (`closingsAPI.ts:836`, `:889` before the
change) — so a period with 191 expenses answered `Respuesta inválida del servidor.` and the branch could
not read its settlement. RED: the new test failed with that exact error out of `expensesOf`; GREEN after
deleting the number, exactly like the material sheet's copied number in `6b9e2bc`; the contract note went
to `apps/api/docs/closings.md`. Verification: `npx vitest run` 96 files passed, 1 skipped, 4 819 tests
passed, 1 skipped (the opt-in seam); `go build ./...`, `go vet ./...` and `gofmt -l ./internal ./cmd`
clean; `tsc -p tsconfig.json --noEmit` clean; `npm run lint` exit 0 with the 297 pre-existing warnings
and none in the files this entry touched. No migration, no `.github/` file and no Playwright cycle was
run: the fixture and the browser cycle belong to the parent.

L4: the document reconciled against the tree on 2026-12-05, without touching code. Item 1's closing
paragraph still argued that the seam "is the human's decision and not this unit's" and described the
wiring as a forbidden surface, contradicting its own RESOLVED heading and L3; it is marked void and
replaced with what L3 measured. `## Closure (2026-12-05)` gives all eight items a disposition so none of
them reads as a live front, and names the one that is genuinely open and why it cannot be closed here:
the production run of the `076` preflight.

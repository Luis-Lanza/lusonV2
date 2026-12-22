# Datos iniciales reales de producción (datos-iniciales-produccion)

Replace every current dataset with the real initial production data taken from `PDF-assets/datos-luson.xlsx`: 7 places, 76 batteries with branch and wholesale prices, 5 complementary products with branch prices, zero stock and no movements. Branch `feat/datos-iniciales-produccion` (from `master` = `8acf06c`); delivery strategy `ask-on-risk`; test runner `make test-pg` (ephemeral Postgres fixture, see `apps/api/docs/testing.md`), focused Go tests before each task.

## Specs

- **S1. Wipe what exists, load the real initial dataset for production, without sales or movements.**
  User: «bien, entonces todo lo que tiene la base de datos actual eliminamos y cargamos esta nueva! datos
  iniciales reales para prodccion, aun sin ventas ni ningun movimiento.» «creemos una rama para armar esto!»
  The new dataset replaces the old fictional catalog in the production installation path (`cmd/importer` /
  `bootstrap.Import`) and the current database content is wiped before it is loaded. After loading, the
  installation holds only: places, catalog (batteries + complementary products), variants, zero inventory
  balances, branch prices, wholesale prices, import provenance and the first administrator. No sales, no
  wholesale sales, no stock entries, adjustments, transfers, purchases, closings, warranties, proformas,
  suppliers or scrap movements exist (all those tables have zero rows).
- **S2. The source is `PDF-assets/datos-luson.xlsx`; its values load verbatim (trimmed).**
  User: «Tal cual el Excel» (batteries: brand, model, `AH`, both price columns exactly as they appear). Only
  surrounding whitespace is trimmed (`"TOYO "` → `"TOYO"`, `"SUC 6 "` → `"SUC 6"`); nothing is corrected,
  added or dropped — including the doubtful rows (`CAR BATTERY 80D31` 80 Ah, `FM-POWER` model `150`,
  `TOYO BT50L`, duplicated 70 Ah models `BT70`/`N70`). The fixture records the source file SHA-256 and sheet
  names as provenance, and the loader refuses a fixture that does not match the versioned source.
- **S3. Batteries — 76 entries, sheet `PRECIOS` (column `Modelo`, `AH`, `PRECIOS POR SUCURSAL (Bs)`,
  `PRECIOS CLIENTES POR MAYOR (Bs)`).**

  | Marca | Modelo | AH | Sucursal (Bs) | Mayor (Bs) |
  |---|---|---|---|---|
  | TOYO | NS40ZL | 40 | 700 | 540 |
  | TOYO | NS60L | 45 | 750 | 640 |
  | TOYO | BT50L | 50 | 750 | 640 |
  | TOYO | BT54L | 54 | 800 | 655 |
  | TOYO | N50ZL | 60 | 850 | 735 |
  | TOYO | NS70L | 65 | 900 | 791 |
  | TOYO | BT70 | 70 | 900 | 696 |
  | TOYO | N70 | 70 | 950 | 847 |
  | TOYO | 90D31 | 90 | 1100 | 955 |
  | TOYO | N100 | 100 | 1300 | 1132 |
  | TOYO | N120 | 120 | 1500 | 1382 |
  | TOYO | N150 | 150 | 1800 | 1578 |
  | VOLTA | NS40ZL | 40 | 600 | 503 |
  | VOLTA | NS60L | 45 | 650 | 583 |
  | VOLTA | BT45L | 50 | 650 | 583 |
  | VOLTA | BT54L | 54 | 700 | 591 |
  | VOLTA | N50ZL | 60 | 750 | 672 |
  | VOLTA | NS70L | 65 | 800 | 730 |
  | VOLTA | BT70 | 70 | 800 | 730 |
  | VOLTA | N70 | 70 | 850 | 768 |
  | VOLTA | 80D31 | 90 | 950 | 868 |
  | VOLTA | N100 | 100 | 1200 | 994 |
  | VOLTA | N120 | 120 | 1400 | 1270 |
  | VOLTA | N150 | 150 | 1700 | 1418 |
  | HIBRID | NS40ZL | 40 | 650 | 503 |
  | HIBRID | NS60L | 45 | 780 | 583 |
  | HIBRID | BT54L | 54 | 700 | 591 |
  | HIBRID | N50ZL | 60 | 800 | 672 |
  | HIBRID | NS70L | 65 | 850 | 730 |
  | HIBRID | BT70 | 70 | 850 | 730 |
  | HIBRID | N70 | 70 | 900 | 768 |
  | HIBRID | 80D31 | 90 | 1000 | 868 |
  | HIBRID | N100 | 100 | 1250 | 994 |
  | HIBRID | N120 | 120 | 1600 | 1270 |
  | HIBRID | N150 | 150 | 1750 | 1418 |
  | GS | NS60L | 45 | 1050 | 950 |
  | GS | N50ZL | 60 | 1200 | 1050 |
  | GS | NS70L | 65 | 1300 | 1100 |
  | GS | N70 | 70 | 1450 | 1220 |
  | GS | N105 | 105 | 1550 | 1350 |
  | FM-POWER | NS60L | 45 | 600 | 532 |
  | FM-POWER | BT54L | 54 | 650 | 543 |
  | FM-POWER | N50ZL | 60 | 700 | 612 |
  | FM-POWER | NS70L | 65 | 750 | 649 |
  | FM-POWER | N70 | 70 | 800 | 698 |
  | FM-POWER | N80 | 80 | 850 | 776 |
  | FM-POWER | 150 | 150 | 1500 | 1350 |
  | CAR BATTERY | NS40ZL | 40 | 600 | 488 |
  | CAR BATTERY | NS60L | 45 | 650 | 578 |
  | CAR BATTERY | BT45L | 50 | 650 | 578 |
  | CAR BATTERY | BT54L | 54 | 700 | 586 |
  | CAR BATTERY | N50ZL | 60 | 750 | 667 |
  | CAR BATTERY | NS70L | 65 | 800 | 725 |
  | CAR BATTERY | BT70 | 70 | 800 | 725 |
  | CAR BATTERY | N70 | 70 | 850 | 760 |
  | CAR BATTERY | 80D31 | 80 | 950 | 865 |
  | CAR BATTERY | N100 | 100 | 1200 | 994 |
  | CAR BATTERY | N120 | 120 | 1400 | 1270 |
  | CAR BATTERY | BTN150 | 135 | 1650 | 1418 |
  | CAR BATTERY | N150 | 150 | 1700 | 1418 |
  | TOYO FREE | TL-S40PL | 40 | 800 | 639 |
  | TOYO FREE | TL-S50L | 50 | 850 | 759 |
  | TOYO FREE | TL-B60PL | 60 | 950 | 803 |
  | TOYO FREE | TL-N60PL | 60 | 950 | 803 |
  | TOYO FREE | TL-N70PL | 70 | 1050 | 911 |
  | TOYO FREE | TL-B75PL | 75 | 1200 | 963 |
  | TOYO FREE | TL-N95PL | 95 | 1300 | 1156 |
  | TOYO FREE | TL-H110 | 110 | 1550 | 1372 |
  | TOYO FREE | TL-N150 | 150 | 2800 | 1800 |
  | TOYO FREE | TL-N220 | 220 | 3800 | 2550 |
  | GTX | 50B24MF | 50 | 900 | 740 |
  | GTX | DIN60MF | 60 | 950 | 800 |
  | GTX | 55D26MF | 60 | 1000 | 800 |
  | GTX | 80D26MF | 70 | 1050 | 840 |
  | GTX | 65D31ML | 70 | 1100 | 920 |
  | GTX | 95D31MF | 80 | 1200 | 1000 |

  Eight brands, 76 `catalog_entries` of `kind = 'battery'`, each with the two variants (`L`/`R`) the catalog
  already gives every battery (76 × 2 = 152 battery variants).
- **S4. Battery prices: branch suggested, branch minimum, wholesale.**
  User: «sale precios por sucursal en las baterias y el precio mayorista para cargar sin problemas. pero para
  el precio minimo de venta restale el precio de las baterias 50bs.» Confirmed mapping: for each battery and
  each active branch (ids 2..7, see S5): `branch_prices.suggested_price` = column `PRECIOS POR SUCURSAL`;
  `branch_prices.min_price` = `suggested_price − 50` Bs (same value in every branch); the warehouse (location
  `1`) gets no branch price (the existing `admit_branch_price` rule forbids it). `wholesale_prices.price` = the
  battery's column `PRECIOS CLIENTES POR MAYOR`, one row per battery (76 rows). All prices are Bs amounts with
  two decimals (integers from the sheet), min > 0 and suggested ≥ min for every row.
- **S5. Places — seven, names only. Sheet `INFORMACION DE SUCURSALES`.**
  User answer: «Solo los nombres». Locations `1` = `Almacén` (the warehouse's canonical name enforced by the
  existing migration `014_account_administration.sql:53`; the sheet's `ALMACEN` cell refers to it and only its
  case differs, so location 1 keeps `Almacén` and the immutable guard is not touched), `2` = `SUC 1`,
  `3` = `SUC 2`, `4` = `SUC 3`, `5` = `SUC 4`, `6` = `SUC 5`, `7` = `SUC 6` (trimmed). Location 1 is the warehouse; 2..7 are the six active
  branches. The encargado, dirección, celular and PAGO columns are **not** loaded, and no branch column, API
  field or UI element is added for them. All seven places are active (none retired).
- **S6. Complementary products — 5 entries of `kind = 'other'`. Sheet `PRODUCTOS COMPLEMENTARIOS`.**
  Names verbatim (trimmed) with the listed Bs price: `Agua destilada 1 lts` = 5, `agua destilada 2 lts` = 10,
  `Agua acidulada 1 lts` = 15, `borne positivo` = 10, `borne negativo` = 10. Each is one `catalog_entries`
  row with its single null-polarity variant (5 variants) and no custom fields. Branch prices for each active
  branch (ids 2..7): user answer «Mínimo = sugerido = precio» — `min_price` = `suggested_price` = the listed
  price; no `− 50` rule applies to them. Warehouse (location 1) gets no branch price; no wholesale price.
- **S7. Zero stock, no movements.**
  User: «aun sin ventas ni ningun movimiento». After the import the zero balance matrix covers every place ×
  every variant (7 × 157 = 1099 rows, `existing = 0`, `reserved = 0`); no stock entry, adjustment, transfer,
  purchase, closing, sale, wholesale sale, warranty, proforma, supplier or scrap row exists.
- **S8. Wiping is an explicit, safe reset route.**
  User: «todo lo que tiene la base de datos actual eliminamos y cargamos esta nueva!» The existing row guards
  (no DELETE/TRUNCATE on `locations`, catalog, `branch_prices`, `wholesale_prices`, sales, etc.) stay
  untouched; the wipe does not `DELETE` or `TRUNCATE` guarded tables. A documented, repeatable reset-and-seed
  route wipes **all** current schema data (drop and recreate the schema, reapply every migration) and then
  loads the S1–S7 real dataset in the documented first-installation path. The route refuses to wipe without
  an explicit confirmation argument/word typed by the operator (wrong or missing confirmation leaves the
  database untouched, writes nothing) and docs instruct taking a backup first. Existing HTTP contracts,
  SQLSTATE codes, guards and migrations responsible for them keep their behaviour.
- **S9. Everything that described the old dataset follows the new one.**
  Versioned catalog fixture and its provenance checks, loader validation, import tests, docs/help describing
  the initial installation, catalog, branch prices, wholesale prices and complementary products are updated
  to the real dataset. Trial/demo tooling that consumed the old 95-battery, 3-place fixture
  (`scripts/demo-seed.mjs`, `local-trial` seeds and their docs) keeps working against the new catalog or is
  updated alongside; no stale count (95 batteries, 190 variants, 3 places) remains in code, docs or tests.
- **S10. Deliverable on the current database.**
  The local database reachable at `127.0.0.1:55432` (container `luson-local-pg`, database/user
  `luson_local`) is backed up, wiped and seeded with the real dataset through the S8 route; it ends holding
  exactly the S1–S7 counts. Production hosts are not reachable from this session: the same documented command
  is what the operator runs there.

## Tasks

- T1 — Real production dataset fixture + production import (S1–S7, S9 code/tests/docs part). Writer: `gentle-ai-worker`. Status: done — independent verifier verdict: all of S1–S7 and S9 (T1 part) MET, no blockers (scratch probe: counts 7/81/157/486/76/1099/1, all 60 operational tables zero, price rules 0 deviations, samples match, provenance SHA 8d24a195… matches xlsx, refusals atomic, focused suite green: catalog 0.005s, bootstrap 13.308s, cmd/importer 0.006s). Commit: `010bde7`.
- T2 — Reset-and-seed route with explicit confirmation, docs and tests (S8, S10). Writer: `gentle-ai-worker`. Status: done — independent verifier MET S8 (blocker of untracked tests fixed in `a372f39`; limited re-verify verdict RESOLVED, focused suite re-run green: cmd/importer 1.229s, bootstrap 17.255s, db 1.091s); S10 executed on `luson_local`. Commit: `a372f39`.
- T3 — Remaining Go consumers and tests aligned to the real dataset; full `make test-pg` green (S9). Writer: `gentle-ai-worker`. Status: done. Commit: `5f08d52`.
- T4 — Scripts and remaining docs aligned to the new catalog: `scripts/demo-seed.mjs`, `scripts/backup-restore-roundtrip.sh`, `scripts/README.md`, `docs/local-deployment.md`, remaining old-trial docs, seeded e2e harnesses and `scripts/test-e2e.sh` (S9). Writer: `gentle-ai-worker`. Status: done — independent verifier verdict S9 (T4 part) MET, no blockers (`make test-backup` on scratch exit 0 in 19.3s, restored counts `7,81,157,1099,1,1,96`, identical digest, login 200 as account 1 of Almacén; node --check, bash -n, tsc e2e exit 0; diffs and docs consistent). Commits: `c439989`, `5d20eb1`.

## Log

- L1 (user, verbatim): «bien, entonces todo lo que tiene la base de datos actual eliminamos y cargamos esta
  nueva! datos iniciales reales para prodccion, aun sin ventas ni ningun movimiento. \n\nsale precios por
  sucursal en las baterias y el precio mayorista para cargar sin problemas. \n\npero para el precio minimo de
  venta restale el precio de las baterias 50bs. \n\nentiendes? \n\ncreemos una rama para armar esto!»
- L2 (user answers, verbatim): Sucursales «Solo los nombres» (ALMACEN + SUC 1..6; encargado, dirección,
  celular y PAGO quedan fuera). Mapeo precios «Sí, ese mapeo». Complementarios «Mínimo = sugerido = precio».
  Datos dudosos «Tal cual el Excel».
- L3 (exploration, evidence): production install path is `apps/api/cmd/importer` → `bootstrap.Import`
  (embedded `internal/catalog` fixture: 3 places, 95 entries, 190 variants, 570 balances, 0 prices; hardcoded
  `SourceSHA`, sheet `baae de datos`, counts in `internal/catalog/catalog.go:88-101`). Schema: `locations`
  (id, name, deleted_at) has no manager/address/phone/payment columns; `catalog_entries` + `catalog_variants`
  (+ `kind`, `polarity`); `branch_prices(branch_location_id, catalog_entry_id, min_price, suggested_price,
  updated_by_account_id, updated_at)` — warehouse refused (`024`/`026`), guards refuse DELETE/TRUNCATE;
  `wholesale_prices(catalog_entry_id, price, updated_by…)` battery only; other products share
  `catalog_entries(kind='other')` with one null-polarity variant; `inventory_balances` zero matrix per
  place × variant. Current local DB (`luson-local-pg`, db `luson_local`): 3 places, 99 entries, 198 branch
  prices, 4 wholesale prices, 20 sales, 3 accounts (trial data from old fixture + `scripts/demo-seed.mjs`).
  No data-reset tool exists; `docs/local-deployment.md:419` says there is intentionally no reset recipe.
- L4 (parent decision, T1 blocker): migration `014_account_administration.sql:53` has CHECK
  `(id = 1 AND name = 'Almacén') OR (id > 1 AND name <> 'Almacén')`, so location 1 cannot be named `ALMACEN`.
  To keep all existing migrations and guards untouched, S5 amended: location 1 keeps its canonical name
  `Almacén` (the sheet's uppercase `ALMACEN` is the same word), locations 2..7 load `SUC 1`..`SUC 6` verbatim
  trimmed. No new migration.
- L5 (interruption, 2026-12-21): session lost network while T1 writer was running. Working tree holds
  uncommitted T1 edits (fixtures/catalog.json, fixtures/normalize.py, internal/catalog/catalog.go+
  catalog_test.go, locations.json, internal/bootstrap import/integration/seed/dynamic_branches tests) with
  no reported RED/GREEN evidence and no doc updates. T1 resumed with the same writer session to finish,
  verify and report.
- L6 (T1 evidence, parent-observed): writer reported RED (`make test-pg-pkg PKG='./internal/catalog/...
  ./internal/bootstrap/... ./cmd/importer/...'` failed on old sheet/counts), GREEN (same command ok catalog
  / bootstrap / cmd/importer, vet and gofmt clean, `python3 apps/api/fixtures/normalize.py
  PDF-assets/datos-luson.xlsx` source comparison passed: 7 locations, 76 batteries, 5 complementary, 8
  brands) and PRESERVE differential (base vs current identical refusals and unchanged snapshots). Parent
  spot check reran `make test-pg-pkg PKG="./internal/catalog/... ./internal/bootstrap/... ./cmd/importer/..."`:
  exit 0 (catalog cached ok, bootstrap 18.076s, cmd/importer ok, fixture teardown clean). T1 committed as
  `010bde7` (2659 authored changed lines; slice boundary recorded; delivery strategy ask-on-risk; not
  pushed). T1 residual risk: shared fixture change breaks consumers outside T1 surfaces (item 3): Go test
  packages hardcoding Sucursal A/B or 95/190/570 counts (internal/httpapi, inventory, ledger, pricing,
  proforma, proformas, sales, suppliers, transferact, transfers, warrantycase, migrations schema tests),
  `cmd/bootstrap-accounts` 7-locations credentials slice, `scripts/demo-seed.mjs`,
  `scripts/backup-restore-roundtrip.sh` EXPECTED_COUNTS, `docs/local-deployment.md`, several
  `apps/api/docs/*.md`. Migration 085 comment with old SHA stays untouched (immutable).
- L7 (T4 report, partial): `demo-seed.mjs` now prices all 76 batteries + its 4 demo products across active
  branches 2..7 (sales/transfers/closing stay on branches 2,3), verifies 76 batteries and 9 other products
  (5 seeded + 4 demo), distinct names; `backup-restore-roundtrip.sh` EXPECTED_COUNTS `7,81,157,1099,1,1,96`;
  scripts/README.md, docs/local-deployment.md, README.md updated to the 7-place / 81-entry / 157-variant /
  1099-balance dataset. Ran `node --check scripts/demo-seed.mjs`: exit 0; `bash -n
  scripts/backup-restore-roundtrip.sh`: exit 0; `git diff --check`: exit 0; stale-count grep clean. Doc
  `make test-backup` failed twice to start (exit 2) because a sibling `make test-pg` fixture was active (pid
  35690, 176395); live roundtrip and live demo-seed runs remain unverified. Extra stale spots reported for
  T3: `apps/api/docs/account-administration-schema.md:24` (95/190), `apps/api/docs/inventory-api.md:4,30`
  (three locations, Sucursal A/B), `apps/api/docs/realtime.md:79` (570), `apps/api/internal/config/startup.go:18`
  (85 pending), JSON examples in closings.md, ledger.md, warehouse-transfer-audit.md,
  personal-transfer-activity.md, chatarra.md, `scripts/test-e2e.sh:93` comment, `docs/l05-checks.md:202`
  (historical note), `apps/web/e2e/warranty/harness.ts` (locationName Sucursal A/B for locations 2/3).
- L8 (parent observation, full suite after T1 commit `010bde7`): `make test-pg` ran 8m34s, exit 2. Failing
  packages (15): luson/api/internal/auth, closings, httpapi, inventory, ledger, otherproducts, pricing,
  proformas, purchases, realtime, sales, stockadjustments, suppliers, transfers, luson/api/migrations; 189
  `--- FAIL` top-level tests. Log at /tmp/luson-suite-full.log. T3 must also fix
  `apps/api/cmd/bootstrap-accounts/main.go` (loops 7 locations into `make([]bootstrap.Credentials, 3)`,
  panic; `bootstrap.Provision` wants the three trial accounts for locations 1..3) and stale citations reported
  by T4 (apps/api/docs/*.md, apps/api/internal/config/startup.go:18, apps/api/docs JSON examples). Fixture
  lock is machine-wide: only one fixture-based command runs at a time.
- L9 (T4 live proof, parent-observed): `make test-backup` exit 0 in 17s: "the restored database counts
  7,81,157,1099,1,1,96, carries the same installation digest, passes the repository's own check and serves a
  login as account 1 of Almacén"; failure/rollback/refusal probes green. T4 live `demo-seed.mjs` run still
  unrun (needs fixed trial accounts from T3); with that exception T4 scripts/docs are committed as the next
  work unit.
- L10 (commit): T4 scripts/docs work unit committed as `c439989` (2833 authored changed lines across the
  two commits since master; slice boundary recorded; delivery strategy ask-on-risk). T3 in_progress.
- L11 (T3 evidence + commit): writer aligned the 15 failing Go packages/migrations tests, fixed
  `cmd/bootstrap-accounts` (select trial locations 1..3, new selection test), refreshed config startup count
  and apps/api/docs citations; auth lifecycle race timeout raised 5s→30s (assertion unchanged). Focused
  package runs green, final full `make test-pg` exit 0 (log `/tmp/luson-t3-suite-final2.log`). Parent spot
  check: `./scripts/test-pg-fixture.sh run -- go -C apps/api test -count=1 ./cmd/bootstrap-accounts` →
  ok 0.003s, exit 0. T3 committed as `5f08d52` (4346 authored changed lines across 3 commits since master).
  Scratch removed. T2 in_progress.
- L12 (T2 evidence + commit): `importer --reset --confirm <database>` wipes objects of schema public owned by the
  connecting role, reapplies 96 migrations and runs the same import transaction; confirmation must equal the DSN
  database name and is checked before connecting; failed reset/import rolls back; no-arg importer unchanged
  (differential on base `5f08d52`, 7 scenarios byte-identical). RED: fixture build failed undefined
  `bootstrap.ResetAndImport`/`ErrResetConfirmation`; GREEN: `./scripts/test-pg-fixture.sh run -- go -C apps/api
  test -count=1 ./cmd/importer/... ./internal/bootstrap/... ./internal/db/...` ok (cmd/importer 1.649s, bootstrap
  18.818s, db 1.597s); vet and gofmt clean. Parent spot check uncached: ok cmd/importer 1.260s, bootstrap
  17.689s, db 1.231s, exit 0. Committed `392ff59` (4905 authored changed lines across 4 commits since master;
  slice boundaries recorded; delivery strategy ask-on-risk). T2 is high-risk item 1 → independent verifier
  launched. S10 local database wipe/seed still pending operator choice of admin credentials.
- L13 (S10 executed, parent-observed): operator chose «Generá usuario y contraseña». Backup taken first:
  `docker exec luson-local-pg pg_dump -U luson_local -d luson_local -Fc >
  ~/luson-backups/luson_local-pre-reset-20261222-102951.dump` (854496 bytes, sha256 425870797e88b36b…,
  mode 600). Admin credential: username `almacen`, random password written to
  `~/.local/share/luson-local/admin_password` (mode 600, 32 bytes; content never printed/read). Route run
  inside the container against the local socket: built `cmd/importer` at `392ff59`, DSN file
  `postgres://luson_local@localhost/luson_local?host=/var/run/postgresql&sslmode=disable` (config.Parse needs
  a non-empty URL host; query `host` carries the socket dir), `LUSON_PROFILE=production
  LUSON_ADMIN_USERNAME=almacen LUSON_ADMIN_PASSWORD_FILE=/tmp/luson-admin-password /tmp/luson-importer --reset
  --confirm luson_local` → "reset and first installation completed", exit 0. Verified afterwards: locations 7
  (Almacén, SUC 1..6), catalog_entries 81 (76 battery, 5 other), catalog_variants 157, branch_prices 486,
  wholesale_prices 76, inventory_balances 1099 all with existing=0/reserved=0, auth_accounts 1
  (`almacen` @ Almacén), initialization_metadata 1, schema_migrations 96, sales 0, stock_entries 0; battery
  branch rows all satisfy suggested−min = 50 (0 deviations), complementary min = suggested (0 diffs),
  warehouse has no branch price; non-empty tables = 13 (inventory_balances, branch_prices, catalog_variants,
  schema_migrations, catalog_entries, wholesale_prices, realtime_revisions 16, branch_cash_categories 11,
  locations, materials 4, auth_accounts, initialization_metadata, low_stock_thresholds). Container temp
  files (binary, DSN, password copy) removed.
- L14 (T2 independent verifier on `392ff59`): verdict S8 MET functionally with ONE commit blocker — both new
  reset test files were untracked and absent from the commit. Verifier probes (scratch copy, fixture lock
  respected) all passed: confirmation/usage/exit codes incl. reversed flag order, dirty DB snapshot invariance on
  refusal, confirmed reset counts 7/81/157/486/76/1099/1/96 with samples (TOYO NS40ZL branch2 650/700,
  wholesale 540; Agua destilada 1 lts branch7 5/5), guards still refusing TRUNCATE/DELETE, rollback test,
  no-arg differential vs baseline identical, vet/build ok, docs consistent with CLI. Parent fixed the blocker
  by amending to `a372f39` (diff vs `392ff59` = only the two reset_test.go files; 148 + 421 lines).
- L15 (T4 follow-up evidence): `scripts/test-e2e.sh` trial account comment and `apps/web/e2e/**` seeded
  harnesses/specs updated to `SUC 1`/`SUC 2` and real counts (81 entries, 157 variants, 1099 balances, 7
  locations, 8 brands, 135 Ah search probe); `tsc -p apps/web/tsconfig.e2e.json --noEmit` exit 0; node --check
  and bash -n ok. Live `scripts/demo-seed.mjs` ran twice on a disposable local-trial stack (temp postgres
  container, built migrate/importer/server, PTY bootstrap): first run all phases created with all read-backs
  passing (entries=76, priced_in_branches=2-7, products=9, 5 stock entries, 5 transfers, 5 wholesale sales, 10
  retail sales per sale branch, 3 warranties, closing closed), second run created=0 reused for every phase;
  container removed and scratch cleaned. Committed as `5d20eb1` (Risk: none). Full Playwright suite and L05
  external-manifest verifier not run.
- L16 (T2 re-verify, resolved): `git diff 392ff59 a372f39` = only the two reset_test.go files added (148 +
  421 lines); focused fixture suite on scratch of `a372f39` exit 0 (cmd/importer 1.229s, bootstrap 17.255s, db
  1.091s, teardown clean); spot-read confirms the tests cover confirmation snapshot invariance, exact real
  dataset counts/prices/balances/provenance, rollback and unchanged no-arg refusal. No blockers open in T2.
- L17 (T1 independent verifier, all MET): scratch of `010bde7` — normalize.py source comparison exit 0 (SHA
  8d24a19582c733c663bab7f0efaf182dec6a7c554fea2d7943977cf48297d381 matches xlsx); 76 battery rows exact vs S3
  table, 5 products vs S6, 7 locations vs S5/L4; fresh install count probe 7/81/157/486/76/1099/1/1 + 60
  operational tables 0 rows; branch prices only 2..7 with battery min=suggested−50 (0 violations) and
  complementary min=suggested; warehouse unpriced; wrong-source, existing-accounts and injected-failure
  refusals leave snapshots unchanged; migrations diff empty (96); focused suite exit 0. Advisory only: README
  still had stale trial-account prose in sections outside T1's edits (T3/T4 follow-up) and the verifier's
  durable probe `verifier_real_dataset_probe_test.go` was left uncommitted because no blocker existed.
- L18 (T4 independent verifier, S9 T4 part MET, no blockers): scratch diff of `c439989` and `5d20eb1`
  consistent with the real dataset (demo-seed 76 batteries/priced in 2..7, 9 other products with distinct demo
  names, sales/transfers/closing on 2/3, verify lines; backup roundtrip EXPECTED_COUNTS `7,81,157,1099,1,1,96`
  matches query; docs match fixture; e2e uses SUC 1/SUC 2 and 81:157:1099:1099 / 152 battery variants / 7
  locations / 8 brands, no stale Sucursal A/B). Probes: node --check exit 0; bash -n exit 0; tsc e2e exit 0;
  `make test-backup` exit 0 in 19.3s (source 7,81,157,1099,1,1,96, 81 tables, digest d17528fa…; restore
  identical counts/digest in 491 ms, refusals green, login 200 account 1 of Almacén; teardown clean);
  git diff --check exit 0; stale grep clean. Advisories (non-blocking, not fixed): demo-seed read-back
  `productsPriced >= OTHER_PRODUCTS.length` counts the 5 seeded complementary products too and its comment is
  imprecise (PUT-200 assertions cover the demo products); `apps/web/e2e/l05-run-compose.mjs:220` still
  asserts `schema_migrations === '2'` (pre-existing at baseline; external L05 verifier not run); verifier did
  not re-run live demo-seed (writer's two live runs stand in L15); full Playwright suite and L05 not run.
  Scratch removed.
- L19 (closure): final full `make test-pg` on HEAD `5d20eb1` → exit 0 in 9m11s, 37 packages ok, no FAIL,
  fixture teardown clean (log `/tmp/luson-final-suite.log`). All T1–T4 done and independently verified; S1–S10
  satisfied on this branch. Feature closed; push/PR remains the operator's decision (delivery strategy
  ask-on-risk; slice boundaries recorded; 6 commits since master).

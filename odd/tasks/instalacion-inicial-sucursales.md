# Instalación inicial con usuarios de sucursal y comisiones (instalacion-inicial-sucursales)

A fresh production installation (and the reset-and-seed route, which uses the same import) must start with the six branch operators and the six commission rates already loaded, so the server can be used from day one without hand-creating them. Branch `feat/instalacion-inicial-sucursales` from `master` = `4ec0710`; delivery strategy `ask-on-risk`; test runner `make test-pg` plus `make test-backup`.

## Specs

- **S1. The real initial dataset now includes the branch users and commissions.**
  User: «ahora quiero que esta DB sea la inicial, actualmente esta solo en local. pero cuando instale el
  sistema en el servidor quiero que se inicialice con estos datos y ya a partir de ahi comience a usarse.
  Como hacemos?» The documented production installation (`cmd/importer` -> `bootstrap.Import`) and the reset
  route (`importer --reset --confirm <database>`) must leave an installation that already has the staff and
  commission data described in S2–S3, in addition to everything the real dataset already seeds (7 places
  Almacén/SUC 1..SUC 6, 81 catalog entries, 157 variants, 486 branch prices, 76 wholesale prices, 1099 zero
  balances, provenance, first administrator from `LUSON_ADMIN_USERNAME`/`LUSON_ADMIN_PASSWORD_FILE`).
- **S2. Six branch accounts, enabled and forced to change password, with no usable initial password.**
  User decision: «Sin contraseña usable: admin las resetea». Seeds exactly these accounts, all `enabled =
  true`, `must_change_password = true`, `authority_version = 1`, assigned to their branch location:
  | location_id | branch | username | display_name |
  |---|---|---|---|
  | 2 | SUC 1 | `rodrigo.fernandez` | `RODRIGO FERNANDEZ` |
  | 3 | SUC 2 | `rodrigo.castro` | `RODRIGO CASTRO` |
  | 4 | SUC 3 | `romel.gallardo` | `ROMEL GALLARDO` |
  | 5 | SUC 4 | `sebastian.velasquez` | `SEBASTIAN VELASQUEZ` |
  | 6 | SUC 5 | `oriel.cardozo` | `ORIEL CARDOZO` |
  | 7 | SUC 6 | `fernando.tola` | `FERNANDO TOLA` |
  Each password hash comes from a fresh random password generated at installation time that is never
  written to disk, logged, echoed or returned: no one can log in with it. The account is activated the
  documented way: the warehouse administrator resets its password from Administración
  (`POST /api/admin/accounts/{id}/password`, already existing, which never needs the old password and forces
  `must_change_password`), and the encargado changes it at first login. The first administrator (account 1,
  warehouse) keeps being created from the operator's env credentials, with `display_name = 'ARIEL COSON'`
  (the warehouse encargado in the same sheet) and `must_change_password = true` as today.
- **S3. Six commission rates configured by the administrator.**
  Sheet `INFORMACION DE SUCURSALES` column `PAGO` mapped as confirmed: "Sueldo fijo" and "Trabaja solo por
  pasión" mean no commission (rate 0.00, so a settlement can still be proposed instead of refusing
  `commission_rate_missing`); "4.5%" and "Sueldo fijo + 3%" mean the stated percentage:
  | branch_location_id | SUC | PAGO | commission_rate_percent |
  |---|---|---|---|
  | 2 | SUC 1 | Sueldo fijo | `0.00` |
  | 3 | SUC 2 | 4.5% | `4.50` |
  | 4 | SUC 3 | Sueldo fijo + 3% | `3.00` |
  | 5 | SUC 4 | Sueldo fijo | `0.00` |
  | 6 | SUC 5 | Sueldo fijo + 3% | `3.00` |
  | 7 | SUC 6 | Sueldo fijo + 3% | `3.00` |
  Six `branch_settings` rows, authored by account 1 (`updated_by_account_id = 1`, the warehouse
  administrator; the `admit_branch_settings` rule is satisfied), inserted inside the same import
  transaction after the administrator exists; no row for branch 1 (the warehouse never settles commission
  to itself). Values stored as canonical two-decimal percentages in 0..100.
- **S4. Versioned staff/commission fixture with provenance from the real Excel.**
  The staff and commission data lives in a versioned fixture file separate from `catalog.json` (which must
  keep normalizing to exactly the workbook as today, asserted by `apps/api/fixtures/normalize.py`). The
  new fixture records the source file SHA-256 (`PDF-assets/datos-luson.xlsx` =
  `8d24a19582c733c663bab7f0efaf182dec6a7c554fea2d7943977cf48297d381`) and sheet `INFORMACION DE SUCURSALES`,
  and the loader validates it before any database work: exactly 6 branch operators, 6 commission rates,
  valid username pattern and unique usernames, locations 2..7 (never 1), display names and rates matching
  S2–S3, canonical two-decimal rates within 0..100, and the warehouse manager name `ARIEL COSON`. A
  corrupted/mismatching fixture is refused before any write, atomically.
- **S5. Existing guards, contracts and atomicity stay untouched.**
  No migration is added or edited (96 `.sql` files stay byte-identical). The existing admission triggers
  and CHECKs are honored, not bypassed: account ids allocated by the account trigger, branch accounts
  `id <> 1` at locations `<> 1`, `admit_branch_settings` accepting only author account 1 at location 1;
  `auth.HashPassword` for every hash; import remains one transaction with its named refusals (existing
  accounts, partial dataset, invalid source, injected failure leaving zero rows). HTTP contracts,
  SQLSTATE codes and guards keep their behaviour. No password, hash or credential is committed to the
  repository.
- **S6. Everything that stated the old initial installation follows the new one.**
  Tests that assert the first installation output (bootstrap import/reset tests, `cmd/importer` reset
  tests, any snapshot/count check) now expect 7 `auth_accounts` (account 1 admin + 6 branch accounts with
  S2 fields and unverifiable random hashes) and 6 `branch_settings` rows with S3 rates/author; they also
  assert the admin `display_name`. `scripts/backup-restore-roundtrip.sh` expected counts follow the same
  installation (accounts 1 -> 7) and still pass `make test-backup`. Docs (`docs/first-installation.md`,
  `docs/local-deployment.md`, `README.md`, `apps/api/docs/administration.md`, `apps/api/docs/closings.md`
  and the catalog fixture docs as applicable) describe the seeded accounts, commissions and the
  admin-resets-password flow, with no stale claim that every non-admin operator is created by hand. Full
  `make test-pg` stays green; no stale old count remains in touched files.
- **S7. The current local database is not touched.**
  The local `luson_local` database already holds the six accounts and six commission rates created through
  the API; it matches S2–S3 (its branch passwords are the temporary ones in the operator's private file).
  This change does not reset, edit or re-seed the local database; it makes every new server installation
  start with the same shape. Deliverable proof runs on the ephemeral Postgres test fixture.

## Tasks

- T1 — Staff/commission fixture + loader validation + `bootstrap.Import` seeding of the 6 branch accounts, admin display name and 6 commission rates; tests (RED/GREEN/PRESERVE), scripts counts and docs (S1–S6). Writer: `gentle-ai-worker`. Status: done — verifier all MET; merged to master `1c0ab2d`. Commit: `d3b6efa`.
- T2 — CI regression on master: Dockerfile copies only `fixtures/catalog.json` and `embed.go`, so the image build fails `pattern staff.json: no matching files found`; copy `apps/api/fixtures/staff.json` into the api stage and prove `make image-check` (S6 build). Writer: `gentle-ai-worker`. Status: done — `make image-check` exit 0 (writer + parent spot check); independent verifier RESOLVED. Commit: `e891e68`.

## Log

- L1 (user, verbatim): «Bien pa. \n\nahora quiero que esta DB sea la inicial, actualmente esta solo en local. pero cuando instale el sistema en el servidor quiero que se inicialice con estos datos y ya a partir de ahi comience a usarse. \nComo hacemos?»
- L2 (user answer): «Sin contraseña usable: admin las resetea» — the six branch accounts are created enabled with `must_change_password` and an unusable random password; the administrator resets each password from Administración when handing access over. No secrets stored in the repo.
- L3 (exploration evidence): `bootstrap.Import` (`apps/api/internal/bootstrap/install.go:157-165`) inserts account 1 only (username/location/password_hash, must_change true, enabled true; display_name default ''); prices written after because they audit account 1; provenance in `initialization_metadata` (`install.go:152`). `auth_accounts` constraints: username UNIQUE CHECK `^[a-zA-Z0-9_.-]{3,64}$`, `(id=1 AND location_id=1 AND enabled) OR (id<>1 AND location_id<>1)`, duty assignment trigger allocates ids (014:24-34), retirement guard (017:66-87). `branch_settings` (`034_branch_closings.sql:37-45`): PK branch_location_id, rate numeric(5,2) CHECK 0..100, updated_by_account_id FK, `admit_branch_settings` requires author id=1 at location 1 and rejects branch 1 (034:632-649). Password reset route exists (`POST /api/admin/accounts/{id}/password`, httpapi/administration.go:294-325) and never needs the old password (auth/administration.go:357-385, credential_reset.go:22-28), exposed in admin UI (AccountAdministration.tsx:74,109). Fixture layout: `apps/api/fixtures/catalog.json` pinned to workbook normalization by normalize.py:205-216; `internal/catalog/locations.json`; Source only exposes Catalog+Locations; FixtureSHA256 hashes catalog.json only. Counts to update: bootstrap/import_test.go:168-171,466; bootstrap/reset_test.go:187-189,205; cmd/importer/reset_test.go:132-135; scripts/backup-restore-roundtrip.sh:34 EXPECTED_COUNTS `7,81,157,1099,1,1,96`; docs first-installation.md:6-15,212-215,271-276; local-deployment.md:294-299,342-346; README.md:248-249,626-628,647-649; apps/api/docs/administration.md, closings.md.
- L4 (T1 evidence + commit): new `apps/api/fixtures/staff.json` (source SHA + sheet INFORMACION DE SUCURSALES + manager ARIEL COSON + 6 operators + 6 rates) embedded and validated by `internal/catalog/staff.go`; `normalize.py` derives/checks it keeping catalog normalization unchanged; `bootstrap/install.go` seeds admin display_name, six branch accounts (fresh random `auth.HashPassword`, plaintext never stored/logged/returned) and six branch_settings after account 1 inside importTx. RED: account count 1 vs 7, undefined Staff/LoadStaff/DecodeStaff, fresh branches 0 vs 6. GREEN: `HOME=/home/luis ./scripts/test-pg-fixture.sh run -- go -C apps/api test -count=1 -p 1 ./internal/catalog ./internal/bootstrap ./cmd/importer` exit 0 (catalog 0.008s, bootstrap 26.196s, importer 1.228s); normalize source comparison exit 0; vet ./... exit 0; gofmt clean; `make test-backup` exit 0 with counts `7,81,157,1099,1,7,96`; full `make test-pg` exit 0 (log /tmp/luson-test-pg-full.log). PRESERVE: pre/post import refusal subtests identical. Parent spot check uncached: normalize exit 0, focused fixture suite exit 0 (catalog 0.008s, bootstrap 27.623s, importer 1.325s, teardown clean). Committed `d3b6efa` (Risk item 2); independent verifier launched. Local DB untouched (S7).
- L5 (T1 independent verifier): all S1–S7 MET, no blockers. Scratch probes: fresh import 7 accounts/6 settings/counts 7,81,157,486,76,1099; branch hashes argon2id, none verify against admin password/username/display names/empty/trivial/random guesses, fresh hashes differ per install; 6 branch_settings exact rates author 1, none for branch 1; corrupted staff refusals leave snapshot unchanged on Import and ResetAndImport (15 variants); migrations diff empty; focused fixture suite exit 0 (catalog ok, bootstrap 28.288s, importer 1.541s); independent probe 37 subtests PASS; `make test-backup` exit 0 (7,81,157,1099,1,7,96, digest includes branch_settings, login account 1 of Almacén); docs/scripts consistent. Advisories (non-blocking): EXPECTED_COUNTS line has no separate branch_settings column (covered by digest); verifier could not run normalize.py workbook comparison in scratch because PDF-assets/datos-luson.xlsx is not tracked in the repo (parent ran it in workspace: exit 0). Scratch removed.
- L6 (closure): T1 done, independently verified; local DB untouched. Waiting for operator decision to merge/push `feat/instalacion-inicial-sucursales` (1 commit `d3b6efa`, plus doc commit) into `master`.

- L7 (CI failure on master `1c0ab2d`): verify run 51126629235 jobs go/frontend/go-postgresql green, `image` failed in `make image-check`: `fixtures/embed.go:9:12: pattern staff.json: no matching files found` because Dockerfile:21 copies only embed.go + catalog.json into `./fixtures/`. T2 added: copy `apps/api/fixtures/staff.json` in the api stage and prove `make image-check`.

- L8 (T2 fix): Dockerfile:21 now copies `embed.go`, `catalog.json` and `staff.json` (2 authored lines, only the fixtures COPY line). Committed `e891e68` on `fix/dockerfile-staff-fixture`. Writer ran `make image-check`: exit 0, "the runtime image builds"; parent spot check `make image-check`: exit 0 in 2s (cached layers), `Image luson-local:latest Built`, "the runtime image builds"; `git diff --check` exit 0. Risk item 5 (image build for delivery) → independent verifier launched.
- L9 (T2 independent verifier): RESOLVED. Diff 1c0ab2d..e891e68 touches only the Dockerfile api-stage fixtures COPY line (adds staff.json; all files embed.go embeds are copied; no other Dockerfile line or apps/api file changed). `make image-check` in isolated scratch exit 0 in 2000ms: COPY with staff.json, api go build layer, `Image luson-local:latest Built`, "the runtime image builds". Baseline statically confirmed missing staff.json while embed.go embeds it. No blockers/advisories affecting verdict. Scratch removed.

# Frontend architecture refactor (refactor del frontend)

`apps/web/src` is 89 `.tsx` and 140 `.ts` files flat in one directory — ~98,318 lines with a single
subdirectory — and every screen builds its own transport, its own money format and its own place in
an authorization ternary. This vertical gives the tree a shape, the money one home, the transport one
implementation and the authority a declared table, **without changing behaviour**: the existing test
suite is the contract. Base `master` = `606e66a`, clean tree, 2026-12-09. The diagnosis and this
document were the first slice (L2); **L5 authorizes the whole vertical**, so T1-T7 are the plan of
record on branch `feat/refactor-frontend`.

## Specs

- **S1. One screen is one folder.** «yo abro web/src y automaticamente veo muchos archivos .tsx y
  .ts, es dificil navegar por pantallas/feature» and «en una futura vertical me gustaria refactorizar
  el front mejorar arquitectura y buenas practicas». The target tree is
  `app/` (routes + shell), `shared/` (money, http, ui, dates), `features/<name>/`
  (`api.ts`, `model.ts`, `ui/`, its own `*.test.ts`). Two rules carry the change: **a feature is a
  folder** — everything a screen needs lives together instead of six root files sharing a camel-case
  prefix — and **a feature never imports from another feature**, only from `shared/`. Measured
  today: 89 `.tsx` and 140 `.ts` at the root, one subdirectory (`src/shared/`), whose entire content
  is `TransferDate.tsx` plus its test, imported by 23 screens.
- **S2. The money has one home.** «mejorar arquitectura y buenas practicas». There is exactly one
  implementation of the money vocabulary — parse, format, group, cap — in `shared/money.ts`, taken
  from the canonical one that already exists (`pointOfSaleModel.ts:11-64`) and never re-derived.
  Measured today there are four independent re-derivations (`catalogPricesModel.ts:511,528,537`,
  `purchaseModel.ts:34,53,134`, `closingModel.ts:439,446,451,473,1265`,
  `administrationModel.ts:184`), three different typed-amount parsers, and the same
  thousands-separator regex in four files. The cross-feature imports that the duplication created
  must be gone: `wholesaleSale` reads `pointOfSaleModel` (`WholesaleSale.tsx:2`,
  `wholesaleSalesModel.ts:4`), `wholesaleBusinesses` reads the price catalogue
  (`wholesaleBusinessesModel.ts:2`), `Purchases.tsx:3` reads the counter's payment splitter, and
  eight more screens read `pointOfSaleModel` for nothing but a formatter. The three verbatim copies
  of `const money = (cents) => closingMoneyText(cents)` (`Metrics.tsx:60`,
  `MetricsConsolidated.tsx:90`, `Cash.tsx:71`) collapse into the shared one.
- **S3. The transport has one implementation.** The JSON content-type check, the CSRF token regex,
  the abort/network classifier and the error envelope are declared **once**, in `shared/http.ts`,
  and no module outside it calls `fetch(`. Measured today: 21 `*API.ts` modules plus
  `useInventory.ts` hand-roll the same trio — `jsonHeader` declared in 14 files, the CSRF regex in
  14 files across 17 sites, the abort classifier in 15 files across 29 sites — with 31
  `*AdmittedErrors` tables and 20 `*ErrorMessages` tables. The extraction keeps every existing
  difference that a test pins (CSRF sent only with a body, `closingsAPI.ts:1295` sending it on POST
  only, the three modules that parse with `lossless-json`, the two that hand back a raw `Response`)
  as an option of the shared function, not as a copy.
- **S4. Authority is declared, not branched.** «no estamos siguiendo buenas practicas». A screen's
  hash, title, authority and component are **one entry in one table** (`app/routes.ts`), and the
  shell reads the table. Today the decision is a ternary per section (`App.tsx:269`
  `identity.location.id === 1`, then `warehouse && …` / `branch && …` between `:283` and `:336`),
  the menu is the only thing that hides the warehouse's screens from a branch (`App.tsx:489-513`),
  and adding a screen means touching ~10 places in 3 files — including the `aria-current` exclusion
  list at `App.tsx:140`, which is 19 negated terms and has to grow by one every time. Completion is
  measurable: `App.tsx` under 120 lines, and the "no branch ever sees the wholesale surfaces" promise
  enforced by the table instead of by the menu plus a fallthrough.
- **S5. Pure movement.** The 5,461 existing tests over 116 files (one skipped) are the contract —
  counted by the runner, not by grepping `it(`: that undercounts by half because `it.each` and the
  table-driven files are invisible to it, and this document carried the wrong number until T1
  measured it. A slice that moves code changes no observable behaviour, and every pre-existing test
  passes **unchanged** — a test that has to be edited to keep passing is evidence the move was not
  pure, and belongs to a separate slice that states the behaviour change. A slice that fixes
  something is not a refactor slice.
- **S6. The safety net comes before the move.** Today access per identity is asserted only by
  scattered absences (`App.test.tsx:1794`, `:2327`, `:2428`, `:2650`, `:2706`, `:2774`) over 144
  mounts of `<App />`, with no test that enumerates the whole surface. Before any file moves, one
  test walks **every entry of the route table** with **every identity** and asserts menu presence or
  absence, title, `main` id and `aria-current` — that test is what makes moving 98k lines safe, and
  it must exist and be red-or-green by construction before T4.
- **S7. The linter holds the shape.** `no-restricted-imports` forbids a feature importing another
  feature, each feature exposes one public barrel, and an oversized-file warning exists. Biome is
  already configured (`biome.jsonc`, `npm run lint`) and the convention must be enforced by the tool,
  not by review attention.
- **S8. The money paths have browser coverage.** The end-to-end suite covers issuing a wholesale
  sale, collecting on it and cancelling it — the paths that move money and stock, which today are
  covered by unit and component tests only.
- **S9. No new machinery.** No state library (Redux, Zustand, TanStack Query), no component library,
  no CSS rewrite, no visual redesign, no new runtime dependency. The refactor is movement and
  ownership, not a new stack: a refactor that also changes how things look cannot be reviewed as a
  refactor.
- **S10. Sequencing and review size.** This runs as its own vertical, after any in-flight feature is
  merged — never mixed with new functionality. Cuts 1-3 (shared money, shared transport, route
  table) are one reviewable unit; the folder migration is **one commit per feature**, ordered from
  the smallest screens to the largest, so no commit is unreviewable.

## Tasks

Not started — L5 authorizes all of T1-T7. Each task names its specs, its route and records its
commit when it closes.

- [x] **T1 — `shared/money.ts`.** The single money vocabulary, seeded from `pointOfSaleModel.ts:11-64`,
  plus the deletion of the four re-derivations and the three screen-level wrapper copies, and the
  removal of the cross-feature imports they caused. Specs: S2, S5. Route: `apps/web/src/shared`,
  `apps/web/src/{catalogPricesModel,purchaseModel,closingModel,administrationModel,pointOfSaleModel}.ts`,
  the importing screens. Commit: 4d7b071. Closed with the shared module importing nothing, the
  eleven importers of `pointOfSaleModel` untouched, four re-derivations reduced to wrappers that keep
  their own face (`$ 85.000`, `-Bs 300,00`, `− Bs 35,00`, `Bs 1.234,56`) and 60 new tests; no
  pre-existing test edited. The slice is 456 lines (339 of them the new module and its tests): over
  the ~400-line review unit, and declared here because the movement and its pinning test cannot be
  separated.
- [x] **T2 — `shared/http.ts`.** One read/write pair carrying the content-type check, the CSRF regex
  and header, the abort classifier and the answer read, with the existing per-module differences as
  options. Specs: S3, S5. Route: the 21 `*API.ts` modules and `useInventory.ts`. **Part 1 closed** in
  `ba10408`: `shared/http.ts` (121 lines, imports nothing, returns an `HttpOutcome` value and never
  throws, so every module keeps its own `*APIError`, admitted-status map and Spanish messages) plus
  72 tests, and the three read-only GETs migrated (`metricsAPI`, `ledgerAPI`,
  `metricsConsolidatedAPI`, +39/−51, no test edited). Independently verified PASS-with-findings;
  decisions recorded in L7. **Part 2 open:** the 18 remaining `fetch(` sites. Two of them need
  options the interface does not have yet — an extra request header (`X-Luson-Passive` in
  `warrantyCasesAPI.ts:137`, `transferAPI.ts:29`, `useInventory.ts:35-37`) and a byte answer
  (`arrayBuffer()` in `transferAPI.ts:86`, `transferUnifiedReconciliationAPI.ts:31`) — and
  `warehouseTransfersAPI` must move before `metricsAPI` can drop its leftover
  `metricsJSONContentType`/`metricsTransportFailure`. **Part 2a closed** in `d367f05`: the
  extra-headers option plus three widenings the delegated modules forced, each declared — `body`
  accepts `FormData` because `cashAPI` uploads a photo (no content type, the browser owns the
  boundary), the header bag is a plain record so the pre-existing `init.headers['X-CSRF-Token']`
  assertions still hold without editing a test, and `credentials`/`cache` are passable so
  `useInventory`'s `...init` keeps winning. Twelve modules migrated (54 `fetch` sites in 19 modules
  are now 12 in 7), +39/−51 style movement, no pre-existing test edited, independently verified
  PASS-with-findings with no weakened guard. **Part 2b open:** `salesAPI`, `closingsAPI`,
  `purchasesAPI`, `proformasAPI` (the three `lossless-json` parsers), `transferAPI`,
  `transferUnifiedReconciliationAPI` (raw `Response` and `arrayBuffer` answers, so the byte-answer
  option is still missing) and `warehouseTransfersAPI`. **Part 2c closed** in `4f68a4d`, and
  with it **S3 is met**: `fetch(` lives only in `shared/http.ts`. `sourceInventory.ts` — a transport
  hidden behind a `fetcher` parameter that the grep could not see — migrated with the one option that
  made it honest, `readBody?: (status, json) => boolean`: refused, the answer's body is never read,
  which is how that reader keeps its promise never to consume a private failure body, and
  `TransferDetail.test.tsx` passes **unedited** as the proof. The six inline copies of the CSRF
  alphabet in `transferAPI` and `transferUnifiedReconciliationAPI` now call `csrfTokenIsValid`. The
  bounded operation-key shapes (`{16,128}`) and the session token's `{43}` were left alone on purpose:
  different alphabets with different meanings, not copies of this one.
- [x] **T3 — `shared/ui/`.** The repeated pieces the screens already duplicate: the money wrapper, the
  date cell that currently lives alone in `shared/`, the chips, the pager and the notice. Specs: S1,
  S5. Route: `apps/web/src/shared`. **Closed** in this unit's commit, and the layer is real this time:
  four pieces out of measured duplication (the feedback line 51 sites, the chip 14, the catalogue pager
  4, the history pager 3 — 72 copies in 10 screens, +135/−180), each with its own test. What it refused
  to extract is the interesting half: the money cell has ten sites but three different formatters and
  the same class carries quantities, so no three identical copies; `TransferDate` is already shared and
  moving it would edit its own test; and the `stock-message`/`warranty-message` families belong to one
  area's stylesheet, which T5 will move back into that feature. **Lint went from 320 to 316 warnings
  without fixing anything**: six copies of one a11y notice now live in two places instead of six.
- [x] **T4 — `app/routes.ts` + `app/shell.tsx`, and the per-identity test.** One entry per screen with
  hash, title, authority and component; `App.tsx` reduced below 120 lines; the route table test of
  S6 written first and green before the extraction. Specs: S4, S5, S6. Route: `apps/web/src/app`,
  `apps/web/src/App.tsx`, `apps/web/src/{navigation.ts,App.test.tsx,navigation.test.ts}`.
  Commit: pending.
  **Closed.** Part 1 wrote the net first (`1e5f864`): `appSurface.test.tsx`, 113 tests, 28 hashes × 4
  identities with literal expectations, mutation-proved by the parent (removing one screen's gate makes
  it fail). Part 2 landed the table and the frame: `app/routes.ts` states 27 entries with `hash`,
  `route`, `title`, `main`, `menu`, `audience`, `tag`, `branches`, `unready`, `private` and
  `component`; `app/shell.tsx` holds `maySee`/`tagReady`/`contentOf`/`viewOf` and the table-driven
  navigation; the screen adapters moved to `app/screens.tsx`, `app/inventory.tsx` and `app/login.tsx`;
  `navigation.ts` went from 102 lines of if-chains to 33 of lookups. **`App.tsx` is 98 lines** (from
  629). `appSurface.test.tsx` and `App.test.tsx` were never edited — proven byte-identical to the
  previous commit — which is what says no identity gained or lost a screen.
- [x] **T5 — Feature folders.** Move each screen into `features/<name>/` with `api.ts`, `model.ts`,
  `ui/` and its tests, one commit per feature, smallest first. Specs: S1, S5. Route:
  `apps/web/src/features`. Commit: pending.
  **Partition measured (L13): 9 features, not 28**, and the order that avoids doing any import twice.
  Layers and one direction, enforced by the linter: `features/* → domains/ → shared/`, plus `app/`
  (shell, routes, session, inventory controller). `features/*` never imports `features/*`.
  - **Round A, first and blocking:** the seven business contracts read by more than one area move to
    `domains/`: `transferModel`, `pointOfSaleModel`, `catalogPricesModel`, `catalogPricesAPI`,
    `salesAPI`, `usedStockModel`, `warrantyCasesAPI`; and to `shared/` the mechanics that cross areas:
    `metricsAPI` (a generic transport with no rule of its own) and `catalog-prices.css`,
    `point-of-sale.css`, `administration.css`.
  - **Rounds 1-3, closed:** `features/proformas` (2 screens, 3 modules), `features/wholesale` (2/6),
    `features/closing` (6 screens, 7 modules). **Round 4 closed** in `63aee64`: `features/transfer`, 96
    files (14 screens/components, 28 modules, 10 stylesheets, 44 tests), 175 import lines and 22,651 lines
    identical on both sides of the move. **Round 5 closed** in `42f3582`: `features/warranty`, 12 files, 32
    import lines, 4,093 lines identical; its models and transport were already in `domains/`, so no
    `api.ts`, no `model.ts` and nothing renamed.
    **Round 6 closed** in `33fc453`: `features/stock` (three screens, three transports, three models, two
    stylesheets, nine tests, 20 files, 37 import lines, 11,901 lines identical). **Round 7 closed** in
    `bcf8b50`: `features/admin` (2 screens, 8 files, 13 import lines, 1,375 lines identical). **Round 8
    closed** in `2a0d07c`: `features/catalog` (5 screens, 11 modules, 11 tests, 22 files, 37 import lines,
    6,816 lines identical). **Round 9 closed** in `61b2ffc`: `features/pos` (2 screens + `PointOfSale`'s
    test) and `shared/point-of-sale.css`, which closes decision B. **The folder work is done.**
  - **Rounds 5-9:** `features/warranty` (4), `features/stock` (3), `features/admin` (2),
    `features/catalog` (5), and last `features/pos` — which owns nothing until `pointOfSaleModel` and
    `salesAPI` are homed, so `PointOfSale.tsx` and `SalesHistory.tsx` are the only screens still flat at
    the end.
  - **Close:** flip the linter to the strong rule (`features/*` imports only `shared/`, `domains/`,
    `app/`) and assert no module is left at the `src/` root.
  - Each round is one commit, green on its own, and a feature moves only when its closure is closed.
  **Round A closed.** `domains/` holds eleven contracts with their tests (`model`, `transferModel`,
  `pointOfSaleModel`, `catalogPricesModel`, `catalogPricesAPI`, `salesAPI`, `saleReturnModel`,
  `usedStockModel`, `warrantyCasesModel`, `warehouseWarrantyModel`, `warrantyCasesAPI`) and reaches
  only `../shared/` — no `domains/` module imports anything left at the `src/` root. `shared/` gained
  `metricsAPI`, `catalog-prices.css`, `administration.css` and `ui/icons.tsx`. Twenty-seven `git mv`,
  155 files touched, **220 insertions for 220 deletions and every one of them an import path**, each
  moved file's line count identical. `point-of-sale.css` stays at the root by decision B: its consumer
  test reads the sheet from disk, and the standing rule is that no pre-existing test is edited — which is
  what lets every round claim a pure move. It travels in round 9 with `features/pos`.
- [~] **T6 — Linter locks.** `no-restricted-imports` between features, one barrel per feature, the
  size warning. Specs: S7. Route: `apps/web/biome.jsonc`. **Weak lock in** in `94891be`: a
  `noRestrictedImports` override scoped to `src/features/**` at level `error` forbids any relative
  specifier that resolves into a sibling feature, with a message that says what to do instead (reach
  `shared/`, `domains/` or `app/`, or move the shared contract into `domains/`). Proven by mutation: a
  forbidden import fails `npm run lint` with that exact message, and the same mutation with the rule
  off does not — so the error is the rule's, not a pre-existing one. The specifier list is written out
  per feature name on purpose: Biome matches the glob against the specifier string, so `**/ledger/**`
  would also catch a legitimate `../../shared/ledger/ui`. **Still open:** the strong rule (a feature
  may not read anything at the `src/` root), the one-barrel-per-feature rule and the oversized-file
  warning. The strong rule is only writable once the two declared root reads are homed:
  `src/useInventory` into `app/`, and `src/point-of-sale.css` into `features/pos` with the test that
  reads the sheet from disk moving with it. Depth coverage today is relative levels 1 and 2, which
  matches the planned `features/<name>/{api.ts,model.ts,ui/,*.test.ts}` shape.
- [x] **T7 — The money paths end to end.** Browser coverage of issuing, collecting and cancelling a
  wholesale sale. Specs: S8. Route: `apps/web/e2e`. **Closed** in `c3dc944`: six tests over Chromium
  against a real Go API and a real PostgreSQL, in a new `e2e/wholesale/` folder with one new playwright
  project depending only on the session setups. Executed, not merely written: my own cycle gives 9
  passed in 8.1s with the teardown leaving nothing behind. What they pin is the property that would be
  worst to break silently — issuing 3 units moves warehouse stock 5 → 2 while **branch A's stock, cash
  ledger and metrics stay byte-identical**, so the wholesale money is provably not the branch's money;
  collecting moves no goods (deep stock comparison, not one field); cancelling returns stock and takes
  the balance out of the business account while the document keeps its own total. Each path also pins
  its refusal: paying above the balance, and cancelling a sale that already has a collection. The
  assertions were proved by breaking one — an expected `7.300,00` failed against the screen's real
  `Bs 7.200,00`.

## Follow-up

- **`send` cannot tell a read from a write with no token (A1).** A `POST` carrying a body and no
  `csrf` travels with no `X-CSRF-Token`, which is exactly what every module does today: the shape
  check refuses a *malformed* token but the absence of one is a read's absence. Hardening it — a
  non-GET method requiring a token, its own spec and its own test — is a separate slice, deliberately
  not folded into a movement, and it is not pinned as behaviour today because pinning it would
  freeze the hole. The verifier sharpened it: with `csrf` absent, a caller-supplied `x-csrf-token`
  header also travels unvalidated (`useInventory` did exactly that at the base), and a caller-stated
  `Content-Type` beside a `FormData` body would break the multipart boundary. Neither is reachable
  from a screen today; the type does not prevent them, only convention does, and both belong to the
  same hardening slice.
- **The removed `instanceof` rethrow (A2) is deliberate.** `metricsAPI`, `ledgerAPI` and
  `metricsConsolidatedAPI` used to rethrow their own error class from the `catch` around the fetch.
  After the movement nothing inside `http.send` can throw it (the function never throws), so the
  guard is unreachable; the verifier proved the only way to observe the difference is a fetcher that
  throws a module error class, which a real `fetch` cannot do. Any other thrown value is `network`,
  which is the classifier's consistent answer. The same removal happened in `warehouseTransfersAPI`
  in part 2b-1, and so did two cousins of the same family: `reply.headers?.get(...)` where the base
  called `headers.get(...)`, so a reply with no `Headers` object now yields the module's
  `invalid_response` instead of a raw `TypeError` — reachable only with a hand-built test double,
  never with a real `Response`.

- **The web suite's load-sensitive tests, now measured instead of rumoured.** Eleven full runs on
  2026-12-09, split evenly around T1's diff: **six with the change (two red) and five on the base
  tree (one red)**, and the failures were three *different* tests — `WarrantyCases` S30, `App.test`
  "does not carry the open decision" and `App.test` "restores a typed #/auditoria-despachos hash" —
  none of them in a file T1 touched, each passing in isolation. The mechanism is the one the repo
  has been recording since `odd/tasks/account-administration.md:65`: a test that awaits an effect
  driven by a fetch (`findByRole` with Testing Library's 1,000 ms `asyncUtilTimeout`, a 5,000 ms
  `testTimeout`) under ~117 vitest workers competing for CPU. Same family already written down in
  `compras-por-periodo.md:49`, `conteo-asumido.md:44`, `closings-other-products.md:140`,
  `rendicion-de-cuentas.md:146` and `transfer-requests.md:521-522`. **Declared, not fixed:** fixing it
  is not a movement, and raising the timeouts would hide it. It costs every future vertical one
  re-run to tell a flake from a regression, and the honest fix is its own vertical.

- **The five largest modules stay large after the move.** `closingModel.ts` (2,681 lines) mixes the
  money layer, the payload builders, the document parsers and the view state; `closingsAPI.ts`
  (1,581) carries a 29-member error union; `salesAPI.ts` (1,427) holds sale and return with two
  vocabularies; `ClosingWorkspace.tsx` (1,321) holds 23 `useState` and 25+ effects; `Purchases.tsx`
  (1,214) holds 35 `useState` and two drafts. Folders make them findable; splitting them is its own
  vertical with its own specs.
- **`shared/` is not a layer today.** Its whole content is `TransferDate.tsx`, which 23 screens
  import — the previous attempt at a shared layer delivered one helper, and that is the measured
  reason this vertical exists.
- **`e2e/transfer-unified/fixture.tsx` is stale and no check can see it.** It imports
  `../../src/TransferPending`, `../../src/transferUnifiedReconciliationFixtures` and `../../src/model` —
  three paths that no longer exist: Round A moved `src/model` to `domains/model`, and round 4 moved the
  other two into `features/transfer/`. It is **not typechecked** (`tsconfig.e2e.json` includes
  `e2e/**/*.ts`, and this file is `.tsx`), **not linted** (`npm run lint` is `biome lint src`) and **not
  run** by any command in T5's check list, which is why the rot predates this round and went unnoticed:
  the `src/model` import has been broken since Round A. Round 4 cannot fix it because `apps/web/e2e/`
  is outside its surface. Whoever runs `npm run test:e2e` on the unified-reconciliation scene will hit
  it; the fix is repointing three import lines (or deleting the scene, which `e2e/transfer-unified/run.mjs`
  still drives) and it belongs to the round that owns `e2e/`.
  **Closed** in `677f8ce`: the three specifiers point at `features/transfer/ui`,
  `features/transfer/transferUnifiedReconciliationFixtures` and `domains/model`, five prose citations name
  the files and line spans as they are today (one had drifted by five lines), and all 254 relative
  specifiers under `apps/web/e2e/` were swept — every one resolves. **The mechanism is closed too**
  (`2d7f8c0`): `tsconfig.e2e.json` now includes `e2e/**/*.tsx`, which immediately surfaced ten real errors
  that had never been checked, all of them `TS2882` on `*.css` side-effect imports because the config's
  `types` override dropped `vite/client`. Restoring those declarations is the honest fix; a hand-written
  `*.css` shim would have duplicated Vite's own. The gate was proved on a scratch mirror in three cells —
  old include with the old fixture exits 0 (the rot passing), the widened include with the old fixture
  exits 1 naming exactly the three stale imports, both with the repaired fixture exit 0. **Two ears are
  still open and are named rather than implied:** `e2e/` is typechecked now but not linted
  (`npm run lint` scopes to `src`), and this fixture is still executed only by its own
  `e2e/transfer-unified/run.mjs`, which no repo command runs.

## Log

- **L1.** The request that opens this vertical, verbatim:

  > Bien, creo que toca mejorar frontend no?  no me gusta como esta organizado la arquitectura,
  > siendo que hay mucha deuda tecnica y algo de codigo espagueti, no estamos siguiendo buenas
  > practicas, etc.
  > ponte al dia con el contexto y si es necesario lanza un explore para ver bien

- **L2.** Decision on the slice offered with the diagnosis, verbatim: «Todavía no: dejá el documento
  ODD y el diagnóstico escritos — Escribo odd/tasks/refactor-frontend.md con los specs y las
  mediciones de hoy, sin tocar código. Vos decidís después cuándo arrancar.» So this slice produces
  **this document and the measurements**, and no code, no test, no linter change. Plumbing the cuts
  in T1-T7 stays pending until the human authorizes them.
- **L3.** Measured on `master` `606e66a` before writing this document, by reading the tree and by one
  read-only exploration: 89 `.tsx` + 140 `.ts` flat, one subdirectory, 98,318 lines total, `App.tsx`
  629, `style.css` 1,336, `navigation.ts` 102; 5,461 tests over 116 files as `vitest` counts them;
  the transport tallies of S3 (14 / 14 in 17 sites / 15 in 29 sites, 31 and 20 error tables); the
  money re-derivations of S2; the 10 touch points per new screen of S4. The numbers in S1-S6 are
  these, not estimates.
- **L4.** The earlier request this vertical answers, from the previous session, verbatim: «en una
  futura vertical me gustaria refactorizar el front mejorar arquitectura y buenas practicas», and
  «yo abro web/src y automaticamente veo muchos archivos .tsx y .ts, es dificil navegar por
  pantallas/feature, etc.». Kept here because they are the words the specs quote.
- **L5.** The human authorized the whole vertical, verbatim:

  > bien pa, quiero hacerlo todo entonces.
  >
  > pero antes dime que ventajas logramos con esta vertical de refactor total del frontend

  So T1-T7 all run in this vertical, on branch `feat/refactor-frontend`, one work unit per task, and
  L2's «todavía no» is closed. The ordering of S10 holds: T1-T4 before T5, and the route-table test
  of S6 before any file moves.
- **L6.** T1 closed in `4d7b071` (456 lines, 28 files, 60 new tests, no existing test edited).
  Verification from the parent's tree, not the worker's report: `git diff --name-only | grep '\.test\.'`
  empty, `npx vitest run` green (5,521 + 1 skipped), `npm run typecheck` exit 0, `npm run lint` 320
  warnings before and after. The red seen on the first parent run was chased before it was believed:
  eleven full runs around the diff (six with T1, five on base, three distinct failing tests, none in a
  touched file) proved it pre-existing and load-driven — and it is now recorded in Follow-up with the
  numbers, so the next session does not have to re-measure it or mistake it for a regression.
- **L7.** T2 part 1 closed in `ba10408`: `shared/http.ts` (121 lines) plus 72 tests and the three
  read-only GETs migrated, +39/−51 in the modules, no pre-existing test edited, `npx vitest run`
  5,593 passed | 1 skipped, typecheck 0, lint 320 = base. An independent verifier read it against the
  base and returned PASS-with-findings after probing the token alphabet (header-injection strings,
  non-ASCII, non-strings), an empty-string body, the exact request init, the abort classifier and the
  content-type rule; its three advisories are A1 and A2 in Follow-up and A3 (a leftover export that
  part 2 removes). Its probes were folded into `shared/http.test.ts` as durable tests, because part 2
  routes eighteen more modules through the same function. Useful for part 2: every remaining `fetch(`
  already sends `credentials:'same-origin'` and `cache:'no-store'`, so the options do not diverge —
  what diverges is shape (extra headers, byte answers).
- **L9.** T2 part 2b-1 closed in `62fe7d9`: the byte-answer option (`answer: 'text' | 'bytes'`, a byte answer carries
  `bytes` and `raw: ''`), `transferAPI`, `transferUnifiedReconciliationAPI` and `warehouseTransfersAPI`
  migrated, and `metricsAPI`'s `metricsJSONContentType`/`metricsTransportFailure` deleted with zero
  references left in `src/` (A3 closed). `fetch` owners are down to the four `lossless-json` modules
  plus `shared/http.ts`. Verified from the parent's tree (5613 passed | 1 skipped, typecheck 0, lint
  320) and independently: the verifier drove candidate and base side by side over 12 restitution and
  10 unified read scenarios plus 9 warehouse wire scenarios and found the fetch `url`, the init and the
  outcome identical in every cell, with one negative control (deleting the stated-bag clause fails four
  parity tests, so that pin is real). Its advisories are the A2 family in Follow-up. Thirteen durable
  tests landed in `transfer-transport.answer.test.ts`, including **the first call site in the whole
  suite for the warehouse audit read**, which had none — that is what makes moving it in T5 safe.
  Honest limit of that net: the reconciliation strictness claim leans on the restitution case (whose
  loose decoding is a body the parser admits), so dropping `fatal: true` in the reconciliation module
  alone would not flip it. Three full runs during this unit each hit one instance of the documented
  load-sensitive flake, in a different test each time (`WarrantyCases` S30, `TransferPending`, and a
  third), each green alone — the family is now measured, not suspected.
- **L10.** T2 part 2c closed, and **S3 met**. The unit found what the grep could not: `sourceInventory.ts`
  still hand-rolled content-type, abort and body-read behind a `fetcher` parameter. Migrating it hit a
  real conflict — the shared transport read the answer before the module judged the status, and
  `TransferDetail.test.tsx:560` pins that a private 401/403/404/503 body is never read — and the worker
  stopped instead of editing the test. The parent's scope had been too tight: forbidding changes to
  `shared/http.ts` left only bad options (edit the pin; or widen the transport to skip non-JSON answers,
  which would not have restored the property because these 401s *are* JSON; or revert the migration).
  The fourth option, authorized: a read gate, `readBody?: (status, json) => boolean`, defaulting to
  reading, so no migrated caller changes and `sourceInventory` passes the rule it already had
  (`status === 200 && json`). `TransferDetail.test.tsx` then passed unedited, 68/68 — the purity proof.
  One difference could not be restored and is recorded rather than hidden: a 200 whose body cannot be
  read now reports `status: null` instead of the base's `200`, because that read does happen and its
  failure travels the transport arm, which carries no status by design — reachable only with a
  hand-built reply whose `text()` rejects. Fifty-two new tests in three files pin the gate, the reader's
  wire and the six CSRF refusals. Verified from the parent's tree: `TransferDetail.test.tsx` untouched in
  the diff, no test edited anywhere, that file 68/68 alone, 5,680 passed | 1 skipped, typecheck 0, lint
  320 = base.
- **L8.** T2 part 2a closed in `d367f05` (12 modules, 5604 passed | 1 skipped, typecheck 0, lint 320
  = base, no pre-existing test edited, `fetch` owners down from 19 modules to 7). The independent
  verifier probed the two things I would not take on trust: the header merge keeps `Content-Type`
  and `X-CSRF-Token` authoritative in every case variant, a CRLF smuggling attempt dies before the
  wire with zero fetches, and `useInventory`'s single ownership check still refuses a 200 read and a
  204 write that resolve after the owner changed, with the same message and no extra session read.
  Its advisories are F1/F2 in Follow-up plus two latent traps recorded here: `request()` types
  `init.headers` as a plain record, so a real `Headers` instance would silently lose entries (no
  caller passes one), and a private request that never reached an answer now throws the app's own
  `Error` instead of the browser's `TypeError` — `AccountAdministration` maps both to the same
  fallback, so no screen text moved.
- **L11.** T3 closed: four `shared/ui/` pieces extracted from 72 measured copies across ten screens,
  no existing test edited, 5,706 passed | 1 skipped, typecheck 0, lint 316 (from 320). The unit was
  allowed to come back empty — only a piece with three or more copies qualified — and it reported the
  ones it rejected with the counts, which is why the layer is four pieces and not a folder of invented
  components. Three full runs on this tree failed 4, 2 and 0 tests over **four different tests**
  (`AccountAdministration` ×2, `App.test` ×2, `TransferPending` ×2), each green alone, none in a file
  T3 touched: the flake family again, now with three more instances and still pre-existing.
- **L12.** T4 closed over two commits. The independent verifier compared base and candidate mount by
  mount — 28 hashes × both main identities, menu labels and order, `aria-current`, title, `main` id,
  inventory region, classes and URL — and found **56/56 identical**, no audience widened, and proved
  that `validTransferLocation` and `parseSession`'s location bound are the same set over 23 values,
  which is what makes replacing that gate with `audience: 'everyone'` exact rather than convenient. It
  also found the one thing no test covered: **the twenty section navigators refused a click on the
  section already shown, and the single `navigate` did not** — so a warehouse sitting on
  `#/catalogo/baterias` who clicked «Catálogo» was thrown to `#/catalogo` with two new requests (four
  from `#/garantias/usadas`), where the base did nothing. That is a behaviour change, it violates S5,
  and it was fixed by declaring `inert` on the 18 entries the base gated that way — per section, never
  per hash, with `#/inventario`, `#/transferencias`, `#/administracion` and `#/mi-contrasena`
  deliberately left out because the base never gated them. New pins: `app/routes.test.ts` (the literal
  27-row surface and the 13 hashes a branch is refused) and `app/navigationInert.test.tsx` (the four
  inert cases, red 4/4 with the guard disabled). **Lesson worth keeping: the per-identity net pins what
  each role sees, not how navigation behaves with itself** — two different properties, and only one was
  covered until the verifier looked. Verified from the parent's tree: 322 tests across the four relevant
  files, both key tests byte-identical to `1e5f864`, no test edited anywhere, full suite 5,839 passed |
  1 skipped, typecheck 0, lint 315 (from 316).
- **L13.** The partition was measured before a single screen moved, and the measurement changed the plan:
  the screens are **one connected component**, joined by eleven modules, so a folder per screen would make
  one feature import another. The clusters that are closed today are proformas, wholesale, closing and
  transfer; the leak list names each joining module with its consumers by area, which is how the five
  business contracts (`pointOfSaleModel`, `catalogPricesModel`, `catalogPricesAPI`, `salesAPI`,
  `usedStockModel`, `warrantyCasesAPI`, `transferModel`) were separated from the mechanics
  (`metricsAPI`, three stylesheets). The human chose the three-layer answer (`features → domains →
  shared`) over putting business rules in `shared/`. Result: **nine features, not twenty-eight**, and the
  last two screens (`PointOfSale.tsx`, `SalesHistory.tsx`) own nothing until their modules are homed.
- **L14.** Round A closed: the eleven `domains/` contracts and the four `shared/` additions, 27 `git mv`
  and 220 import lines. The worker stopped twice instead of bending a rule, and both stops were right:
  `point-of-sale.css` cannot move without editing a test that reads the sheet from disk (decision B: it
  waits for the feature that will move that test with its subject), and two `domains/` modules still
  reached up to files left at the root, which would have inverted the layer direction on its first day —
  so `model`, `warrantyCasesModel`, `warehouseWarrantyModel` and `saleReturnModel` came down too, and
  `icons` went to `shared/ui`. Verified: `grep` shows no upward edge from `domains/`, every changed line
  is an import path, every moved file keeps its line count, 5,839 passed | 1 skipped, typecheck 0,
  lint 315.
- **L15.** Rounds 1-3 of the folder work closed: `features/proformas` (13 files, 25 lines),
  `features/wholesale` (13 files, 34 lines) and `features/closing` (24 renames, 56 lines), every changed
  line an import path, every moved file keeping its line count, suite at base parity each time. Two rules
  were derived rather than invented and now govern the rest: **the primary screen is the one lowest in
  its cluster's own import graph** (the one its siblings read) and becomes `ui.tsx`/`model.ts`/`api.ts`,
  every other screen keeping its subject name; and **a stylesheet-reading test travels with its sheet**,
  which `ClosingDecision.test.tsx` proved by needing no edit at all. Declared root exceptions while the
  migration runs: `../../useInventory` (the shell's controller, 23 screens) and
  `../../point-of-sale.css` (waits for round 9). **Remaining: rounds 4-9** — `transfer` (3 screens, ~40
  modules, the largest), then `warranty`, `stock`, `admin`, `catalog` and last `pos`.
- **L16.** The weak linter lock landed and was proven by mutation: a feature importing a sibling feature
  is now a build error with a message that names the way out, and the same import passes when the rule is
  off. Deliberately not the strong rule yet — it would have to carve out the two declared root reads,
  and a carve-out list is the rot this lock exists to prevent.

- **L17.** Round 4 closed in `63aee64`: `features/transfer`, the largest cluster, 96 files and 175 import
  lines with 22,651 lines identical on both sides. Two things made it different from rounds 1-3. First, the
  cluster was **not** closed, so every root module was judged by its whole importer set before moving: the
  recoveries, the stores, the hooks and `sourceInventory` moved because every importer is a transfer file,
  and `useInventory`/`useRealtime` stayed because they are not. Moving everything with `transfer` in the
  name would have created the upward edge the lock exists to forbid. Second, the round stopped before
  writing, and correctly: the brief said «repoint every importer» while forbidding `app/routes.ts` and
  `app/shell.tsx`, which import a recovery type and a screen helper. **The scope was the parent's error** —
  repointing an importer is part of the move — and two import-only lines were authorised. Expect the same
  conversation whenever the shell needs a module that lives in a feature. **Naming rule, now written down
  because rounds 1-4 were applying it implicitly:** the primary screen is the one lowest in its cluster's
  own import graph and becomes `ui.tsx`; a transport takes the canonical `api.ts` name only when the cluster
  has exactly one and it belongs to the primary corridor (transfer has three, so none is renamed); a model
  already homed in `domains/` never becomes `model.ts`. The seam is two-way now and that is the honest
  state: the feature reads `../../useInventory` 29 times and `useInventory` reads nine transfer modules —
  the same edges as before under new paths, with no new cycle. Homing `useInventory` into `app/` is what
  still blocks the strong rule. Declared test-only root reads, now precedents: `../../App` and
  `../../test-fixtures`. One test stayed at the root because it imports only `domains/`
  (`transferUnifiedReconciliationActivity`), and one e2e fixture has been stale since round A, recorded in
  Follow-up because no check can see it.

- **L18.** Round 5 closed in `42f3582`: `features/warranty`, twelve files and thirty-two import lines with
  4,093 lines identical. It is the first round of the folder work whose cluster was already closed by
  round A — its transport and three models were homed there — so the feature has no `api.ts` and no
  `model.ts` and nothing was renamed, which is the naming rule behaving as L17 wrote it rather than a
  deviation. It is also the first round where `app/routes.ts` and `app/shell.tsx` needed no line at all:
  the route table reaches the screen through an adapter and the shell carries `badge: 'warranty'` as a
  string. **One real hole surfaced, and it is the parent's:** `biome.jsonc`'s restricted-import group
  still names only the first four features, so `transfer` (round 4) and `warranty` (round 5) exist as
  folders the lock does not know about. A lock that lists its folders by hand rots exactly this way, and
  every remaining round would widen the gap — so the fix adds all nine planned names at once, not the two
  that are missing.

- **L19.** Round 6 closed in `33fc453`: `features/stock`, twenty files and thirty-seven import lines with
  11,901 lines identical. It is the **first round that renames nothing**, and that is the naming rule
  being applied rather than skipped: the three screens form a star (none imports another), so no screen is
  lowest in the cluster's graph and none earns `ui.tsx`. The rule's boundary is now explicit — **`ui.tsx`
  marks a feature whose contract has a root; a star has no root**, and the route table already names the
  landing entry, so the folder does not repeat it. No `api.ts` either (three transports, none canonical)
  and no `model.ts` (three models, none homed in `domains/`). `Purchases.tsx` is the round's one placement
  judgement and it is recorded rather than left to a future reader: the branch's purchases desk lives in
  `features/stock` because it is the third importer of `stock-entry.css` and shares the stock-entry panel
  family — splitting it out would have created the sibling-feature edge the lock forbids. `usedStockModel`
  stayed in `domains/` although warranty screens use it: a module's home is decided by who reads it, not by
  whose screens happen to feature it. `../../useInventory` grew by one module (`Purchases`) and remains the
  single blocker of the strong rule.

- **L20.** Rounds 7 and 8 closed: `features/admin` (8 files, 13 import lines, 1,375 lines identical) and
  `features/catalog` (22 files, 37 import lines, 6,816 lines identical). Neither renamed anything, and
  neither decided that after the fact: L19's boundary — **`ui.tsx` marks a feature whose contract has a
  root, and a star has no root** — was applied before the round ran, and the catalogue's star was verified
  before being relied on rather than assumed. `password.css` travelled with `admin` although `App.tsx` uses
  its `.password-gate` class, because class usage is not an import edge; the importer set decides, as it
  did for `Purchases` in round 6. Catalogue is the first cluster with **no declared exception at all**.
  Three rounds in a row now show the same shape — star clusters, no renames — and that is the rule working,
  not the work getting lazy. **The flake, measured again from the parent's tree**: a full run after round 8
  failed six tests across five files (`App.test.tsx` ×2, `UsedStock`, `TransferPending`, `TransferReceipt`,
  `useTransfers`), none in a file the round touched, and those five files alone give 741 passing — so the
  family is intact, and a parity claim is only honest when it carries that re-run behind it.

- **L21.** Round 9 closed in `61b2ffc`, and with it the folder work: nine features — `ledger`, `proformas`,
  `wholesale`, `closing`, `transfer`, `warranty`, `stock`, `admin`, `catalog`, `pos` — and **decision B
  closed the wrong way round from the plan's prediction**. The sheet was believed held at the root by a
  test that reads it from disk; the real third importer was `features/wholesale/WholesaleSale.tsx`, so
  `features/pos/point-of-sale.css` would have handed wholesale a sibling-feature edge — measured as a
  lint error — and the sheet would have cost the vertical the coupling it exists to remove. Its importer
  set spans two features, and the tree already had the answer for that: `shared/`, beside
  `catalog-prices.css` and `administration.css`. **New rule, with its boundary:** a test that *addresses*
  a moved fixture by path may follow the fixture; a test that *pins behaviour* is never touched. The
  first and only case is `SalesHistory.test.tsx`, whose two hunks are both paths — the module import and
  the `readFileSync` path — while the two CSS rules it pins are untouched and still green. **T6's strong
  rule cannot be written from here, and the reason is not a location:** `useInventory` is read by 59
  files and reads back **nine `features/transfer/*` recovery modules**, so moving it into `app/` would
  invert the seam instead of removing it. Cutting those recoveries loose is behaviour work, which means
  the strong lock belongs to the same later vertical as `App.tsx` and the oversized modules — not to a
  movement.

- **L22.** After round 9 the branch's own rot surfaced, and it was mine: nine rounds moved modules while
  `apps/web/e2e/transfer-unified/fixture.tsx` kept importing `src/TransferPending`, `src/model` and the
  reconciliation fixtures at their old flat paths. **No gate could see it** — `tsconfig.e2e.json` included
  `e2e/**/*.ts` and the file is `.tsx`, `npm run lint` scopes to `src`, and no playwright project matches
  that folder — so the repair (`677f8ce`) was verified by the one command that typechecks what the configs
  skip, plus a sweep of all 254 relative specifiers under `apps/web/e2e/` with the three old ones as the
  negative control. The mechanism is now its own unit: widening the include so the next rot is visible.
  **And the integrity accounting got corrected here, because «no test edited» was imprecise.** Measured
  across the whole branch, test files changed in three ways: **52 import-path repoints** (a test following
  the module it imports — part of the move, not an edit), **10 new test files** (additions only, zero
  deleted lines), and **exactly one non-import line of content in the entire branch**, the fixture path in
  `SalesHistory.test.tsx` authorised in writing before it was touched. The honest form of the claim, and
  the one a reviewer can check: in 35 commits no assertion, expected value or timeout of an existing test
  changed.

- **L23.** T7 closed in `c3dc944` and **the vertical is delivered**: T0-T5 and T7 closed, T6 in its weak
  form (proved by mutation) with the strong form blocked for a measured reason. The e2e coverage is the
  first in this repo that runs a whole money path through the browser against a real database, and the
  assertion worth keeping is not the arithmetic — it is that issuing a wholesale sale leaves **branch A's
  stock, cash ledger and metrics byte-identical**, which says the Almacén's money is not the branch's
  money at the level where a bug would hide for months. Every path also pins its refusal case, and the
  assertions were mutation-proved: an expected `7.300,00` failed against the screen's real `Bs 7.200,00`.
  One coupling is recorded rather than hidden: the branch-untouched assertion compares whole payloads, so
  it is safe only while the new project runs with one worker. **What this vertical leaves for the next
  one, in the order the tree asks for it:** (1) `useInventory` into `app/` after cutting its nine
  `features/transfer/*` recovery reads — the only thing between the tree and T6's strong rule; (2) the
  five oversized modules, which folders made findable but not smaller (`model.ts` 2,675, `api.ts` 1,569,
  `salesAPI` 1,427, closing's `ui.tsx` 1,321, `Purchases.tsx` 1,214); (3) `App.tsx`/`navigation.ts` into
  `app/`, which waits on the first; (4) the suite's load flake, which costs every future vertical a
  re-run and deserves its own specs; (5) two ears left open on purpose: `e2e/` is typechecked but not
  linted, and the unified-reconciliation fixture runs only through its own `run.mjs`.
  **The flake's amplitude, measured one last time so nobody has to re-derive it:** on a machine at load
  average **24.48 with 16 cores**, one full run failed **16 tests across 7 files** — and those same 7
  files, run with two workers, give **492 passing, exit 0**. The three amplitudes recorded on this branch
  (4, 16 and 40 failures) are the same family: effect-driven `findByRole` reads with Testing Library's
  1,000 ms budget under a worker per file. The practical rule this vertical leaves behind is not «the
  suite is green» but **«the suite's green is a claim about a specific run», so a red is re-run by file
  before it is believed — and an exit code taken from the tail of a pipe is not the runner's.**

- **L24.** The human chose to close the vertical as delivered — «Cerrar así y publicar» — rather than open
  the behaviour cut that would unblock T6's strong rule. So this branch ends at T1-T5 closed, T7 closed
  and T6 in its weak form, with the strong lock, the barrels, the size warning, `useInventory`'s move,
  `App.tsx`'s move, the oversized modules and the suite's flake all **deferred with their reasons
  measured** (L23) instead of silently dropped. The delivery is one PR against `master`: the repository
  has no contribution policy and no PR template of its own, so nothing there requires chained slices, and
  the 41 commits are already one coherent unit per task — the body maps commits to tasks so review can be
  read commit by commit. If the reviewer would rather have smaller slices, splitting is a git operation on
  a finished branch and costs nothing but re-review.

- **L25.** Delivered: PR #51 against `master`, 44 commits, **CI green on all four jobs** (`frontend`,
  `go`, `go-postgresql`, `image`) on the third cycle — `go-postgresql` at 14m25s because it now really
  runs the seam spec and the new probe. Delivery cost two findings that no local check could see, and
  they are the most useful thing this vertical produced after the tree itself:
  1. **`verify.yml` named the seam spec by its old flat path.** Round 4 moved the file; the job died with
     `No test files found, exiting with code 1`. Loud, therefore cheap: CI found it, and the fix is one
     line (`fa86e77`).
  2. **`odd/verification/admin-soft-delete/d5-green-runner.sh:30` named four test files, two of them
     moved.** Because Vitest treats several positional filters as OR, a dead path does not error — it
     stops matching. The gate ran **2 of 4 files, 211 tests instead of 292, exit 0**: eighty-one tests
     silently dropped. A verifier found this one by reading, not a test. Fixed in `900e72b` together with
     `apps/web/e2e/ci-gate-paths.test.mjs`, a probe that reads workflows, scripts, manifests and configs
     as data and asserts every literal `src/...` path they name resolves — RED on exactly those two paths
     before the fix, proven non-vacuous in a three-cell scratch mirror.
  **The distinction worth keeping:** a gate fails either *loudly* (path wrong → non-zero, self-correcting
  through CI) or *silently* (path wrong → fewer tests, still zero). Only the first is a gate; the second
  is a green light wired to nothing. The probe's boundary is deliberate and written into the test: it
  does **not** scan Markdown, because a README, a task log or a design receipt legitimately narrates what
  a path used to be, and forbidding that would force the history into a lie — a gate's path, by contrast,
  is a claim about what will run. For the same reason the 28 stale doc occurrences were repointed by hand
  and their commands executed afterwards.
  Local green never covered these: neither finding is reachable from typecheck, lint, Vitest or the
  bounded e2e cycle, because nothing local runs those two steps. **«Green locally» is a claim about the
  checks you ran, not about the gates that exist.**

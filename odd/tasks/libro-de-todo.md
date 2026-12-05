# Libro de todo: lo que ocurre en cada sucursal, de solo lectura

Consolidated read-only ledger of everything that happens in every branch, for the warehouse
administrator. It is one chronological list of the platform's activity, filtered by branch and by
kind: documents (sale, purchase, transfer, settlement) and money/stock entries (cash movement,
stock adjustment, stock entry, fund movement). The detail of each line is the document that already
exists; the list invents no total and no balance.

Chosen by the human as option A of three (`Ledger`, not `Kardex`, not both). Date axis: free range
with "hoy" as the default, not the settlement period.

## Specs

- **S1** There is a single consolidated ledger of the activity of every branch, readable only by the
  warehouse administrator, and it is **read-only**: no line on it writes, cancels, approves,
  dispatches or corrects anything. Texto del humano: «el almacen que tambien es admin, debe poder ver
  (solo lectura) todos los movimientos de las sucursales, pero todo, ventas compras cancelaciones
  transferencias, flujo de caja, etc».

- **S2** The ledger covers **every branch that exists**, including branches created after this
  delivery, without any code change per branch and without a fixed list of locations. Texto del
  humano: «osea si creo otra sucursal quiero que el admin igual pueda leer lo que ocurre en esa
  sucursal, el admin debe poder solo leer todo, caja, ventas, transferencaias, etc de lo que ocurre
  en cada sucursal».

- **S3** The list is ordered by time, and that is the only ordering. Each line carries exactly six
  visible facts: moment, branch, kind, concept, author and amount-with-sign (for money) or the
  document code (for documents). Nothing else: no product lines, no purchase items, no movement
  reason, no transfer lifecycle.

- **S4** Two classes of thing share the list and are distinguishable at a glance. **Documents**
  (sale, purchase, transfer, settlement) have a code, a state, and may be cancelled. **Entries**
  (cash movement, stock adjustment, stock entry, fund movement) have no code: they happen once and
  carry a signed amount. A cancelled document is published as a document whose state says cancelled;
  it is never published as a negative entry.

- **S5** Opening a line publishes the document as it exists today, through the surface that already
  serves it: a sale with its lines, payment method, author and return status; a purchase with its
  supplier and items; a cash movement with its reason, author and evidence; a transfer with its
  recorded lifecycle; a settlement with the acta. No detail view is re-implemented by this vertical.

- **S6** The branch filter runs in the **server**, never in the browser after paging. A filtered list
  publishes the count of the filtered set and its pages cover only that set. Texto del humano: «pero
  tambien quiero que lo filtros, filtren sucursal. entiendes?».

- **S7** Three filters exist and never change: branch (all, or one), kind (all, or one), and time
  (today by default, yesterday, this week, or an explicit range). The default is today.

- **S8** No new arithmetic is published. The ledger shows no period total, no cross-branch
  comparison, no running balance and no stock balance. Those live in the settlement, which already
  exists and is the document branches sign. Texto del humano: «A libro de todo!» and, before it, the
  rejection of a totals dashboard: «no me esta convenciendo esto del pulso».

- **S9** The existing guards are not relaxed. Reads are served by a surface behind
  `Service.Administrator` (account 1, location 1, password changed); `/api/sales`,
  `/api/closings/cash-ledger`, `/api/metrics` and the rest keep refusing the warehouse and keep
  their tests. No read accepts a `location_id` that the actor is not entitled to.

- **S10** A branch created after the delivery is visible in the ledger with no code change. The
  branch list is read from live locations (`deleted_at IS NULL`), never from a fixture or a constant.
  A retired branch keeps its history readable and is not offered for new filtering.

- **S11** The scope of this vertical is the **ledger and its reads**. It publishes no branch-domain
  write, no new mutation, and it does not build the per-product movement history (`kardex`), which is
  a different vertical: today no stock-movement table exists and a quantity's path cannot be
  reconstructed. Texto del humano: «okey, entonces esto seria solo como un kardex no?» — answered no,
  and the kardex was explicitly left out.

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T0 | S3, S5, S8 | inline | design: `design/libro-de-todo/` — direction 01 chosen (L12) |
| T1 | S1, S2, S6, S7, S9, S10 | inline + worker | closed: `internal/ledger` + `/api/ledger`, cash movements wired |
| T2 | S3, S4, S5, S8 | worker | closed: the screen, `ledgerAPI.ts` + `Ledger.tsx` |
| T3 | | inline | closed: cash completed (L15, L27) + the purchase fund as its own kind |
| T4 | closed: sales as documents, a devolución as a negative entry, a cancelación only as the sale's state |
| T5 | closed: purchases and settlements as documents, reversals as their own state |
| T6 | closed: transfers as documents, never money |
| T7 | closed: adjustments as signed quantities; `stock_entry` deliberately not wired (never a branch fact) |
| T8 | S1-S8 | inline | closed: the browser suite of the screen (`apps/web/e2e/ledger/`, project `libro`), `6ac0407` |

Routing is provisional: T1 delivers two independent units of server work (the admin read seam and
the branch scope), and the writer rule may move them to parallel writers once their Allowed edit
surfaces are disjoint and known. Nothing is committed yet.

## Log

- **L1** «bien pa ahora que ya esta todo en master. tengo que hacer algo, el almacen que tambien es
  admin, debe poder ver (solo lectura) todos los movimientos de las sucursales, pero todo, ventas
  compras cancelaciones transferencias, flujo de caja, etc. ahora como podemos hacer para que esto sea
  legible, y comodo para el admin sin que se vea todo desordenado. explora como podemos plantear esto!
  aun no toquemos codigo»

- **L2** «cual me recomiendas analicemos cada uno y porque» — the three proposals (single feed,
  per-domain tabs, hybrid pulse) were analysed one by one instead of offered as a menu.

- **L3** «no me esta convenciendo esto del pulso» — the totals dashboard (pulse) is dropped as the
  axis. Reconciled in S8.

- **L4** «tienes claro que es lo que quiero haceR?» — the vertical is restated as a capability, not a
  screen: the admin reads everything that happens in every branch.

- **L5** «osea si creo otra sucursal quiero que el admin igual pueda leer lo que ocurre en esa
  sucursal, el admin debe poder solo leer todo, caja, ventas, transferencaias, etc de lo que ocurre
  en cada sucursal» — N branches, no A/B. Becomes S2 and S10.

- **L6** Choice of shape: «me gusta la primera opcion del libro» — one chronological list, detail on
  open. Becomes S3, S4, S5.

- **L7** «okey, entonces esto seria solo como un kardex no? pero tambien quiero que lo filtros, filtren
  sucursal. entiendes?» — the kardex confusion was resolved (a kardex is one product's quantities with
  a running balance; this ledger is whole documents and money) and the kardex was excluded. Server
  side filtering stated as a requirement. Becomes S4, S6, S11.

- **L8** «A libro de todo!» — option A confirmed, kardex and both excluded.

- **L9** Measured facts this plan stands on (explored, not assumed): branch creation is already
  N-branch (`migrations/049_branch_creation_requires_funds.sql:38-100`, proven at
  `migrations/dynamic_branches_test.go:24-27`); no `IN (1,2,3)` or three-branch literal survives in
  production code; 13 read paths already bind the branch as a SQL parameter; transfers are
  shape-coupled to `$1 IN (origin,destination)` across ~15 sites; stock entries bind the constant
  `warehouseLocationID`; returns and cancellations have no list at all, for anyone (`docs/sales.md:99`
  publishes only `POST`); `GET /api/inventory` accepts any `location_id` without an actor check,
  guarded only in the browser (`apps/web/src/useInventory.ts:508-513`) — the precedent this vertical
  must not repeat (S9).

- **L10** «bien comencemos la siguiente vertical, considerando gentle desgin tambien» — start the
  vertical with the design first, before any code. Design done per that instruction:
  `design/libro-de-todo/` with three directions (`01-una-sola-lista.html` one chronological list with
  the detail unfolding under the line, `02-dia-por-sucursal.html` one block per branch with its own
  chronology, `03-listado-y-detalle.html` a table with the detail in a rail at the side), a manifest
  in `design/libro-de-todo/design.json` pointing `feature` at this document, and the three rendered at
  1440 and 390 px with no horizontal overflow. **No artboard is chosen yet**: the choice is the
  human's, and every line below stays pending until it is made. `design/system.md` was re-synced first
  because it was older than 8 changed stylesheets; the sync found the colour, size, weight, radius and
  spacing layers unchanged, added the monospace document-code family, two selection rings, one letter
  spacing, two settlement layout properties and two breakpoints, and reported one real project defect:
  `warehouse-warranty.css:21,33` uses `var(--ink)` and no stylesheet declares it.

- **L11** Design constraints this vertical's screens must honour, taken from the specs and visible in
  all three directions: the screen states «Solo lectura» once and paints no primary action (S1); the
  branch filter, the kind filter and the time filter are the only three and they run in the server
  (S6, S7); the list publishes no total, no balance and no cross-branch figure, and the footnote says
  in words what it does not say (S8); a branch with nothing in the window states words, never a zero
  (`02`, the idle Sucursal D) — the same rule the consolidated metrics screen already follows; the six
  visible facts of a line are moment, branch, kind, concept, author and amount-or-code (S3); and a
  cancelled document is published as a document whose state says cancelled, never as a negative entry
  (S4).

- **L12** «01 · Una sola lista de todo» — the direction is chosen: one chronological list across every
  branch, with the branch as a fact of the line and the document unfolding under it. Handed off to
  implementation as T0 (`design/libro-de-todo/01-una-sola-lista.html`); the other two boards stay as
  alternatives and are not implemented. Consequences the implementation inherits from the chosen
  board, all of them already in the specs: the six visible facts of a line (S3); the detail is the
  document that exists, opened under the line rather than re-implemented (S5); no total, no balance
  and no cross-branch figure, with a footnote saying so in words (S8); and because the list mixes
  every branch, the branch filter is the reader's only way to isolate one — which is why it must run
  in the server (S6) and not be a browser-side narrowing of a page that already arrived.

- **L13** T1 delivered: `apps/api/internal/ledger` (contract, one read, the cash-book source) and
  `apps/api/internal/httpapi/ledger.go` (`NewWithLedger`, the one literal `/api/ledger`, the strict
  query, the Bolivia half-open window, the published keys), mounted last in `cmd/server/main.go`,
  documented in `apps/api/docs/ledger.md`. Verified by the parent on real PostgreSQL:
  `./scripts/test-pg-fixture.sh run -- go -C apps/api test ./internal/ledger ./internal/httpapi -count=1`
  → `ok ledger 3.387s`, `ok httpapi 280.973s`, teardown clean; `gofmt -l` silent, `go vet ./...` and
  `go build ./...` exit 0.
- **L14** Two decisions T1 had to take that the specs did not settle, recorded so they are not silently
  re-litigated:
  1. **`branch=1` (the warehouse) is `400`**, not a branch: the filter names branches and the warehouse is
     not one. `branch=all` and an absent `branch` are the same read, and `filter.branch_name` is `null`
     for `all` instead of an invented label.
  2. **The cash source reads `branch_cash_ledger`, the signed view**, instead of signing
     `branch_cash_movements` in Go. A correction carries the opposite direction of the movement it
     answers, and the view already states it; restating the sign here would create a second place where
     the drawer's direction is decided.
- **L15** Known overlap T5 must resolve, deliberately NOT taken in T1: rows with `closing_id IS NOT NULL`
  (a settlement's own aporte/recaudación) are published as cash entries today, so when the settlement
  source is wired the same money would appear twice. The fix then is a `closing_id IS NULL` in the cash
  source, and choosing it now would have hidden the settlement's money instead of the duplicate.
  Also pending for T2/T3: since migration 061 an expense's note may be empty while its motive carries the
  meaning, so `Gasto` alone is published today; the refinement is
  `coalesce(nullif(btrim(description),''), category_label)`.

## Slice boundaries

The vertical is bigger than one reviewable slice, so its commits are planned as slices a reviewer can
take alone, in this order. They are NOT chained pull requests yet: the delivery shape is the human's
call when publishing.

| Slice | Commits | What a reviewer reads |
| --- | --- | --- |
| 1. The read seam | `feat(ledger)` — `internal/ledger`, `httpapi/ledger.go`, the wiring, `docs/ledger.md`, the tests | one new route, its gate, its query contract and its window rule; no existing surface touched except the composition line in `cmd/server/main.go` |
| 2. The line and its detail | T2 — the screen, its six facts, the two classes, the footnote that says what is not published | the web slice, against the design chosen in L12 |
| 3. The remaining kinds | T3-T7, one commit per kind family | each source statement and its own concept vocabulary |

Slice 1 landed as `01c285b` (2 019 lines, of which 934 are the two test files). It is over the
~400-line review slice on purpose: the route, its gate, its query contract and its window rule are one
decidable unit, and splitting them would produce three commits that cannot be verified alone.

- **L16** T2 delivered: `apps/web/src/ledgerAPI.ts` (strict transport), `Ledger.tsx` (the screen),
  `ledger.css`, their two test files, the route `#/libro-de-todo`, the admin gate in `App.tsx`, and the
  closed allowlist entry in `useInventory.ts`. Verified by the parent: `tsc --noEmit` exit 0;
  `npm test` **5 080 passed / 1 skipped** across 101 files; `npm run lint` 0 errors (300 pre-existing
  warnings); `npm run build` exit 0.
- **L17** **A real defect found and closed, not worked around.** The worker reported that my instruction
  to `encodeURIComponent` the instants contradicted the landed handler, and it was right: the handler
  read `r.URL.RawQuery` and never percent-decoded it, so `%3A` reached `time.Parse` and every conforming
  client was answered `400`. The worker's first answer was to send raw colons from a closed-charset
  guard — a correct client-side compensation for a server defect, which is exactly the shape of the
  «known limit 5» the consolidated metrics vertical shipped with. **The cause was fixed instead**: the
  handler now decodes the query once (`url.ParseQuery`) and judges the decoded values, so both spellings
  name the same window, `+` still means a space and `%2B` a plus, and a broken escape, a NUL, a repeated
  key and an empty value stay `400`. Pinned by a new server test
  (`TestTheRangeAcceptsThePercentEncodedSpellingOfAnInstant`, RED observed first: `400`, then green) and
  by the client's own round-trip test, which now asserts the escaped spelling instead of its absence.
  The browser allowlist gained the escaped instant beside the literal one and still refuses every other
  offset, so the admission did not widen.
- **L18** Limitation the screen states in its own words rather than hiding: the branch selector offers
  «Todas las sucursales» plus the branches the current answer names, because the answer publishes one
  branch and not a directory. A branch with no line in the window cannot be selected, and the screen says
  so under the filter bar. The alternative — a second widened request or a new endpoint — was rejected for
  this slice; if it proves annoying in use, the fix is the directory already served at
  `/api/admin/branches`.

- **L19** T3-T7 delivered: eight sources in `ledgerSources()` — cash, sale, return, purchase,
  settlement, transfer, adjustment and the purchase fund — with the money-XOR-quantity extension the
  quantity families needed. Verified by the parent: `gofmt`/`vet`/`build` clean; `./scripts/test-pg-fixture.sh
  run -- go -C apps/api test ./internal/ledger ./internal/httpapi -count=1` → `ok ledger 10.867s`,
  `ok httpapi 320.513s`, teardown clean; `tsc --noEmit` exit 0; `vitest` 35 passed on the two ledger
  files; `npm test` **5 083 passed / 1 skipped**; `npm run build` exit 0.
- **L20** Four findings from wiring the sources, recorded because each changes what the ledger means:
  1. **`stock_entry` is never a branch fact, so it has no source.** `CreateEntry` requires
     `warehouseAdmin` and writes `location_id = warehouseLocationID` (verified at
     `apps/api/internal/stockentries/store.go:110,157`), and the warehouse is never a branch (L14). The
     kind stays admitted by the filter and answers like any empty filter; a source would return nothing
     for ever. `stock_entry` is therefore the one kind of S3's eight that this list cannot publish, and
     the doc says so in those words.
  2. **A devolución writes its own drawer row too** (migration 080), so the money leaving the till exists
     twice — as that row and as the return document. The cash source excludes `kind <> 'devolucion'`, and
     that same predicate also excludes a cancelación's drawer row, which is exactly what S4 requires: a
     cancelled sale is a document whose state says cancelled, never a negative entry.
  3. **A transfer between two branches is one line per answer**, not one per participant: the line id is
     `transfer-<id>`, so `branch=all` shows it once and asking for either branch shows it once. If a
     reviewer wants it under both branches in the same answer, the id has to become pair-scoped, and that
     is a contract change, not a bug fix.
  4. **A settlement's line instant is `coalesce(closed_at, cut_at)`**, because the first settlement of a
     branch has `period_start` = 2019-12-31, far outside any window a reader asks for.
- **L21** Known limit, stated rather than hidden: the ledger's store tests clear `must_change_password`
  for the operational accounts they provision (the same statement the settlement fixture makes) so that
  sales, purchases, returns and settlements can be signed by real sessions. The ledger's own gate still
  refuses a session that owes the change, and its own test is unchanged.

- **L22** Independent verification (read-only, `gentle-ai-verify`) returned **PASS on S1-S11**, with two
  real findings and both are now closed rather than recorded:
  1. **A bare separator was admitted while the contract said `400`.** `url.ParseQuery` drops an empty
     segment in silence, so `?window=today&`, `?&` and `?kind=cash&` were read as their clean spelling.
     Fixed by judging the raw segments before the parsed map is trusted (the map cannot show what the
     parser threw away), pinned by eight new refusal cases including `?branch=007`, `?branch=+7` and
     `?branch=32768`. Commit `bc17c80`.
  2. **The browser allowlist refused `kind=fund`**, which the screen's own selector offers. It was not a
     user-visible failure — the screen reads through its own transport, not through `privateRequest` — but
     it meant the admission the diff advertised was not the one in force. Fixed, and the seam now has a
     test that iterates the screen's own kind list: a kind offered without the allowlist fails there.
     Commit `40c7697`.
  The verifier also left three advisory notes that stand as documented, not as defects: `S5`'s «open the
  document» is words rather than a link (the owning screens have no sibling route yet); a `sum()` inside a
  concept text (a document's composition, never a published figure); and deep paging over a wide range may
  hit the read's 10 s timeout. Its four regression probes were added: `gate_test.go` (the pure gate and
  query tables, no database), the eight refusal cases, `ledgerAllowlist.test.ts` (the seam) and the XOR
  extenders in `ledgerAPI.test.ts`.
- **L23** Final gate observed by the parent, both sides: `gofmt -l` silent, `go vet ./...` and
  `go build ./...` exit 0; `./scripts/test-pg-fixture.sh run -- go -C apps/api test ./internal/ledger
  ./internal/httpapi -count=1` → `ok ledger 33.111s`, `ok httpapi 440.846s`, teardown clean;
  `tsc --noEmit` exit 0; `npm test` **5 086 passed / 1 skipped** across 102 files; `npm run build` exit 0.
  One earlier `npm test` run reported a single failure and three consecutive runs afterwards were green;
  the failing file was not captured, so it is recorded here as an observed flake of the suite under 102
  parallel workers and not as a defect of this vertical — naming it honestly instead of letting a green
  run erase it.

- **L24** El gate que faltaba estaba en el arnés, no en la pantalla. El E2E del libro abría el hash con la
  sesión de la **sucursal A** —la que el `config` declara para todo el run— y la aplicación caía al
  inventario, así que cinco specs fallaban esperando el `h1` que la pantalla sí pinta. El consolidado ya
  resolvía esto con `test.use({ storageState: warehouseSessionState })`; el libro ahora lo declara igual.
  Sólo después de eso se pudo ver lo demás, y lo demás también eran defectos de las pruebas nuevas:
  1. La lista se buscaba por el nombre accesible `/movimiento/i`, pero la `<ol>` se rotula con su `<h2>`
     («Hoy · todas las sucursales»). Ahora hay un `ledgerList()` en el arnés, anclado en el `aria-labelledby`
     que la pantalla ya declara.
  2. La prueba de S8 prohibía la palabra «saldo» en todo el `body`, incluida la nota al pie que dice en
     palabras que este libro no lo publica: la prueba prohibía la declaración que S8 **exige**. Ahora la nota
     se afirma como presente y las prohibiciones corren fuera de ella; además se cuenta que haya exactamente
     un importe con pesos por renglón con importe y ni una cifra agregada.
  3. La prueba de S4 se salteaba **siempre**: el proyecto `libro` corre antes que `flujos`, así que la base
     todavía no tenía hoy ninguna venta cancelada. Ahora se fabrica su propio hecho —vende una batería y
     cancela la venta entera por `POST /api/sales/{id}/returns`, `kind: cancelacion`— y afirma el documento
     anulado con estado y sin importe, en el contrato y en la pantalla. `test.skip` se fue: la regla central
     de la vertical tiene cobertura real.
  Gate observado: proyecto `libro` **10 passed / 0 skipped** (4.7 s), suite completa **147 passed / 2
  skipped**, exit 0, teardown limpio (`test-e2e: nothing this run created is left behind`).

- **L25** El primer caso de S4 que se fabricaba su hecho encontró un defecto **viejo y real fuera de esta
  vertical**: `apps/web/e2e/cash/harness.ts` publicaba `kindLabels` sin `devolucion`, y la pantalla de Caja
  publica la devolución de una venta como tipo propio desde la migración 080 (`cashKindLabels` de
  `cashAPI.ts` sí la tiene). La prueba de Caja esperaba el nombre de la pantalla y recibía `undefined`, así
  que pasaba solamente mientras el período en curso no tuviera ninguna devolución: un mapa incompleto en el
  arnés escondía el tipo que la pantalla sí escribe. Una cancelación en el mismo run lo volvió un rojo real,
  y se corrigió el arnés —el mapa es ahora el de la pantalla—, no la prueba ni la pantalla.
  Gate observado tras el arreglo: suite completa **148 passed / 1 skipped**, exit 0, 1.9 m, teardown limpio.

- **L26** Un defecto que sólo el navegador contra datos reales podía mostrar: la pantalla publicaba
  `in_transit` —el token crudo en inglés— en el mismo renglón donde las demás líneas dicen «Anulada» o
  «Registrada». `ledgerStateNames` cubría las ventas, las compras y las rendiciones, pero **no el ciclo de
  una transferencia**, que el contrato publica como `pending … received · cancelled`
  (`apps/api/docs/ledger.md`, tabla de familias). Ningún test de unidad lo veía porque el fixture sólo
  ejercía `cancelled`; el E2E tampoco, porque afirmaba la palabra «anulada» y nada más.
  Cerrado con RED primero: un test que recorre **todos** los estados que el contrato publica (12 tokens, de
  las cuatro familias) y exige el nombre de la pantalla y la ausencia del token. El arreglo extiende el mapa
  con los cinco estados de la transferencia y ordena el resto por familia. El contrato ahora tiene una
  sección «Reading a state» que declara que el token es del servidor y el nombre es de la pantalla, y que un
  estado nuevo entra en la tabla y se nombra en toda pantalla que lo lea.
  Gate observado: `tsc` 0; `Ledger.test.tsx` 13/13; `npm test` **5 087 passed / 1 skipped** (era 5 086);
  verificación de navegador contra la instancia de demo, 18/18 comprobaciones.

- **L27** Cerrado el pendiente que L15 dejó anotado para T5, y que ninguna entrada registraba: la fuente de
  caja deja afuera las contraasignaciones de una rendición con `WHERE ledger.closing_id IS NULL`
  (`apps/api/internal/ledger/store.go:346`, en la rama de caja y con el comentario que la nombra «the L15
  rule»), y `apps/api/internal/ledger/store_test.go:839-864` fija el resultado: la caja **no** publica esos
  movimientos y la rendición los publica **una sola vez**. No había defecto en el árbol — el arreglo de T5
  se hizo y estaba probado —, faltaba el registro. La fila de T3 citaba `L15b`, una entrada que nunca
  existió, y la tabla tenía dos celdas donde el resto tiene cuatro; las dos cosas se corrigen acá.
  Verificado el 2026-12-05 leyendo el código y el test, no el documento.

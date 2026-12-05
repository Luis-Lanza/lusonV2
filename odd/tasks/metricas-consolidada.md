# Métricas consolidadas: cuánto hizo cada sucursal

Read-only consolidated metrics for the warehouse administrator: for every live branch, and for the
period the branch already knows how to read, the same numbers the branch's own metrics screen
publishes — money sold by payment method, cash drawer, purchase fund, scrap and used-battery
purchases, top models, stock. It is the vertical that `metricas-sucursal.md` S5 deferred by name.

It is **not** the ledger (`libro-de-todo.md`): the ledger answers *what happened*, line by line; this
answers *how much*, per branch and per settlement period. They stay separate documents because a
paginated list cannot publish a total without inventing its own arithmetic, and this vertical must not
become the place where two screens disagree about one number.

## Specs

- **S1** The warehouse administrator reads the metrics of **every** live branch, and the read is
  read-only: it publishes numbers and writes nothing. Texto del humano: «bien me gusta, con esto no
  esta contemplado ver metricas no? es decir cuanto vendio cada sucursal, cuanto compro de chatarra,
  etc.» y «si que sea una vertical aparte entonces».

- **S2** This is the vertical a previous decision left open, in the human's own words. Texto del
  humano, quoted from `metricas-sucursal.md` S5: «1. La pantalla de momento es solo de la sucursal,
  pero en otra vertical hare que almacen/admin pueda ver la metricas de cada sucursal.».

- **S3** Every branch that exists is covered, including branches created after this delivery, with no
  code change per branch and no fixed list of locations. The branch list is read from live locations
  (`deleted_at IS NULL`), never from a fixture or a constant. Texto del humano: «si creo otra sucursal
  quiero que el admin igual pueda leer lo que ocurre en esa sucursal».

- **S4** The numbers are the branch's own metrics and **not a second arithmetic**: the same period
  resolution, the same drawer identity (`opening + cash sales + effective = expected`), the same
  commission rule over the battery base, the same ranking by units, the same "null is not zero"
  discipline. Two surfaces reading one rule; never two rules reading one table.

- **S5** The period axis has **two explicit modes**, and the screen never mixes them:
  - **Last closing of each branch**: every branch publishes the most recent settlement it signed,
    and each block states its own cut. The figures are the acta's own, frozen and traceable. A
    branch that never closed one says so with words. Texto del humano: «A + rango de fehcas».
  - **Date range**: every branch publishes what it did inside those calendar days, whether or not
    it closed a settlement in them. This is the only mode that compares the same stretch of time
    across branches.

  The two modes are not the same number: a closing's cut and a calendar boundary are different
  instants, so the block always states which mode produced its figure. No mode exists that would
  offer a single "shared settlement", because settlements are per branch and their ids are
  disjoint by construction.

- **S5b** The date-range mode is the one place this vertical reads a window it did not inherit from
  a settlement. It is built from the same primitives the branch's own reads use (`salesFacts`,
  `windowOf`, the cash ledger view, the fund book), never from a second formula: a range answer and
  a settlement answer for the same instants must agree, and a test proves it.

- **S6** The settled "cuánto compró de chatarra" question is already answered by the existing read and
  needs no new field: `materials.scrap_milli`, `materials.used_units` and the per-material `bought`
  millis for the period; `fund_today.documents`, `fund_today.used_units` and `fund_today.scrap_milli`
  for the live window. This vertical publishes no new money formula in the closing modes; the date
  range reuses the same readings over a stated window (S5b).

- **S7** The numbers the branch screen deliberately refuses stay refused here: no profit, no margin,
  no stock rotation, no customer ranking. There is no recorded cost, no stock-movement book and no
  customer registry, so a consolidated screen that printed them would be inventing the number the
  branch screen already declined to invent (`metricas-sucursal.md` S7).

- **S8** The existing guards are not relaxed. `/api/metrics` keeps refusing the warehouse and keeps
  its tests (`closings/metrics_test.go:705`, `httpapi/metrics_test.go:631`). The consolidated read is a
  new surface behind `Service.Administrator` (account 1, location 1, password changed), and the branch
  it names is validated against live locations before any number is read.

- **S9** A branch that was retired keeps no place on this screen. A branch that never closed a
  settlement still publishes its history and its live window, and states the absent drawer with words,
  never with zeros.

- **S10** Comparison is the point of the screen, and it is served by one **summary row per branch** for
  the period: what it sold, its cash, its fund, and what it bought in scrap and used batteries. The
  full document of a branch — ranking, movements of today, materials sheet, stock — is read on that
  branch alone, on demand. The screen never loads N full documents to render a comparison.

- **S11** No number on this screen is derived by the screen. Every figure arrives computed and is
  rendered; a figure that fails its own identity is refused with «Respuesta inválida del servidor.»
  as the branch screen already does, and never repaired, rounded or defaulted in the browser.

- **S12** The read is bound: the number of branches multiplied by a period must not be an unbounded
  answer. A branch whose period cannot be resolved is published as that state, not omitted silently
  and not replaced by a zero.

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 | S1, S3, S5, S8, S12 | inline + worker (`gentle-ai-worker`, wiring O1) | `84c801c` store read, branch-explicit selector; `8945fe3` admin HTTP route |
| T2 | S1, S2, S5, S10, S12 | inline | `84c801c`, `8945fe3` |
| T3 | S5, S5b, S6, S11 | inline | `fd8285f` |
| T4 | S1, S7, S8, S9 | inline | `84c801c`, `8945fe3` |
| T5 | S10, S11, S12 | inline | `fd8285f` |

Routing was provisional and is now settled: T1 found that the numbers were already parameterized
by branch and the real coupling was the **selector** (`ResolvePeriod`, branch-only), which is why
`ResolvePeriodOf` is the branch-explicit twin (see L5, L9, L11). The browser proof is `0842283` and
the documentation is `2cef8d7` and `878c755`.

## Log

- **L1** «bien me gusta, con esto no esta contemplado ver metricas no? es decir cuanto vendio cada
  sucursal, cuanto compro de chatarra, etc.» — the ledger's S8 excludes totals by design; this vertical
  is the answer to that exclusion, not a reopening of it.

- **L2** «si que sea una vertical aparte entonces» — separate document, separate delivery.

- **L3** Prior decision this vertical honours, quoted from `odd/tasks/metricas-sucursal.md` S5: «1. La
  pantalla de momento es solo de la sucursal, pero en otra vertical hare que almacen/admin pueda ver la
  metricas de cada sucursal.». The deferral is closed here.

- **L4** Relation to the ledger, stated once so the two do not drift: `odd/tasks/libro-de-todo.md` S8
  forbids that vertical from publishing any total, comparison or running balance, and points here
  instead. Neither document is allowed to compute what the other publishes.

- **L5** Measured facts this plan stands on, read from the tree at `8304c67` (explored, not assumed):
  - The metrics store already takes the branch as a value: `historyMetrics(ctx, branch int64)`
    (`closings/metrics.go:364`) and `windowMetrics(ctx, branch int64)` (`:416`). `periodMetrics`
    (`:287`) takes the settlement itself.
  - The **guard** is what blocks the warehouse, not the SQL: `Metrics` refuses unless `branchAccount`
    (`closings/metrics.go:250,283`), which requires `AccountID > 1 && Location.ID > 1 &&
    !MustChangePassword`.
  - `Store.Read` — the path `periodMetrics` is reached through — **already** admits the warehouse on
    another branch (`closings/store.go:293,309`), the same allowance `TestListIsTheBranchOwnHistory`
    pins (`closings/store_test.go:1868,1890`).
  - The real coupling is the **selector**: `purchaseStore.ResolvePeriod(ctx, actor, selection)`
    (`httpapi/metrics.go:100`) resolves the period list from the actor's own branch through the
    purchases store, which is branch-only (`purchases/store.go:97-110`). Reading branch A means
    resolving A's selector while holding the warehouse's credential — that is the work, not the
    numbers.
  - The HTTP route is a single GET with no branch parameter and states so in its own comment
    (`httpapi/metrics.go:19-22`, `:74-77`); the answer shape is `metricsDTO`
    (`httpapi/metrics.go:365-390`) and already carries `sales`, `cash`, `fund`, `materials`, `top`,
    `stock`, `today` and `fund_today`.
  - Validations that must carry over unchanged, because they are the "no se inventa" discipline:
    `metricsCashRecord` re-applies `closings.DrawerExpected`, `metricsFundTodayRecord` re-applies
    `balance == opening + effective`, `metricsTodayRecord` re-applies the commission rule over
    `CommissionBase`, and `metricsRecord` refuses a chosen period the selector does not offer.
  - The web screen is a branch-only section in the shell (`apps/web/src/App.tsx:499`, gate at `:423`
    `metrics: branch`), so this vertical adds a warehouse-reachable section rather than widening that
    one.

- **L6** The one decision left open for review, and not taken here: S10 fixes the shape as one summary
  row per branch with detail on demand. With two branches a side-by-side comparison reads better; with
  ten only a table scales. A row-per-branch table is the shape that survives both, and the alternative
  — a per-branch selector that shows one at a time — would answer «cuánto vendió la A» but not «cuánto
  vendió cada sucursal», which is the question as the human asked it.

- **L8** Design (`design/metricas-consolidada/`, three artboards, canvas opened):
  `01-tabla-de-comparacion.html` one branch per row and metrics as columns; `02-renglon-por-sucursal.html`
  one block per branch with four headline figures; `03-sucursales-en-columnas.html` branches as columns
  and metrics as rows, grouped by theme. All three carry a third branch that never closed a settlement,
  because S9's "words, never zeros" is the state most likely to be forgotten. `design/system.md` was
  reported stale by `gentle_design list` (it records 69 colour representations, the tree has 83); the
  token layer itself is unchanged (`--wine`, `--hover`, `--tint`, `--page`, `--border`, `--muted` are the
  same values), so the artboards use only those and the re-sync remains offered, not performed.

- **L9** T1 delivered and verified (uncommitted, tree at `8304c67` + working changes): `closings.Store.MetricsOf`
  (the administrator's read of a named branch, validated against live locations), `purchases.Store.ResolvePeriodOf`
  (the branch-explicit selector), and `GET /api/closings/branches/{branch}/metrics?period=<token>` mounted on the
  `NewWithMetrics` mux because that is the only wrapper holding both stores. The central test decodes the
  administrator's answer for branch 2 and compares it with branch 2's own `/api/metrics` answer by
  `reflect.DeepEqual`: byte-identical, so no second arithmetic exists. `go vet ./...` clean; the three package
  suites green; `TestMetricsIsTheBranchOwnRead` and the warehouse 403 on `/api/metrics` untouched and passing.

- **L10** «A + rango de fehcas» — the period axis has two modes: last closing of each branch (the acta's own
  numbers) and an explicit date range (what happened in those days). Becomes S5. Recorded honestly: a settlement's
  cut and a calendar boundary are different instants, so the range mode is not a restatement of the closing mode
  and the screen must state which one produced each figure. S5b binds the range mode to the existing primitives
  and requires a test proving it agrees with a settlement answer over the same instants.

- **L11** The wiring decision of T1, named so a later reader does not re-litigate it: `NewWithClosings` holds only
  the closings store, and `closings.Store` keeps its pool unexported, so a handler needing the purchases selector
  could not be reached from the settlement wrapper. Options were a pool accessor (rejected: exposes the pool for
  wiring and builds a store per request), a new constructor wired in `cmd/server/main.go` (rejected: the closing
  HTTP fixture does not compose it, so the test would not prove the server chain), and package-level mutable state
  (rejected: every store in this codebase is injected). Chosen: register on the `NewWithMetrics` mux, with a
  narrow path admission that never claims the whole `/api/closings/` prefix.

## Slice boundaries

The delivery is published in reviewable slices, not one block. Measured on `feat/metricas-consolidadas`.

- **Slice 1 — `84c801c`, 565 lines**: the store layer. `MetricsOf` (one named branch, validated against
  live locations), `BranchMetrics` (every live branch, last closing, `no_closing` as a state),
  `BranchMetricsRange` (every live branch over a calendar window) and `ResolvePeriodOf` (the
  branch-explicit selector). Both modes landed in one commit because they are one read with two period
  axes and the range test proves the shared arithmetic: a range covering a settlement's own instants
  publishes that settlement's own figures.
- **Slice 2 — the HTTP surface**: `GET /api/closings/branches/{branch}/metrics`,
  `GET /api/closings/branches/metrics` and its `?from&to` mode, mounted on the `NewWithMetrics` mux.
- **Slice 3 — the parser and the screen**: the shared metrics parser widened to admit the `range` pair,
  `metricsConsolidatedAPI.ts`, `MetricsConsolidated.tsx`, its stylesheet and the navigation gate.
- **Slice 4 — documentation**: this document and the design folder.
- **Slice 5 — `0842283`, the browser proof**: four Playwright specs plus the `consolidado` project that
  collects them. The folder needed a project of its own because `flujos` runs on the branch session and
  this screen's owner is the warehouse.

Commit 1 is over the ~400-line working figure because splitting it would have separated a mode from the
arithmetic it shares, which is the one place this vertical must not let two numbers exist.

## Known limits of this delivery

Recorded here so they are not rediscovered as surprises.

1. **The range's days are Bolivia's, and were UTC before.** The window is composed as
   `00:00:00-04:00` .. `23:59:59-04:00` and the label is rendered in the same fixed offset, so an
   operator asking for "hasta el 15" reads the 15th to its Bolivian midnight. This limit used to say the
   opposite — that the window ended at 20:59 local and that the fix was an open time-zone decision. The
   decision was taken («tiene que ser zona bolivia», `odd/tasks/rango-hora-bolivia.md` L1) and the offset
   is a **fixed −04:00, never a named-zone lookup**: the production image is `FROM scratch` with no
   `time/tzdata`, so `time.LoadLocation` would pass on a developer machine and fail in production. What
   remains open is not the zone but the *configuration* of it: the offset is a constant, so an
   installation in another zone would need a code change.
2. **"Ver el detalle completo" is a disclosure, not navigation.** No per-branch detail screen exists in
   this vertical; the affordance expands the readings the row already carries. If a detail screen is
   wanted, the affordance becomes a link and the row stops carrying the extra figures.
3. **A `no_closing` block publishes no secondary facts.** The seeded contract publishes no purchases or
   stock for a branch with no closing, so the block states the notice instead of a facts line. The chosen
   artboard shows numbers in that position; the three figures it invents there cannot be published
   honestly without a rule for them.
4. **`apps/web/src/useInventory.ts` admits the two new paths but no test exercises that admission.**
   `useInventory.test.ts` was outside the delivery's surfaces. The screen reads through its own factory,
   so the admission is defensive only.
5. **The range read requires `from` and `to` as RFC3339 with the colons unencoded.**
   `?from=2026-11-01T00:00:00-04:00&to=2026-12-31T23:59:59-04:00` answers 200; the same instants sent as
   `%3A` answer 400 `invalid_request`, because `metricsRangeQuery` splits on `&` and `=` before
   `time.Parse` ever sees the value. The web client uses `encodeURI`, which leaves `:` alone, so the
   pair agrees today — but `encodeURIComponent` on the same values would break it, and no test pins
   that this is deliberate. Verified against a running server, not inferred from the source.

## Disposición (2026-12-05)

Los cinco límites quedan cerrados como lo que son, para que ninguno se lea como deuda viva.

**4 y 5 — cerrados con su prueba**, y ninguno de los dos era un defecto:

- ④ La admisión de los dos paths nuevos en `useInventory` está fijada por el bloque `describe('the
  consolidated read of the warehouse administrator')` de `apps/web/src/useInventory.test.ts`: admite el
  literal y la ventana de dos bounds, y rechaza antes de cualquier request las cuatro formas que la
  pantalla no compone (barra final, `?` solo, un bound solo, una clave ajena). Es cobertura de una
  admisión que ya existía: no hubo RED posible sin cambiar la conducta, y no se cambió.
- ⑤ El rango **es deliberadamente crudo** y ahora está fijado. `metricsRangeQuery`
  (`apps/api/internal/httpapi/metrics.go:296`) declara en su comentario que los bytes se leen como llegan
  y nunca se decodifican, y `apps/web/src/metricsConsolidatedAPI.test.ts:137-141` afirma la URL exacta con
  los dos puntos literales y el porqué. La asimetría con el libro de todo —que sí decodifica
  (`apps/api/internal/httpapi/ledger.go:197`)— es real: aquel contrato admite las dos grafías y éste una
  sola. Se deja así porque éste está escrito y fijado; querer la otra grafía es una S nueva con su RED,
  no un descuido.

**1, 2 y 3 — alcance declarado, no deuda**, cada uno con su condición de reapertura:

- ① La zona es una constante `−04:00`. Se reabre si se instala fuera de Bolivia; la salida ya está elegida
  (constante y no `LoadLocation`, porque la imagen es `FROM scratch`).
- ② No hay pantalla de detalle por sucursal. Se reabre si el Almacén la pide: el affordance pasa a link y
  la fila deja de cargar las cifras.
- ③ Un bloque `no_closing` no publica las tres cifras secundarias. Se reabre con una regla de compras y
  stock para una sucursal sin rendición; sin esa regla, publicarlas sería inventarlas.

Ninguno de los cinco bloquea nada y ninguno espera una respuesta del humano.

- **L12** La pantalla quedó revisada en local por el humano, sobre un servidor real de la rama
  (`878c755`, `127.0.0.1:8082`, base `local-trial` sembrada sólo con catálogo y stock). Las dos
  sucursales aparecen en su estado `no_closing` y la pantalla lo dice con palabras — «Nunca rindió»,
  «sin cierre», «sin tasa», «nadie contó todavía» —, que es S9 cumplida y no un vacío inexplicado. La
  base tiene `sales = 0`, `branch_closings = 0` y 552 balances con stock: el modo «último cierre» no
  tiene nada que publicar porque no hay rendiciones, y el modo rango sí publica stock (2855 y 2868
  unidades). Se observa una redundancia de redacción, no un defecto: el badge «Nunca rindió» y el
  estado «sin rendición cerrada» nombran el mismo hecho dos veces. El límite 1 (días en UTC) y el
  límite 5 (los dos puntos del rango) quedan confirmados contra el servidor, no sólo leídos.

- **L13** «tiene que ser zona bolivia» — la decisión de zona horaria que el límite 1 declaraba abierta
  quedó tomada y aplicada: la ventana del rango es el día boliviano (`00:00:00-04:00` ..
  `23:59:59-04:00`) y el rótulo se renderiza en el mismo offset fijo. Detalle, evidencia y el porqué del
  offset fijo en vez de `LoadLocation` en `odd/tasks/rango-hora-bolivia.md` (S1-S6, L1-L4). El límite 1
  se reescribió para decir lo que ahora es cierto y lo que sigue abierto: la zona ya no es una decisión,
  pero el offset sigue siendo una constante de código.

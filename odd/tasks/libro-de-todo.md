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
| T1 | S1, S2, S6, S7, S9, S10 | inline | |
| T2 | S3, S4, S5, S8 | inline | |
| T3 | S2, S6, S9, S11 | inline | |
| T4 | S2, S6, S9 | inline | |
| T5 | S5, S8, S9 | inline | |
| T6 | S2, S6, S9, S11 | inline | |
| T7 | S10, S11 | inline | |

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

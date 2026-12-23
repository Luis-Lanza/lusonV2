# Libro de todo (Ledger)

One chronological list of what happens in **every branch**, for the warehouse administrator,
**read-only**: no line here writes, cancels, approves, dispatches or corrects anything. The list
mixes the activity of every location and filters it by branch, by kind and by time; the detail of
a line is the document that already exists, opened through the surface that already serves it.

The list publishes **no arithmetic of its own**: no period total, no running balance, no stock
balance and no cross-branch comparison. Those live in the settlement, which is the document the
branches sign.

This delivery publishes **every branch's** cash movements, sales (with their returns), purchases,
transfers, settlements, stock adjustments and purchase-fund movements (S1). One kind is
deliberately NOT published: `stock_entry`. A stock ingress is the **warehouse's** document (021
refuses any other location and the ingress store pins location 1) and the warehouse is not a
branch, so a stock entry can never be a line of a branch. The kind stays in the filter's closed
vocabulary, and asking for it answers `total: 0` like any other filter that matched nothing --
which is why a screen says the kind is not published instead of reading the count as "nothing
happened in this branch".

## Authorization

The identity must be the completed **warehouse administrator**: account `1`, location `1`
(`Almacén`), password already changed. The gate is the same `Service.Administrator` the rest of
the administration uses, and the store checks it again on its own, so a read never depends on its
caller having done it.

| Actor | Result |
|---|---|
| Warehouse administrator (account `1`, location `1`, password changed) | admitted |
| Branch account | `403 forbidden` |
| Session that must still change its password | `403 forbidden` |
| No session | `401 unauthenticated` |

The pre-existing guards are untouched: the administrator is still refused `/api/sales`,
`/api/closings/cash-ledger` and every branch read, and the branch is still refused
`/api/admin/...` and `/api/metrics`. No read accepts a `location_id` the actor is not entitled to.

## The endpoint

```
GET /api/ledger
```

Only `GET` is admitted; every other method answers `405 method_not_allowed` with `Allow: GET`.
The wrapper owns one literal — `/api/ledger` and nothing else — so no other route changes owner.
An ambiguous spelling of that literal is `404 not_found` and never a cleaned path: a trailing
slash, a doubled slash, a `.` or `..` segment, a backslash, a NUL or an encoded alias of the same
bytes.

## Query parameters

Every parameter is optional and every value is judged. An unknown key, a repeated key, an empty
value, a bare separator or a value outside the closed vocabulary below is `400 invalid_request`:
a typo is refused instead of silently ignored.

| Parameter | Values | Refusals |
|---|---|---|
| `branch` | absent or `all`: every **live** branch · `<id>`: that branch | `400` for anything that is not a canonical id, for `0`, for `1` (the warehouse is not a branch) and for a padded or signed spelling; `404 not_found` for an id that names no location |
| `kind` | absent or `all`: every kind · `sale`, `purchase`, `transfer`, `settlement`, `cash`, `adjustment`, `stock_entry`, `fund` | `400` for any other word |
| `window` | absent (`today`), `today`, `yesterday`, `week`, `range` | `400` for any other word |
| `from`, `to` | accepted **only** with `window=range`, where both are required, RFC3339, `from` strictly before `to` | `400` for a bound without the other, for a bound beside another window, for an instant that does not parse and for a window that is empty or inverted |
| `page` | absent (`1`), `1` … `1000000` | `400` outside that range |
| `page_size` | absent (`25`), `10`, `25`, `50` | `400` for any other size |

`branch=all` is the **live** branch directory: a branch created after this delivery is included
with no code change, and a retired branch is no longer offered for filtering. A retired branch
keeps its history readable: naming its id explicitly still reads it, under its own name.

The filter runs in the **server**, never in the browser after paging: a filtered list publishes
the total of its own set and its pages cover only that set.

## The window

The window is placed on the **Bolivia calendar** (`-04:00`), never on UTC and never on the
server's zone, and it is **half-open** everywhere: the instant it starts at belongs to it and the
one it ends at does not.

| `window` | Window |
|---|---|
| `today` | `[00:00:00-04:00 of today, 00:00:00-04:00 of tomorrow)` |
| `yesterday` | `[00:00:00-04:00 of yesterday, 00:00:00-04:00 of today)` |
| `week` | the seven days ending with today, `[today-6d 00:00:00-04:00, tomorrow 00:00:00-04:00)` |
| `range` | exactly the instants the request stated |

Bolivia's offset is written as a **fixed offset** and never looked up by name: the production
image is built `FROM scratch` and carries no tzdata, so a named zone would work on a developer's
machine and fail exactly where it matters. The country has not observed daylight saving since
1932, so one offset is the whole rule.

Half-open is what makes two adjacent windows tile a timeline without counting a line twice, and
it is what lets a line at 23:30 Bolivia belong to the day it happened in instead of to the next.

## The answer

```json
{
  "window": {"from": "2026-03-14T00:00:00-04:00", "to": "2026-03-15T00:00:00-04:00", "label": "14/03/2026"},
  "filter": {"branch": 2, "branch_name": "SUC 1", "kind": "cash"},
  "page": 1,
  "page_size": 25,
  "total": 41,
  "lines": [
    {"id": "cash-118", "at": "2026-03-14T18:42:10-04:00",
     "branch": {"id": 2, "name": "SUC 1"},
     "kind": "cash", "class": "entry", "concept": "Gasto: pilas para la radio",
     "author": "sucursal-a", "amount": "-25.50", "quantity": null, "unit": null,
     "code": null, "state": null},
    {"id": "adjustment-4", "at": "2026-03-14T17:20:00-04:00",
     "branch": {"id": 2, "name": "SUC 1"},
     "kind": "adjustment", "class": "entry", "concept": "Ajuste: Conteo del turno",
     "author": "sucursal-a", "amount": null, "quantity": "4", "unit": "unit",
     "code": null, "state": null},
    {"id": "sale-88", "at": "2026-03-14T18:04:00-04:00",
     "branch": {"id": 2, "name": "SUC 1"},
     "kind": "sale", "class": "document", "concept": "Venta 418 · Efectivo",
     "author": "marcela", "amount": null, "quantity": null, "unit": null,
     "code": "2-000418", "state": "issued"}
  ]
}
```

`window` is the window the answer was read for: its two bounds, in the Bolivia offset, and a
`label` **derived from those same instants** — one day states that day, a longer window states
its first and its last — so the words and the numbers can never disagree.

`filter` repeats what was applied: `branch` is `"all"` or the id (with its resolved name, `null`
for `all`) and `kind` is `"all"` or the token.

`total` is the count of the **whole filtered set**, independent of the page: an empty page beyond
the last one still states how many lines matched.

### The six facts of a line

| Fact | Meaning |
|---|---|
| `id` | opaque, stable per kind (`cash-118`); ids of different tables collide, so the kind's prefix is part of it |
| `at` | the instant the fact happened, in the Bolivia offset — time is the only ordering, newest first |
| `branch` | where it happened, with the name the location reads today |
| `kind` | one token of the `kind` filter |
| `class` | `document` or `entry` |
| `concept` | what a reader understands without opening it: the kind's word plus the row's own description (`Gasto: …`, `Aporte: …`, `Recaudación: …`) |
| `author` | who signed it, resolved from the account at read time and never stored on the row, so a renamed account reads as its current name |
| `amount` | for a **money entry**: the signed effect, two decimals, positive into the drawer (or the fund) and negative out of it; `null` on a quantity entry and on a document |
| `quantity`, `unit` | for a **quantity entry** (a stock adjustment): the signed whole units it moved and the unit they are counted in (`unit` today); `null` on a money entry and on a document |
| `code`, `state` | for a **document**: its code and its state; `null` on an entry |

A `document` states a code and a state and **no amount and no quantity**; an `entry` states **one
effect** — money with its sign, or whole units with their unit — and no code and no state. A
quantity is never published in the money field, and the read fails closed on a row that states both
or neither, so a quantity and an amount can never be confused. A cancelled document is published as
a document whose state says cancelled — never as a negative entry. The sign of a cash row is the
sign the drawer already reads: the table stores a positive amount and never a sign, and a
correction carries the opposite direction of the movement it answers.

### The families, one by one

| Kind | Class | Code | State | Concept |
|---|---|---|---|---|
| `cash` | entry (money) | — | — | the kind's word (plus the row's own description; an expense without a note states the label of its motive) |
| `fund` | entry (money) | — | — | the fund kind's word plus the book's own description |
| `sale` | document | the sale's `warranty_number` | `issued` · `cancelled` | `Venta <sequence> · <payment method>` (`Efectivo`, `Tarjeta`, `Transferencia`, `Cheque`, `Mixto`) |
| `sale` (a `devolucion` of it) | entry (money) | — | — | `Devolución: <motive>` |
| `purchase` | document | `#<id>` | `registered` · `reversed` · `reversal` | `Compra: <units> usadas, <n> chatarra` |
| `settlement` | document | `#<id>` | `open` · `proposed` · `rejected` · `closed` | `Rendición <id>` |
| `transfer` | document | `TR-<id>` | `pending` … `received` · `cancelled` | the kind's word plus `TR-<id>` |
| `adjustment` | entry (quantity) | — | — | `Ajuste: <motive>` · `Contra-ajuste: <motive>` |

A **`cancelacion`** is the sale's own state and is never a line of its own: the sale is published
once, as a document whose state says `cancelled` and which carries no amount (S4). A
**`devolucion`** is money leaving the drawer while the sale stands, so it is published as an entry
with a negative signed amount and the id `return-<id>`; the sale it answers stays `issued`.

A **reversal** (a purchase's counter-document, an adjustment's counter-entry) is published as its
own state and never as a negative amount. A **settlement's** `aporte` and `recaudación` are the
settlement's money: they are rows of the drawer's book that name a settlement, and the cash source
leaves them out (`closing_id IS NULL`) so the same money is never counted twice. The settlement
itself publishes no amount.

The **money of a return** is likewise published exactly once. Since 080 the document that states a
return also writes its own row of the drawer's book, so the cash source leaves those rows out
(`kind <> 'devolucion'`): a `devolucion` is the entry `return-<id>` and nothing else, and a
`cancelacion` is the sale's cancelled state and nothing else — S4 says a cancelled document is
never restated as a negative entry.

The **transfer** line is placed in the branch the fact happened in among the branches the filter
names, so a transfer between two branches answers each of them and is one line of one answer.

The instant of a **settlement** line is the instant the document became a fact: when it closed once
it is closed, and the cut of its period while it is still open.

### Reading a state

`state` is the document's own token, and the table above is the whole closed list of them per family.
The token is the server's fact; the screen reads it in the product's own words and **never prints the
token beside them** — one list cannot mix «Anulada», «Registrada» and `in_transit` in the same column.
A state a client does not know is printed as it arrived rather than guessed into a word this contract
never published, which is the reason the list is stated here: a state added to a family is added to
this table and named on every screen that reads it.

## What this contract deliberately does not publish

- No sum of amounts, no period total, no per-kind total and no running balance: the only number
  beside the list is how many lines the filter matched.
- No cross-branch figure and no comparison between branches.
- No stock balance and no per-product movement history (that is a `kardex`, a different vertical):
  a stock adjustment states the net units its document moved, and no path of any quantity is
  reconstructed.
- No product lines, purchase items, movement reasons or transfer lifecycle: those belong to the
  document the line opens.

A refused request writes nothing: the ledger is read-only in every path, and no query this
contract refuses leaves a row, a counter or a session behind.

## The query is decoded before it is judged

Every value is percent-decoded once, then judged by the rules above. This is not a convenience: RFC3339
states its instants with colons, and a colon in a query value is the one byte every standard encoder
escapes, so a server that read the raw query and never unescaped it would accept only the spelling a
hand-written `curl` produces and answer `400` to `URLSearchParams` and to `encodeURIComponent` alike.

Both spellings of the same instant name the same window:

- `?window=range&from=2026-03-14T00:00:00-04:00&to=2026-03-15T00:00:00-04:00`
- `?window=range&from=2026-03-14T00%3A00%3A00-04%3A00&to=2026-03-15T00%3A00%3A00-04%3A00`

Decoding does not widen the contract: a broken escape (`%zz`), an unterminated one, a NUL (`%00`), a
repeated key and a key with no value are all still `400`. And a `+` written literally still means a space
while `%2B` means a plus, which is why an instant stated in a positive offset keeps its offset.

The screen sends the escaped spelling, because that is what `encodeURIComponent` produces. The browser's
own admission of this path (`useInventory.ts`) accepts an instant with either spelling and refuses every
other offset, so the two are pinned on both sides.

# Branch point of sale (Punto de venta)

The point of sale is the branch's counter: it registers an **immutable sale document**
with one or more lines and decrements the stock of the branch that sold it. Only a
branch sells — "ojo que solo es en sucursales esto" — and only the branch's own
provisioned account registers a sale there: the warehouse (`Almacén`, account `1`
with location `1`) receives `403 forbidden` and never has this section.

The warranty number belongs to the document, not to the unit: one sale emits one
warranty, and every **physical battery** the sale carries is a row of its own with the
serial number the seller read at the counter and, optionally, the term stated for that
battery (`1` to `120` months). The term is **not** a catalogue datum: the price list
neither stores nor validates it, and the sale never consults a product warranty table.

The line stays **commercial**, the unit is **physical**: a line states the variant, the
sold quantity and the price, and a separate `sale_units` row holds one physical battery
per sold piece, with its serial and its own term. The units of one line are exactly as
many as its quantity, and one sale carries at most **1000** units.

The second kind of line is an **other product**: a product is counted, not serialized —
three bottles of water are three pieces, not three serial numbers — so its line carries
its `quantity` as the whole line and **no unit at all**. The rule above is the battery's:
each catalogue kind keeps its own unit rule, enforced by the store before it writes and
again by the database at commit. One sale may carry both kinds, and nothing is refused for
mixing them.

The serial is what tracks the battery the client left with — "solo es para trackear la
bateria que se llevo el cliente" — never a stock identity: it is written down at the
counter, it is never looked up, and it has no counterpart in `inventory_balances`. It is
unique in the whole installation **after trimming and case folding**, because one
physical battery cannot be sold twice and a typo is cheaper to catch at the counter than
a year later.

The absence of a warranty is **sold data, not missing data**: a battery the client took
without warranty is stored with a `NULL` term, is answered as
`"warranty_months": null` in the sale and in its detail, is counted in
`units_with_warranty` in the history, and the warranty PDF names it "Sin garantía"
instead of printing a term. There is **no zero months**.

The sale also records the client's **address or neighbourhood**: one free-text field on
the document header, at most 200 characters, empty when the sale carries none. The address is
**never required**: it is stored and the printed paper never prints it.

A sale that **issues a warranty** — one carrying at least one battery line — names its client
with exactly the three data the printed paper carries: **name, phone and document**. A sale of
products alone issues no warranty, requires no client data at all, and its printed document
says `Consumidor final` where the name would go.

The database is the final authority for the price rules. The charged price can never
go under the branch's stored minimum for the battery of the sold variant
(`below_minimum`), a variant whose battery has no price in that branch cannot be sold
at all (`variant_not_sellable`), and a sale the branch cannot cover is refused
(`insufficient_stock`). A refused document writes nothing: no sale, no line, and no
stock movement.

Money is a **canonical decimal string** end to end (`"85000.00"`), stored in
`numeric(12,2)` and never parsed into a binary float. The presentation format
`Bs 1.234,56` belongs to the client and to the warranty PDF, never to this contract.
Capacities are catalogue decimals **as strings** too (`"35"`, `"6.5"`).

How the total was paid is a **settlement of amounts, not a chosen label**: one sale
records how much was paid with each admitted method (`cash`, `transfer`, `cheque`),
and the amounts must add up to the total exactly. A sale can therefore be settled partly in
cash and partly by transfer or cheque. The label `payment_method` is **derived by the
database** from those amounts — `cash`, `transfer`, `cheque` or `mixed` — and is never an
input. A cheque is not cash and never enters the drawer (`cash_sales` counts only
`cash_amount`). Any other method, including the retired `card` and `qr`, is refused as
`400 invalid_request`.

## Authorization

The authenticated identity must be a completed branch session: an account with
`id > 1` assigned to an active location with `id > 1`, and a completed password
change. Authority always comes from the session — the request body never carries an
actor, a branch or a location, and a forged identity is not evidence of a branch.

Refusals by actor:

| Actor | Result |
|---|---|
| Branch account selling in its own branch | admitted |
| Branch account of another branch | `403 forbidden` |
| Warehouse (account `1`, location `1`) | `403 forbidden` |
| Branch without a provisioned account | `403 forbidden` |
| Session that must still change its password | `403 forbidden` |
| Retired branch or retired account | `403 forbidden` |
| No session | `401 unauthenticated` |

The store re-verifies the `auth_accounts` → `locations` binding before touching any
row, and the database refuses a sale whose branch is the warehouse as well, so the
sale scope is enforced twice.

## Routes

| Route | Method | Result |
|---|---|---|
| `/api/sales` | POST | `201` with the created document |
| `/api/sales` | GET | `200` with one page of the branch history |
| `/api/sales/sellable` | GET | `200` with one page of the sellable catalogue |
| `/api/sales/{id}` | GET | `200` with the document, its catalogue-resolved lines and what it already returned |
| `/api/sales/{id}/warranty.pdf` | GET | `200` with the warranty of the document as a PDF download |
| `/api/sales/{id}/returns` | POST | `201` with the return document: the whole sale coming back or part of it |

Any other method is `405 method_not_allowed`: the collection advertises
`Allow: GET, POST`, the three reads advertise `Allow: GET`, and the return advertises
`Allow: POST`.

The mutation requires the usual same-origin session cookie, `Origin`,
`Sec-Fetch-Site: same-origin` and `X-CSRF-Token`; the reads require the session only.
A query string on a mutation is rejected.

`/api/sales/sellable` is registered as a literal beside `/api/sales/{id}`, so the
catalogue can never be read as a document id, and `/api/sales/{id}/warranty.pdf` and
`/api/sales/{id}/returns` are registered as literal suffixes of the document, so the id is
still one segment. Any other path below the collection is `404 not_found` as JSON, and an
ambiguous path is refused
before it can be cleaned or redirected: a doubled slash, a `.` or `..` segment, a
backslash, a NUL, or an encoded alias (`%31` for `1`, `%70ellable` for `sellable`) is
`404 not_found`.

## Create a sale

```
POST /api/sales
```

### Request

```json
{"payments":[{"method":"cash","amount":"40000.00"},
  {"method":"transfer","amount":"152000.00"}],
 "customer":{"name":"Cliente Mostrador","phone":"700-00000","document":"V-123","address":"Av. Colón 1234"},
 "lines":[{"variant_id":1,"quantity":2,"unit_price":"96000.00",
   "units":[{"serial_number":"ABC123","warranty_months":12},
            {"serial_number":"ABC124","warranty_months":null}]}]}
```

* `payments` is the settlement: `1` to `3` objects, each exactly `method` and `amount`.
  * `method` is one of `cash`, `transfer`, `cheque`, each **at most once** per
    document. The derived `mixed` is **never** an input, and neither is `card`, `qr` or
    any other token: a body that sends one is `400 invalid_request`.
  * `amount` is how much was paid with that method, as **canonical two-decimal text
    above zero** (`"96000.00"`). A JSON number, `"96000"`, `"96000.5"`, `"0.00"` or a
    negative amount is `400 invalid_request`.
  * The amounts must add up to the total of the document **exactly**. The sum is the
    store's rule and the database's constraint, so a settlement that falls short or
    overshoots is `400 payments_mismatch` with the amount that is missing or left over
    (see [Errors](#errors)).
* `customer` holds exactly the four keys above. A sale with at least one **battery** line
  issues a warranty, so it must carry `name`, `phone` and `document`, all non-blank (a value
  that is only whitespace counts as missing), or it is `400 warranty_customer_incomplete`
  naming every missing field. A sale of **products alone** issues no warranty and may leave
  all three empty. `name` is trimmed and at most **120** characters; `phone` and `document`
  are at most **40** characters each. `address` may always be empty and is **never
  required**: it is one free field of the document header, trimmed, at most **200**
  characters. A text outside the database's own bounds is refused.
* `lines` holds `1` to `190` lines. Each line is exactly `variant_id`, `quantity`,
  `unit_price` and `units`:
  * `variant_id` is a canonical positive integer (the sold **polarity**).
  * `quantity` is a canonical positive integer, at most `1000000`.
  * `unit_price` is the price the counter charges, as **canonical two-decimal text**
    (`"96000.00"`). A JSON number, `"96000"`, `"96000.5"`, `"96000.001"`, `"0.00"`
    or a negative amount is `400 invalid_request`.
  * `units` carries one object per **physical battery** of that line, and its length must
    equal `quantity`: a line of three with two units is refused **as a whole**, so nothing
    is stored. Each unit is exactly `serial_number` and `warranty_months`:
    * `serial_number` is the serial the seller reads on the battery: free text, `1` to
      `64` characters after trimming, valid UTF-8 and without a NUL. It is stored
      trimmed, it is compared case-folded against every battery ever sold, and a repeated
      serial is `409 serial_already_sold` (see [Errors](#errors)).
    * `warranty_months` is **always present** and is either a canonical integer from `1`
      to `120` or JSON `null`. `null` is the explicit absence of warranty; the key is
      never absent and `0` is never the absence — `0`, a negative, a padded (`06`), a
      text or a floating value is `400 invalid_request`.
    * Two units of one line, and the units of different lines, may state different terms:
      that is what a per-unit term is for.
  * `units` is **optional in meaning, never in the wire**: the key is still mandatory, and
    the empty array `[]` is the way a line says it has no pieces. A line of an **other
    product** carries `"units": []`, because a product is counted and not serialized, so
    its `quantity` is the whole line; a **battery** line keeps one unit per sold piece as
    described above. A product line that carries a unit is `400
    product_line_carries_no_units`, and a battery line that does not carry exactly one unit
    per sold piece is `400 battery_line_requires_units` (see [Errors](#errors)); both are
    refused before anything is written.
  * Each variant appears once: a repeated variant is `400 invalid_request`.
* One sale carries at most **1000 units** in total, so a document above that bound is
  `400 invalid_request` before any database work.
* The body limit is **512 KiB**: a sale admits 1000 units of the widest framing, and a
  thousand serials of 64 four-byte UTF-8 characters each measure about 287 KiB, so the
  largest document every stated bound allows is still reachable.
* Decoding is token-exact: unknown keys (`total`, `actor_id`, `branch_location_id`,
  `min_price`, `payment_method`, …), duplicate keys (including escaped-equivalent
  spellings), wrong types, missing keys, trailing input and a body that is not valid
  UTF-8 are all `400 invalid_request`. A key the body does not carry is never defaulted.

### Success

```json
{"sale":{"id":1,"branch_location_id":2,"branch_sequence":1,"warranty_number":"2-000001",
 "payment_method":"mixed",
 "payments":[{"method":"cash","amount":"40000.00"},
  {"method":"transfer","amount":"152000.00"}],
 "customer":{"name":"Cliente Mostrador","phone":"700-00000","document":"V-123","address":"Av. Colón 1234"},
 "total":"192000.00","created_by_account_id":2,"created_at":"2026-11-04T23:35:02Z",
 "lines":[{"variant_id":1,"quantity":2,"unit_price":"96000.00","min_price":"85000.00",
  "units":[{"serial_number":"ABC123","warranty_months":12},
           {"serial_number":"ABC124","warranty_months":null}],
  "subtotal":"192000.00"}]}}
```

| Field | Meaning |
|---|---|
| `id` | The sale document |
| `branch_location_id` | The branch that sold: always the actor's own location |
| `branch_sequence` | The branch's own correlative, allocated by the database |
| `warranty_number` | The warranty number of this document (see below) |
| `payment_method` | The **derived** label of the settlement: `cash`, `transfer`, `cheque` or `mixed` |
| `payments` | The settlement itself: one entry per method that actually paid, with its amount, in the frozen order `cash`, `transfer`, `cheque` |
| `customer` | The client of the warranty, exactly as persisted |
| `total` | The exact sum of the line subtotals, canonical |
| `created_by_account_id` | The session account that registered the sale |
| `created_at` | RFC3339 in UTC |
| `lines` | The persisted lines, ascending by `variant_id` |

Each line carries the **frozen** price of the sale: `unit_price` is what was charged,
`min_price` is the branch minimum in force at that moment, `units` are the physical
batteries that were sold — in the order the seller registered them, one per piece, each
with its `serial_number` (stored trimmed) and its `warranty_months`, which is an integer
or `null` — and `subtotal` is `unit_price × quantity` in integer cents.
`min_price` is never part of the request: it is the database's own reading of the
branch's stored pair for the battery of that variant. A later price change does not
alter an emitted document.

A line of an **other product** answers the same six keys with `"units": []`: a sale of
three products answers `"quantity": 3`, `"unit_price": "1900.00"` and an empty units
array, never three invented serials. The frozen `min_price` is read the same way, from
the pair that branch holds for the catalogue entry of the variant.

The answered document replaces the line's old line-level `warranty_months` with this
`units` array: the promise has one authority, the unit, and a line never states a term of
its own again.

`payments` and `payment_method` are two views of one fact and they always agree: the
label is what the amounts derive (`mixed` when more than one method paid, otherwise the
single method that paid). Methods that paid **nothing** are not part of `payments`, so a
single-method sale carries exactly one entry and the history keeps reading its
`payment_method` without the settlement.

### Warranty number

```
<branch id>-<sequence padded to 6 digits>
```

`2-000001` is the first sale of branch `2`; branch `3` starts its own numbering at
`3-000001`, so two branches never share a warranty number and never share a
correlative. Both values are allocated by the database under a branch lock; a client
can neither send nor influence them. The full document, including this number, is
what the warranty PDF renders.

## Read the history

```
GET /api/sales?search=&payment_method=&page=&page_size=
```

* `search` is a literal substring over the warranty number and the client name
  (case-insensitive); a `%` or `_` in the operator's own words never becomes a SQL
  wildcard.
* `payment_method` filters by a label the document can carry: one of `cash`,
  `transfer`, `cheque` or the derived `mixed`. An unknown, retired or empty label
  (`card`, `qr`, …) is `400 invalid_request`.
* `page` is a canonical integer from 1 to 1000000 and defaults to 1.
* `page_size` is one of `10`, `25`, `50` or `100` and defaults to 25.
* The query is token-exact: repeated parameters, unknown keys, empty values, a bare
  `?` and non-canonical integers (`01`, `+1`, `1e3`, `1.0`, `%31`) are all
  `400 invalid_request`. Parameter order is irrelevant.

The history is always the actor's own branch, newest first. A sale of another branch
is simply absent from it.

```json
{"page":1,"page_size":10,"total_sales":1,
 "sales":[{"id":1,"branch_sequence":1,"warranty_number":"2-000001",
  "payment_method":"mixed","customer_name":"Cliente Mostrador","total":"192000.00",
  "created_at":"2026-11-04T23:35:02Z","lines":1,
  "units_total":2,"units_with_warranty":1,
  "returns":{"returned_amount":"0.00","fully_returned":false,"expired":false}}]}
```

| Field | Meaning |
|---|---|
| `page`, `page_size` | The admitted page |
| `total_sales` | Every sale of the branch matching the filters, independent of the page |
| `sales[].id` | The document, for the detail read |
| `sales[].branch_sequence`, `warranty_number` | The database's own document numbers |
| `sales[].payment_method` | The derived label of the settlement, so a mixed sale is a legible and filterable row |
| `sales[].customer_name`, `total`, `created_at` | The rest of the document header; `customer_name` is empty for a product-only sale that names nobody |
| `sales[].lines` | How many lines the document holds (a count, not the lines) |
| `sales[].units_total` | How many physical batteries the sale carries |
| `sales[].units_with_warranty` | How many of those units are **still** under warranty: a unit was sold **with** a warranty and no return names it. The rest were taken without one or already came back, so the history names an unwarranted or partly returned sale without unfolding it |
| `sales[].returns` | What the sale already gave back, so a row reads itself as returned without being unfolded: `returned_amount` is the money that came back at the price the sale was sold for, `fully_returned` says whether nothing is left to return (S15), and `expired` says whether the month of the sale is already over (S5) |

A sale issued **before** this contract has no units at all: its lines were stored when a
term belonged to the line and a serial was not recorded. Such a document answers
`units_total: 0` and `units_with_warranty: 0`, and it is history, not corruption and not
"no warranty" — the history names it as a document without recorded series, and the detail
answers an empty `units` array per line. A document that carries some units but fewer than
its sold pieces is a different thing: it is refused, because a partly recorded sale cannot
be described without inventing what is missing.

A page beyond the last one is legitimately empty and reports the same `total_sales`.
The history never carries prices, the settlement, the serials or the address: the detail
read does. It does carry the two unit counts, so a battery sold without warranty is
legible from the list itself. A mixed sale is selected with `payment_method=mixed`, and the single-method
filters (`cash`, `transfer`, `cheque`) never select it.

`returns` is the one additive key of a row, and it is **always present**: a sale that never
returned anything states the canonical zero `0.00` and `false`, never a missing key, because the
absence of a return is a fact of the sale and not a gap in the answer. It is what a row needs to
render itself — the tag «Devuelta» or «Devolución parcial», the reason it no longer takes a return,
and whether the row still offers «Devolver» — and not the detail's block of lines and units, which
the modal of the return reads when it states the next document. The value is one aggregate over the
sale's own returns inside the page statement itself, so a page is still two statements whatever its
size, and a client that knew nothing about returns keeps reading the row it always read.
`fully_returned` is the same fact the detail publishes line by line: the pieces that came back are
the pieces the sale sold.

`returns.expired` is the month of the sale (S5), and it is the **server's** answer: the same page
statement derives the sale's deadline as `created_at + interval '30 days'` — the window the return
door itself counts, `LV024` — and compares it with the database's own clock. The screen therefore
never computes the month and never reads the clock of the machine it runs on: a branch whose clock
is wrong cannot offer a return the server will refuse, and the tag «Fuera de plazo» is the server's
word and never the browser's. A sale past its month is still listed and still reads
itself; the row states the reason instead of offering «Devolver», and the modal keeps its own
refusal for the month that closes while the page is open. The key is additive: a page published
before this fact answers the block it always did, without `expired`, and such a row keeps offering
the modal, which reads the sale and refuses what it no longer holds — an older server never promised
the deadline, so the screen does not invent it.

## Read one sale

```
GET /api/sales/{id}
```

`{id}` is a canonical positive integer. A segment that is not one (`abc`, `0`, `01`,
`-1`) is `404 not_found`, exactly like an unknown document, and a sale of another
branch is not found either. A query string on this read is `400 invalid_request`.

```json
{"id":1,"branch_sequence":1,"warranty_number":"2-000001","payment_method":"mixed",
 "payments":[{"method":"cash","amount":"40000.00"},
  {"method":"transfer","amount":"152000.00"}],
 "customer_name":"Cliente Mostrador",
 "customer":{"name":"Cliente Mostrador","phone":"700-00000","document":"V-123","address":"Av. Colón 1234"},
 "total":"192000.00",
 "created_at":"2026-11-04T23:35:02Z",
 "lines":[{"variant_id":1,"catalog_entry_id":1,"brand":"TOYO","model":"NS40ZL",
  "capacity_ah":"35","polarity":"L","quantity":2,"unit_price":"96000.00",
  "min_price":"85000.00",
  "units":[{"serial_number":"ABC123","warranty_months":12},
           {"serial_number":"ABC124","warranty_months":null}],
  "subtotal":"192000.00"}]}
```

The header is the history row's header — `payment_method` stays the derived label —
plus the **client of the warranty** (`customer`, the same four keys the request carries,
address included) and the **settlement** (`payments`, one entry per method that paid, in
the frozen order `cash`, `transfer`, `cheque`). A product-only sale answers its client with all
four values empty, and its `customer_name` is the empty string. `lines` is the full array
instead of counts.
Each line adds the catalogue identity of its variant — `catalog_entry_id` (the battery),
`brand`, `model`, `capacity_ah` as a string and `polarity` — beside the prices of the sale
and its `units`, so the document stays legible with the amounts that were actually charged
and with the serial and the term of **every battery** that left the branch. A unit with
`"warranty_months": null` is a battery the client took without warranty, and the screen
names it `Sin garantía`; a unit with a number is named `<n> meses`.

A line of an **other product** has no battery column to print, so it publishes the shared
catalogue identity of its variant under `identity` — the same identity every other
catalogue surface reads: `kind`, the free `name`, its `detail` and the typed `fields` —
and `brand`, `model`, `capacity_ah` and `polarity` are **absent** from that line. Its
`units` is `[]`, because a product carries no serial and no term:

```json
"lines":[{"variant_id":191,"catalog_entry_id":96,
 "identity":{"variant_id":191,"kind":"other","name":"Agua acidulada",
  "detail":"volumen en L: 5 L","battery":null,
  "fields":[{"name":"volumen en L","kind":"number","unit":"L","number":"5"}]},
 "quantity":3,"unit_price":"1900.00","min_price":"1500.00","units":[],
 "subtotal":"5700.00"}]
```

A **battery** line keeps exactly the keys it always had — `brand`, `model`,
`capacity_ah`, `polarity` and its `units` — and never publishes `identity`.

The document also states what it already returned and what is left, under `returns`, so the
screen can decide what the modal of the return offers (see
[What the sale already returned](#what-the-sale-already-returned)).

## What the sale already returned

The detail of a sale publishes what it already returned and what is left under `returns`, so
the screen decides what the modal of the return offers from one answer instead of deriving it
twice (S15):

```json
"returns":{"returned_amount":"96000.00","fully_returned":false,
 "deadline":"2026-12-04T23:35:02Z","expired":false,
 "lines":[{"variant_id":1,"sold":2,"returned":1,"remaining":1}],
 "units":[{"variant_id":1,"ordinal":1,"serial_number":"ABC123","returned":true},
          {"variant_id":1,"ordinal":2,"serial_number":"ABC124","returned":false}]}
```

| Field | Meaning |
|---|---|
| `returned_amount` | The money the sale already returned, canonical; the canonical zero `"0.00"` while nothing came back |
| `fully_returned` | Whether nothing is left of the sale, so the counter no longer offers returning it (S15) |
| `deadline` | Thirty running days from `sales.created_at`, computed by the server (S5) |
| `expired` | Whether the month already closed; the screen neither computes it nor decides it |
| `lines[]` | Per line: what it `sold`, what it `returned` and what `remaining` |
| `units[]` | Per sold battery: its `ordinal`, its `serial_number` and whether a return already named it |

The key is additive: the header, the settlement, the client and the lines of the document keep
exactly the shape they always published. A sale issued before the sold units publishes `units:
[]`, because it recorded no series, and every line of it still reads as remaining.

## Return a sale

```
POST /api/sales/{id}/returns
```

The return of a sale is a **document of its own**, never an edit of the sale: `sales` and
`sale_lines` are immutable by trigger, so what corrects a sale is a new document that answers
it (S16). One route states both words of the counter (S1): the **whole sale coming back at
once** — `cancelacion` — and **part of it** — `devolucion`. A sale admits successive partial
returns until nothing is left, and then it reads as returned whole (S15).

Every rule the document must obey belongs to the database, and
[`080_sale_returns.sql`](../migrations/080_sale_returns.sql) with
[`081_sale_return_guards.sql`](../migrations/081_sale_return_guards.sql) own them: only the
branch's own cashier returns, only inside the month the server counts from `sales.created_at`,
never a sale issued before the sold units, never a battery in custody for an open warranty
claim, never more than the sale still holds, never one unit twice, never a price that is not
the price the sale was sold for, never money that is not the money of its lines, and never
money the till does not hold. This contract states the document and publishes which refusal
it was; the schema is the authority for the rule.

### Request

```json
{"kind":"devolucion","operation_key":"caja-2-devolucion-0001",
 "reason":"Cliente devuelve una batería",
 "lines":[{"variant_id":1,"quantity":1}]}
```

* `kind` is one of the two words of the counter: `cancelacion` (the whole sale coming back at
  once) or `devolucion` (part of it). Any other value is `400 invalid_request`.
* `operation_key` is the caller's idempotency key: `16` to `128` characters of letters,
  digits, `-` and `_`. An uncertain retry states the same key and answers the document already
  stated; the same key with another target, another motive or another set of lines is
  `409 retry_conflict`, never a second document (S16).
* `reason` is the mandatory motive, `1` to `500` characters after trimming. A return is money
  leaving with a story attached, so a blank motive is `400 invalid_request`.
* `lines` states what comes back: `1` to `190` lines, each exactly `variant_id` and `quantity`,
  each variant once. A **cancellation states no `lines` at all** — a cancellation is the sale —
  and a partial return states at least one; a body that sends both, or neither, is
  `400 invalid_request`.
* The price, the units, the branch and the money are **never** part of the body: the price is
  the price the sale was sold for (S14), the returned units are the sale's own sold batteries
  in ascending ordinal, and the amount is the exact sum of the lines in integer cents, computed
  by the store and compared again by the database at commit (S18). Money always comes back **in
  cash from the drawer of the open period**, whatever the sale was paid with (S3, S17): a
  return writes one `devolucion` movement of the branch's cash book and never a credit note.
* The guards are the mutation guards of the collection: a completed branch session (`401`
  without a session, `403` for the warehouse or a session that must still change its password),
  `Origin`, `Sec-Fetch-Site: same-origin` and `X-CSRF-Token` (`403 forbidden`), and no query
  string (`400 invalid_request`). `{id}` is a canonical positive integer: a segment that is not
  one is `404 not_found`, exactly like an unknown sale or a sale of another branch.
* Decoding is token-exact like the creation: unknown keys (`total`, `unit_price`, `actor_id`,
  …), duplicate keys, wrong types, missing keys, trailing input and a body that is not valid
  UTF-8 are `400 invalid_request`.

### Success

```json
{"return":{"id":4,"sale_id":1,"branch_location_id":2,"kind":"devolucion",
 "amount":"96000.00","reason":"Cliente devuelve una batería",
 "created_by_account_id":2,"created_at":"2026-11-05T15:10:00Z",
 "lines":[{"variant_id":1,"quantity":1,"unit_price":"96000.00",
  "subtotal":"96000.00",
  "units":[{"ordinal":1,"serial_number":"ABC123"}]}]}}
```

| Field | Meaning |
|---|---|
| `id` | The return document |
| `sale_id` | The sale it answers; the sale itself is never touched |
| `branch_location_id` | The branch that returned: always the actor's own location |
| `kind` | `cancelacion` or `devolucion` |
| `amount` | The money the document hands back, canonical; the exact sum of its lines |
| `reason` | The motive, trimmed, exactly as persisted |
| `created_by_account_id` | The session account that stated the document |
| `created_at` | RFC3339 in UTC |
| `lines` | The persisted lines, ascending by `variant_id` |

Each line carries the price of the sale (`unit_price`), its exact `subtotal` and one entry of
`units` per **returned battery**, with the `ordinal` the sale gave the battery and the
`serial_number` the seller read at the counter; a product line carries `"units": []`, because
a product is counted and not serialized. A returned battery is sellable stock again, its serial
can be sold again and its warranty is cancelled with it (S6, S12). The answer is `201` also for
a replay, because a replay states the same document.

## Read the sellable catalogue

```
GET /api/sales/sellable?search=&brand=&capacity=&polarity=&page=&page_size=&kind=
```

* `kind` selects the kind of catalogue row: `battery` (the default, so every existing
  caller keeps its behaviour untouched), `other` (the other products, with their price)
  or `all` (both kinds in one page). An unknown value is `400 invalid_request`; the
  parameter carries no other meaning.
* `search` is a literal substring over `brand` and `model`. For the product kind the same
  literal search also matches the free `name` of a product.
* `brand` is an exact brand filter.
* `capacity` is an exact catalogue capacity (`"35"`, `"6.5"`), validated as a
  catalogue decimal.
* `polarity` is `L` or `R`.
* `page` and `page_size` are the history read's (`10`, `25`, `50`, `100`; default 25).
* The term is not a filter here: `warranty_months` is an unknown key and is refused.

```json
{"page":1,"page_size":10,"total_variants":152,
 "items":[{"variant_id":1,"catalog_entry_id":1,"brand":"TOYO","model":"NS40ZL",
   "capacity_ah":"40","polarity":"L","sellable":true,
   "suggested_price":"96000.00","min_price":"85000.00",
   "existing":12,"reserved":2,"available":10},
  {"variant_id":3,"catalog_entry_id":2,"brand":"TOYO","model":"NS60L",
   "capacity_ah":"45","polarity":"L","sellable":false,
   "suggested_price":null,"min_price":null,
   "existing":7,"reserved":1,"available":6}]}
```

Every variant of the catalogue comes back **once**, in `variant_id` order and counted in
`total_variants`, priced or not. `sellable` says whether the branch can sell that variant
**right now**: a battery without a price in this branch is `false`, and then
`suggested_price` and `min_price` are **JSON null**. That is why the counter can show the
blocked row with its `Agregar` action disabled (S7) instead of hiding it: the row exists,
the prices do not.

The price belongs to the battery, so `L` and `R` of one battery always show the same pair
and a price change never touches one polarity only. `existing`, `reserved` and `available`
are the branch's own balance, the same shape the inventory payload exposes, so the counter
knows how much it can add without asking a second read; a variant without a balance row is
`0/0/0`. The warranty term is not part of this shape because the seller states it on the
sale.

A row of an **other product** (`kind=other`, or inside `kind=all`) publishes the shared
catalogue identity of its variant under `identity` instead of the battery columns, because
a product card shows a name and a detail and never a brand, a capacity or a polarity:

```json
{"variant_id":191,"catalog_entry_id":96,
 "identity":{"variant_id":191,"kind":"other","name":"Agua acidulada",
  "detail":"volumen en L: 5 L","battery":null,
  "fields":[{"name":"volumen en L","kind":"number","unit":"L","number":"5"}]},
 "sellable":true,"suggested_price":"1900.00","min_price":"1500.00",
 "existing":6,"reserved":0,"available":6}
```

The pair of a product is the pair of its own catalogue entry, so `suggested_price` and
`min_price` follow the same rule as a battery's: a product without a price in the branch is
still a row, `sellable: false` and both prices `null`. A **battery** item keeps exactly the
keys it always had and never publishes `identity`.

## Errors

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid_request` | Malformed body, unknown or duplicate key, a missing key, non-canonical amount, quantity or term out of bounds, a serial outside 1..64 characters, an address above 200 characters, a sale above 1000 units, `mixed` sent as an input, a repeated method, bad query, a query string on the mutation |
| 400 | `battery_line_requires_units` | A battery line does not carry exactly one unit per sold piece; the refusal names the variant when the store derived it |
| 400 | `product_line_carries_no_units` | An other-product line carries a unit; a product is counted, so it carries none; the refusal names the variant when the store derived it |
| 400 | `payments_mismatch` | The settlement does not close against the total; the body names `missing` or `excess` |
| 400 | `warranty_customer_incomplete` | A sale carrying a battery line does not name the complete client; the body names every missing field in the order `customer_name`, `customer_phone`, `customer_document` |
| 401 | `unauthenticated` | No session |
| 403 | `forbidden` | The actor is not a completed branch session of this branch, or the mutation guard failed |
| 404 | `not_found` | Unknown document, a sale of another branch (on the reads and on the return alike: the door never confirms that a foreign document exists), a non-canonical id, any other path below the collection, or an aliased path |
| 405 | `method_not_allowed` | Any method the route does not serve |
| 409 | `variant_not_sellable` | The variant's battery has no price in this branch |
| 409 | `below_minimum` | The line charges less than the branch minimum |
| 409 | `insufficient_stock` | The branch cannot cover the line (existing stock would fall below zero or below `reserved`) |
| 409 | `serial_already_sold` | One of the serials of the document was already sold; the refusal names the serial |
| 409 | `branch_frozen` | The branch has an open account settlement: it does not sell until the settlement is closed (LC001, the freeze of 035) |
| 409 | `cancellation_only` | The sale already has a return, and a cancellation is the only return of its sale (LV023, S1) |
| 409 | `drawer_insufficient` | The till of the open period does not hold the money of the return (LC032, S19) |
| 409 | `retry_conflict` | The operation key already states another return document, or another document's key is being reused (S16) |
| 409 | `return_exceeds_remaining` | A line asks for more units than the sale still holds; the refusal names the variant (LV025, S15) |
| 409 | `return_price_mismatch` | The return would not state the price the sale was sold for (LV028, S14) |
| 409 | `return_total_mismatch` | The money of the document is not the money of its lines (LV030, S18) |
| 409 | `return_units_mismatch` | A battery line does not bring back one unit per returned battery, or a product line brings one (LV031, S6) |
| 409 | `return_window_closed` | The month of the sale is over: thirty running days, decided by the server (LV024, S5) |
| 409 | `sale_without_units` | The sale was issued before the sold units and has no battery to put back on a shelf (LV027, S11) |
| 409 | `unit_already_returned` | The battery came back once already; the refusal names the serial (LV032, S6) |
| 409 | `unit_under_claim` | The battery is in custody for an open warranty claim; the refusal names the serial (LV026, S7) |
| 410 | `warranty_cancelled` | The warranty of a sale that came back whole no longer exists (S12) |
| 503 | `service_unavailable` | Pool, database, or any unmapped failure |

The three line refusals name the offending variant beside the error code, because the
counter must point at the exact row it has to fix:

```json
{"error":"below_minimum","variant_id":1}
```

```json
{"error":"variant_not_sellable","variant_id":3}
```

```json
{"error":"insufficient_stock","variant_id":19}
```

The two unit refusals of a line name the variant the same way when the store derived them,
so the counter can point at the line the seller has to fix:

```json
{"error":"battery_line_requires_units","variant_id":1}
```

```json
{"error":"product_line_carries_no_units","variant_id":191}
```

Reached through the database's own deferred check instead (`LV012` and `LV014`, which name
no variant), the same refusal is answered with the house envelope alone —
`{"error":"battery_line_requires_units"}` or
`{"error":"product_line_carries_no_units"}` — never with an invented id.

A battery that was already sold is its own refusal, and it names the serial the counter
has to correct. The serial is published trimmed, exactly as the sale stores it, so the
seller can find the battery in hand; a refusal that could not read the serial is answered
with the house envelope alone instead of an invented one.

```json
{"error":"serial_already_sold","serial_number":"ABC123"}
```

A sale that issues a warranty without its complete client is its own refusal, and it names
every missing field of the paper, in the order the paper prints them:

```json
{"error":"warranty_customer_incomplete","missing":["customer_name","customer_phone","customer_document"]}
```

Reached through the database's deferred trigger (`LV015`) without a usable detail, the same
refusal is answered with the house envelope alone:
`{"error":"warranty_customer_incomplete"}`.

A settlement that does not close is its own refusal, and it carries **exactly one** of
`missing` or `excess` with the canonical amount beside it, so the counter can say how much
is still to pay or how much was charged too much instead of only rejecting the document:

```json
{"error":"payments_mismatch","missing":"46000.00"}
```

```json
{"error":"payments_mismatch","excess":"4000.00"}
```

Every other failure is the house envelope `{"error":"<code>"}`. A refused document is
atomic: one offending line, one repeated serial or an open settlement leaves the sale
tables and every stock balance exactly as they were, so no header, line or unit is
stored, `existing` never changes and `reserved` never changes.
Failures never leak driver, SQL or configuration details; only the database's own
rejection is trusted.

### Refusals of a return

Every refusal of a return keeps its own code, because a counter that cannot tell a month that
closed from a till that cannot pay can only guess. The two **unit** refusals name the battery
the branch has to tell the client about, and a remainder names the line it refused:

```json
{"error":"unit_under_claim","serial_number":"ABC124"}
```

```json
{"error":"unit_already_returned","serial_number":"ABC123"}
```

```json
{"error":"return_exceeds_remaining","variant_id":1}
```

Reached through a door that could not name its evidence, the same refusal is answered with the
house envelope alone (`{"error":"unit_under_claim"}`, `{"error":"unit_already_returned"}`,
`{"error":"return_exceeds_remaining"}`), never with an invented serial or variant.

A sale of **another branch** is answered the way the reads answer it: `404 not_found`. The
refusal stays distinct in the domain -- the session is not the cashier who may sign that
return (S4) -- but the wire does not confirm that a foreign document exists. A branch cashier
reaches a return only through their own history, so the only caller who can name a sale of
another branch is one forging the request, and a `403` would tell them they had found
something.

A sale that came back whole has nothing left to warrant, so its warranty is answered `410` with
`warranty_cancelled`; no other route of this API answers that status, so it is stated here and
nothing else in the contract depends on it. A partly returned sale still downloads its
warranty, without the rows of the units that came back (see
[Warranty PDF](#warranty-pdf)).

## Database invariants

This contract owns three tables, created by migration `025`, extended by `027`, reshaped by
`031`, and whose client rule was completed by migration `057`:

| Table | Shape |
|---|---|
| `sales` | the branch, the branch correlative, the warranty number, how much was paid with each method, the **derived** label, the client (name at most 120 characters and possibly empty, phone and document at most 40 each) and its free-text `customer_address` (at most 200 characters, default empty), the total, the account and the moment; unique on `(branch_location_id, branch_sequence)` and `(branch_location_id, warranty_number)` |
| `sale_lines` | the sold variant, the quantity, the frozen `unit_price` and `min_price` and the derived subtotal. It carries **no** warranty term: the unit is the authority |
| `sale_units` | one row per physical battery: its line (`sale_id`, `variant_id`), a `unit_ordinal` inside that line (`1..n`), the `serial_number` the seller read and the optional `warranty_months` (`1..120` or `NULL`); primary key `(sale_id, variant_id, unit_ordinal)` and a unique index on the trimmed, upper-cased serial |

The database, not the application, decides the sale rules, with stable SQLSTATEs:

| SQLSTATE | Guard |
|---|---|
| `LV001` | Sale scope: only an active branch, only its own account, never the warehouse |
| `LV003` | The variant's battery has no price in this branch: not sellable |
| `LV004` | The charged price is under the branch's stored minimum |
| `LV005` | The branch has no balance row, or the sale exceeds `existing`, or it falls below `reserved` |
| `LV009` | The serial number was already sold, compared after trimming and case folding |
| `LV010` | A unit claims a line that was never persisted |
| `LV011` | A unit ordinal exceeds the quantity of its line |
| `LV012` | A battery line does not carry exactly one unit per sold piece |
| `LV013` | The sale exceeds one thousand units |
| `LV014` | A product line carries a unit: a product is counted, not serialized |
| `LV015` | A sale carrying a battery line does not name the complete client; the detail names the missing columns |

The line trigger resolves the pair of the **battery** of the sold variant
(`catalog_entry_id`), so an `L` sale and an `R` sale of one battery freeze the same
floor, while each line still sells one polarity. A unit is admitted only against a
persisted line of its own sale and variant, and only up to that line's quantity; the
serial is unique across the installation. The document itself is validated by deferred
triggers: a document without lines, whose total is not the exact sum of its lines, whose
lines do not each carry exactly one unit per sold piece, or that carries more than one
thousand units is refused at commit. Since the kind of a line is the catalogue's, the same
deferred check still refuses a **battery** line that does not carry one unit per sold piece
(`LV012`) and now refuses a **product** line that carries any unit (`LV014`). Migration `057`
adds the client rule to the same commit-time judgement: a sale carrying a battery line is
refused (`LV015`) while any of `customer_name`, `customer_phone` and `customer_document` is
blank, and its detail names the missing columns. A product-only sale is admitted with all
three empty. A sale is all-or-nothing: a refused unit or an incomplete client leaves no
header, no line, no unit and no stock movement behind. Stock is decremented inside the same transaction, so
the realtime inventory invalidation of the existing ledger covers this write too. A
sale is append-only: nothing in this contract updates or deletes a document.

Migration `027` introduces the per-method amount columns, makes `payment_method` a
generated `STORED` column derived from them and installs three constraints: no method holds
a negative amount, at least one method actually paid, and the amounts close against the
total **exactly**. The label therefore cannot contradict its own money, and a settlement
the application would accept is still refused by the database if it does not add up.

Migration `097` replaces the fourth payment with `cheque`: `sales.cheque_amount` carries
every stored amount over, the generated `payment_method` is rebuilt over the four amount
columns, and the bounds, `sales_payments_nonzero` and `sales_payments_total` close over
`cheque_amount`. The settlement's fourth total is renamed `cheque_total`, and
`record_branch_closing_offer()` and `admit_branch_closing_transition()` are restated whole
to sum and freeze the cheque money on its own, never inside the cash drawer.

Migration `098` retires the former card method from the schema: `sales.card_amount` and
`branch_closings.card_total` leave, the generated `payment_method` keeps the vocabulary
`cash|transfer|cheque|mixed`, the bounds, nonzero rule and exact-sum constraint close over
`cash_amount`, `transfer_amount` and `cheque_amount`, and `record_branch_closing_offer()`
and `admit_branch_closing_transition()` are restated without the retired total. The
wholesale collection CHECK narrows to `cash|transfer`, so card and mixed are refused by the
database too.

### The return document

Migration `080` adds three tables of its own, and `081` corrects their guards; both files are
the authority for every rule of a return, and this contract never restates them:

| Table | Shape |
|---|---|
| `sale_returns` | one row per return: the unique `operation_key`, the sale it answers, the branch, the kind (`cancelacion` or `devolucion`), the amount and the motive |
| `sale_return_lines` | one row per returned line: the variant, how many units come back and the price of the sale it answers |
| `sale_return_units` | one row per returned battery: the ordinal the sale gave it, unique for the sale, which is what frees the serial and cancels the warranty (S6) |

The money of a return is **final in the till** (S16): the movement of kind `devolucion` the document
writes is not a row the branch corrects, and the admission of the ledger refuses a correction that
answers one with `LC030`, the code the correction route already publishes as
`400 correction_target_invalid`. The answer to a return is another return of what still stands (S15),
never a correction of its money: the stock, the serial and the warranty of the returned units moved
with the document, so undoing only its money would leave the rest of it standing with no second
document to state what happened to the battery.

Their doors answer with stable SQLSTATEs, and each one is published as its own code above:
`LV020` (unknown sale or account), `LV021` (another branch, or not its cashier), `LV022` (a
sale without lines), `LV023` (a cancellation that is not the sale's only return, or that
leaves a line standing), `LV024` (the month, `30 days`), `LV025` (the remainder of a line),
`LV026` (a battery under an open claim, with the serial in the detail), `LV027` (a sale issued
before the sold units), `LV028` (the price of the sale), `LV029` (the balance row of the
branch), `LV030` (the money of the document against its lines), `LV031` (one unit per returned
battery and none per product), `LV032` (a unit that comes back twice), `LV033` (the provenance
of the till's movement), `LC001` (a frozen branch) and `LC032` (a drawer that cannot pay). The
stock of the branch returns at the line, the money leaves the till as a `devolucion` movement
of the open period, and the three tables are append-only like the sale they answer.

## Warranty PDF

```
GET /api/sales/{id}/warranty.pdf
```

This route prints the persisted sale as a Carta warranty — 215.9×279.4 mm = 612×792 pt, with a 72 pt
(25.4 mm) content margin — and downloads it. It carries the
same guards as the detail read: `GET` only (`405` with `Allow: GET`), a completed branch
session (`401` without a session, `403` for the warehouse, a branch that is not the
seller's own or a session that must still change its password), no query string
(`400 invalid_request`), and a sale of another branch is `404 not_found` exactly like an
unknown document, so two branches never print each other's warranties. It is registered
beside `/api/sales/{id}`, so the document id is still one path segment. A sale that came back
whole is `410 warranty_cancelled`, because its warranty died with the units.

The response is the document itself:

| Header | Value |
|---|---|
| `Content-Type` | `application/pdf` |
| `Content-Disposition` | `attachment; filename="garantia-<warranty number>.pdf"` |
| `Content-Length` | The exact length of the PDF |
| `Cache-Control` | `no-store` |
| `X-Content-Type-Options` | `nosniff` |

The file name is **stable and ASCII only**, derived from the number the database
allocated: the first sale of branch `2` downloads as `garantia-2-000001.pdf`, and it is
the same name on every download of that document. A render failure is
`503 service_unavailable`: a warranty is either the whole document or nothing.

The document is the sale, not a recalculation of it: the number, the branch that sold,
the date and time of the sale in Bolivia time (`-04:00`), the account that issued it
(`Usuario:`, the display name, the username when the display name is empty, and no line at
all when the account no longer exists), the client (name, phone and document), **one row
per physical battery** with the brand, model, capacity and polarity of its variant, the
`CODIGO` the seller read at the counter and its term — `12 meses` — or `Sin garantía` when
the battery was sold without warranty, the `Vence` day that term ends — the issue plus the
unit's months, clamped to the last day of the month, empty for `Sin garantía` and for a
catalogue product row — one row per **payment method with its amount** and the total.
Every price, every row amount and every payment are printed **as persisted**:
the row amount is the frozen unit price and the payment amounts are the money that was
actually handed over at the counter, so changing a branch price afterwards never alters an
emitted warranty. The renderer never adds the payments up either: it prints the rows, the
settlement and the total of the paper. The **total** is the money of what the document still
covers: the sale's frozen total while nothing came back, and otherwise the frozen total minus
the money its returns stated — which is exactly what the printed rows add up to (see
[A returned unit is not covered](#a-returned-unit-is-not-covered)). Money is printed in the
presentation format of the product (`Bs 1.234,56`).

A sale that names nobody — a product-only sale — prints `Consumidor final` where the name
would go, and an empty phone or document prints its label with no value after it. The renderer
never refuses the document for the absence of a client and never invents one of the two data
the sale does not have.

A sale that carries an **other product** prints its product lines in the same grid, one row
per sold piece: the product's `name` across the `Marca` and `Modelo` cells and its `detail`
across the `Capacidad` and `Polaridad` cells, with the `CODIGO`, `Vence` and `Plazo` cells
**empty**, because a product carries no code, no expiry and no term. A battery row is printed
exactly as described above, and a mixed sale prints both kinds in the order of its lines.

The warranty is **always issued**, also when every battery of the sale was taken without
warranty: "Se emite y dice «sin garantía»". A render failure is still
`503 service_unavailable`.

The sheet paginates. The table head is the 14 pt red band of the paper with its titles in
white, redrawn on every page that lists a row, and the alternate rows carry `#F2F2F2`; a row
is 5.0 mm and the head 4.94 mm tall, so 39 rows fit on the first sheet and 43 on every later
one. The closing blocks — the legend of causes, the monthly control table and the footer
note — are drawn once at the end and open a fresh page as a whole when they do not fit, so a
sale that also carries them fits 11 rows on a single sheet and 12 need a second. A 190-line
sale is 6 pages.

### A returned unit is not covered

The warranty is cancelled with the unit it promised (S12): the PDF of a sale that was partially
returned prints the units that are **still sold** and drops the row of every unit that came
back, so the paper never promises a guarantee on a battery that is on the shelf again. A
returned product is dropped the same way, one piece at a time. The **total** follows its own rows:
the document states the money of what it still covers, so a partly returned sale prints the frozen
total only while nothing came back, and otherwise the money of the units that stayed — the frozen
total minus the money its returns stated. The settlement rows are not touched: they state the money
that was handed over, which is history, and no price is ever recalculated from the list. A sale with
nothing left to warrant — one that came back whole — answers `410 warranty_cancelled` instead of a
document.

The screen tells the same fact from the history row, and this is the rule it applies: a sale
that came back **whole** offers no `PDF`, because the document it would download no longer exists;
a sale returned **in part** keeps offering it, because that document still covers the units that
stayed. Hiding the link is therefore not "a sale with a return has no warranty": only the sale with
nothing left has none, and a partly returned one is exactly the document the client still holds.
The row reads `returns.fully_returned` for it and never derives the rule from `returned_amount` on
its own, exactly as it reads `returns.expired` for the month of the sale instead of comparing
dates itself.

## Wiring

The point of sale mounts on the handler the branch price factory already returns:

```go
api, err := httpapi.NewWithStockEntries(service, cfg, inventoryStore, transferStore,
    stockEntryStore, broker, stockAdjustmentStore)
api, err = httpapi.NewWithBranchPrices(api, service, cfg, pricing.New(pool))
api, err = httpapi.NewWithSales(api, service, cfg, sales.New(pool))
```

`NewWithSales(base, service, cfg, store)` refuses a nil base handler, a nil service, a
nil store and an inconsistent authentication configuration. Without the store the
sale routes stay unregistered (`404`) and every other request is forwarded to the
composed handler unchanged, including its response headers and its path safety.

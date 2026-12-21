# Chatarra (Chatarra y baterías usadas del almacén)

The warehouse's own vertical for the history of scrap and used batteries that arrive when a
branch settlement closes, their real balance, and the sales made to registered scrap buyers.
The vertical lives under `#/chatarra` in the web application and under `/api/chatarra` in
the API. It carries the **buyer registry** (T4, migration `095`), the `CH-…` **sale**
document with its negative counter-document (T3, migration `096`), the warehouse
**balances** and the **ingresos** history of closed settlements.

No branch surface is touched by this vertical: the registry is the warehouse administrator's,
it carries no branch, no money, no cash and no ledger, and it adds no realtime scope.

<a id="buyers"></a>
## Buyers (Compradores de chatarra) — warehouse administrator only

The warehouse's **scrap-buyer registry**: the people and businesses that buy the
warehouse's scrap and used batteries. A buyer is a record — a mandatory **name** and an
optional **contact** — that a later sale document picks as its buyer. A buyer is created and
edited, and it is **never deleted**: a sale already issued keeps naming the buyer it was
issued to, and editing the contact never rewrites a sale.

Every route in this section is **warehouse-administrator only**.

### Authority

Every route requires the **warehouse administrator**: account `1` assigned to location `1`
with a completed password change. That is the same gate as `/api/wholesale/businesses`,
`/api/catalog/prices` and `/api/suppliers`, and the store also verifies the `auth_accounts`
binding (`id` plus `location_id`) before touching any row.

- A branch administrator, a clerk, any other account, or the warehouse account with a
  pending password change is refused **exactly the refusal the warehouse surface already
  gives it**: `403 {"error":"forbidden"}` — never a new guard, a role or a flag.
- An unauthenticated caller is refused `401 {"error":"unauthenticated"}`.
- Authority is decided **before** the method, the framing and the body, so an unauthorized
  caller never learns whether its request was otherwise well formed.
- A mutation also needs the ordinary same-origin `Origin`/`Sec-Fetch-Site` check and the
  `X-CSRF-Token` header derived from the session. A write carrying a query string is
  `400 {"error":"invalid_request"}`.
- Authority always comes from the session. The body carries **no** actor, account, location
  or identity, and naming one is `400 invalid_request`.

### Routes

| Method | Path | Success | Meaning |
| --- | --- | --- | --- |
| `GET` | `/api/chatarra/buyers?search=&page=&page_size=` | `200` page | List the registry ordered by name ignoring case |
| `POST` | `/api/chatarra/buyers` | `201` record | Create a buyer |
| `PUT` | `/api/chatarra/buyers/{id}` | `200` record | Replace the buyer's name and contact |

There is **no delete route**: `DELETE` is `405 method_not_allowed` on the collection and on
the identity. The collection admits `GET` and `POST`; the identity admits `PUT` only.

**`/api/chatarra` is this vertical's own prefix**: the buyer registry owns
`/api/chatarra/buyers`, and the later scrap sale and balance sections of T3 own their own
paths below the same prefix. An unknown path below the collection is `404 not_found` as
JSON, and an ambiguous path is refused before it can be cleaned or redirected — a doubled
slash, a `.` or `..` segment, a backslash, a NUL or an encoded alias (`%62uyers`) is
`404 not_found`.

### The record

```json
{"id":1,"name":"Recicladora del Sur","contact":"Marta Quispe · 2 555 0181"}
```

| Field | Meaning |
| --- | --- |
| `id` | The allocated identity (`bigint`). It is never editable and never chosen by a client |
| `name` | Mandatory, `1..120` characters after trimming |
| `contact` | Optional, `0..200` characters after trimming; the empty text is its absence |

Both fields are stored **trimmed**, because the columns refuse an untrimmed value: a name of
`"  Recicladora del Sur  "` is stored and published as `"Recicladora del Sur"`. The bounds are
counted in **characters**, like the columns' own checks, so an accented name is one
character per letter. A name with invalid UTF-8 or a NUL, and a contact with either, is
refused.

The table keeps audit columns that the API does not publish: `created_by_account_id`,
`created_at`, `updated_by_account_id` and `updated_at`. Both accounts are the session's
warehouse administrator and the moments are the database's clock. The table is named
`scrap_buyers` and its primary key is ready for a foreign key from the later sale document.

### List

```
GET /api/chatarra/buyers?search=&page=&page_size=
```

| Parameter | Meaning |
| --- | --- |
| `search` | A literal substring (case-insensitive) of the name or the contact, at most `128` characters. A `%` or `_` in the operator's own words never becomes a SQL wildcard |
| `page` | A canonical integer from 1 to 1000000, default 1 |
| `page_size` | One of `10`, `25` or `50`, default 10 |

The query is token-exact: repeated parameters, unknown keys, empty values, a bare `?` and
non-canonical integers (`01`, `+1`, `1e3`, `1.0`, `%31`) are `400 invalid_request`.
Parameter order is irrelevant and the free text is percent-decoded once.

```json
{"buyers":[
  {"id":1,"name":"alfa Reciclaje","contact":"Ana"},
  {"id":2,"name":"Recicladora del Sur","contact":"Marta Quispe · 2 555 0181"}],
 "page":1,"page_size":10,"total_buyers":2}
```

Rows are ordered by `lower(name)` with the identity as tie-break. `total_buyers` counts every
buyer matching the filter on every page, so a truncated read stays visible; a page beyond
the last one is an empty `buyers` array with the same total.

### Create

```
POST /api/chatarra/buyers
```

```json
{"name":"Recicladora del Sur","contact":"Marta Quispe · 2 555 0181"}
```

* `name` is **mandatory** and `1..120` characters after trimming. An empty, blank,
  over-long, non-UTF-8 or NUL-bearing name is `400 invalid_request`, and nothing is written.
* `contact` is **optional**: an absent key is the empty value, and a `0..200` character
  bound applies after trimming. A `null`, a number or an object where text belongs is
  `400 invalid_request`.
* Decoding is token-exact: only these two keys, each a JSON **string**, each at most once
  (duplicates include escaped-equivalent spellings), no nested object, no trailing input,
  and a body above 4 KiB is rejected.
* The body never carries the identity, the audit account or the timestamps.

The answer is `201` with the created record, whose origin is the session's account — never a
value from the request.

### Update

```
PUT /api/chatarra/buyers/{id}
```

```json
{"name":"Recicladora del Sur SA","contact":"Marta Quispe · 2 555 0190"}
```

`PUT` replaces the **whole editable document**: the mandatory `name` must be stated and the
optional `contact` is the empty value when absent, exactly as on creation, so the contact is
cleared by stating `""` or by omitting it. The same body rules as creation apply.

The answer is `200` with the whole persisted record. An **unknown** identity is
`404 not_found`; a non-canonical identity (`0`, `01`, `+1`, `1.0`, `1e3`, `abc`) is
`400 invalid_request`. Editing a buyer never changes its `id`, its creation account or its
creation moment, and the update account and `updated_at` are the session's and the
database's clock.

### Failures

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | A field outside its bound, an empty name, a missing name, an unknown key, a wrong type, a duplicate key, trailing input, a body above 4 KiB, a bad query, a query string on a write, a non-canonical identity, or an invalid content framing |
| 401 | `unauthenticated` | No session |
| 403 | `forbidden` | The caller is not the warehouse administrator, or the mutation guard failed |
| 404 | `not_found` | An unknown buyer, an unknown path below the collection, or an ambiguous or aliased path |
| 405 | `method_not_allowed` | Any method a route does not serve (`Allow` names the ones it does) |
| 409 | `conflict` | A state the registry could not admit (no current buyer route raises it; it stays the domain's mapped refusal) |
| 503 | `service_unavailable` | Pool, database, or any unmapped failure |

Failures never leak driver, SQL, or configuration details; only the database's own
rejection is trusted. A refused request writes nothing, which the tests assert by comparing
the stored `scrap_buyers` rows before and after.

### Database invariants

Migration `095_scrap_buyers.sql` owns one table of the warehouse vertical:

| Object | Shape |
| --- | --- |
| `scrap_buyers` | `id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY`, `name` (trimmed, `1..120`), `contact` (trimmed, `≤200`, default `''`), `created_by_account_id`, `created_at`, `updated_by_account_id`, `updated_at` |
| `scrap_buyers_name` | `(lower(name), id)` index for the list order |

The `LM` SQLSTATE family opened in `088` continues in `095` with its own declared block:

| SQLSTATE | Database rule | Wire answer |
| --- | --- | --- |
| `LM060` | A scrap buyer keeps its identity and its origin (`id`, `created_by_account_id`, `created_at`) | **Not reachable through this API**: the update statement writes only `name`, `contact` and `updated_by_account_id`. Fail-closed answer: `400 invalid_request` |
| `LM061` | A scrap buyer is administered by the warehouse administrator: account 1 at location 1, active, for both creation and editing | **Not reachable through this API**: the store checks the session identity and its assignment before the statement runs. Fail-closed answer: `403 forbidden` |
| `LM062` | A scrap buyer is edited, never deleted; `DELETE` and `TRUNCATE` are refused | **Not reachable through this API**: there is no delete route and no method of this contract issues a `DELETE` or a `TRUNCATE`. The guard stays the database's own rule |
| `23514`, `22001`, `22003`, `22P02` | A column check, a value too long, a value out of range, a value the type refuses | `400 invalid_request` |
| `23503` | A referenced account or row does not exist | `400 invalid_request` |

`admit_scrap_buyer()` runs before insert and update: it admits only the active warehouse
administrator account (account 1 at location 1), refuses any change to the identity or
origin of an existing row, and stamps `updated_at` from the database clock. It also sets
`updated_at` on creation. `protect_scrap_buyer()` refuses `DELETE` and `TRUNCATE`.

### Wiring

The registry mounts on the composed API through its own constructor, exactly like the other
warehouse registries:

```go
api, err = httpapi.NewWithChatarraBuyers(api, service, cfg, chatarra.New(pool))
```

`NewWithChatarraBuyers` owns only `/api/chatarra/buyers` and its identity path; every other
request is forwarded to the composed handler unchanged, with the usual `Cache-Control:
no-store` and `X-Content-Type-Options: nosniff` headers.

<a id="sale"></a>
## Sale (Venta de chatarra y usadas)

The warehouse's **sale document**: a `CH-<six digits>` paper that names one buyer of the
registry, sells scrap by weight and used batteries by unit against the warehouse's real
balances, and is corrected only by one negative counter-document. It is the warehouse
administrator's document (account `1` at location `1`, completed password change), it is
location `1` only, and it writes **no cash, no fund and no ledger** (S7, S13).

### Sale routes

| Method | Path | Success | Meaning |
| --- | --- | --- | --- |
| `GET` | `/api/chatarra/sales?page=&page_size=` | `200` page | Sales history, newest first |
| `POST` | `/api/chatarra/sales` | `201` document, `200` on exact replay | Issue a sale |
| `GET` | `/api/chatarra/sales/{id}` | `200` document | Read one sale or counter-document |
| `GET` | `/api/chatarra/sales/{id}/paper` | `200` PDF | The Carta sheet of that sale or counter-document, as a download |
| `POST` | `/api/chatarra/sales/{id}/corrections` | `201` counter-document, `200` on exact replay | Emit the unique negative counter-document |

`GET`/`POST` are the only methods of the collection; the identity admits `GET` only, its paper
admits `GET` only and its correction collection admits `POST` only (`405 method_not_allowed`
with `Allow`). Every
route is warehouse-administrator only: a branch, a clerk, any other account or a pending
password change is `403 {"error":"forbidden"}` before method, framing or body; no session is
`401 {"error":"unauthenticated"}`. Writes need the ordinary same-origin `Origin`/
`Sec-Fetch-Site` guard and the `X-CSRF-Token` derived from the session, and a write never
carries a query string. A bare `?`, unknown or repeated parameters and non-canonical
integers are `400 invalid_request`. The document path is a canonical positive integer
(`01`, `+1`, `0`, `abc` are `400 invalid_request`), an unknown identity is `404 not_found`,
and an ambiguous path below `/api/chatarra` is `404 not_found`.

### The document and its lines

A document is **multiline and may mix both kinds** (S6, S9):

* a **scrap** line names a `material_id` of the `materials` reference table (Cobre, Aluminio,
  Plomo, Bronce), `kg` as canonical weight with exactly three decimals (`"12.500"`), a
  `price_per_kg` as canonical amount (`"1200.00"`), and derives its amount as
  `round(kg × price_per_kg, 2)` **half up** — numeric `round()` is half away from zero, so
  the same rule holds in the database and in the API.
* a **used** line names a `model` (trimmed and upper-cased to the canonical key
  `used_battery_stock()` uses, e.g. `" ns60zl "` is `NS60ZL`), a whole positive number of
  `units`, a `price_per_unit` canonical amount, and derives its exact amount
  `units × price_per_unit`.
* one document carries one or more lines, at most 190 per kind, with **no duplicate key of
  the same kind** (one scrap line per material, one used line per model). Its `total` is the
  exact sum of the line amounts; zero or negative quantities do not exist.

```json
{"operation_key":"sale-000001-recicladora","buyer_id":1,
 "scrap_lines":[{"material_id":1,"kg":"12.500","price_per_kg":"1200.00"},
                {"material_id":3,"kg":"3.000","price_per_kg":"900.00"}]}
```

S6's canonical answer (`201`, or `200` on an exact replay):

```json
{"id":1,"number":"CH-000001","buyer_id":1,"buyer_name":"Recicladora del Sur",
 "issued_at":"2026-02-03T10:00:00Z","issued_by_account_id":1,"total":"17700.00",
 "reverses_sale_id":null,"corrected_by":null,"motive":"",
 "scrap_lines":[
  {"material_id":1,"material":"Cobre","kg":"12.500","price_per_kg":"1200.00","amount":"15000.00"},
  {"material_id":3,"material":"Plomo","kg":"3.000","price_per_kg":"900.00","amount":"2700.00"}],
 "used_lines":[]}
```

That is the design's document: **CH-000001 · Recicladora del Sur — Cobre 12.500 kg ×
$ 1.200 = $ 15.000; Plomo 3.000 kg × $ 900 = $ 2.700; Total $ 17.700**. A mixed document
adds both kinds, e.g. Cobre `2.500` kg × `1.01` = `2.53` (half-up rounding) beside NS60ZL
`4` u. × `8000.00` = `32000.00`, total `32002.53`. A used-only document is `{"used_lines":
[{"model":"NS60ZL","units":4,"price_per_unit":"8000.00"}]}`.

The database allocates the **series** atomically under the warehouse location row lock from
the originals' own history: `CH-000001`, `CH-000002`, … A correlative is never reused. A
counter-document does **not** consume the series: its number is the original's with the
`-C` suffix (`CH-000001-C`), it shares the original's `location_sequence`, and it is unique.

### Idempotency

`operation_key` (`^[A-Za-z0-9_-]{16,128}$`) identifies one intent, in the document table
shared by sales and counter-documents. Resending the same canonical payload returns `200`
with the persisted document and writes nothing; sending a different payload (another buyer,
another line, another motive or another target) under the same key returns
`409 {"error":"retry_conflict"}` and writes nothing. Concurrent identical submissions are
serialized by a transaction advisory lock, so a duplicate resolves to a replay and never to
a unique violation.

### Correction (Contradocumento negativo, S8)

A closed sale is **immutable**: there is no update or delete route, and the database refuses
`UPDATE`, `DELETE` and `TRUNCATE` on the document and both line tables. A mistake is
corrected only by a **negative counter-document**:

```
POST /api/chatarra/sales/1/corrections
{"operation_key":"correction-000001-recicladora","motive":"se cargó de más"}
```

* `motive` is **mandatory**: valid UTF-8, no NUL, trimmed to `1..500` characters, persisted
  trimmed and written on the counter-document. A blank or over-long motive is
  `400 invalid_request`.
* The client never supplies lines, quantities, prices or amounts: the server derives them
  from the persisted original, negating `kg` or `units` and the amounts with the same
  prices (`Cobre −12.500 kg × $ 1.200 = −$ 15.000`, total `−17700.00`) and keeping the same
  buyer.
* It is emitted **once per sale**: `reverses_sale_id` is unique and the database admission
  refuses a second correction with `409 {"error":"already_corrected"}`. A counter-document
  is itself immutable and is never corrected (also `409 already_corrected`).
* The answer is the counter-document (`201`, or `200` on an exact replay):

```json
{"id":2,"number":"CH-000001-C","buyer_id":1,"buyer_name":"Recicladora del Sur",
 "issued_at":"2026-02-04T10:00:00Z","issued_by_account_id":1,"total":"-17700.00",
 "reverses_sale_id":1,"corrected_by":null,"motive":"se cargó de más",
 "scrap_lines":[
  {"material_id":1,"material":"Cobre","kg":"-12.500","price_per_kg":"1200.00","amount":"-15000.00"},
  {"material_id":3,"material":"Plomo","kg":"-3.000","price_per_kg":"900.00","amount":"-2700.00"}],
 "used_lines":[]}
```

The original keeps its rows forever and reports the correction in `corrected_by` (its id);
the counter-document reports its original in `reverses_sale_id` and has `corrected_by:null`.
Stock is restored by the counter-document: the scrap balance adds back the negated kg and the
used real balance adds back the negated units.

### History and detail

`GET /api/chatarra/sales?page=&page_size=` lists every sale and counter-document newest first
(`ORDER BY issued_at DESC, id DESC`), `page_size` one of `10`, `25`, `50` (default `25`),
`page` a canonical integer `1..1000000`. Each summary is:

```json
{"page":1,"page_size":25,"total_sales":2,"sales":[
 {"id":2,"number":"CH-000001-C","buyer_id":1,"buyer_name":"Recicladora del Sur",
  "issued_at":"2026-02-04T10:00:00Z","total":"-17700.00","reverses_sale_id":1,"corrected_by":null},
 {"id":1,"number":"CH-000001","buyer_id":1,"buyer_name":"Recicladora del Sur",
  "issued_at":"2026-02-03T10:00:00Z","total":"17700.00","reverses_sale_id":null,"corrected_by":2}]}
```

The detail `GET /api/chatarra/sales/{id}` is the whole document above, with its `scrap_lines`
ordered by material id and its `used_lines` ordered by model, both always arrays (`[]` when
empty).

### The paper

`GET /api/chatarra/sales/{id}/paper`

The rendered Carta of `internal/chatarra` (`RenderSalePaper`), served with:

| header | value |
|---|---|
| `Content-Type` | `application/pdf` |
| `Content-Disposition` | `attachment; filename="venta-chatarra-CH-000001.pdf"` |
| `Content-Length` | the exact length of the bytes |
| `Cache-Control` | `no-store` |
| `X-Content-Type-Options` | `nosniff` |

The file name is the document's own `CH-…` number, ASCII only
(`venta-chatarra-<number>.pdf`), so a sale and its counter-document never share a file and a
client saves the sheet it is looking at (`venta-chatarra-CH-000001.pdf`,
`venta-chatarra-CH-000001-C.pdf`). The paper is built on the shared vocabulary of `internal/paper`
— the same Carta page, 72 pt margin, logo, palette, heading band, alternating rows and closing
block as the quote, the dispatch act, the warranty, the loan receipt and the wholesale sale — and
adds no page, no colour and no geometry of its own.

The sheet carries:

* the **issuer**, which is the warehouse the sale belongs to (`locations.name` of the sale's own
  location, read in the same snapshot as the document) and the account that issued it, as
  `Usuario: <nombre>` when the account names somebody;
* the document's **number** `CH-…` and the moment it was **issued**;
* the **buyer of the registry** with its name and its contact; an absent contact is drawn as
  nothing at all;
* **every line of both kinds**: scrap by material, kg with three decimals, price per kg and
  amount; used by model, whole units, price per unit and amount;
* the **total** of the document;
* whether the document is **corrected** (`Venta corregida`, the counter-document that corrected
  it) or is a **negative counter-document** (`Contradocumento negativo`, the sale it corrects and
  its mandatory motive), with the stamp legend `Este documento no es una factura fiscal ni un
  comprobante de venta.` on every page and `Sin caja ni asiento contable.`;
* the footer state of every page (`CORREGIDA` / `NEGATIVA`) so a loose sheet never reads as a
  live sale.

Money and weights are printed the way the web app prints them, with Argentine separators
(`$ 1.234`, `$ 32.002,53`, `12,500 kg`, `-12,500 kg`, `4 u.`, `-$ 15.000`), computed on integer
cents and thousandths, never on binary floats. The renderer refuses a stored document it cannot
print faithfully (missing number, buyer, issuer or lines; amounts that do not equal their lines;
wrong total or sign; a counter-document without its original number or motive) instead of drawing
half a sheet: that refusal is `503 service_unavailable`.

An unknown document is `404 not_found`, an ambiguous or non-canonical identity is
`400 invalid_request`, a query string or a bare `?` on the route is `400 invalid_request`, a
branch or other non-warehouse caller is `403 forbidden` before method, framing or identity, no
session is `401 unauthenticated`, a non-`GET` method is `405 method_not_allowed` with
`Allow: GET`, and any other path below `/api/chatarra` stays `404 not_found`.

<a id="balances"></a>
## Balances (Saldos de chatarra y usadas)

```
GET /api/chatarra/balances?search=&page=&page_size=
```

`GET /api/chatarra/materials` is an alias of the same read. Parameters are token-exact:
`search` is a literal, case-insensitive substring of the used model code (at most `128`
characters; `%` and `_` are literal), `page` is a canonical `1..1000000` (default `1`), and
`page_size` is one of `10`, `25`, `50` (default `25`). Repeated, empty, unknown and non-canonical
parameters and a bare `?` are `400 invalid_request`. The read is bounded and paged the way the
other lists of the installation are:

```json
{"scrap":[
  {"material_id":1,"material":"Cobre","delivered":"15.000","sold":"12.500","available":"2.500"},
  {"material_id":2,"material":"Aluminio","delivered":"0.000","sold":"0.000","available":"0.000"},
  {"material_id":3,"material":"Plomo","delivered":"5.000","sold":"3.000","available":"2.000"},
  {"material_id":4,"material":"Bronce","delivered":"0.000","sold":"0.000","available":"0.000"}],
 "used":[
  {"model":"NS60ZL","delivered":"6","factory_returns":"0","loans_returned":"0",
   "loans_given":"0","sold":"4","available":"2"}],
 "page":1,"page_size":25,"total_used":1}
```

**Scrap balance per material (S3).** Only deliveries of **closed** branch settlements feed
it, read from the view `closing_material_delivery` (`closing.status='closed'`,
`kind='scrap'`, `delivered_quantity IS NOT NULL`, already folding the accepted material
corrections); no purchase and no other source contributes. Terms:

| Field | Label | Meaning |
| --- | --- | --- |
| `delivered` | Entregado por rendiciones cerradas | Sum of `delivered_quantity` of closed settlements |
| `sold` | Vendido | Net kg of this vertical's scrap lines (sales minus their negative counter-documents) |
| `available` | Disponible | `delivered − sold`, three decimals |

**Used balance per model (S11).** The warehouse's **real** used-battery balance, the same
number the loan guard `LW033` and `GET /api/warranty-cases/used-stock` control: the
warehouse row of `used_battery_stock()`. Terms:

| Field | Label | Meaning |
| --- | --- | --- |
| `delivered` | Ingresos por rendiciones cerradas | Units delivered by closed settlements |
| `factory_returns` | Devueltas de fábrica | Units the factory refused and returned to the pool |
| `loans_returned` | Préstamos devueltos | Units of the warehouse's loans that came back |
| `loans_given` | Préstamos dados / prestado | Units lent out of the warehouse |
| `sold` | Ventas / vendidas | Net units sold by this vertical (counter-documents added back) |
| `available` | Disponible | `delivered + factory_returns + loans_returned − loans_given − sold` |

`available` is the exact signed sum, never a clamp, and may be negative for a history with
older loans. The published columns of `GET /api/warranty-cases/used-stock` keep their exact
shape and meaning; the sales term is internal to the database read and the balance API.
`used_battery_stock()` at other locations states `sold = 0`: only the warehouse sells (S10).

**Overselling (S3, S11).** Selling more than the available balance is refused
`409 {"error":"insufficient_stock","material_id":1}` for scrap or
`409 {"error":"insufficient_stock","model":"NS60ZL"}` for used, naming the key. The refusal
is enforced in the database under the warehouse location row lock (and the same advisory
lock as `LW033` for used), and the store maps it to the same typed refusal. The whole
document rolls back: no header, no line and no balance movement is written.

### Ingresos history (S2)

```
GET /api/chatarra/ingresos?search=&page=&page_size=
```

The history of scrap and used batteries received by the warehouse from branch settlements:
one row per **closed** settlement with at least one positive delivered line, newest first
(`ORDER BY cut_at DESC, id DESC`), with its branch, its closing, its cut and closed dates,
its scrap lines (`material_id`, `material`, `kg` delivered) and its used lines (`model`,
`units` delivered as a whole number):

```json
{"page":1,"page_size":25,"total_ingresos":1,"ingresos":[
 {"closing_id":128,"branch_location_id":2,"branch_name":"Sucursal B",
  "cut_at":"2026-12-15T10:00:00Z","closed_at":"2026-12-15T11:00:00Z",
  "scrap":[{"material_id":1,"material":"Cobre","kg":"15.000"},
           {"material_id":3,"material":"Plomo","kg":"5.000"}],
  "used":[{"model":"NS60ZL","units":6}]}]}
```

An `open`, `proposed` or `rejected` settlement delivers nothing and is absent from both the
balances and this history: only closure delivers (S3). `search` is a literal,
case-insensitive substring of the branch name or the closing identity (max `128`
characters); the page contract is the same `10`/`25`/`50` (default `25`).

### Failures

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | Malformed body or framing, unknown/duplicate key, trailing input, body over its limit, invalid query, query on a write, invalid operation key, uniform/signed/non-positive quantity, bad weight or price, invalid model, duplicate line key, unknown buyer or material, missing buyer, blank/over-long motive, non-canonical identity |
| 401 | `unauthenticated` | No session |
| 403 | `forbidden` | Not the warehouse administrator, unassigned account, pending password change, or mutation guard failed |
| 404 | `not_found` | Unknown sale id, unknown path below `/api/chatarra`, or ambiguous/aliased path |
| 405 | `method_not_allowed` | Method not served (`Allow` names the ones served) |
| 409 | `insufficient_stock` | A scrap line exceeds the material's available kg or a used line exceeds the model's real available units; names `material_id` or `model` |
| 409 | `retry_conflict` | Reuse of an `operation_key` with a different canonical payload or target |
| 409 | `already_corrected` | A second counter-document of one sale, or a correction of a counter-document |
| 409 | `conflict` | Other state the document contract maps to conflict |
| 503 | `service_unavailable` | Pool, database or any unmapped failure (never leaks SQL or driver detail) |

A refused request writes nothing; the tests compare the stored documents, lines and balances
before and after every refusal.

### Database invariants (migration `096_chatarra_sales.sql`)

Migration `096` is the sale's own version: `095` is taken by T4's buyer registry. It adds:

| Object | Shape |
| --- | --- |
| `scrap_sales` | `id`, unique `operation_key`, `location_id=1`, `location_sequence`, unique `number` (`CH-[0-9]{6}` or `-C`), `buyer_id` FK `scrap_buyers`, signed `total numeric(12,2)`, `reverses_sale_id`, trimmed `motive`, issuer account and `issued_at` |
| `scrap_sale_scrap_lines` | PK `(sale_id, material_id)`, `kg numeric(12,3)`, `price_per_kg numeric(12,2)`, derived `amount numeric(12,2)` |
| `scrap_sale_used_lines` | PK `(sale_id, model)`, canonical upper model, `units bigint`, `price_per_unit numeric(12,2)`, derived `amount numeric(12,2)` |
| indexes | partial unique series `(location_id, location_sequence) WHERE reverses_sale_id IS NULL`; unique `scrap_sales_single_reversal(reverses_sale_id)`; history `(issued_at DESC, id DESC)` |
| `used_battery_stock()` | recreated with the internal `sold bigint` term that subtracts from `available`; the five published terms keep their meaning |

The `LM` block of `096` continues after `095`'s `LM060`–`LM062`:

| SQLSTATE | Rule | Wire answer |
| --- | --- | --- |
| `LM070` | Warehouse only (location 1 active), issued by the warehouse administrator account 1 at location 1, naming a registered buyer | `403 forbidden` from the HTTP gate; `400 invalid_request` from a store/DB mismatch |
| `LM071` | Original total positive, counter-document negative | `400 invalid_request` |
| `LM072` | Series exhausted (999999) | `400 invalid_request` |
| `LM073` | At least one line and at most 190 per kind | `400 invalid_request` |
| `LM074` | Total equals the sum of the line amounts | `400 invalid_request` |
| `LM075` | Line sign follows the document, amount fits `numeric(12,2)` | `400 invalid_request` |
| `LM076` | Counter-document mirrors every line of its original | `400 invalid_request` |
| `LM077` | Sale exceeds the available balance (material or model in `DETAIL`) | `409 insufficient_stock` naming the key |
| `LM078` | Counter-document requires a persisted original of the warehouse and its motive | `400 invalid_request` |
| `LM080` | Sale corrected at most once; counter-document never corrected | `409 already_corrected` |
| `23503`/`23514`/`22001`/`22003`/`22P02` | Missing reference or column check/type | `400 invalid_request` |
| `23505` | Unique keys (`operation_key`, `number`, single reversal, line PK) | `retry_conflict` / `invalid_request` as mapped |

The deferred document guard judges header and lines at commit: total is the sum of line
amounts and a counter-document mirrors its original line by line, price by price and amount
by amount. Immutability triggers refuse update, delete and truncate on the header and both
line tables. No table, trigger or function of this migration touches `sales`, `sale_lines`,
`branch_cash_movements`, `branch_fund_movements`, `branch_closings` or the ledger: no cash
and no accounting entry (S7, S13).

### Wiring

The server composes the whole chatarra surface through one constructor, after the wholesale
documents:

```go
api, err = httpapi.NewWithChatarra(api, service, cfg, chatarra.New(pool))
```

`NewWithChatarra` owns every path under `/api/chatarra` (buyers, sales, corrections,
balances and ingresos) and forwards every other request unchanged with the usual
`Cache-Control: no-store` and `X-Content-Type-Options: nosniff` headers. The older
`NewWithChatarraBuyers` remains for the buyer-only surface and keeps forwarding the rest.

## The code map (summary)

| Path | Responsibility |
| --- | --- |
| `apps/api/migrations/095_scrap_buyers.sql` | `scrap_buyers` table, name index, buyer triggers, `LM060`–`LM062` |
| `apps/api/migrations/096_chatarra_sales.sql` | `scrap_sales` and both line tables, series, single reversal, balance and admission triggers, `used_battery_stock()` with `sold`, `LM070`–`LM080` |
| `apps/api/migrations/scrap_buyers_schema_test.go`, `chatarra_sales_schema_test.go` | Structural and live-database schema tests |
| `apps/api/internal/chatarra/buyer.go`, `store.go` | Buyer registry types, validation, authority and store |
| `apps/api/internal/chatarra/sale.go` | Sale domain types, canonical validation, integer-cent rounding and errors |
| `apps/api/internal/chatarra/sale_store.go` | Sale create/replay, history, detail, paper read, unique correction and failure mapping |
| `apps/api/internal/chatarra/sale_paper.go` | Sale and negative counter-document Carta sheet, presentation formats and fail-closed reader |
| `apps/api/internal/chatarra/balance_store.go` | Warehouse scrap/used balances and closed-settlement ingresos history |
| `apps/api/internal/chatarra/buyer_test.go`, `store_pg_test.go`, `sale_store_pg_test.go`, `sale_paper_test.go`, `sale_paper_pg_test.go` | Validation, paper rendering and database-backed store tests |
| `apps/api/internal/httpapi/chatarra_buyers.go` | Buyer-only mount, routes, authority gate and DTOs |
| `apps/api/internal/httpapi/chatarra.go` | Whole chatarra mount, sale/paper/correction/balance/ingresos routes, decoding, DTOs and failure mapping |
| `apps/api/internal/httpapi/chatarra_buyers_test.go`, `chatarra_sales_test.go`, `chatarra_paper_test.go` | Wire contract, guards, bounds, idempotency, balances, paper and used-stock tests |
| `apps/api/internal/warrantycase/warrantycase.go`, `stock.go` | Internal `Sold` term read from `used_battery_stock()`; published HTTP JSON unchanged |
| `apps/api/cmd/server/main.go` | Wires `NewWithChatarra(api, service, httpCfg, chatarra.New(pool))` |

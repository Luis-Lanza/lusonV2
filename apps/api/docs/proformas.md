# Quote document (Proforma / Cotización)

A **proforma** is a printed quote: the products a client asks about, the prices of one
branch, the client's three data and an expiry, rendered as a Carta sheet. It is written
down, numbered, downloadable, listable and voidable, and it is **never** a sale.

A quote moves nothing. Issuing one does not decrement, reserve or block stock (S4), does
not write a price list, does not open a drawer, does not touch cash, the fund ledger, a
purchase, a closing, the branch metrics or the consolidated ledger (S11). No reading that
today means money can ever count a quote, and the only figure the paper closes with is the
quoted total. There is no converting a quote into a sale in this version (S5): selling is
the point of sale's contract, and it starts from the counter, not from a quote.

## Two authorities

A quote has **two** locations on its header, and they are not the same fact:

| | who | meaning |
|---|---|---|
| **origin** | the account that issued it | it owns the numbering (`PF-<origin>-<six digits>`, S13) and it scopes the history |
| **quoted branch** | the branch whose prices are printed | the price list the amounts come from (S3) |

- A **branch clerk** (account above `1`, provisioned location above `1`) quotes **its own
  branch**: the origin and the quoted branch are the same location, and the body names
  neither of them.
- The **warehouse administrator** (account `1` at location `1`) never sells, but it does
  quote. It keeps **no price list of its own**, so it must name the branch it quotes in
  `branch_id`, and that branch must be an active branch above location `1`. The origin of
  the document is the warehouse, and the numbers it issues are its own series.

The warehouse is never a quoted branch (`branch_id: 1` is refused): it holds no sale price,
so it has nothing to quote. A session that still must change its password is admitted by
neither authority.

Scope is always the **session's**, never the query's. A clerk only ever lists, reads,
prints and voids the documents its own origin issued; a document of another origin answers
`404 not_found`, exactly like an unknown one, so a caller who forges an id never learns
that it exists. The warehouse reads every document and may filter the history by the
quoted branch.

## Money

Money is a **canonical decimal string** end to end: `"96000.00"`, exactly two decimals, no
symbol and no thousands separator. It is stored in `numeric(12,2)` — the same type sales
and the price list use — and never becomes a binary float on either side of the wire. A
JSON number (`96000.00` as a float, `96000` as an integer), a padded or signed amount
(`"096000.00"`, `"-1.00"`) or a missing fraction (`"96000"`) is refused as
`invalid_request`.

The **presentation** format `Bs 96.000,00` belongs to the paper and to the client, never to
this contract. Quantities, entry ids, page and validity are canonical integers: no sign,
no padding, no fraction and no quotes.

## Routes

| method | path | authority | answers |
|---|---|---|---|
| `POST` | `/api/proformas` | a branch clerk, the warehouse | `201` with the issued document |
| `GET` | `/api/proformas` | both | `200` with one page of the history plus the total |
| `GET` | `/api/proformas/{id}` | the origin, the warehouse | `200` with the document and its lines |
| `POST` | `/api/proformas/{id}/void` | the origin, the warehouse | `200` with the annulled document |
| `GET` | `/api/proformas/{id}/proforma.pdf` | the origin, the warehouse | `200` with the rendered Carta sheet |
| `GET` | `/api/proformas/catalog` | both | `200` with one page of the quoted branch's catalogue |

Every mutation goes through the same guard as the rest of the installation: exactly one
`Origin` equal to the configured origin, `Sec-Fetch-Site` absent or `same-origin`, the
session cookie and the `X-CSRF-Token` header that matches it. A mutation carries no query
string, and its body is exactly one `application/json` media type, valid UTF-8, inside the
body bound of this contract (`64 KiB`, well above a document of 190 lines).

`Cache-Control: no-store` and `X-Content-Type-Options: nosniff` are set on every answer.
A closed method answers `405 method_not_allowed` with the `Allow` header of its route; an
ambiguous path (a doubled slash, a dot segment, a backslash, an encoded alias) and an
unknown path below the collection answer `404 not_found`, always as JSON.

## Create a quote

`POST /api/proformas`

### Request

```json
{
  "branch_id": 3,
  "valid_days": 30,
  "customer": {"name": "Ana Pérez", "phone": "700-00000", "document": "V-123"},
  "lines": [
    {"catalog_entry_id": 1, "quantity": 2, "unit_price": "96000.00"},
    {"catalog_entry_id": 9, "quantity": 1, "unit_price": "1500.00"}
  ]
}
```

| key | required | meaning |
|---|---|---|
| `branch_id` | only the warehouse | the **quoted** branch. A clerk leaves it absent (its own branch is the answer) or repeats its own branch; naming another branch is `403 forbidden`. Integer `2..32767`. |
| `valid_days` | no | the life of the quote, `1..365`. Absent is the `15` days of the contract (S9): a quote always expires, because the prices change. |
| `customer` | yes | exactly `name`, `phone` and `document` (S6). All three keys are present; `phone` and `document` may be empty, `name` is mandatory, trimmed and at most `120` characters (`phone` and `document` at most `40`). |
| `lines` | yes | `1` to `190` lines, each entry exactly once, in any order. |

One line is exactly `catalog_entry_id`, `quantity` and `unit_price`:

- `catalog_entry_id` is the **catalogue entry** — the battery or the other product — never
  a variant and never a polarity: the branch price belongs to the entry, and a quote asks
  about a battery, not about which terminal is on the left (S10).
- `quantity` is `1..1000000`.
- `unit_price` is the price the operator states as canonical text. It is **never** under
  the quoted branch's stored minimum for that entry (S8), and the entry must have a price
  in that branch at all.

Exactly four **top-level** keys are admitted and exactly three **line** keys. A quote never
carries its **number**, its **origin**, the frozen **minimum**, the **subtotal**, the
**total**, the **status** or the **actor**: those are the database's and the session's, so
naming one anywhere in the body is `invalid_request`. Unknown keys, duplicate keys in any
spelling (including an escaped alias such as `"valid\u005fdays"`) and trailing input after
the document are all refused.

### Success

`201` with the issued document under its own key:

```json
{
  "proforma": {
    "id": 12,
    "number": "PF-2-000012",
    "origin_location_id": 2,
    "origin_name": "Sucursal Centro",
    "quoted_branch_location_id": 2,
    "quoted_branch_name": "Sucursal Centro",
    "issued_at": "2026-12-01T10:30:00Z",
    "valid_days": 30,
    "valid_until": "2026-12-31T10:30:00Z",
    "customer": {"name": "Ana Pérez", "phone": "700-00000", "document": "V-123"},
    "total": "193500.00",
    "status": "issued",
    "void_motive": "",
    "void_note": "",
    "voided_at": null,
    "voided_by_account_id": null,
    "created_by_account_id": 2,
    "created_at": "2026-12-01T10:30:00Z",
    "lines": [
      {"ordinal": 1, "catalog_entry_id": 1, "kind": "battery", "name": "CAR · NS40ZL",
       "detail": "35 Ah", "quantity": 2, "unit_price": "96000.00",
       "min_price": "85000.00", "subtotal": "192000.00"},
      {"ordinal": 2, "catalog_entry_id": 9, "kind": "other", "name": "Envase",
       "detail": "1 L", "quantity": 1, "unit_price": "1500.00",
       "min_price": "1200.00", "subtotal": "1500.00"}
    ]
  }
}
```

- `number` is the origin's own series, `PF-<origin>-<six digits>`, allocated by the database
  under the origin's lock. It can never be read as a sale number, whose format is
  `<branch>-<six digits>` (S13).
- `issued_at`, `valid_until` and `created_at` are the database's own clock, in RFC3339 UTC.
- `min_price` is the **quoted branch's stored minimum for the entry, frozen at issue**, and
  `subtotal` is `unit_price × quantity`. Both are derived by the database, never stated by
  the client (S7, S8). A later change of the price list never rewrites an issued quote.
- `status` is `issued` or `voided`. A live quote publishes `void_motive` and `void_note` as
  the empty string and `voided_at`/`voided_by_account_id` as `null`; an annulled one carries
  all four.
- A line is a battery (`kind: "battery"`) or an other product (`kind: "other"`). Both are
  quotable and each carries its own `name` and `detail`; a quote never asks for a serial
  number or a warranty term, because nothing was sold (S10).

## Read the history

`GET /api/proformas`

| parameter | meaning |
|---|---|
| `status` | `issued` or `voided`; absent lists both |
| `branch` | the **quoted** branch (`2..32767`). The warehouse filters with it; a clerk may repeat its own branch and naming another one is `403 forbidden`. |
| `search` | a literal substring of the number or of the client's name, phone or document, at most `128` characters. `%` and `_` are literals, never wildcards. |
| `page` | `1..1000000`, default `1` |
| `page_size` | `10`, `25` or `50`, default `25` |

Each parameter appears at most once. An unknown key, a duplicate, an empty value, a bare
`?` and a value outside the contract are `400 invalid_request`, never a silently ignored
default. The order is **newest first**, and the answer is one count plus one page — the
count is the database's own total for the same filter:

```json
{
  "page": 1,
  "page_size": 25,
  "total": 2,
  "proformas": [
    {"id": 12, "number": "PF-2-000012", "origin_location_id": 2, "origin_name": "Sucursal Centro",
     "quoted_branch_location_id": 2, "quoted_branch_name": "Sucursal Centro",
     "customer_name": "Ana Pérez", "total": "193500.00", "status": "issued",
     "void_motive": "", "issued_at": "2026-12-01T10:30:00Z",
     "valid_until": "2026-12-31T10:30:00Z", "lines": 2}
  ]
}
```

A row is the header and how many lines the document holds; it never unfolds the document.
An annulled quote stays visible as `voided` with its motive (S14); it never disappears and
it is never deleted. A page beyond the last one is an empty `proformas` array with the real
total.

## Read one quote

`GET /api/proformas/{id}` answers `200` with the document exactly as the creation answered
it: the header, the client, every line with its frozen unit and minimum price, its subtotal
and the total of the document. A segment that is not a canonical positive id is not a
document path at all, and a quote of another origin is not found: both are `404 not_found`.
A query string is a framing error (`400`), never a silently ignored parameter.

## Void a quote

`POST /api/proformas/{id}/void`

```json
{"motive": "El cliente no compró", "note": "Volvió al día siguiente"}
```

| key | required | meaning |
|---|---|---|
| `motive` | yes | the reason, trimmed, `1..200` characters |
| `note` | no | the operator's own explanation, trimmed, at most `500` characters |

Nothing else is writable: an issued quote keeps its prices, its client, its money, its
number and its lines, so naming any other key is `invalid_request`. The answer is `200`
with the annulled document — `status: "voided"`, the motive, the note, the moment and the
account that annulled it. Annulling twice is `409 already_voided`: a quote is annulled
once, and the annulled document stays visible (S14).

The paper of an annulled quote is still downloadable: the sheet is a fact of the document,
not of its state.

## The paper

`GET /api/proformas/{id}/proforma.pdf`

The rendered sheet of `internal/proforma` (see `docs/proforma-sheet.md`), served with:

| header | value |
|---|---|
| `Content-Type` | `application/pdf` |
| `Content-Disposition` | `attachment; filename="proforma-<number>.pdf"` |
| `Content-Length` | the exact length of the bytes |

The file name is the quote's own number, ASCII only (`proforma-PF-2-000012.pdf`), so two
quotes never share a file and a client saves the document it is looking at. The paper
prints the quoted branch, the client, the lines with their frozen prices and the quoted
total, states its own number series, its expiry, and repeats on every page that it is a
quote — `No es comprobante de venta ni factura fiscal` and that it reserves no stock
(S4, S12). It has **no payments block**: nothing was charged.

A renderer that refuses the document is `503 service_unavailable`: the paper is either the
whole document or nothing.

## Errors

Every refusal is the house envelope, `{"error": "code"}`, with one code per cause:

| code | status | cause |
|---|---|---|
| `invalid_request` | 400 | the body, the query or the framing is not the contract: an unknown or duplicate key, trailing input, a JSON number where money text belongs, an out-of-bound quantity, a validity outside `1..365`, a quoted branch that keeps no price (`branch_id: 1`), a retired quoted branch, a query string on a route that carries none, a history filter the contract does not admit, a body above the bound. |
| `forbidden` | 403 | the session is not one of the two authorities; a clerk naming another branch; a mutation without the same-origin framing or the CSRF token; an origin the account is not provisioned to. |
| `not_found` | 404 | an unknown document, an id that is not a canonical positive integer, a document of another origin, an ambiguous or unknown path. |
| `not_priced` | 409 | the quoted branch holds no price for a `catalog_entry_id`. The answer names it: `{"error": "not_priced", "catalog_entry_id": 3}`. |
| `below_minimum` | 409 | a line states less than the quoted branch's stored minimum for its `catalog_entry_id`. The answer names the entry and the floor: `{"error": "below_minimum", "catalog_entry_id": 1, "minimum": "85000.00"}`. |
| `already_voided` | 409 | the quote was annulled once already. |
| `service_unavailable` | 503 | the database or the renderer could not answer. A quote is never described from a partial read. |

A refused document writes **nothing**: no header, no line, no price and no stock movement,
which the tests assert by comparing the stored tables before and after the refusal.

## What this document does not do

Nothing here is a sale. A quote does not decrement stock, does not reserve it, does not
block it, does not open a drawer, does not register a payment, does not enter the cash
count of a closing, does not appear in the branch metrics, does not write the fund ledger,
does not reach the warehouse's consolidated ledger and does not issue a warranty. Selling
starts at `POST /api/sales`, with its own contract, its own numbering and its own rules;
a quote is paper that helps a client decide.

## The catalogue of the branch being quoted

`GET /api/proformas/catalog`

The quotation screen does not start from an empty search box: it starts from **the list of the
branch being quoted** (S3). This read answers every catalogue entry that can be quoted — a
battery or an other product, each by its own identity — together with the branch's suggested
price and the minimum a quote can never go under (S10).

| parameter | meaning |
|---|---|
| `branch` | the **quoted** branch (`2..32767`). The warehouse must name it: it keeps no list of its own. A clerk leaves it out, and naming one changes nothing — a clerk is always scoped to its own branch. |
| `search` | a literal substring of the identity of the entry (brand, model or name), at most `128` characters. `%` and `_` are literals. |
| `kind` | `battery` or `other`. Absent returns both kinds; with `kind`, `items` and `total` describe only that kind. Any other value is `400 invalid_request`. |
| `brand` | exact equality with `catalog_entries.brand`, at most `128` characters. Omitted means «todos». Battery-only, exactly like Punto de venta. |
| `capacity` | canonical decimal parsed the way `/api/sales/sellable` parses it (`6.5`, `6.500` and `035` are the same positive decimal), compared numerically with `catalog_entries.capacity_ah`. Omitted means «todos». Battery-only. An invalid decimal is `400 invalid_request`. |
| `polarity` | `L` or `R`; matches an entry that holds a variant with that polarity. An entry may hold both `L` and `R`; omitted means «todos». Battery-only. Any other value is `400 invalid_request`. |
| `page` | `1..1000000`, default `1` |
| `page_size` | `10`, `25`, `50` or `100`, default `25` |

```json
{
  "page": 1,
  "page_size": 25,
  "total": 95,
  "counts": {"battery": 84, "other": 11},
  "items": [
    {"catalog_entry_id": 1, "kind": "battery", "name": "CAR · NS40ZL", "detail": "35 Ah",
     "brand": "CAR", "capacity_ah": "35", "polarities": ["L", "R"],
     "priced": true, "suggested_price": "96000.00", "min_price": "85000.00", "available": 4},
    {"catalog_entry_id": 3, "kind": "battery", "name": "HYBRID · NS40ZL", "detail": "35 Ah",
     "brand": "HYBRID", "capacity_ah": "35", "polarities": ["L", "R"],
     "priced": false, "suggested_price": null, "min_price": null, "available": 0}
  ]
}
```

- `kind` filters the page and its total, so with `kind=other` the pager counts only other
  products. The kind filter itself never changes the counters below.
- `brand`, `capacity` and `polarity` are the same filters Punto de venta offers and are
  **battery-only**: when any one of them is present the matched set is batteries only
  (`e.kind='battery'`). `kind=other` with any of them matches nothing, and omitting `kind` still
  narrows the set to matching batteries. A literal empty query value is refused as any other
  malformed query; omitting the parameter is «todos».
- `counts` answers the **whole catalogue under the same `search` and the same `brand`,
  `capacity` and `polarity` filters** as the rows, ignoring `kind` and paging: `counts.battery`
  and `counts.other` are the counts the tabs show for the current search and battery filters.
  With any battery-only filter set, `counts.other` is `0` and `counts.battery` is the matching
  count. Without `kind`, `total` is their sum; with `kind`, `total` equals the matching counter.
- Each item carries its option fields, additively: `brand` is the exact battery brand (empty for
  an other product), `capacity_ah` is the canonical decimal text the catalogue stores (`"35"`,
  `"6.5"`) and is `null` for an other product, and `polarities` is the sorted array of polarity
  codes the entry holds (`["L"]`, `["L", "R"]`) and is `[]` for an other product. Every existing
  field keeps its shape and meaning.
- Every parameter appears at most once. An unknown key, a duplicate, a literal empty value, an
  invalid `capacity` or `polarity` and an out-of-bound page or page size are
  `400 invalid_request`, never a silently ignored default.
- `page_size` admits `100` beside the already published `10`, `25` and `50`; no existing value was
  removed, and any other size (including `101`) is still refused.
- One row per **catalogue entry**, never per variant: a quote prices the battery or the
  product, so a battery appears once and never once per polarity.
- An entry the quoted branch holds **no price for** appears **once** with `priced: false` and
  both amounts `null`, exactly as the point-of-sale catalogue publishes a blocked variant: the
  screen shows the row with its action disabled instead of hiding it.
- A priced row belongs to the branch being quoted, its `min_price` is the floor of that branch
  and its `suggested_price` is never under it.
- `available` is how much of that entry the quoted branch has **free right now**: the ledger's
  own `available` (existing minus reserved) summed over the entry's variants, and `0` when the
  branch holds no balance row for it. The screen reads it to say “sin stock hoy, igual se puede
  cotizar”. An unpriced entry keeps its `available`, because an unpriced product still has stock.
- `available` is **informational only, and it does not reserve anything**. Quoting still writes
  nothing, reserves nothing and touches no stock (S4), so a number on the screen never means a
  piece was held for a client, and **no route refuses a quote because of a zero**: quoting
  something the shelf is out of today is legitimate, and the paper already says the goods are
  not reserved.
- Scope is the session's: a clerk naming another branch (or a retired one) still reads its own,
  and the warehouse is refused a branch that is missing, retired, inactive or the warehouse
  itself (`1`).

## Wiring

`httpapi.NewWithProformas(base, service, cfg, store)` mounts the contract on the handler
built by the other verticals and mounts it in `cmd/server/main.go` beside them; it holds
`/api/proformas` and everything below it and forwards every other request unchanged.
`NewWithStockEntries` keeps its own signature and serves no quote route at all — without
the store, the routes stay unregistered. `internal/proformas` owns the document, its
numbering and its database, `internal/proforma` owns the paper, and this package owns only
the wire.

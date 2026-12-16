# Warehouse stock ingress

Registered ingress of merchandise into the warehouse (`Almacén`, location 1). A
document has one or more variant/quantity lines of one kind, is applied atomically
to `inventory_balances`, and stays immutable forever; a mistake is corrected only
by a counter-entry. This is a new domain beside transfers: no transfer workflow,
reservation, or reconciliation is replaced or reused.

## Authorization

Only the warehouse administrator registers ingress: the authenticated identity
must be account `1` assigned to location `1` with a completed password change.
The store also verifies the `auth_accounts` binding (`id` plus `location_id`)
before touching any document, so a forged identity is not evidence of an
assignment. Branches receive `403 forbidden`; they neither see nor reach this
route.

## Route

| Route | Method | Result |
|---|---|---|
| `/api/stock-entries` | POST | 201 on creation, 200 on an exact idempotent replay |
| `/api/stock-entries` | GET | 200 with one newest-first page of documents |
| `/api/stock-entries/{id}` | GET | 200 with the full detail of one document |
| `/api/stock-entries/{id}/reverse` | POST | 201 on the counter-entry, 200 on an exact idempotent replay |

No other method and no other path is served by this contract (`405
method_not_allowed`, `Allow: GET, POST` for the collection, `Allow: GET` for the
document detail and `Allow: POST` for the counter-entry). Mutations require the
usual same-origin session cookie, `Origin`, `Sec-Fetch-Site` and `X-CSRF-Token`;
every read requires the session only. A query string on either POST or on the
document detail is rejected.

Any other path below `/api/stock-entries/` is `404 not_found` as JSON: a document
detail is exactly one segment, so a path with more segments is an unknown route,
and a single segment that is not a canonical document id is `400
invalid_request` (see below). An ambiguous path is refused before it can be
cleaned or redirected: a doubled slash, a `.` or `..` segment, a backslash, a
NUL, or an encoded alias (`%31` for `1`, `%2F` for `/`) is `404 not_found`. A
trailing slash is `404 not_found`, never a redirect.

### Request

```json
{"operation_key":"[A-Za-z0-9_-]{16,128}","supplier_id":1,
 "note":"string, optional, <=500 chars",
 "lines":[{"variant_id":1,"quantity":2}]}
```

* `supplier_id` is **mandatory** and a canonical positive integer (no string
  alias, no leading zeros, no sign). It names the supplier that delivers the
  document and is frozen with it.
* `lines` holds 1 to 190 entries, `variant_id` is unique per document and
  `quantity` is between 1 and 1000000.
* A document is of **one kind** and never mixes: the kind is derived from its
  lines and never stored. A body whose variants name both a battery and an other
  product is refused whole with `400 invalid_request`, and nothing is written —
  no document, no line and no balance movement. A product-only document is
  admitted exactly like a battery-only one, and a retired entry is refused.
* **The supplier is a rule of the server, not of the screen.** Every line of a new
  document must belong to a catalogue entry that the named supplier offers: a
  line outside that set is `400 invalid_request` and nothing is written — not
  even the offered lines beside it. A supplier with no offers admits no document
  at all; there is no auto-assignment.
* A supplier that is unknown or retired is `409 decision_conflict`: the document
  is not written and the ingress is never answered with an invented supplier.
  Historical documents written before suppliers existed keep a null supplier and
  are neither rewritten nor re-validated.
* `note` is optional; when present it must be valid UTF-8 without NUL and at most
  500 characters.
* Decoding is token-exact: unknown keys, duplicate keys (including
  escaped-equivalent spellings), wrong types, non-canonical integers, trailing
  input and bodies above 16 KiB are rejected. The body limit is small on purpose:
  190 lines plus a 500-character note is far below it.

### Success

```json
{"id":1,"location_id":1,"note":"","supplier":{"id":1,"name":"Proveedor Central"},
 "created_by_account_id":1,"created_at":"2026-02-03T04:05:06Z",
 "lines":[{"variant_id":1,"quantity":2}],"total_units":2}
```

`created_at` is RFC3339 in UTC, `lines` are ordered by `variant_id` and
`total_units` is the exact sum of the line quantities. `supplier` is the supplier
of the document: its id and the name it has stored. It is `null` only for a
historical document that predates suppliers, never for a document created or
replayed through this route.

### Idempotency

`operation_key` identifies one intent. Resending the same canonical payload
(location, supplier, note, and the variant-ordered lines) returns `200` with the
persisted document and changes nothing. Sending a different payload under the
same key — another supplier included — returns `409 retry_conflict` and writes
nothing, because the first document is already the truth. Only the operation key
is serialized (`pg_advisory_xact_lock`), so a concurrent duplicate submission
resolves to a replay instead of a unique violation.

## History

The read is the warehouse's own ledger of documents, with the per-line detail
left out:

```
GET /api/stock-entries?page=1&page_size=25
GET /api/stock-entries?supplier_id=1&from=2026-11-01&to=2026-11-30&status=active&q=remito&page=1&page_size=25
```

The additive filters are all optional, combine with `AND`, and narrow both the
rows and `total_entries`; absent filters keep the existing unfiltered history and
the response shape is unchanged.

* `page` is a canonical integer from 1 to 1000000 and defaults to 1.
* `page_size` is one of `10`, `25`, `50` and defaults to 25.
* `supplier_id` is optional and must be a canonical positive integer within the
  `bigint` bound (`1` to `9223372036854775807`). It keeps only documents whose
  supplier is that id; historical documents with `supplier: null` never match.
* `from` and `to` are optional inclusive calendar dates in `YYYY-MM-DD` form. The
  calendar is **Bolivia's** (`America/La_Paz`, fixed `UTC-04:00`, the same
  calendar convention as the ledger and the warehouse transfer audit): `from`
  starts at 00:00:00 Bolivia of that day and `to` includes the whole typed day, so
  its exclusive end is 00:00:00 Bolivia of the next day. A document created at
  23:59:59 Bolivia of the last typed day belongs to the range even though it is
  already the next UTC day, and midnight Bolivia of the day after is outside. Each
  bound may be present alone; when both are present, `from` must not be later
  than `to`. A day that is not a real calendar date (`2026-02-30`), a timestamp,
  a shortened spelling or a padded month/day is `400 invalid_request`.
* `status` is optional and admits exactly `active` or `reversed`. A reversed
  document is one with a reversal cross-reference: it has a counter-entry and
  reports its id in `reversed_by`. An active document has `reversed_by: null`; a
  counter-entry is itself a document with no `reversed_by`, so it is active too.
  Any other word (`all`, `vigente`) is `400 invalid_request`.
* `q` is optional and searches the document `note` as a case-insensitive literal
  substring. The decoded value is trimmed at both ends and must be 1 to 128
  Unicode characters after trimming (whitespace-only is refused); `%`, `_` and
  `\` are literal characters, never SQL wildcards, and `+`/percent escapes are
  decoded as normal URL query values. Invalid UTF-8, a NUL or a malformed escape
  is `400 invalid_request`.
* The query is token-exact: repeated parameters, unknown keys, empty values, a
  bare `?`, malformed percent escapes and non-canonical integers (`01`, `+1`,
  `1e3`, `1.0`) are all `400 invalid_request`. Parameter order is irrelevant.
  The raw query is bounded at 4096 bytes.

```json
{"page":1,"page_size":25,"total_entries":3,
 "entries":[{"id":6,"note":"Remito 0002-00045871",
  "supplier":{"id":1,"name":"Proveedor Central"},
  "created_at":"2026-11-04T14:20:00Z",
  "lines":2,"total_units":18,"reversed_by":null}]}
```

`entries` is ordered by `id` descending, so the newest document is always first
and paging with a stable `page_size` never repeats or skips a document.
`total_entries` counts every document matching the active filters (every
document of the warehouse when no filter is stated), independent of the requested
page, which makes an empty page beyond the last filtered page harmless. Every
invalid filter value answers the existing `400 {"error":"invalid_request"}` and
changes no stored state; unauthorized callers keep the existing `401
unauthenticated` / `403 forbidden` answers.

Each row is a summary of exactly seven fields:

| Field | Meaning |
|---|---|
| `id` | Document number |
| `note` | Header note; empty string when absent |
| `supplier` | `{id,name}` of the document's supplier, or `null` for a historical document |
| `created_at` | RFC3339 in UTC |
| `lines` | Number of lines in the document |
| `total_units` | Exact sum of the line quantities |
| `reversed_by` | Id of the counter-entry that reverses this document, or `null` |

`supplier` is read by the same page statement (one `join` on `suppliers`), never
by a lookup per row, and a retired supplier keeps answering its name. `lines` and
`total_units` are computed by the database in `bigint`/`numeric` and come back as
one page statement plus one total statement, never by summing every line in the
application. A counter-entry is itself a document, so it appears in the history
with its own negative `total_units`, and the document it reverses reports its
`id` in `reversed_by`; both rows repeat the same `supplier`.

Per-line detail never appears in this list: the document detail is a separate
contract. This history carries no kind of its own either; the kind of the
document is read from the identity of its lines in that detail. Because a document
is never edited, the history only ever grows; a correction adds the counter-entry
beside the original and neither row is rewritten.

## Document detail

The full document is read one document at a time, with the catalogue identity of
every line:

```
GET /api/stock-entries/{id}
```

### Path

`{id}` is the decimal id of a document and only a canonical positive integer is
admitted: no leading zeros, no sign, no whitespace. An aliased spelling (`01`,
`+1`, `0`, `abc`, an integer above `bigint`) is `400 invalid_request`, and an
ambiguous path is `404 not_found` (see above). Neither is cleaned, truncated or
redirected. A query string is not part of this contract: `?page=1` and a bare
`?` are `400 invalid_request`.

### Success

```json
{"id":6,"location_id":1,"note":"Remito 0002-00045871","supplier":{"id":1,"name":"Proveedor Central"},
 "created_at":"2026-11-04T14:20:00Z",
 "created_by_account_id":1,"reverses_entry_id":null,"reversed_by":null,"reason":"",
 "lines":[{"variant_id":7,"kind":"battery","name":"TOYO · NS60L","detail":"45 Ah · L",
  "battery":{"brand":"TOYO","model":"NS60L","capacity_ah":"45","polarity":"L"},
  "fields":null,"quantity":18}],
 "total_units":18}
```

| Field | Meaning |
|---|---|
| `id` | Document number |
| `location_id` | Always `1`: the warehouse |
| `note` | Header note; empty string when absent |
| `supplier` | `{id,name}` of the document's supplier, or `null` for a historical document |
| `created_at` | RFC3339 in UTC |
| `created_by_account_id` | The warehouse administrator that confirmed the document |
| `reverses_entry_id` | The original document when this one is a counter-entry, otherwise `null` |
| `reversed_by` | The counter-entry that reverses this document, otherwise `null` |
| `reason` | The counter-entry motive; empty string for an original document |
| `lines` | The document lines, ordered by `variant_id` ascending |
| `total_units` | Exact signed sum of the line quantities |

Each line carries the variant identity of its own kind — `variant_id`, `kind`,
`name`, `detail`, `battery` and `fields` — plus the signed `quantity` of that
line. A battery line keeps its battery attributes and `fields: null`; a product
line reads `kind: "other"`, `battery: null`, its typed fields and a detail the
server composed (`"volumen en L: 5 L"`), so a document stays readable after it is
written and no line is labelled with an attribute its row does not have. The
identity is the one of the inventory read and of the
[other products catalog](other-products.md#variant-identity).
`capacity_ah` is the canonical decimal **text** of the inventory read (`"45"`,
`"6.5"`), so no float rounding and no trailing zeros reach the client.

### Signed quantities

`quantity` keeps the sign the document was persisted with: an ingress document
has only positive lines and a positive `total_units`, and a counter-entry has only
negative lines and a negative `total_units` equal to the exact negation of the
original total. The sign is never derived, normalized or hidden by this route.

### Reversal cross-references

`reverses_entry_id` and `reversed_by` are the two directions of the same
correction, so a detail read answers both without a second request:

* An original document has `reverses_entry_id: null`, `reason: ""` and, once it
  has been corrected, `reversed_by: <counter-entry id>`.
* The counter-entry has `reverses_entry_id: <original id>`, the persisted
  `reason` and `reversed_by: null`.

`supplier` is the same in both directions: a counter-entry repeats the supplier of
its original, because the correction is of the same ingress. A historical
document keeps `supplier: null` in its detail, in the history and in its own
counter-entry; the null is never replaced by an invented supplier.

Nothing here is inferred from the client: a document of another location, an
unknown id and an aliased id are all `not_found`, exactly like the counter-entry
route. Only the warehouse administrator is admitted (`401 unauthenticated`,
`403 forbidden`), and the store verifies the `auth_accounts` binding before it
touches a document. The response carries no stored column outside the table above:
no operation key, no cost, no catalogue entry id and no account detail.

## Counter-entry (contra-asiento)

A confirmed document is never edited and never deleted. The only correction is a
new document that negates it:

```
POST /api/stock-entries/{id}/reverse
```

### Path

`{id}` is the decimal id of the **original** document and only a canonical
positive integer is admitted: no leading zeros, no sign, no whitespace. An
aliased spelling (`01`, `+1`, `0`, `abc`, an integer above `bigint`) is
`400 invalid_request`, and an aliased or ambiguous path is `404 not_found`
(see above). Neither is cleaned, truncated or redirected.

### Request

```json
{"operation_key":"[A-Za-z0-9_-]{16,128}","reason":"1..500 characters"}
```

Exactly these two fields, each once, both strings, nothing else. `reason` is
mandatory: valid UTF-8 without NUL, at most 500 characters, and never blank once
trimmed. The admitted reason is persisted trimmed, so an exact replay with
different padding is still the same reason.

**The client never sends quantities or lines.** The server derives them from the
persisted original, so a partial reversal, a reversal of another document's
lines, or an invented quantity cannot be expressed through this contract.

### Derived lines

The counter-entry has exactly one line per original line, in ascending
`variant_id` order, with `quantity = -original.quantity`. Its `total_units` is
therefore the exact negation of the original total, and the original document is
never touched: both documents stay visible forever, and the original reports its
counter-entry through `reversed_by` in the history.

**The supplier is inherited, never requested.** The reversal body has no
`supplier_id`: the store reads the supplier of the original in the same locked
statement that reads its location and reversal target, and the counter-entry
persists that supplier. A historical original has none, so its counter-entry has
none either. The database still refuses (`LS012`) a counter-entry whose supplier
differs from its original's, so the mirror is a database rule and not a caller
promise.

One counter-entry per document: the partial unique index on
`reverses_entry_id` admits at most one, a counter-entry is not itself a reversal
target, and a document is never its own target.

### Success

```json
{"id":2,"location_id":1,"note":"","supplier":{"id":1,"name":"Proveedor Central"},
 "created_by_account_id":1,"created_at":"2026-02-03T04:06:11Z",
 "lines":[{"variant_id":1,"quantity":-2},{"variant_id":2,"quantity":-3}],
 "total_units":-5}
```

The shape is exactly the creation shape. The counter-entry has no note of its
own (`note` is always the empty string) and its lines and total are negative. Its
`supplier` is the supplier of the original document, or `null` when the original
is a historical document without one.

### Idempotency

The `operation_key` identifies one correction intent, serialized by the same
`pg_advisory_xact_lock` scheme as creation. Resending the same key with the same
target and the same canonical reason returns `200` with the persisted
counter-entry and changes nothing. The same key with another target or another
reason is `409 retry_conflict` and writes nothing.

### Failure semantics

The counter-entry is applied whole or not at all. If any line would leave
`existing < reserved` after the reversal, the entire reversal is rejected with
`409 insufficient_stock`: nothing is written, no partial counter-entry exists,
and the original document, its lines and `inventory_balances` are unchanged.
Stock is never invented and never compensated automatically.

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid_request` | Malformed body, bad or missing `reason`, bad operation key, or a non-canonical `{id}` |
| 401 | `unauthenticated` | No session |
| 403 | `forbidden` | The caller is not the warehouse administrator |
| 404 | `not_found` | No such document in this warehouse, or an aliased path |
| 409 | `decision_conflict` | The target is itself a counter-entry, or it already has one |
| 409 | `retry_conflict` | The operation key is bound to another target or reason |
| 409 | `insufficient_stock` | The reversal would leave `existing < reserved` |
| 503 | `service_unavailable` | Pool, database, or any unmapped failure |

### Counters and totals

`inventory_balances` is the only stock state, and a counter-entry subtracts
exactly what the original added, so applying a document and then its
counter-entry leaves `existing` and `reserved` as they were before the ingress.
In the history, `total_entries` counts documents, not ingress or corrections, so
the original and its counter-entry are two rows; the counter-entry contributes
the negative number of units it removes, which is why `total_units` is signed.
Summing `total_units` over a whole history therefore yields the net units still
registered by this domain.

## Errors

Every failure returns exactly `{"error":"<code>"}`.

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid_request` | Malformed body, missing or non-canonical `supplier_id`, a line the supplier does not offer, a document that mixes kinds, duplicate variant, an exceeded limit, or an inadmissible history `page`/`page_size`/filter (`supplier_id`, `from`, `to`, `status`, `q`) |
| 403 | `forbidden` | The caller is not the warehouse administrator |
| 409 | `decision_conflict` | The named supplier is unknown or retired (creation) |
| 409 | `insufficient_stock` | The line would leave `existing < reserved` |
| 409 | `retry_conflict` | The operation key is bound to a different payload, supplier included |
| 503 | `service_unavailable` | Pool, database, or any unmapped failure |

Failures never leak driver, SQL, or configuration details; only the database's
own rejection is trusted. The detail read adds `401 unauthenticated` and `404
not_found` to this vocabulary, and `400 invalid_request` covers a non-canonical
`{id}` or a query string; its own section is above. The counter-entry route adds
`401 unauthenticated`, `404 not_found` and `409 decision_conflict` to this
vocabulary; its own table is above.

## Database invariants

`stock_entries` (header) and `stock_entry_lines` are append-only: `UPDATE`,
`DELETE` and `TRUNCATE` raise an exception. The database, not the application,
decides the following, with stable SQLSTATEs:

| SQLSTATE | Guard | Public code |
|---|---|---|
| `LS001` | `existing + quantity < reserved` (also covers negative) | 409 `insufficient_stock` |
| `LS002` | Wrong sign, or a reversal line that does not mirror an original line | 400 `invalid_request` |
| `LS003` | A reversal that does not mirror **every** original line (checked at commit) | 400 `invalid_request` |
| `LS004` | Missing balance row (or missing document for a line) | 503 `service_unavailable` |
| `LS005` | `location_id <> 1` | 400 `invalid_request` |
| `LS006` | Reversal target missing, in another location, or itself a reversal | 400 `invalid_request` |
| `LS007` | The resulting `existing` would exceed `bigint` | 400 `invalid_request` |
| `LS009` | A new ingress document without a supplier | 400 `invalid_request` |
| `LS010` | The named supplier is unknown or retired | 409 `decision_conflict` |
| `LS011` | A line whose catalogue entry the supplier does not offer | 400 `invalid_request` |
| `LS012` | A counter-entry whose supplier differs from its original's | 400 `invalid_request` |

Ingress only ever adds to `existing` and never touches `reserved`. Balance rows
are locked and updated line by line in ascending `variant_id` order, so the
document's lock order is deterministic. Quantities are summed with an explicit
`bigint` bound check instead of wrapping.

### Supplier

`stock_entries.supplier_id` is a nullable reference to `suppliers(id)`: a new
document always names an active supplier, and a historical document written
before suppliers existed keeps `NULL` and is neither rewritten nor re-validated.
A supplier is retired, never deleted, so every document that names it keeps
reading, and its name is read by the same statement as the document (one `join`,
never a lookup per row). The database, not the application, enforces the four
new rules: a new ingress document without a supplier (`LS009`), an unknown or
retired supplier (`LS010`), a line outside the supplier's offer list (`LS011`)
and a counter-entry whose supplier differs from its original's (`LS012`). A
reversal and a historical document are exempt from the offer list, because a
reversal follows a persisted original instead of a selection.

### Counter-entries

A reversal is another document with `reverses_entry_id` set and a mandatory
`reason`; its lines carry the exact negation of the original ones. A partial
unique index admits at most one reversal per original document, `reverses_entry_id
<> id` prevents self-reversal, and a reversal of a reversal is rejected. The
original document keeps its bytes: both documents stay visible and the original
is corrected, never rewritten. The frozen route above derives those lines from the
persisted original inside one transaction; the database still decides the
outcome, and the trigger rejections (`LS001`, `LS002`, `LS003`, `LS006`) are
reported through the public codes in the table above.

## Realtime

No new notification code exists in this domain. Migration 004 already installs
`invalidate_balance_change` on `inventory_balances`, so applying an ingress line
invalidates the `inventory` scope and notifies listeners in the same transaction.

## Wiring

The server composes `NewWithStockEntries(service, cfg, inventoryStore,
transferStore, stockEntryStore, broker)`. It returns `(http.Handler, error)` and
rejects required nil dependencies and inconsistent authentication configuration;
the broker is optional and only adds the event stream. Legacy factories
(`New`, `NewWithTransfers`, `NewWithRealtime`) keep their behavior and never
register this route, which stays `404` for them.

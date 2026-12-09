# Wholesale businesses (Negocios de venta mayorista)

The warehouse's **customer book**: the businesses the warehouse sells to wholesale. A
business is a record — a **name**, a **phone**, a **document** and an **address** — chosen
when a wholesale sale is issued, and it accumulates the **balance** its own sales leave
open. It is created, edited and **retired**, and it is **never deleted**: a business with
sales keeps a history the paper and the account have to be able to read.

The registry is the warehouse's, not a branch's: it is issued by location `1` to an
external business, and no branch sale, closing, fund or metric is touched by it. A sale's
free-text customer is **not** reused here — `sales.customer_name` belongs to one sale,
while a business is a record that accumulates an account across sales (S6, S7).

## The balance is the database's

**The balance is never computed in Go**: it is read from the database's own view
(`business_balances`), which sums `total − collected` over each business's non-cancelled
sales, so a screen and a refusal can never disagree, and a business is **retired, never
deleted**: there is no delete route, and the schema refuses even a direct `DELETE` or
`TRUNCATE`.

## Authority

Every route requires the **warehouse administrator**: account `1` assigned to location `1`
with a completed password change. That is the same gate as `/api/catalog/prices`,
`/api/catalog/wholesale-prices` and `/api/suppliers`, and the store also verifies the
`auth_accounts` binding (`id` plus `location_id`) before touching any row.

- A branch administrator, a clerk, any other account, or the warehouse account with a
  pending password change is refused **exactly the refusal the branch price list already
  gives it**: `403 {"error":"forbidden"}` — never a new guard, a role or a flag.
- An unauthenticated caller is refused `401 {"error":"unauthenticated"}`.
- Authority is decided **before** the method, the framing and the body, so an unauthorized
  caller never learns whether its request was otherwise well formed.
- A mutation also needs the ordinary same-origin `Origin`/`Sec-Fetch-Site` check and the
  `X-CSRF-Token` header derived from the session. A write carrying a query string is
  `400 {"error":"invalid_request"}`.
- Authority always comes from the session. The body carries **no** actor, account,
  location, balance or retirement marker, and naming one is `400 invalid_request`.

## Routes

| Method | Path | Success | Meaning |
| --- | --- | --- | --- |
| `GET` | `/api/wholesale/businesses?search=&page=&page_size=` | `200` page | Active businesses first by name, retired ones last |
| `POST` | `/api/wholesale/businesses` | `201` record | Create a business |
| `PATCH` | `/api/wholesale/businesses/{id}` | `200` record | Edit the fields the document states |
| `POST` | `/api/wholesale/businesses/{id}/retirement` | `200` record | Retire the business, one way |

There is **no delete route**: `DELETE` is `405 method_not_allowed` on the collection and on
the identity, and retirement is the only way a business leaves the active list.

**`/api/wholesale` is this vertical's own prefix**: the business registry owns
`/api/wholesale/businesses` and the wholesale sale of the same vertical owns its own paths
below it. The path is not shared with any branch surface. An unknown path below the
collection is `404 not_found` as JSON, and an ambiguous path is refused before it can be
cleaned or redirected — a doubled slash, a `.` or `..` segment, a backslash, a NUL or an
encoded alias (`%62usinesses`) is `404 not_found`.

## The record

```json
{"id":1,"name":"Distribuidora Norte","phone":"555-1234","document":"J-12345678-9",
 "address":"Av. Principal 100","retired":false,"retired_at":null,"balance":"0.00"}
```

| Field | Meaning |
| --- | --- |
| `id` | The allocated identity. It is never editable and never chosen by a client |
| `name` | Mandatory, `1..120` characters after trimming |
| `phone` | Optional, `0..40` characters after trimming; the empty text is its absence |
| `document` | Optional, `0..40` characters after trimming |
| `address` | Optional, `0..200` characters after trimming |
| `retired` | `true` once the business left the active list; the row stays |
| `retired_at` | RFC3339 in UTC when it was retired, or a JSON `null` while it is active |
| `balance` | Canonical money text (`"0.00"`, `"10000.00"`): what the business still owes, from the database's own view |

All four fields are stored **trimmed**, because the columns refuse an untrimmed value: a
name of `"  Distribuidora Norte  "` is stored and published as `"Distribuidora Norte"`. The
bounds are counted in **characters**, like the columns' own checks, so an accented name is
one character per letter.

## List

```
GET /api/wholesale/businesses?search=&page=&page_size=
```

| Parameter | Meaning |
| --- | --- |
| `search` | A literal substring (case-insensitive) of the name, the phone, the document or the address, at most `128` characters. A `%` or `_` in the operator's own words never becomes a SQL wildcard |
| `page` | A canonical integer from 1 to 1000000, default 1 |
| `page_size` | One of `10`, `25` or `50`, default 10 |

The query is token-exact: repeated parameters, unknown keys, empty values, a bare `?` and
non-canonical integers (`01`, `+1`, `1e3`, `1.0`, `%31`) are `400 invalid_request`.
Parameter order is irrelevant and the free text is percent-decoded once.

```json
{"businesses":[
  {"id":1,"name":"alfa Baterías","phone":"555-1111","document":"J-A","address":"Calle 1",
   "retired":false,"retired_at":null,"balance":"10000.00"},
  {"id":3,"name":"Zeta Repuestos","phone":"555-3333","document":"J-Z","address":"Calle 3",
   "retired":true,"retired_at":"2026-11-04T10:00:00Z","balance":"0.00"}],
 "page":1,"page_size":10,"total_businesses":2}
```

The **active businesses come first**, ordered by name ignoring case; the **retired ones are
listed last** and marked. A retired business is never hidden from the book: its sales keep
naming it and its history is evidence. `total_businesses` counts every business of every
page, so a truncated read stays visible.

## Create

```
POST /api/wholesale/businesses
```

```json
{"name":"Distribuidora Norte","phone":"555-1234","document":"J-12345678-9",
 "address":"Av. Principal 100"}
```

* `name` is **mandatory** and `1..120` characters after trimming. An empty, blank,
  over-long, non-UTF-8 or NUL-bearing name is `400 invalid_request`, and nothing is
  written.
* `phone`, `document` and `address` are **optional**: an absent key is the empty value, and
  an over-long one is `400 invalid_request` (`40`, `40` and `200` characters).
* Decoding is token-exact: only these four keys, each a JSON **string**, each at most once
  (duplicates include escaped-equivalent spellings), no nested object, no trailing input,
  and a body above 4 KiB is rejected. A JSON number or a `null` where a field belongs is
  never an alias for text.
* The body never carries the identity, the balance, the retirement marker or an account.

The answer is `201` with the created record, whose `balance` is `"0.00"` because the
business has no sales yet, and whose origin is the session's account — never a value from
the request.

## Edit

```
PATCH /api/wholesale/businesses/{id}
```

```json
{"phone":"555-9999","address":"Av. Principal 200"}
```

The document states **only the fields it changes**: an absent field is **untouched**, never
a silent clear, and at least one field must be stated. An optional field is cleared by
stating the empty value (`{"phone":""}`), exactly as it is created; the mandatory name can
never be cleared, because an empty name is refused.

The answer is `200` with the whole record. An **unknown** identity is `404 not_found`, and a
**retired** business has left the editable list, so it is answered exactly like an unknown
one.

## Retire

```
POST /api/wholesale/businesses/{id}/retirement
```

The retirement carries **no body**: the moment is the database's clock, the account is the
session's, and the only decision the caller makes is that this business leaves the active
list. The answer is `200` with the retired record (`"retired": true` and its `retired_at`),
and the row stays forever with **who** retired it and **when**.

Retirement is **refused while the business's outstanding balance is not zero** (S7,
Resolved 9.1): retiring it would leave its debt with no door to be collected through. The
refusal names the identity and the balance the database's own view reports, so the client
can state exactly what must be settled first:

```json
{"error":"outstanding_balance","business_id":1,"balance":"10000.00"}
```

A business with a **zero** balance is retired normally. A **second** retirement is
`409 conflict`, because the retirement is an operating decision taken once; an **unknown**
identity is `404 not_found`.

## Failures

| Status | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | A field outside its bound, an empty name, an edit that states nothing, an unknown or missing key, a wrong type, a duplicate key, trailing input, a body above 4 KiB, a bad query, a query string on a write, a non-canonical identity |
| 400 | `outstanding_balance` | The retirement of a business whose balance is not zero; the payload names `business_id` and `balance` |
| 401 | `unauthenticated` | No session |
| 403 | `forbidden` | The caller is not the warehouse administrator, or the mutation guard failed |
| 404 | `not_found` | An unknown business, an edit of a retired one, an unknown path below the collection, or an ambiguous or aliased path |
| 405 | `method_not_allowed` | Any method a route does not serve (`Allow` names the ones it does) |
| 409 | `conflict` | A retirement taken twice, or a state the business no longer admits |
| 503 | `service_unavailable` | Pool, database, or any unmapped failure |

Failures never leak driver, SQL, or configuration details; only the database's own
rejection is trusted. A refused request writes nothing, which the tests assert by comparing
the stored `businesses` rows before and after.

## The code map

Migration `089` opens the `LM` SQLSTATE family for this vertical. Every code it can raise on
the `businesses` table is published here as one wire cause, reusing the product's existing
vocabulary rather than inventing a parallel one:

| SQLSTATE | Database rule | Wire answer |
| --- | --- | --- |
| `LM011` | A business keeps its identity and its origin | **Not reachable through this API**: no route, key or body writes `id`, `created_by_account_id` or `created_at`. Fail-closed answer: `400 invalid_request` |
| `LM012` | A retired business keeps its record | **Not reachable through this API**: the store reads the row `FOR UPDATE` before writing and answers `404 not_found` (an edit of a retired business) or `409 conflict` (a second retirement) itself. Fail-closed answer: `409 conflict` |
| `LM013` | Retiring a business states nothing but the retirement | **Not reachable through this API**: the retirement statement writes `retired_at` and `retired_by_account_id` and no other column. Fail-closed answer: `400 invalid_request` |
| `LM014` | A business is retired, never deleted | **Not reachable through this API**: there is no delete route and no method of this contract issues a `DELETE` or a `TRUNCATE`. The guard stays the database's own rule |
| `LM015` | A business with an outstanding balance cannot be retired | `400 outstanding_balance` naming `business_id` and `balance`. The store answers it from `business_balances` under the business row lock, before the statement runs, so the refusal always carries the balance a client can act on |
| `23514`, `22001`, `22003`, `22P02` | A column check, a value too long, a value out of range, a value the type refuses | `400 invalid_request` |
| `23503` | A referenced row of the session's own account does not exist | `400 invalid_request` |

`LM023`/`LM024` (a wholesale sale names a registered and active business) belong to the
wholesale sale's own route, which is not part of this surface.

The rules that cannot be reached through this contract stay the database's own, exactly
like `LM003` on the wholesale price: they are not removed, they are simply not offered a
door, and a later surface that opens one must map them here first.

## Database invariants

This contract owns one table of migration `089` and reads one view of it:

| Object | Shape |
| --- | --- |
| `businesses` | `id`, `name` (trimmed, `1..120`), `phone` (`≤40`), `document` (`≤40`), `address` (`≤200`), `created_by_account_id`, `created_at`, `retired_at`, `retired_by_account_id` |
| `business_balances` | `business_id`, `name`, `retired_at`, `balance numeric(12,2)` — the sum of `total − collected` over the business's **non-cancelled** sales, and the canonical zero when it has none |

`guard_business()` refuses `LM011`, `LM012` and `LM013`; `reject_business_deletion()` refuses
`LM014` for `DELETE` and `TRUNCATE`; and `refuse_business_retirement()` refuses `LM015`,
reading the balance from the same view this surface reads. The retirement is stored as a
fact with **who and when** and the shape constraint refuses a half-written state, so
"retired" is never an ambiguous column.

Money is `numeric(12,2)` end to end and never a binary float: the balance is read as the
column's own text and published as canonical money text, and the canonical zero is an
amount here because a settled account is a state.

## Realtime

This domain adds no realtime scope and no notification code: the book is re-read on
navigation, so the existing `realtime_revisions` scope set is untouched. The balance is a
read of the view, not a cached number.

## Wiring

The book mounts on the composed API, and the wholesale sale of the same vertical mounts after
it on the same store:

```go
wholesaleStore := wholesale.New(pool)
api, err = httpapi.NewWithBusinesses(api, service, cfg, wholesaleStore)
api, err = httpapi.NewWithWholesaleSales(api, service, cfg, wholesaleStore)
```

`NewWithBusinesses` owns only `/api/wholesale/businesses` and its action path; every other
request is forwarded to the composed handler unchanged, with the usual `Cache-Control:
no-store` and `X-Content-Type-Options: nosniff` headers. Without the store the routes stay
unregistered (`404`), exactly like the other collections on the legacy factories.

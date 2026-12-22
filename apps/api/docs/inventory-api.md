# Consult seven-location inventory

L03 adds authenticated, read-only PostgreSQL inventory. Each account can consult
all seven locations; consultation never changes the account's assigned operating
location. No frontend, aggregate inventory, stock mutation or transfer route is
included.

Two contracts were added after L03 and are documented below: the global pair of
low stock thresholds (`GET` and `PUT /api/inventory/thresholds`) and the low
stock counter of the session's own location
(`GET /api/inventory/low-stock/counts`). The listing gained the `stock` selector
beside them. None of the three moves stock or a balance.

## Quick path

1. Log in through the existing [authentication API](../../../README.md).
2. Fetch `GET /api/inventory/metadata` with the session cookie.
3. Fetch `GET /api/inventory?location_id=1` and choose filters/page independently
   of the assigned location returned by `GET /api/auth/session`.

Both routes require an unambiguous `luson_session` cookie. Missing, revoked,
disabled, stale-authority or invalid sessions return JSON 401, unlike the public
session route's anonymous 200 response. These GETs do not require mutation CSRF headers; existing
login/logout origin, CSRF and cookie protections remain unchanged.

## Requests

Metadata accepts no query fields and returns PostgreSQL-derived
`locations:[{id,name}]` ordered by ID and distinct `brands:[string]` ordered by
brand. Locations remain `1:Almacén`, `2:SUC 1`, `3:SUC 2`, `4:SUC 3`, `5:SUC 4`, `6:SUC 5`, `7:SUC 6`.

| Inventory query | Contract |
| --- | --- |
| `location_id` | Required positive decimal integer, existing location 1–7; no GLOBAL/0 |
| `kind` | Optional `all`, `battery` or `other`; absent means `battery` |
| `stock` | Optional `all` or `low`; absent means `all`, which is every variant of the location. `low` keeps only the variants of active entries whose physical quantity (`existing`) at the queried location is at or below the threshold of that entry's class |
| `search` | Optional literal, case-insensitive substring over a battery's brand and model, or over an other product's name, its typed field values (text, or a number's decimal text) and its field names and units; maximum 128 UTF-8 bytes; empty means no search |
| `brand` | Optional nonempty exact PostgreSQL brand, including case; maximum 128 UTF-8 bytes |
| `polarity` | Optional explicit `L` or `R`; never inferred from model suffix |
| `page` | Default 1; positive decimal digits, maximum 1,000,000 |
| `page_size` | Default 10; only 10, 25 or 50 |

Filters are AND-combined. `kind` is the filter that selects the second catalog
kind; `brand` and `polarity` are battery attributes, so an explicit one of either
selects batteries only. `stock` is the second dimension: it narrows the rows to
low stock and combines with the other filters, so `kind=battery&stock=low` counts
batteries only. Search does not match capacities, quantities or status.
Percent, underscore and backslash are literal characters, not SQL wildcards.
URL-encode values, especially `+` and `&`. SQL uses bound parameters.

`stock=low` compares `existing`, the physical quantity, never `available`: a
variant whose whole physical stock is reserved at that location reads
`available: 0` and is still not low stock. The comparison is against the global
threshold pair of the installation, one number for batteries and one for other
products ([below](#low-stock-thresholds)), read by the same statement that
decides the row, so the page, its `total_variants` and the panel counter cannot
disagree. A variant with `existing: 0` is low stock; the variants of retired
entries are not; the rule counts variants, not models, so the `L` and `R`
variants of one battery entry are two rows.

Duplicate or unknown fields, malformed URL encoding, invalid UTF-8, NUL, empty
explicit brand/polarity, an unknown, empty or repeated `kind` or `stock`,
signed/fractional integers and unsupported values are 400 `invalid_request`.
An unknown `stock` word is a malformed request, never the unfiltered listing.
Raw query length is bounded at 4096 bytes; integer text at seven digits. Bounds
are technical request/overflow safeguards, not business rules. Leading zeros are
accepted within the text bound. Page offsets are computed in int64 after
validation (maximum 49,999,950).

## Responses

Inventory JSON uses these fields:

```json
{
  "location": {"id": 1, "name": "Almacén"},
  "items": [],
  "page": 1,
  "page_size": 10,
  "total_variants": 0
}
```

Each item carries the shared variant identity, the catalogue entry the grouping
surfaces key on and the three stock numbers of the location:

```json
{"variant_id":210,"kind":"other","name":"Agua acidulada",
 "detail":"volumen en L: 5 L","battery":null,
 "fields":[{"name":"volumen en L","kind":"number","unit":"L","number":"5"}],
 "catalog_entry_id":96,"existing":0,"reserved":0,"available":0}
```

A battery row is `kind: "battery"`, `name: "TOYO · NS40ZL"`, `detail: "40 Ah · L"`,
`battery: {"brand":"TOYO","model":"NS40ZL","capacity_ah":"40","polarity":"L"}`
and `fields: null`; a product row is `kind: "other"`, `battery: null` and carries
its typed fields. The identity is composed by the server, so every screen labels
a row the same way (see the
[other products catalog](other-products.md#variant-identity)). `capacity_ah` is
the canonical catalogue decimal **text** (`"35"`, `"6.5"`) inside `battery`, so
no float rounding and no trailing zeros reach the client; it is never a
top-level field of an item.

Quantities are PostgreSQL bigint values; `available` reads the generated
`existing-reserved` column. A row carries no status or threshold field of its
own and no invented operational hold: low stock is what the server decides when
`stock=low` is asked, against the global threshold pair, and never a stored
per-row flag this listing echoes back.

Items are ordered by `variant_id`. Count and items use identical predicates in
one read-only repeatable-read transaction. A valid page beyond the last returns
`items:[]` and the accurate total, not 404. Empty metadata/item arrays are never
null. The unfiltered initialized catalog has 152 battery variants per location:
the absent `kind` is the battery-only listing every caller had before the second
kind existed, and `kind=all` adds the single variant of every active product,
whose zero balance rows the catalogue fan-out already opened.

`GET /api/inventory/metadata` takes no `kind` at all (`400 invalid_request`) and
keeps describing batteries only: its `brands` list never gains a product, which
has no brand.

| Failure | JSON error |
| --- | --- |
| 400 | `invalid_request` (including duplicate session cookies, even identical ones) |
| 401 | `unauthenticated` |
| 405 | `method_not_allowed`, with `Allow: GET` |
| 503 | `service_unavailable` (no driver/connection details) |

Method validation precedes authentication; authentication precedes query
validation. Responses have `Cache-Control: no-store` and
`X-Content-Type-Options: nosniff`. There is no inventory write method. Catalog
and balance reads do not mutate data; normal authenticated session maintenance
may still update session activity.

## Low stock thresholds

`GET /api/inventory/thresholds` reads and `PUT` on the same exact path replaces
the one global pair of low stock thresholds: migration 091's single
`low_stock_thresholds` row. `battery_threshold` is the threshold of every battery
and `other_threshold` the threshold of every product that is not one. The pair is
the whole installation's, so the warehouse and both branches read the same two
numbers; no location, kind or identity is part of the path, and a path below it
(`/api/inventory/thresholds/1`) is 404 `not_found`. The installation seeds `3` and
`3`. The wire carries both counters as JSON numbers:

```json
{"battery_threshold":3,"other_threshold":3}
```

Both are integers greater than or equal to zero; zero is legitimate, because an
entry that is physically out of stock is low stock. The pair carries no location,
no status and no third number.

`GET` answers any authenticated session, the warehouse's and a branch's alike.
It is the only method that reads the optional `X-Luson-Passive: 1` selector, with
the strict rule the other inventory GETs apply: absent selects ordinary session
maintenance, exactly one `1` a passive read, and anything else (empty, duplicate,
comma list, another value) is 400 `invalid_request`; on a `PUT` the selector is
ignored and the write is an ordinary mutation. `PUT` is the only write and
belongs to the warehouse administrator: a branch operator is
refused 403 `forbidden`, and the store re-checks the same authority, so no caller
outside this route writes either. `PUT` carries the framing and the authority of
every other mutation route: exactly one `application/json` Content-Type, a body of
at most 4096 bytes of valid UTF-8, one flat object with exactly those two keys (no
unknown or duplicate key, no null, no nested value), each value a canonical
decimal integer within the `integer` column (2147483647 at most, so no sign, no
fraction, no exponent, no leading zero and no quoted number), a single same-origin
`Origin`, a `Sec-Fetch-Site` that is absent or `same-origin`, and the session's
`X-CSRF-Token`. A body outside that grammar and a negative value are 400
`invalid_request`; a query string is 400 on both methods, not even an empty `?`
is part of this contract. Refusals leave the stored pair untouched.

A committed `PUT` answers 200 with the pair the database holds, read back inside
the same transaction, and publishes the `inventory` realtime scope, so a
threshold change reaches the filter and the panel counter without a reload. A
restatement of the same two numbers answers 200 and publishes nothing. The pair
is replaced, never deleted: the database refuses a `DELETE` and a `TRUNCATE`, and
the seeded row is the only one the table holds.

## Low stock counter

`GET /api/inventory/low-stock/counts` is the panel counter: the low stock of the
session's own assigned location, the same predicate `stock=low` applies there,
over both catalog kinds and with no search, brand or polarity. It follows the
transfers counter, so the counters travel as **decimal strings**, never as JSON
numbers, because they are PostgreSQL `bigint` counts:

```json
{"battery_count":"0","other_count":"2","total_count":"2"}
```

`total_count` is the sum of the two classes; the empty catalogue answers
`"0"` three times, and the three keys are always present. No query parameter
names a location: the counter counts the branch the account is assigned to, never
the tab the inventory screen is consulting, so it may differ from the
`total_variants` of a listing of another location.

Only `GET` exists (405 `method_not_allowed` with `Allow: GET` otherwise), the path
admits nothing below it (404 `not_found`), and it reads passively by construction:
whether or not the caller sends `X-Luson-Passive: 1`, the read never renews session
activity, and a malformed selector is 400 `invalid_request`. Any authenticated
session reads it; anonymous and invalid sessions are 401 `unauthenticated`; a
query string is 400 `invalid_request`, including one that attempts to name a
location.

## Failures of the two new contracts

Both contracts refuse a session whose password change is still pending exactly as
the listing and the metadata reads do: 403 `password_change_required`, judged
before the method, so the `PUT` of that session is refused as a 403 and never as a
405. Ambiguous spellings of either path (a doubled slash, a dot segment, a
backslash, a NUL, an encoded alias) are 404 `not_found` before the handler can
answer. Responses keep `Cache-Control: no-store` and
`X-Content-Type-Options: nosniff`, and a store that cannot answer is 503
`service_unavailable` without driver or connection details.

## Verify

Tests use fresh generated credentials and PostgreSQL 17.9 containers on the
explicit parent-owned active L03 network. Both `LUSON_TEST_NETWORK` and
`LUSON_TEST_NETWORK_MANIFEST` are mandatory. The helper checks manifest schema,
active status, exact name/ID/four ownership labels and freshly inspected Docker
metadata before each container. Relative manifest paths resolve from the
canonical repository root; absolute paths are accepted. No fallback or skip is
allowed, and a descriptor alone does not authorize network creation/lifecycle.

See [observed checks](../../../odd/evidence/login-inventory/l03-inventory-checks.md)
for commands, RED/GREEN, preservation and owned-container cleanup evidence.

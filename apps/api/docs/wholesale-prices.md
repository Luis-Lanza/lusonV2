# Wholesale price (Precio mayorista)

The wholesale price is the warehouse's own amount for **what a battery is sold for to a
business**: one amount per **sellable battery**, which is the `catalog_entries` row of
`kind = 'battery'` — the same unit the branch price list is keyed by — administered only
by the warehouse and stored beside the branch list in its own table, never inside it.
Because the unit is the battery, one amount covers **both polarities** of it: an L and an
R of the same battery can never hold different wholesale prices, because there is exactly
one row to hold them.

It is one amount and nothing else: there is **no floor and no suggested value**, and it is
never compared with any branch's `min_price` or `suggested_price` — «este precio lo
decidira el propio almacen». Money is a **canonical decimal string** end to end
(`"540.00"`), stored in `numeric(12,2)` and never parsed into a binary float.

The production first installation seeds a wholesale price for all 76 batteries from the
source sheet's `PRECIOS CLIENTES POR MAYOR` column (for example `TOYO NS40ZL` 40 Ah is
`540.00` and `TOYO NS60L` 45 Ah is `640.00`). Complementary products of `kind = 'other'`
never receive a wholesale price.

**The wholesale amount is never part of a branch-facing payload.** The counter catalogue
(`GET /api/sales/sellable`), the quote catalogue (`GET /api/proformas/catalog`) and the
branch price matrix (`GET /api/catalog/prices`) publish a branch's pair and nothing of
this list, and this surface is a separate collection on purpose: the parsers of the
branch matrix validate their key set exactly, so the amount cannot travel there even by
accident, and a branch session cannot ask for it at all.

## Authorization

Only the warehouse administrator reads and writes this collection: the authenticated
identity must be account `1` assigned to location `1` with a completed password change.
The store also verifies the `auth_accounts` binding (`id` plus `location_id`) before
touching any row, and the database refuses an amount written by any other account, so the
authority is enforced twice.

A branch session receives exactly **the refusal the branch price list already gives it** —
`403 forbidden` — on the read and on the write. There is no second guard, no role, no flag
and no new message for it.

Authority always comes from the session. The request body never carries an actor, a
location, a branch or a display name.

## Routes

| Route | Method | Result |
|---|---|---|
| `/api/catalog/wholesale-prices` | GET | 200 with one page of batteries and their amount |
| `/api/catalog/wholesale-prices` | PUT | 200 with the battery and the amount it now holds |

No other method is served (`405 method_not_allowed`, `Allow: GET, PUT`). The write
requires the usual same-origin session cookie, `Origin`, `Sec-Fetch-Site: same-origin`
and `X-CSRF-Token`; the read requires the session only. A query string on the write is
rejected.

The path is not shared with `/api/catalog/prices`: an unknown path below the collection is
`404 not_found` as JSON, and an ambiguous path is refused before it can be cleaned or
redirected — a doubled slash, a `.` or `..` segment, a backslash, a NUL or an encoded alias
(`%77holesale-prices`) is `404 not_found`. There is no path parameter in this contract.

## Read: the wholesale list

```
GET /api/catalog/wholesale-prices?search=&brand=&capacity=&page=&page_size=
```

| Parameter | Meaning |
|---|---|
| `search` | A literal substring (case-insensitive) of the brand or the model, at most `128` characters. A `%` or `_` in the operator's own words never becomes a SQL wildcard |
| `brand` | An exact brand filter |
| `capacity` | An exact catalogue capacity (`"35"`, `"6.5"`), validated as a catalogue decimal, so `6,5` or `abc` is `400 invalid_request` |
| `page` | A canonical integer from 1 to 1000000, default 1 |
| `page_size` | One of `10`, `25`, `50` or `100`, default 10 |

One page is **always the battery kind**, so there is no `kind` parameter: the amount
belongs to a sellable battery and to nothing else. There is no `polarity` parameter either
(the amount is the battery's) and no `branch` parameter (a branch never reads this list).
All three are unknown keys and rejected.

The query is token-exact: repeated parameters, unknown keys, empty values, a bare `?` and
non-canonical integers (`01`, `+1`, `1e3`, `1.0`, `%31`) are `400 invalid_request`.
Parameter order is irrelevant and the free text is percent-decoded once.

```json
{"rows":[{"kind":"battery","catalog_entry_id":1,"brand":"TOYO","model":"NS40ZL",
  "capacity_ah":"40","polarities":["L","R"],"cells":["B4","C4","D4"],
  "wholesale_price":{"price":"540.00","updated_at":"2026-11-04T10:00:00Z",
   "updated_by_account_id":1,"updated_by_display_name":""}},
  {"kind":"battery","catalog_entry_id":2,"brand":"TOYO","model":"NS60L",
   "capacity_ah":"45","polarities":["L","R"],"cells":["B4","C5","D5"],
   "wholesale_price":{"price":"640.00","updated_at":"2026-11-04T10:00:00Z",
   "updated_by_account_id":1,"updated_by_display_name":""}}],
 "page":1,"page_size":10,"total":76}
```

| Field | Meaning |
|---|---|
| `rows` | One page of active batteries, in `catalog_entry_id` order |
| `page`, `page_size` | The admitted page |
| `total` | Every active battery matching the filters, independent of the page |

A row is the catalogue identity the price matrix publishes for the same battery, so the
two reads line up row by row:

| Field | Meaning |
|---|---|
| `kind` | Always `battery`: what is sold wholesale is a battery and nothing else |
| `catalog_entry_id` | The battery: brand + model + capacity |
| `brand`, `model` | Catalogue entry brand and model |
| `capacity_ah` | Canonical catalogue capacity as a string (`"35"`, `"6.5"`), never a float |
| `polarities` | The polarities that exist for this battery, ascending (`["L","R"]`) |
| `cells` | The three source cells of the catalogue entry; `[]` for a battery created after the seed |
| `wholesale_price` | The amount, or a JSON `null` when the warehouse has set none |

The amount is:

| Field | Meaning |
|---|---|
| `price` | Canonical amount with two decimals |
| `updated_at` | RFC3339 in UTC: when this amount was last written |
| `updated_by_account_id` | The account that wrote it |
| `updated_by_display_name` | That account's display name, empty when the account has none |

A battery **without** a wholesale amount is reported as `"wholesale_price": null`. It is
never reported as `"0.00"` and never omitted: the absence is a fact the screen shows («sin
precio»), because a battery without a wholesale price is not sellable wholesale.

This list carries **no branch pair**: a `prices` array, a `min_price`, a `suggested_price`
and a `branch_location_id` are not part of it. A branch price and the wholesale price are
two independent lists, which is why one write can never rewrite the other.

## Write: one amount for one battery

```
PUT /api/catalog/wholesale-prices
```

### Request

```json
{"catalog_entry_id":1,"price":"96000"}
```

* `catalog_entry_id` is a canonical positive integer of an **existing, active battery**.
  Anything else — an other product, a retired battery, an unknown id — is
  `400 invalid_request`, and nothing is written.
* `price` is a JSON **string** holding a positive decimal amount with at most two
  decimals. It is canonicalized to exactly two decimals (`"96000"` → `"96000.00"`,
  `"96000.5"` → `"96000.50"`). A JSON **number** where the amount belongs, a negative
  amount, a zero, an exponent, a grouped or padded spelling and more than two decimals are
  all `400 invalid_request`.
* Decoding is token-exact: unknown keys (`actor_id`, `location_id`, `branch_ids`,
  `min_price`, `suggested_price`, …), duplicate keys (including escaped-equivalent
  spellings), wrong types, trailing input and bodies above 4 KiB are rejected.

### Success

```json
{"catalog_entry_id":1,"price":"96000.00"}
```

### Semantics

* **Idempotent by construction.** The key is the battery, so writing the same amount twice
  is the same row, and writing another amount replaces it in place: the amounts, the
  account and `updated_at` of the same row change.
* **Replaced, never deleted.** This contract has **no delete path**: no method, no key and
  no body removes an amount, because a wholesale price is replaced and never deleted (the
  table's deletion guard is the database's own rule). The screens express the destination
  model by simply *not calling* this write: ticking «Ventas por mayor» calls it, and
  unticking means untouched — exactly as an unticked branch is not touched.
* **One battery, no branches.** There is no branch list, no floor, no suggested price and
  no «apply to N»: one write is one amount, and a later write can change it freely.
* The writing account is always the session identity.

### Failures

| Status | Code | Meaning |
|---|---|---|
| 400 | `invalid_request` | The named entry is not a battery, is retired or does not exist; a non-canonical or non-positive amount; a JSON number where the amount belongs; an unknown, missing or duplicate key; trailing input; a body above 4 KiB; a bad query; a query string on the write |
| 401 | `unauthenticated` | No session |
| 403 | `forbidden` | The caller is not the warehouse administrator, or the mutation guard failed |
| 404 | `not_found` | Any path below the collection, or an ambiguous or aliased path |
| 405 | `method_not_allowed` | Any method other than `GET` or `PUT` |
| 503 | `service_unavailable` | Pool, database, or any unmapped failure |

Failures never leak driver, SQL, or configuration details; only the database's own
rejection is trusted. A refused request writes nothing, which the tests assert by
comparing the stored `wholesale_prices` rows before and after.

## The code map

Migration `088` opens the `LM` SQLSTATE family for this vertical. Every code it can raise
on this surface is published here as one wire cause, reusing the product's existing
vocabulary rather than inventing a parallel one:

| SQLSTATE | Database rule | Wire answer |
|---|---|---|
| `LM001` | A wholesale price belongs to a battery | `400 invalid_request` |
| `LM002` | A wholesale price belongs to an active battery | `400 invalid_request` |
| `LM003` | Wholesale prices are replaced, never deleted | not reachable through this API: no route, method or key deletes an amount. The guard stays the database's own rule and refuses a `DELETE` or a `TRUNCATE` of the table |
| `LM004` | A wholesale price is administered by the warehouse administrator | `403 forbidden`, exactly the refusal the branch price list gives a non-warehouse account — never a new message |

`LM001` and `LM002` share the public answer because the client can act on neither
differently: an entry that is not a battery, a battery that was retired and an id that does
not exist are all "the target of this write is not a sellable battery", and nothing was
written.

## Database invariants

This contract owns one table:

| Table | Shape |
|---|---|
| `wholesale_prices` | `catalog_entry_id` primary key, `price numeric(12,2) > 0`, `updated_by_account_id`, `updated_at` |

The primary key **is** the rule that the two polarities of a battery cannot diverge:
there is one row per battery, so an L amount and an R amount cannot exist. The table
carries **no location column**, so it is not branch-scoped at all and a branch-scoped read
cannot reach the amount even by accident.

`admit_wholesale_price()` runs on `INSERT` **and** on `UPDATE`, so:

* only a catalogue entry of `kind = 'battery'` receives an amount (`LM001`);
* only a battery that is still active receives one, so a battery retired between two
  writes cannot be priced again (`LM002`);
* only account `1` at location `1` writes one (`LM004`), which is the session predicate the
  store already applies, decided a second time by the row it is about to write.

`reject_wholesale_price_deletion()` refuses `DELETE` and `TRUNCATE` (`LM003`): the stored
amount is the record of what the warehouse was selling at, and an issued sale must be able
to say which amount it was issued with.

The amount is `numeric(12,2)` and cannot be `NaN`, so a non-finite value is rejected by
the schema itself.

## Realtime

This domain adds no realtime scope and no notification code. The wholesale list is re-read
on navigation, so the existing `realtime_revisions` scope set is untouched.

## Wiring

The wholesale collection mounts with the branch price list, on the handler the stock entry
factory already returns:

```go
api, err := httpapi.NewWithStockEntries(service, cfg, inventoryStore, transferStore,
    stockEntryStore, broker, stockAdjustmentStore)
api, err = httpapi.NewWithBranchPrices(api, service, cfg, pricing.New(pool))
```

`NewWithBranchPrices` serves both price collections, so no caller wires a second
constructor and the store keeps its own contract untouched. Without the store neither
collection is registered (`404`), exactly like ingress on the legacy factories, and every
request outside `/api/catalog/prices` and `/api/catalog/wholesale-prices` is forwarded to
the composed handler unchanged.

The wholesale price is also not the sale's price: a wholesale sale **copies** the stored
amount into its own line when it is issued and leaves it frozen there, so a later change
here never rewrites an issued sale.

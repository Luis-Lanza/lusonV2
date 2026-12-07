# Auditoría de despachos (Warehouse transfer audit)

One list of **every transfer of every branch**, in every state, for the warehouse administrator,
**read-only**: no line here approves, dispatches, receives or cancels anything. The warehouse audits
the cycle and takes no part in it; its only action is downloading the dispatch acta, which the acta
route already serves and which this route never decides.

The list is the complement of the branches' own transfer list: `GET /api/transfers` answers a
participant, so a transfer between two **other** branches is invisible to the warehouse there — and
that is exactly the row this audit publishes. Filters narrow the same universe; the totals and the
page describe only the filtered set.

## Authorization

The identity must be the completed **warehouse administrator**: account `1`, location `1`
(`Almacén`), password already changed. The gate is the same `Service.Administrator` the ledger uses,
and it is applied *before* the method and the query, so a branch learns nothing about this contract.

| Actor | Result |
|---|---|
| Warehouse administrator (account `1`, location `1`, password changed) | admitted |
| Branch account | `403 forbidden` |
| Session that must still change its password | `403 forbidden` |
| No session | `401 unauthenticated` |

**A branch is refused exactly what `GET /api/ledger` refuses it today**: the same status code and
the same body, `403 {"error":"forbidden"}`. There is one permission — the warehouse's — so there is
one refusal, and a new route must never invent a second code for the same missing authority. That is
why this contract deliberately does not publish a code of its own, and why a branch cannot tell the
two surfaces apart by their refusals.

This is the risk of the delivery, and it is closed by construction rather than by convention: the
gate is the administration's own passive check, its refusal writer is the administration's own, and
a test drives both routes with the same three actors and compares the pairs instead of describing
them.

## The endpoint

```
GET /api/warehouse/transfers
```

Only `GET` is admitted; every other method answers `405 method_not_allowed` with `Allow: GET`. The
route has **no mutation surface at all**: it writes no row, moves no stock and takes no lifecycle
transition. It is additive and warehouse-only — no branch permission changes, and nothing the
participant list or the acta route already answers is touched.

The wrapper owns one literal — `/api/warehouse/transfers` and nothing else — so no other route
changes owner. A spelling that would clean into that literal (a trailing slash, a doubled slash, a
`.` segment, a backslash, a NUL or an encoded alias of the same bytes) is `404 not_found` and never a
cleaned path that reaches the handler.

## The universe

Every transfer the installation holds, between any two locations — the warehouse included — in every
state of the closed vocabulary:

`pending`, `approved`, `rejected`, `in_transit`, `received`, `cancelled`.

A transfer the warehouse is **not a party to** is listed like any other, with both of its branches
and their names. A branch created after this delivery appears with no code change.

## Query parameters

Every parameter is optional and every value is judged. An unknown key, a repeated key, an empty
value, a bare separator or a value outside the closed vocabularies below is `400 invalid_request`:
a typo is refused instead of silently ignored, which is the discipline the neighbouring ledger read
already states.

| Parameter | Default | Values | Refusals |
|---|---|---|---|
| `status` | `all` | `all`, `pending`, `approved`, `rejected`, `in_transit`, `received`, `cancelled` | `400` for any other word, including another case |
| `origin` | `all` | absent or `all`: every origin · `<id>`: that origin location, the warehouse included | `400` for anything that is not a canonical id, for `0`, for a padded or signed spelling and for an id beyond the column |
| `destination` | `all` | absent or `all`: every destination · `<id>`: that destination location, the warehouse included | same as `origin` |
| `created_from` | open | a calendar day, `YYYY-MM-DD`, in the Bolivia calendar | `400` for any other spelling, for an instant instead of a day, and for a date the calendar does not hold (`2026-02-30`) |
| `created_until` | open | a calendar day, `YYYY-MM-DD`, in the Bolivia calendar | same as `created_from`, and `400` for a range that is inverted or empty |
| `page` | `1` | `1` … `1000000` | `400` outside that range |
| `page_size` | `25` | `10`, `25`, `50` | `400` for any other size |

Either day may be stated alone, and an absent end stays open. An origin or destination id that names
no location is not an error: it filters to nothing, because the filter is a value and not a
reference — the same reading the participant list applies to its own query.

`status` and the page defaults are the participant list's own (`GET /api/transfers`), so the two
lists page and count the same way.

## The date range

The range filters the transfer's **creation** date, never its dispatch date. The universe includes
the transfers that were never dispatched, and creation is the only date every row of it has; the
dispatch date is published as a column and is not a term of any filter.

Both typed days are **whole Bolivia calendar days** and both are **inclusive**:

| Typed range | Half-open window read |
|---|---|
| `created_from=2026-12-01&created_until=2026-12-07` | `[2026-12-01T00:00:00-04:00, 2026-12-08T00:00:00-04:00)` |
| `created_from=2026-12-01&created_until=2026-12-01` | `[2026-12-01T00:00:00-04:00, 2026-12-02T00:00:00-04:00)` |
| `created_from=2026-12-08` | `[2026-12-08T00:00:00-04:00, open)` |
| `created_until=2026-12-01` | `(open, 2026-12-02T00:00:00-04:00)` |

Half-open is what makes two adjacent days tile a timeline without counting a transfer twice, and it
is what lets a transfer created at 23:59 Bolivia belong to the day it was created instead of to the
next one. A window composed in UTC of the same dates is a **different** window, and it excludes the
first and the last day's edges: the rule here is Bolivia's calendar, not the server's.

Bolivia's offset is written as a **fixed offset** (`-04:00`) and never looked up by name, exactly as
the ledger states it: the production image is built `FROM scratch` and carries no tzdata, so a named
zone would work on a developer's machine and fail exactly where it matters. The country has not
observed daylight saving since 1932, so one offset is the whole rule.

## The answer

```json
{
  "page": 1,
  "page_size": 25,
  "status": "all",
  "total_count": "41",
  "records": [
    {"id": "37", "reference": "TR-037", "kind": "request_stock", "status": "in_transit",
     "origin_location_id": 3, "origin_location_name": "Sucursal B",
     "destination_location_id": 2, "destination_location_name": "Sucursal A",
     "created_at": "2026-12-07T15:04:05Z", "dispatched_at": "2026-12-07T18:12:00Z",
     "line_count": "2", "units": "3"},
    {"id": "36", "reference": "TR-036", "kind": "request_stock", "status": "pending",
     "origin_location_id": 1, "origin_location_name": "Almacén",
     "destination_location_id": 2, "destination_location_name": "Sucursal A",
     "created_at": "2026-12-07T14:30:00Z",
     "line_count": "1", "units": "1"}
  ]
}
```

`status` repeats the state the filter applied, so a screen never has to remember what it asked for.
`total_count` is the count of the **whole filtered set**, independent of the page: an empty page
beyond the last one still states how many transfers matched.

### The facts of a row

| Fact | Meaning |
|---|---|
| `id`, `reference` | the transfer's identity, as decimal text and as `TR-<id>` — the same pair the participant DTOs publish |
| `kind` | `request_stock`, `send_to_warehouse` or `direct_shipment` |
| `status` | one token of the `status` filter |
| `origin_location_id`, `origin_location_name` | where it travels from, with the name the location reads today |
| `destination_location_id`, `destination_location_name` | where it travels to, with its name |
| `created_at` | when it was created, as a `Z` instant in RFC3339 with nanoseconds — the format the transfer DTOs use |
| `dispatched_at` | when it was dispatched: **present exactly when it was**, and absent (never `null`) for a transfer that was never dispatched, exactly like the participant DTO |
| `line_count`, `units` | the number of distinct lines and the total units it carries, as decimal text like every other bigint of this API |

### The acta is not decided here

A row publishes the two facts the acta rule reads — `status` and `dispatched_at` — and **decides
nothing** about the paper. There is deliberately no `acta_available` (or similarly named) boolean on
the wire: `GET /api/transfers/{id}/dispatch-act.pdf` stays the only authority on whether an acta
exists and whether it can be downloaded, so the two surfaces can never disagree about it.

## Order and paging

Most recent first by **creation**, and the identity breaks a tie:

```sql
ORDER BY r.created_at DESC, r.id DESC
```

Paged like `GET /api/transfers`: `page` starts at `1`, `page_size` is `10`, `25` or `50` and starts
at `25`, and both are refused outside their contract. The page and the total are read from the same
filtered set, so the count a screen prints always describes the list it is printing.

## Read-only

This route is the warehouse's audit of a cycle it does not take part in:

- it does **not** approve, dispatch, receive or cancel a transfer, and it adds no mutation for the
  warehouse;
- it does not reserve, consume or release stock, and it writes no balance;
- it does not print, serve or mark the acta — the acta route does that;
- it does not change any branch permission, and it does not change `GET /api/transfers` or any other
  existing contract.

It is one read of a snapshot: the total and the page are read from the same repeatable-read,
read-only view, so the answer describes one instant of the installation and never a set assembled
from two.

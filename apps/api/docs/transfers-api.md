# Create transfers and read private outcomes

Authenticated branches can create immutable Pending requests. The assigned
warehouse can create an authorized, reserved `direct_shipment` to either branch.
Only physical origin and destination can read either kind. A branch
`request_stock` to the Almacén (origin location 1) reserves its stock at request
creation while still Pending; every other branch Pending direction
(`send_to_warehouse` and branch-to-branch `request_stock`) does **not** reserve
or change stock at creation and instead reserves at approval. This read API
also exposes persisted Approved/Rejected/In-transit/Received/Cancelled outcomes
and guarded whole-request approval, rejection, origin-only dispatch,
destination-only receipt and creator-only cancellation before dispatch.
Received-line discrepancies are resolved through the unified reconciliation
workflow. The retired count, restitution and dispatch audit HTTP surfaces stay
only as historical evidence. Direct-shipment UI is a separate unit.
Cancellation UI and human acceptance remain separate delivery steps.

## Personal authorship

Detail and full-transfer mutation responses may additionally contain `activity`:
immutable personal actor/name/location/time snapshots for new authenticated
operations. Lists deliberately omit this growing history. Workflow mutation and
history DTOs retain their existing exact schemas; their personal attribution is
available through the participant-private transfer detail. Missing activity means
no personal evidence, never a user inferred from the current location assignment.
See [personal transfer activity](personal-transfer-activity.md) for the exact
schema, action labels, replay, legacy and transaction guarantees.

## Quick path

1. Establish a session through the existing same-origin authentication API.
2. Read its CSRF token from `GET /api/auth/session`.
3. POST one complete cart with that session cookie, Origin and CSRF header.
4. Read the returned full record, a participant-scoped status page or counts.

The server explicitly composes `NewWithTransfers(service, cfg, inventoryStore,
transferStore)`. It returns `(http.Handler, error)`, rejects required nil pointers
and inconsistent authentication configuration, and expects initialized
services/stores. Configuration follows `config.ParseAuth`; HTTP is limited to
explicit loopback trial endpoints. Production configuration and TLS loading
remain enforced by server startup. Store/pool availability failures return 503.
Legacy `New(service, cfg, stores ...*inventory.Store)` keeps its signature and
never registers transfers: those routes remain 404 for legacy callers.

## Routes and authorization

| Route | Methods | Result |
|---|---|---|
| `/api/transfers` | GET | Participant-scoped page for the selected status |
| `/api/transfers` | POST | 201 new branch Pending or authorized direct shipment; 200 identical creation replay of the current outcome |
| `/api/transfers/{id}` | GET | Full participant record; missing/inaccessible both 404 |
| `/api/transfers/counts` | GET | Private Pending total and location-owned workflow action count |
| `/api/transfers/{id}/approve` | POST | Full persisted Approved outcome |
| `/api/transfers/{id}/reject` | POST | Full persisted Rejected outcome |
| `/api/transfers/{id}/dispatch` | POST | Origin-only current persisted dispatch outcome |
| `/api/transfers/{id}/receive` | POST | Destination-only current persisted receipt outcome |
| `/api/transfers/{id}/cancel` | POST | Creator-only persisted Cancelled outcome before dispatch |
| `/api/transfers/{id}/unified-reconciliations` | GET | Participant-private original/current/history reconciliation snapshot |
| `/api/transfers/{id}/unified-reconciliations/propose` | POST | Immutable persisted reconciliation proposal operation, 200 first/replay |
| `/api/transfers/{id}/unified-reconciliations/accept` | POST | Immutable persisted reconciliation acceptance operation, 200 first/replay |
| `/api/transfers/{id}/unified-reconciliations/reject` | POST | Immutable persisted reconciliation rejection operation, 200 first/replay |

The warehouse's read-only audit of **every** transfer of the installation — including the ones it is
not a party to — lives on its own warehouse-only route, `GET /api/warehouse/transfers`, never here:
see [warehouse dispatch audit](warehouse-transfer-audit.md) for its guard, filters and answer.

Unsupported methods return 405 with exact `Allow: GET, POST` for the collection
and `Allow: GET` for numeric detail and the exact static counts route. HEAD is
not implicitly enabled; `/api/transfers/counts/` is not an alias.
Text-only detail segments (including operation names), trailing-slash paths and
unknown operation segments are 404 routes. Approval, rejection, dispatch, receipt and cancellation are exact
POST-only routes with `Allow: POST`; trailing/extra segments are not aliases. Digit-containing malformed detail segments
(e.g. `0`, `01`, `-1`, `1.0`, overflowing int64) return 400 after authentication.
Detail IDs must be canonical positive int64 decimal strings. Encoded path aliases
are rejected 400; unsafe dot/double-slash paths are rejected 404 without redirects.
The existing outer static dispatcher retains its own unsafe-path guards. API
paths never fall back to the public index.

Every defined request authenticates through the existing session identity lookup,
not caller identity fields or a consulted inventory location. Duplicate session
cookies return 400; absent, malformed, revoked or stale-authority sessions return 401.
Existing collection/detail reads retain the explicit passive-header policy.
Counts is inherently passive: it reuses inventory identity validation with
non-touching session lookup even without `X-Luson-Passive: 1`. An explicit
selector must still be exactly one `1`; malformed/duplicate selectors are 400.
Counts never calls touching Current or writes cookies or session activity.
Responses retain `Cache-Control: no-store` and
`X-Content-Type-Options: nosniff`, with no permissive CORS.

## Strict creation body

```json
{
  "kind": "request_stock",
  "counterparty_location_id": 3,
  "retry_key": "opaque-client-key-0001",
  "items": [{ "variant_id": 1, "quantity": "2" }]
}
```

| Field | Contract |
|---|---|
| `kind` | Exact `request_stock`, `send_to_warehouse` or `direct_shipment` |
| `counterparty_location_id` | Canonical integer JSON token 1–32767; direction validated against actor |
| `retry_key` | Opaque ASCII `[A-Za-z0-9_-]{16,128}`, actor-scoped |
| `items` | 1–190 objects, one line per variant; duplicates rejected |
| `items[].variant_id` | Canonical positive integer JSON token through 2147483647; must exist in the catalogue |
| `items[].quantity` | Canonical positive decimal **string** through 9223372036854775807 |

All four root fields and both item fields are required. Input is at most 64 KiB,
valid UTF-8, exactly one JSON object, with optional surrounding whitespace.
Content-Type must be a single `application/json` header; only optional
`charset=utf-8` is accepted (charset case-insensitive), without duplicate
parameters or dangling separators. Unknown, duplicate,
escaped-equivalent duplicate, casefold, null and trailing fields/data are
rejected. Numeric strings are not ID tokens; numeric quantities, floats,
exponents, signs, padding, zero and overflow are rejected. POST and detail accept
no query parameters, including an explicit empty query marker.

POST reuses the existing mutation guard: exactly one matching Origin and one
session-derived `X-CSRF-Token`; FetchSite may be absent but, when supplied, must
be exactly one `same-origin` value. Prelogin authority cannot substitute for an
authenticated session. The server derives creator, physical direction and
approver. Requesting stock makes counterparty the origin/approver and creator
the destination. Sending to warehouse requires counterparty 1, makes creator
the origin and warehouse the destination/approver.

All selected physical-origin stock must suffice. Same actor/key/canonical cart
replays the original immutable record even if current availability changes;
reordered lines are equivalent. Changed payload with the same actor/key is 409.
Independent actors may reuse a key. References remain globally generated,
continue beyond 999 and may have rollback gaps. No client reference is accepted.

## One catalogue kind per document

The catalogue holds operational entries of two kinds — batteries and other
products — and every transfer line names one variant of either. A transfer
document carries **one** kind: the kind is chosen before the catalogue appears
and it is derived from the document's own lines on every read, never stored. A
body whose lines name variants of both kinds is refused whole as
`400 invalid_request` and writes nothing, exactly like any other invalid body: no
header, no line, no reservation, no balance change. A document of either kind
alone is admitted unchanged, and creation replay by actor/retry key/payload
fingerprint keeps answering the original document rather than re-judging it.

Nothing about stock changes with the kind. A branch `request_stock` to the
Almacén reserves at request creation; every other pending direction reserves at
approval; direct shipment reserves at creation. Dispatch deducts, receipt
credits, cancellation/rejection release the owned hold or reservation, and count
corrections and restitution each apply to `(location, variant)` only. The origin
availability check keeps its existing predicate — it filters a retired entry —
and there is no special zero-stock rule for a product: a non-hold approval
refuses a shortage exactly the way it refuses an empty battery.

## Direct warehouse creation

Use the same POST route and strict four-field body with `kind: "direct_shipment"`
and `counterparty_location_id: 2` or `3`. Only assigned warehouse account/location
1 may create this kind. A valid direct-kind request by either branch is 403;
warehouse/self or unknown destinations are 400. Selected inventory locations
never grant creation authority. Server participant, status, timestamp, decision
and allocation fields are not accepted in the request body.

A 201 response is already `approved`: here that internal state means **authorized
and reserved at creation**, not a later human approval. Creator, origin and
approver are warehouse 1; destination is the selected branch. Persisted
`decision_location_id` is 1 and `decided_at` equals `created_at`. Clients must
label this history as creation-time authorization/reservation, not invent a
subsequent approval event. Direct shipments never enter Pending or Rejected.

Creation atomically reserves the complete immutable cart, adding each quantity
to warehouse `reserved` and subtracting it from `available`; no `existing` stock
changes and no destination stock is credited. Each item owns one exact active
allocation. Existing unrelated holds survive. Whole-cart shortage returns 409
`insufficient_stock`; any later write or commit failure rolls everything back.
The transaction serializes actor/key first, checks canonical current-state replay
before stock, then takes the lifecycle integrity lock before sorted balance locks.
Migration 010 preserves existing immutable and deferred full-coverage guards.

Warehouse dispatch consumes the reservation and physical stock; the destination
then records the existing immutable receipt. Before dispatch, warehouse creator
cancellation releases only these reservations and retains the creation-time
authorization metadata. Cancellation cannot reverse dispatch. Approve/reject do
not represent actions or successful retries for this kind: warehouse gets 409
`decision_conflict`, destination gets 403, and a nonparticipant gets 404.
Existing branch-request approval retry semantics remain unchanged.

Reordered same-key/same-payload creation replay returns 200 and the **current**
persisted Approved, Cancelled, In-transit or Received record, without stock
revalidation or another reservation. Changed payload remains 409 `retry_conflict`.
Read/detail/status pages share participant privacy. Initial counts are zero
Pending and one warehouse dispatch action; the destination has no approval action.

Successful committed creation emits existing inventory hints and transfer hints
for warehouse and destination. The unrelated branch receives only the existing
global inventory hint, not shipment identity/history. Hints require authorized
refetch; rollback, failed commit, reads and identical replay emit no mutation hint.
No endpoint, response version, client-supplied authorization or automatic dispatch
is introduced. UI delivery, deployment and human acceptance remain separate.

## Whole-request decisions

For branch-created requests, the persisted approver, not the consulted inventory location, may perform:

```http
POST /api/transfers/123/approve
Content-Type: application/json
Origin: <configured same origin>
X-CSRF-Token: <session-derived token>

{}
```

Rejection uses `/api/transfers/123/reject` with the same empty body. Warehouse
assignment is eligible when it is the persisted approver. There is no reason,
new retry key, item selection, actor override or allocation DTO in either input.
The decision covers every original immutable item; it is not partial approval.

Decision body framing is deliberately narrow:

- One required empty JSON object, with optional surrounding whitespace.
- One `application/json` Content-Type; optional UTF-8 charset only.
- No duplicate parameters, dangling separators or duplicate Content-Type headers.
- Valid UTF-8, at most 64 KiB including whitespace.
- Arrays, null, absent bodies, trailing objects/scalars and every key are invalid.
- Escaped keys and duplicate keys are invalid too; no field is admitted.

Admission order is outer path safety, exact POST method, authenticated identity,
unique optional same-origin FetchSite, Origin/CSRF mutation guard, no query,
canonical positive int64 ID and strict body, then the domain operation. An empty
query marker `?` is also forbidden. Invalid identity/guards take precedence over
malformed IDs or bodies. POST always calls touching Current, never passive Peek,
even when a passive-read header is supplied. No caller-provided actor is used.

First success and same-action retries return 200 with the complete validated
persisted transfer record. Original reference, creation time, items and quantities
are retained. Decision actor and UTC timestamp come from the persisted server
outcome, not the request. A decision response does not require Location.

For a Pending branch `request_stock` to the Almacén, creation already atomically
checked availability and reserved the complete cart under the shared advisory and
ascending row locks, inserting one exact active allocation per item while the
request stayed Pending. Approval verifies that existing complete active allocation
set (failing closed if any item is missing, released or mismatched), does not
re-read availability as new demand, does not increase `reserved` again and does
not insert a second allocation, then transitions the request to Approved. For
every other pending direction approval atomically rechecks all physical-origin
availability and reserves all items with one exact request-owned allocation set.
Neither approval path deducts physical stock or increases destination
availability. Rejection closes Pending without changing inventory or allocations
for other directions; rejecting a Pending `request_stock` to the Almacén releases
its creation hold (origin `reserved` lowered, own allocations marked
`released_at` equal to `decided_at`, no physical stock movement). Any failed
transaction rolls back the whole request; later-item shortage cannot leave earlier
reservations behind.

An already-completed same-action request returns the current persisted outcome
without rechecking stock or emitting another change. After dispatch, authorized
approval retries return the current In-transit or Received outcome without reserving again; rejection is a
409 `decision_conflict`. Opposite action is 409
`decision_conflict`, distinct from original-creation `retry_conflict`. Shortage
is 409 `insufficient_stock`; missing/foreign is 404 `not_found`; a visible
participant who is not the approver gets 403 `forbidden`. Backend/context failures
are sanitized 503 `service_unavailable`, never driver text or partial metadata.

A lost decision response is recovered by an authorized GET of the same ID.
Do not invent a new creation key to recover a decision. Original creation replay
continues to return the original terminal payload and original Location; changed
cart with the same key remains a creation retry conflict.

Committed invalidations are hints to refetch authorized detail, selected-status
list and Pending/action counts. They are not decision payloads or delivery
receipts. D2 delivers dispatch UI; receipt UI integration and separately admitted
human acceptance remain pending.

## Origin-only whole-request dispatch

```http
POST /api/transfers/123/dispatch
Content-Type: application/json
Origin: <configured same origin>
X-CSRF-Token: <session-derived token>

{}
```

Dispatch uses the same strict empty-object framing and authenticated mutation
admission order as decisions. No actor, item quantities, retry key or consulted
inventory location is accepted. Only the persisted physical origin may dispatch,
including a warehouse origin. For `send_to_warehouse`, the branch origin dispatches;
warehouse approval does not grant warehouse dispatch authority.

Approved → `in_transit` consumes every immutable request-owned allocation and
atomically deducts its quantity from both source `existing` and `reserved`.
Unreserved availability is unchanged; other allocations and independent holds
survive. Destination balances receive no credit. Items, participants, creation
identity and approval actor/time remain unchanged. Allocation history stays
internal, marked consumed rather than deleted.

First success and authorized retries return 200 with the complete current
persisted record. Dispatch adds `dispatch_location_id`, an integer matching the
origin, and `dispatched_at`, a server-derived canonical UTC RFC3339Nano timestamp
not earlier than `decided_at`. Both fields are omitted before dispatch, never null.
Decision fields remain present. IDs and quantities keep their decimal-string
encoding. No new response retry key, allocation DTO or Location requirement is
introduced.

Pending/Rejected dispatch is 409 `decision_conflict`. A visible destination actor
gets 403 `forbidden`; missing/foreign records are indistinguishable 404
`not_found`. Standard framing, authentication, method and backend errors retain
their existing mappings. A retry never deducts stock twice. Authorized approval
retry after dispatch returns the current In-transit record without reserving;
rejection after dispatch returns 409, not unavailable.

Recover an uncertain result through participant `GET /api/transfers/{id}`.
Identical original creation replay and `status=in_transit` participant pages also
return the complete persisted outcome. Do not invent a new creation key. Clients
must explicitly handle uncertainty rather than silently replay mutations.

Existing commit-only inventory and participant transfer invalidations are reused.
Rollback, recovery reads and mutation-free retries emit no new mutation hints.
Workflow action counters now include origin-owned Approved dispatches and
destination-owned In-transit receipts. Cancelled contributes no action;
direct creation contributes a warehouse dispatch action, not a Pending approval.

## Creator-only cancellation before dispatch

`POST /api/transfers/{id}/cancel` requires the same strict empty JSON object,
Content-Type, session, Origin/CSRF, optional FetchSite, canonical ID and no-query
admission as decisions. No reason, retry key, actor, timestamp or item selection
is accepted. Only the original creator may cancel Pending or Approved, including
warehouse requests, branch proposals to warehouse and direct warehouse shipments. Visible noncreators get
403; missing/nonparticipant records both get 404. Authorization precedes retries
and lifecycle conflicts. Rejected, In-transit and Received return 409
`decision_conflict`; cancellation cannot reverse dispatch or receipt.

Success returns 200 with the complete immutable original record and `status`
`cancelled`, plus exactly `cancellation_location_id` (integer original creator)
and `cancelled_at` (server-derived canonical UTC RFC3339Nano). These keys are
omitted for other statuses, never null. Cancellation time is not earlier than
creation or original approval. Pending cancellation does not fabricate decision
metadata. Approved cancellation preserves the original `decision_location_id`
and `decided_at`. Neither carries dispatch or receipt metadata.

Pending cancellation of a branch `request_stock` to the Almacén releases its
creation-time hold (origin `reserved` lowered, own allocations marked
`released_at` equal to `cancelled_at`, no physical stock movement). Pending
cancellation of every other direction changes no inventory or allocation.
Approved cancellation atomically decrements only this request's reservations at
its physical origin; all physical `existing` stock, destination balances,
unrelated allocations and independent holds survive. Allocation rows remain
immutable history, marked `released_at` equal to `cancelled_at`, not deleted or
marked `consumed_at`. Active ownership requires both markers absent. SQL header
transitions own these effects and enforce complete ownership/coverage; partial
writes or failed commits roll back metadata, reservations and release markers
together.

An identical creator retry returns the same persisted cancellation read-only,
without checking current availability or emitting another hint. Participant GET,
`status=cancelled` pages and identical original creation replay return that same
current truth. Changed creation payload still conflicts. Authorized approve,
reject and dispatch calls on Cancelled deliberately return `decision_conflict`,
not a fabricated success or unavailable outcome. Recover a lost reply with an
explicit participant GET or identical POST retry; a still-Pending/Approved GET
alone does not prove that an uncertain POST failed. Do not silently replay.

Commit-only hints reuse existing participant transfer invalidations (refetch
selected-status detail/list and counts). Approved release also emits existing
inventory hints; so does Pending cancellation of a branch `request_stock` to the
Almacén, which releases its creation-time reservation. Pending cancellation of
every other direction emits none. Rollback, refused operations, GET and
duplicate retries emit no mutation hints. Cancelled is terminal and absent from
both Pending totals and required-action counts. Cancellation UI/recovery controls,
manual acceptance and native review are not established by this backend contract.

## Destination-only finalized receipt

```http
POST /api/transfers/123/receive
Content-Type: application/json
Origin: <configured same origin>
X-CSRF-Token: <session-derived token>

{"items":[{"variant_id":1,"actual_quantity":"0"},{"variant_id":2,"actual_quantity":"3"},{"variant_id":3,"actual_quantity":"7"}]}
```

Receipt follows the same authenticated mutation admission order as dispatch.
The root object has exactly `items`; every item has exactly `variant_id` and
`actual_quantity`. Variant IDs use the existing canonical positive integer JSON
token parser and must exist in the catalogue, which holds operational entries of
both kinds — a battery and an other product are received by the same rule, and
neither needs a brand. Actual quantities
are canonical decimal **strings** from `"0"` through `"9223372036854775807"`.
Unknown fields (including actor/time), duplicate keys/variants, missing fields,
trailing data, numeric quantities, signs, padding and exponent/float aliases are
400. The same single JSON Content-Type, UTF-8 and 64 KiB framing rules apply.
There is no smaller arbitrary line cap than catalog uniqueness.

Every sent variant must appear exactly once, including explicit zero actuals.
Unexpected catalog variants must have positive actuals. A total-zero actual
receipt is forbidden. Unexpected-only arrivals are allowed when all expected
lines explicitly report zero: all sent units become recorded shortages. Positive
actual existence is checked without summing across variants into int64.

Only the persisted physical destination may receive, including warehouse for
`send_to_warehouse`. Participant lookup precedes destination authorization, which
precedes retry/conflict handling. A visible origin is 403; foreign/missing is 404.
Pending/Approved/Rejected receipt is 409 `decision_conflict`.

First success transitions `in_transit` → `received` once. For each expected
variant, destination `existing` increases by `min(actual,sent)`; `reserved` is
unchanged. All additions are overflow-checked before any writes; overflow is 400
`invalid_request`. Shortage, excess and unexpected units are separate immutable
exceptions, not sale-available stock. No automatic return, loss booking or
exception-resolution action is performed.

Received records retain original `items`, approval and dispatch metadata and add:

- `receipt_location_id`: integer physical destination.
- `received_at`: server-derived UTC RFC3339Nano, not earlier than `dispatched_at`.
- `receipt.items`: sorted `variant_id` plus decimal-string `expected_quantity`,
  `actual_quantity`, `available_quantity` (historical receipts identified unexpected
  variants with expected zero; migration 019 rejects `expected_quantity <= 0`).
- `receipt.exceptions`: sorted `variant_id`, exact `kind` (`shortage`, `excess`,
  `unexpected`) and positive decimal-string `quantity`; empty is `[]`.

For example, if sent variants 1 and 2 each have quantity 1, the body above yields
receipt lines `(1,1,0,0)`, `(2,1,3,1)`, `(3,0,7,0)` in variant/expected/actual/available
order, with shortage 1, excess 2 and unexpected 7 respectively. Only variant 2
receives one inventory unit. No private retry fingerprint or creation XID is exposed.

An identical normalized payload (item/key order irrelevant) returns 200 with the
current persisted receipt, without stock writes or new events. Changed valid
actuals or line sets after finalization return 409 `retry_conflict`. Structurally
invalid payloads remain 400. Authorized approval and dispatch retries return the
current Received outcome read-only for branch-created requests. Direct shipments
allow dispatch retries but never approval retries. Authorized rejection returns
409 `decision_conflict`, never a fabricated 503.

GET, `status=received` participant pages and identical original creation replay
return the same full persisted outcome. Recover uncertainty through participant
GET of the same ID; clients must not silently replay uncertain mutations or create
a replacement key. Existing commit-only invalidations are reused: credited rows
produce inventory hints, and both participants receive transfer hints. An
unexpected-only receipt emits transfer hints only; rollback and retries emit none.

**R1 → R2 dependency:** the stopped D2 client still rejects `action_count >
pending_total` and uses approval-only copy. R2 must remove that decoder constraint,
admit Received/receipt metadata and update workflow labels. R1 does not inflate
Pending totals or introduce a versioned compatibility layer. Receipt UI, manual
smoke, native approval and commit are separate acceptance steps.

## Retired audit flows

The count-correction, restitution and dispatch-reconciliation HTTP surfaces are
retired: those routes are unregistered and answer the ordinary unknown-route 404,
and no handler remains that could mutate through them. The Go store mutation API
is gone with them: no `ProposeCount`, `DecideCount`, `ProposeRestitution`,
`DecideRestitution`, `ProposeDispatchReconciliation` or
`DecideDispatchReconciliation` store method is compiled into the product, so no
product path can write those workflows. Their tables and SQL writers
(`transfer_count_correct`, `transfer_restitute`, `transfer_dispatch_reconcile`)
and their history readers stay as historical evidence, and the unified
reconciliation snapshot exposes that evidence read-only. A test-only simulation
of the retired writers, `internal/transfers/legacy_writer_test.go`, keeps the
surviving setups able to produce genuine pre-unified history; being a `_test.go`
file it is never linked into a product binary. The surviving reconciliation
contract is documented in [unified reconciliation](unified-reconciliation.md),
with its [HTTP read](unified-reconciliation-http-read.md) and
[HTTP write](unified-reconciliation-http-write.md) companions.

## Administrative recovery of a stuck in-transit transfer

`in_transit` has no cancellation path and receipt is its only exit. Since
migration 019 every receipt line must describe a dispatched variant, so a
transfer whose physical arrival included a variant that was never dispatched
cannot be received by any participant and would stay in transit forever.

`cmd/transfer-recovery` is the minimal administrative recovery for that event.
It is a private CLI, not an HTTP route, not a UI flow and not a general
inventory adjustment:

- `--request-id` and `--received-at` (RFC3339) name the transfer and the
  observed arrival, `--receive VARIANT=QUANTITY` carries the ordinary observed
  actual for every dispatched variant, `--arrival VARIANT=QUANTITY` declares each
  physically received but never dispatched variant, and `--reason`/`--operator`
  are mandatory and recorded.
- Database configuration comes only from the existing private environment-file
  mechanism; no secret, credential or account is accepted as an argument.
- The command prints the persisted summary and then requires the typed request
  reference (`TR-<id>`) before writing. Refusal, a wrong answer or any failure
  writes nothing.

`transfers.Store.Recover` runs one transaction that requires the transfer to be
`in_transit`, records one `transfer_recovery_events` row per declared arrival and
then completes the receipt for the dispatched variants through the ordinary
receipt path, so the credited quantity is still `min(dispatched,observed)`. The
undispatched quantity reaches no balance at all. Every existing guard stays in
force: the participant receipt authorization, the immutable lifecycle
transition, the payload completeness check and the `expected_quantity > 0`
constraint of 019. The request's own `received_at` stays server derived;
`--received-at` is the observed arrival recorded as evidence.

`transfer_recovery_events` is append-only and keyed by `(request_id,variant_id)`
with `quantity > 0`, the reason, the operator label and the observed timestamp.
It is deliberately not `transfer_receipt_exceptions`: that table's foreign key to
`transfer_receipt_lines` would need exactly the zero-expected line 019 forbids.
Nothing in the table ever changes stock, so repeated or disputed correction still
belongs to the unified reconciliation workflow, never to this command.

## Full persisted outcomes and original replay

Approved/Rejected records add exactly two fields: `decision_location_id`, a
bounded integer matching the persisted approver, and `decided_at`, the persisted
server decision time encoded as canonical UTC RFC3339Nano. Both keys are omitted
for Pending, never emitted as null. Original fields, immutable items, exact
numeric strings and creation timestamps retain their previous encodings.

List, detail and identical original creation replay retain the same full business
fields, not summaries or asymmetric outcomes. Only detail/full-transfer mutation
responses include optional personal `activity`; lists omit that history. Reordered original carts replay with 200 and
`Location: /api/transfers/{original-id}`, even after a decision or exhausted
availability. Detail returns 200 without a Location requirement; new creation
remains 201. Changed-cart replay remains 409; missing/foreign detail stays 404.
Authentication, framing, Origin/CSRF and FetchSite precedence is unchanged.

Reads/replays never alter decisions, balances or request-owned allocations.
Incomplete, inconsistent or unsupported internal outcome metadata yields
sanitized 503 before serialization or Location, not an invented outcome.
The former terminal-only 503 fences are removed, not domain integrity checks.

**Frontend boundary:** D2 admits dispatch; R2 must admit `received` and its
receipt metadata in lossless decoders, recovery and destination-only controls.
This backend contract is not receipt UI, deployed runtime or human acceptance.

## Bounded list and lossless responses

GET accepts only `page`, `page_size`, `status` and `requires_action`, each at most once:

| Parameter | Default | Accepted values |
|---|---|---|
| `page` | 1 | Canonical ASCII decimal 1–1000000 |
| `page_size` | 25 | Exact 10, 25, 50 |
| `status` | pending | Exact `all`, `pending`, `approved`, `rejected`, `in_transit`, `received`, `cancelled` |
| `requires_action` | false | Exact `true` or `false`; no case, numeric or encoded aliases |

Raw queries are bounded to 4096 bytes. Empty values/components, unknown fields,
duplicates, encoding aliases and malformed encoding are rejected 400. Parameter
order is irrelevant; no URL escaping is needed for the admitted ASCII values.
An absent query, or empty collection query, uses defaults. Counts, ordered IDs
and complete records share the store's read-only repeatable-read transaction.
IDs descend. Far pages preserve the private total and return `records: []`.
Separate requests can see newer commits; this is not a frozen pagination cursor.
Page `status` is the normalized selected status; `total_count` counts only that
status's physical-participant requests, independently of page size or offset.
Explicit `status=all` includes all six lifecycle states and echoes `all` on the
page, never on individual records. Omitting status still selects `pending` for
backward compatibility; the Transferencias UI explicitly selects `all` by default.
Both count and page remain restricted to the authenticated physical origin or
destination. `requires_action=true` combines with status and filters the complete
private set **before both total and pagination**, not just the returned page.
Independent Pending/action counters are not narrowed by this filter.

Only explicit snake_case DTOs are serialized:

- Record: `id`, `reference`, `kind`, `catalogue_kind`, `status`, `created_at`,
  `items`, plus `creator_location_id/name`, `origin_location_id/name`,
  `destination_location_id/name`, `approver_location_id/name` (each pair means
  two flat fields, e.g. `origin_location_id` and `origin_location_name`).
  `kind` is the request kind (`request_stock`, `send_to_warehouse`,
  `direct_shipment`); `catalogue_kind` is derived on read from the document's own
  lines and is `"battery"` or `"other"` for a one-kind document and `""` exactly
  when those lines disagree. Such a legacy document still renders, and each line
  is labelled by its own identity — a reader never picks one shape from the first
  line.
- Decided record only: `decision_location_id`, `decided_at`.
- In-transit/Received record additionally: `dispatch_location_id`, `dispatched_at`.
- Received record additionally: `receipt_location_id`, `received_at`, `receipt`.
- Cancelled record additionally: `cancellation_location_id`, `cancelled_at`;
  original decision fields when cancellation followed approval, or always for
  direct shipments authorized at creation.
- Detail/full-transfer mutation response only: optional `activity`, described in
  [personal transfer activity](personal-transfer-activity.md); omitted if unknown.
- Item: `variant_id`, `kind`, `name`, `detail`, `battery`, `fields`, `quantity` —
  the same shared catalogue identity inventory, ingress, adjustments and prices
  already read. A battery's `name` is `marca · modelo` and its `detail` is
  `capacidad Ah · polaridad`, with `battery` carrying `brand`, `model`,
  `capacity_ah` (canonical decimal text) and `polarity` and `fields` null. A
  product's `name` is its free name, its `detail` is the summary of its typed
  fields, `battery` is null and `fields` carries them. `brand`, `model`,
  `capacity_ah` and `polarity` are never top-level transfer-line fields.
- Page: `page`, `page_size`, `status`, `total_count`, `records`, `requires_action`, `required_actions`.

`requires_action` echoes the normalized boolean. `required_actions` maps exactly
each returned canonical record ID to an array, including `[]` for no required work.
Reasons appear once in this order: `approve`, `dispatch`, `receive`,
`review_unified_reconciliation`. An action-only row always has at least one reason. Empty
pages return `{}`. This metadata is list-only: canonical records, detail, creation,
mutations and recovery retain their existing shapes. Reasons are navigation advice,
not authorization to mutate. Projection, total, selected IDs/reasons and canonical
loads share one read-only repeatable-read snapshot; no full proposal histories
are loaded to produce reasons.

Request IDs, quantities and total_count are JSON **strings**, never
floating-point conversions; a battery's `capacity_ah` inside `battery` is its
canonical catalogue decimal text.
Bounded location/variant/page values are JSON integer numbers. Timestamps are
canonical UTC RFC3339 with only necessary
fractional precision. Each line keeps its own exact catalogue identity inside the
published line. Creation retry
keys, hashes, creation XIDs and authentication/session secrets are never
transfer-record fields. The optional `activity.actor` contains only the immutable
account ID, username and display-name snapshot, not current account authority. Reconciliation DTOs separately expose their durable
`operation_key` for participant-private recovery. Pending creation/replay returns the same public
record and `Location: /api/transfers/{id}`; all reads use the same full record DTO.

## Private workflow counts

`GET /api/transfers/counts` accepts no query, including an explicit empty `?`.
It shares strict path-alias, unique-cookie, identity and privacy guards with
existing reads. Its response uses exact decimal-string counts:

```json
{"pending_total":"3","action_count":"1","actions":{"approve":"1","dispatch":"0","receive":"0","review_unified_reconciliation":"0"}}
```

`pending_total` counts Pending requests whose physical origin or destination is
the authenticated assigned location. `action_count` counts one header for:
Pending at its **persisted approver**, Approved at its **physical origin**,
In-transit at its **physical destination**, or Received needing **counterpart
unified reconciliation review** on an originally expected receipt line. Either
endpoint may propose reconciliation; only the other physical endpoint discovers
its review. Review uses the latest proposal per request/variant only, with no
decision. Initiators never review their own proposal, and an expected receipt
line is required. Rejected/Cancelled and decided/superseded proposals contribute
no action.

One request contributes once, even with multiple lines.
Reconciliation review is not gated by freshness, effective-count equality, stock
or applied restitution, because a stale or otherwise unacceptable proposal can
still be rejected. Discovery itself provides no decision controls; the received
detail's **Resolver diferencia** context supplies explicit review and confirmation.

The four `actions` category totals count transfers independently and may overlap;
each is at most `action_count`, but their sum may exceed it. Voluntary cancellation,
proposing and replacement do not count. Warehouse assignment grants no visibility
outside physical participation. These are not unread events, discrepancy/stock
quantities or page counts. `action_count` may exceed the independent
`pending_total`, including `0` Pending and `1` required review.

The backend and strict frontend must deliver this four-key breakdown together.
When `actions` is present all four known keys are required; unknown or partial maps
are rejected. Only absence of the entire breakdown retains legacy compatibility;
this is not a mixed-version compatibility guarantee or a new deployment policy.

The domain uses one participant-filtered aggregate in a read-only repeatable-read
transaction, with a 10-second operation budget and bounded 5-second background
rollback. It commits before returning; every failure returns zero domain totals.
Dependency and assigned-identity guards precede SQL. Counts does not load items,
paginate or mutate state. Both totals share one snapshot, but are **not atomic
with a separately fetched list**; later calls can observe newer commits.

## Sanitized errors and verification

| Status | JSON error |
|---|---|
| 400 | `invalid_request` |
| 401 | `unauthenticated` |
| 403 | `forbidden` |
| 404 | `not_found` (numeric detail; inaccessible equals missing) |
| 405 | `method_not_allowed` |
| 409 | `insufficient_stock`, `retry_conflict` or `decision_conflict` |
| 503 | `service_unavailable` (including cancellation/deadlines) |

Unknown routes retain ordinary 404 behavior. No backend/SQL/credential text is
returned. Defined errors use a single `error` field.

`TestR02TransfersConstructor` and `TestR02TransfersDecoder` cover pure boundaries.
`TestR02TransfersHTTP` uses actual admitted PostgreSQL and auth sessions for all
branch flows, warehouse refusal, privacy/counts, retries/concurrency, strict
guards, cancellation/unavailability, revocation/authority changes, static dispatch, all nine
account/inventory consultations and full 1099-row stock invariance. Large-value
fixtures deliberately alter their owned test stock/sequence before snapshots;
HTTP itself is checked against the resulting complete snapshot. These checks
are not a deployed runtime, browser/UI delivery or independent approval claim.

`TestA04Counts*` and `TestA04OutcomeList*` cover private aggregates, terminal
pages and deterministic snapshot interleaving. The retained
`TestA01bPendingFence` now covers full HTTP outcomes for both decisions/all flows,
original replay, Pending compatibility and exact state invariance. Its guarded
setup proves exact owned allocations/reservations before resetting test baseline.

`TestD01DispatchContract` covers the pure filter/metadata boundary;
`TestD01DispatchHTTP` and `TestD01DispatchEvents` cover the real guarded route,
origin/participant privacy, recovery, rollback and commit-only hints. The domain
and schema tests cover exact owned consumption, stock invariants, SQL bypass
rejection and concurrent dispatch/approval retries. These are source verification,
not manual smoke or independent review approval.

`TestR1Receipt*`, `TestR1ReceiveHTTP*` and `TestR1WorkflowCountsHTTP` cover strict
receipt parsing, truthful shortages/excess/unexpected-only receipts, overflow,
all participant roles, full recovery/replay, direct SQL guards, immutable history,
rollback/failed commit, deterministic identical/conflicting concurrency and
commit-only/no-op events using the admitted fixture. `TestR1CountsReceiptSnapshot`
checks a read-only aggregate interleaved with actual receipt finalization.

`TestC01*` covers Pending/Approved cancellation across all three flows, original
approval preservation, release-only stock effects, SQL history/ownership guards,
strict HTTP authorization/framing, recovery/filter/replay/counts, deterministic
duplicate and approve/dispatch races, rollback and commit-only events on the
admitted isolated PostgreSQL fixture. These checks do not imply manual acceptance.

`TestW01*` covers warehouse creation to both branches, simultaneous initial
authorization, complete owned reservation, whole-cart rollback, independent holds,
current terminal replay, schema bypass/immutability, deterministic competing
creations/approvals and context waits. HTTP tests cover strict roles, full lifecycle
recovery, participant pages/counts and commit-only inventory/transfer hints.
These backend checks do not establish direct-shipment frontend delivery.

`TestC3CountDTOExactWire`, `TestR4RestitutionDTOExactWire` and
`TestDR3HTTPDecodeWire` pin the lossless wire encoding of the historical count,
restitution and dispatch evidence that the unified snapshot still embeds. The
retained SQL writers and history readers keep their coverage at the SQL level in
the schema package; the retired Go store writers are covered only by the
test-only simulation described above, which is never part of a product build. All
of them use the parent-admitted isolated PostgreSQL fixture without skipping
integration.

See [the immutable store contract](pending-requests-store.md) for persistence,
replay ordering, Pending stock policy and snapshot rationale.

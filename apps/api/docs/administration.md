# Administrator account and branch API

The sole protected warehouse account (account 1, assigned to warehouse 1) manages personal branch operators through `/api/admin/...`. There is no public registration, second administrator, warehouse creation, granular role, invitation or email workflow. Personal-account and branch retirement are available over HTTP; operational metadata/inventory filtering is implemented; deletion controls are implemented in source and become available after a verified build and deployment, not in the unchanged preview.

## Seeded installation accounts and commissions

The documented first installation (`cmd/importer`) and its reset-and-seed route start with the same staff shape as the local database: account `1` is the warehouse administrator (username from `LUSON_ADMIN_USERNAME`, `display_name = 'ARIEL COSON'`, `must_change_password = true`), and the six branch operators of `apps/api/fixtures/staff.json` (sheet `INFORMACION DE SUCURSALES`) already exist:

| location | branch | username | display_name |
| --- | --- | --- | --- |
| 2 | SUC 1 | `rodrigo.fernandez` | `RODRIGO FERNANDEZ` |
| 3 | SUC 2 | `rodrigo.castro` | `RODRIGO CASTRO` |
| 4 | SUC 3 | `romel.gallardo` | `ROMEL GALLARDO` |
| 5 | SUC 4 | `sebastian.velasquez` | `SEBASTIAN VELASQUEZ` |
| 6 | SUC 5 | `oriel.cardozo` | `ORIEL CARDOZO` |
| 7 | SUC 6 | `fernando.tola` | `FERNANDO TOLA` |

All six branch accounts are enabled, `must_change_password = true`, `authority_version = 1`, and hold an `auth.HashPassword` hash of a fresh random password generated at installation time. That plaintext is never written to disk, logged, echoed or returned, so no one can log in with it. The warehouse administrator activates each account by resetting its password from Administración (`POST /api/admin/accounts/{id}/password`, which never needs the old password and forces `must_change_password`); the encargado then states a new password at first login. The same installation seeds the six branch commission rates in `branch_settings` authored by account `1` (`0.00`, `4.50`, `3.00`, `0.00`, `3.00`, `3.00` for branches 2..7; nothing for branch 1), as documented in [closings](closings.md#commission-rate).

## Routes

All responses are JSON except empty **204** responses. Lists are ordered by numeric ID. Account IDs are canonical positive decimal **strings**; location IDs are positive smallint JSON **integers** (1–32767). These are independently allocated identities: equal numbers do not establish assignment or privilege.

| Method and route | Request | Success |
| --- | --- | --- |
| `GET /api/admin/accounts` | No query | 200 account array |
| `GET /api/admin/branches` | No query | 200 location array, including warehouse for directory context |
| `POST /api/admin/accounts` | Exactly `username`, `display_name`, `location_id`, `temporary_password` | 201 account |
| `PATCH /api/admin/accounts/{id}` | One or more of `display_name`, `location_id`, `enabled` | 204 |
| `DELETE /api/admin/accounts/{id}` | No payload required | 204 |
| `POST /api/admin/accounts/{id}/password` | Exactly `temporary_password` | 204 |
| `POST /api/admin/branches` | Exactly `name` | 201 location |
| `GET /api/admin/branches/balances` | No query | 200 balance array |
| `DELETE /api/admin/branches/{id}` | No payload required; canonical ID 1–32767 | 204 |

Account representation:

```json
{"id":"4","username":"personal.operator","display_name":"Operador personal","location_id":2,"enabled":true,"must_change_password":true}
```

Location representation: `{"id":4,"name":"Sucursal Nueva"}`. No fabricated last-login/activity metadata is returned. No password, hash, token or supplied secret is returned by administration routes.

Balance representation, one row per live **branch** (the warehouse owns no drawer and no fund, so it is absent), ordered by branch ID:

```json
{"branch_id":2,"cash_balance":"5000.00","fund_balance":"3000.00","frozen":false}
```

`cash_balance` is the branch drawer's expectation — what it inherited from its last closed settlement, plus the cash its sales collected after that cut, plus the signed effect of every movement of its own book after the same cut — computed with the one rule of the settlement vertical (`closings.DrawerExpected`), so the panel, the branch's book, the metrics card and the acta can never publish two numbers for one drawer. It is signed text: a shortage is negative. `fund_balance` is the signed sum of `purchase_fund_ledger`, the one arithmetic of the purchase fund. `frozen` states that a live settlement is holding the branch: the numbers are the ones about to change, and the screen says so instead of presenting them as settled. Balances are a response of their own and not fields of the location representation, so the exact `{"id","name"}` shape of a directory row keeps closing for every reader that pins it.

## Guards and validation

- A unique `luson_session` cookie must identify a live, enabled, completed-password administrator session in the database. Neither username nor a client role/location assertion grants authority. Ordinary operators receive 403 `forbidden`; mandatory-change sessions receive 403 `password_change_required` before body decoding.
- Every operation revalidates session revocation, account enabled state, assigned warehouse and authority version inside its transaction. Administration uses passive validation and does not change session activity or set/clear cookies, including on rejection.
- Mutations require the existing exact same-origin, Fetch-Site and CSRF guards. GET accepts only absent or matching Origin/Fetch-Site headers and the existing optional `X-Luson-Passive: 1` selector.
- No query parameters are accepted. DELETE does not decode a body or require a media type. Other mutations require `Content-Type: application/json`, a flat object of at most 4096 UTF-8 bytes, and exact field names. Unknown/duplicate fields, nulls, nested values, trailing input, invalid types and malformed numbers are rejected. Client `role`, `kind`, IDs, hash, authority-version and password-state overrides are not accepted.
- Usernames reuse the existing 3–64 ASCII letters/digits/underscore/dot/hyphen policy. Passwords reuse the existing 12–128 UTF-8 **byte** policy without NUL; bytes, including spaces, are preserved. Names must be nonblank UTF-8, at most 128 bytes, without NUL; supplied valid names are preserved.
- Operators must be assigned to an existing branch (2–32767), never warehouse 1. Usernames and account IDs cannot be edited. Account 1 permits display-name edits only: its enabled state, assignment and password cannot be managed through this API. Its own-password route remains available.
- Branch creation accepts only a name, never a warehouse kind or role. The reserved warehouse name is rejected. Duplicate usernames/branch names return conflict without consuming an allocation. The name is the whole founding: the branch is born with a drawer of 0,00 and a purchase fund of 0,00 and no movement of either ledger. The operating cash of the branch is the `aporte` its own caja registers, and its purchase fund is fed by the `reposicion` a closing states; nothing of the money of a branch is stated by the administration.
- There is no administrative fund loading. `POST /api/admin/branches/{id}/funds` is no longer served: it answers the house unknown-path response, 404 `not_found`, like any other path the administration does not expose. A client that still sends `opening_cash` or `purchase_fund` to the creation is refused with 400 `invalid_request` — the decoder admits exactly one key, `name`, and never ignores a leftover in silence.

## Temporary password and lifecycle

Supply the temporary password privately over the authenticated same-origin request. Deliver it to the operator through a private channel; it is not retrievable later. Do not put secrets into URLs, logs, screenshots or example files. New accounts are enabled with `must_change_password=true`; restricted sessions can only inspect their session, change their own password and logout. The administrator activates each seeded branch operator through this reset route, because its installation password is random and unusable.

Reset replaces the hash without reading or revealing the previous password, forces a new password change, increments authority version, and revokes all previous sessions atomically. Reset leaves a disabled account disabled; reactivation is an explicit separate PATCH.

Reassignment and enabled-state transitions increment authority version and retire prior sessions. Reactivation cannot revive old sessions. Profile-only edits and no-op assignment/enabled edits do not retire authority. Transactions lock accounts in ID order before sessions, matching login/password lifecycle ordering and preserving concurrent changes. Password hashing uses the existing bounded admission channel.

New branch creation calls `create_branch_funded(name, '0.00', '0.00', 1)` inside the protected administrator service transaction: the branch is born with a drawer and a purchase fund of 0,00, so the creation writes no movement of either ledger. The function keeps the initialization lock, the zero balances of every existing catalog variant, the realtime audience and the inventory invalidation of the original seam, and it is the same seam it always was — no new migration was added and the historical rows it wrote are untouched. The purchase fund's balance is the signed sum of `purchase_fund_ledger` and is computed nowhere else. Migration 049 dropped `create_branch(text)`, so the creation still goes through this one seam. Existing locations, stock, transfer rules and historical attribution remain unchanged. Operators assigned to the new branch use the existing inventory, transfer and realtime interfaces.

A branch that already exists takes its money from its own operation, never from the administration: the operating drawer is funded by the `aporte` the branch registers in its own caja, and the purchase fund receives the `reposicion` a closing states (plus the `devolucion` and `correccion` movements the fund already had). The administrative load — `POST /api/admin/branches/{id}/funds`, which called `load_branch_funds(branch, opening_cash, purchase_fund, actor_account_id)` of migration 054 — is no longer a served route and answers 404 `not_found`. The SQL function and the `branch_fund_load` view it drives remain in the database, and every `aporte` row they wrote for existing branches stays in the ledgers: the history is append-only like every other movement, and a wrong load of the past is answered by a correcting movement, never edited.

## Personal-account retirement

DELETE is admin-only and uses the same Origin/CSRF guards, without setting or clearing cookies. Account 1 returns 403 `forbidden`; unknown accounts return 404 `not_found`. Retirement atomically disables the account, sets its retained deletion timestamp, increments authority version once and revokes all its sessions. Repeating DELETE on an existing retired account returns empty 204 without another update or revocation.

The account directory omits retired accounts without changing its DTO. Temporarily disabled accounts remain visible and reactivatable. Retired accounts cannot log in; existing current/passive/realtime authority checks reject their sessions. PATCH and password reset on retired targets return 404 before mutation (reset also before hashing). Records, usernames, IDs and historical attribution remain retained; no restore, recycling or physical deletion endpoint exists. Unsupported methods on an account resource return 405 with `Allow: PATCH, DELETE`.

## Branch retirement

DELETE uses the same admin-only, cookie-neutral Origin/CSRF guards. Warehouse 1 returns 403 `forbidden`; unknown IDs return 404 `not_found`; invalid/out-of-smallint IDs return 400 `invalid_request`. Unsupported resource methods return 405 with `Allow: DELETE`. Success and repeated retirement return empty 204. The normal admin branch directory omits retired branches without changing its DTO; warehouse context remains.

Blockers return 409, in precedence: `branch_has_stock` (any nonzero existing/reserved balance), `branch_has_users` (nondeleted assigned users, including disabled users), `branch_has_pending_operations` (unresolved work at either endpoint, including latest undecided received-operation proposals). Resolve blockers before retrying. Retirement retains IDs, names, balances, audiences and historical actor evidence; no purge, restore or reuse is available. Operational metadata omits retired branches. Direct inventory for a retired branch returns 404 `not_found`; missing/unknown locations and invalid queries retain 400 `invalid_request`. Fresh transfer creation and received count/restitution/reconciliation work involving a retired endpoint return 409 `decision_conflict`. Stored exact retries remain eligible for replay; historical reads retain names and evidence. Administration source offers “Eliminar usuario” separately from temporary “Acceso” changes and “Eliminar sucursal” on unprotected branches. Both require “Confirmar eliminación”; “Cancelar” sends no DELETE. Blocker messages retain the target and explain stock/reservations, assigned users (including disabled users), or pending operations.

## Errors and remaining work

Failures are `{"error":"code"}` with no secret or database detail: 400 `invalid_request` (including duplicate authority cookies), 401 `unauthenticated`, 403 `forbidden` / `password_change_required`, 404 `not_found`, 405 `method_not_allowed` (with Allow), 409 `conflict` / `branch_has_stock` / `branch_has_users` / `branch_has_pending_operations`, 429 `rate_limited` (Retry-After 60), or 503 `service_unavailable`. Rejected mutations leave account, branch, stock, counter and ledger state unchanged.

Accepted empty 204 responses trigger directory refetch; branch retirement also refreshes operational metadata and reconciles a retired inventory selection. Pending mutations are not duplicated or automatically retried; uncertain outcomes require consulting the directory before another submission. Private handoffs are cleared when managing/deleting a target, and stale-owner outcomes are ignored. Functional checks and actual-browser D6 proof remain pending; source controls do not imply preview deployment. A private server recovery command is out of scope. HTTP has no protected-account reset override or public recovery endpoint. See [authentication](authentication.md) for own-password changes and [dynamic branches](dynamic-branches.md) for operational scope.

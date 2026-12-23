# Warehouse stock hold on branch request

A branch's `request_stock` request whose origin is the Almacén (location 1) reserves its stock at
request creation instead of at approval, so concurrent branches cannot oversell the same warehouse
stock. Feature branch `feat/warehouse-stock-request-hold`, base `master` @ `e84fa4a`.

## Specs

**S1 — Direction scope.**
"Solamente cuando solicita una trasnferencia una sucursal al Almacen, debe reservarse el stock al
momento de solicital, y no al aprobar." Only `kind='request_stock'` with `origin_location_id=1`
(the branch requests stock from the Almacén; `destination_location_id = creator_location_id`,
`approver_location_id = 1`) changes. Every other direction keeps today's behavior exactly:
`send_to_warehouse` and branch-to-branch `request_stock` stay `pending` without any hold and reserve
at approval; `direct_shipment` stays created `approved` and reserves at creation.

**S2 — Hold at creation, atomic.**
Creating such a request checks availability and reserves the requested quantities at the origin
(Almacén) inside the same transaction, and the request is still created `pending` (approval by the
Almacén is still required). Existing creation validations, retry-key replay/idempotency, fingerprint
conflict, mixed-kind refusal, catalogue/assignment checks and participant scoping are preserved. If
any line lacks available stock, nothing is created and the existing insufficient-stock refusal is
returned.

**S3 — Concurrency.**
"Esto para gestionar posible concurrencia entre varias sucursales solicitando a almacen, si ya no hay
stock porque se reservaron entonces no se puede hacer la transferencia." A concurrent second request
sees the first request's hold already subtracted from `available` and is refused whole. Serialization
uses the engine's existing global advisory lock and ascending-variant row locks; no new lock
mechanism, no geometric/lock-order change, no check-then-reserve race.

**S4 — Approval does not reserve twice.**
Approving a pending request that already owns its hold does not bump `reserved` again and does not
insert a second allocation; it confirms the request's own complete active allocation set and moves
the request to `approved`. Approver authority and all other approval rules stay as they are.
Same-status replay of approve (`approved`/`in_transit`/`received`) stays a no-op.

**S5 — Rejection releases the hold.**
Rejecting a pending request of this direction releases its reservation (origin `reserved` lowered,
own allocation marked released) with no physical stock movement, then sets `rejected`. Rejection of
any other pending request still touches no stock.

**S6 — Cancellation releases the hold.**
Cancelling a pending request of this direction releases its reservation the same way. Cancelling an
`approved` request keeps today's release path unchanged.

**S7 — Others unchanged.**
No behavior change for `send_to_warehouse`, branch-to-branch `request_stock`, `direct_shipment`,
dispatch, receipt, count corrections, dispatch/unified reconciliation, restitution, sales, stock
entries/adjustments or wholesale: availability continues to be computed from `existing - reserved`
and every existing reserved/owned-allocation invariant still holds.

**S8 — Database integrity.**
One new additive migration `apps/api/migrations/099_*.sql` (no edit of 001–098): a `pending` request
may own active allocations only for this direction (S1), still requiring exactly one active
allocation per item; any other approval-less request (pending, rejected, or unapproved cancelled)
may own none, and the owned-balance invariant (`reserved >= SUM(active allocations)`) holds for the
deliberate pending hold. Release paths for the pending hold live in the schema too so S5/S6 cannot
leave `reserved` stuck or allocation history orphaned. Migrations stay contiguous and embedded
checksummed; hardcoded migration-count tests are updated.

**S9 — Guards stay valid.**
Frozen-branch creation guard already asserts both participants at insert (035) and is not weakened;
the branch closing rule for a branch's own reserved stock is unaffected because the hold lives at
the Almacén. `apps/api/docs/transfers-api.md` and any help text describing reservation timing must
describe this new behavior.

**S10 — Interface reflects the hold.**
A pending request of this direction shows in the web UI that its stock is already reserved (for the
Almacén and the requesting branch), and the insufficient-stock refusal when another branch asks is
shown with its existing message. No other screen behavior changes.

## Tasks

- [x] **T1 — Schema: pending hold admission and release paths** — DONE: commit `bd8d4ee`; covers S1, S5, S6, S8. Files: `apps/api/migrations/099_warehouse_stock_request_hold.sql` (259), `warehouse_stock_request_hold_schema_test.go` (645), `cmd/importer/reset_test.go` + `internal/bootstrap/reset_test.go` (count 99). GREEN: focused `-run TestWarehouseStockRequestHold ./migrations` PASS 7/7 (parent-run) and `./migrations ./internal/db ./internal/bootstrap ./cmd/importer` PASS. RED (worker-reported): old schema refused pending holds with `23514 Requests without approval cannot own allocation history`. Slice boundary: 908 authored lines in one commit (over ~400; recorded here). Independent verifier (task my07t9dj-5-sgtc): PASS on S1, S5, S6, S8 via SQL probes (its own Go fixture runs were refused by testpg admission because its sandbox HOME differed from /home/luis/.local/share — environment, not a commit defect; parent's own fixture run was 7/7 PASS). Schema contract for T2: creation inserts pending header + items + complete active allocations and raises origin reserved in one tx under lock `(714025,1)`; approval only transitions status without re-reserving; reject/cancel in Go only transition status because `admit_transfer_decision()` releases.
- [x] **T2 — Engine: reserve at creation, approve without re-reserve, release on reject/cancel** — DONE: commit `48ee793`; covers S2, S3, S4, S5, S6, S7, S9. 31 changed paths + 2 new test files, ~1,400 authored lines in one commit (slice boundary recorded: over ~400, the feature is split per task T1/T2/T3, not per 400-line slice). GREEN (worker): `./internal/transfers` ok 341.5s, `./internal/httpapi` ok 409.8s, vet/build/gofmt clean; parent spot check `-run TestWarehouseHold ./internal/transfers` ok 11.1s. RED (worker-reported): concurrent creations 2 wins/0 refusals, creation left stock unreserved, approval did not fail closed. Independent verifier (task my0b2h1h-8-ztoo): verdict MET for S2, S3, S4, S5, S6, S7 and S9 (guards/docs core), via scratch-clone focused+full `./internal/transfers` runs (11.0s / 340.7s, exit 0) and static review; no valid assertion weakened. Two advisory notes, both handled: (a) stale statements in `apps/api/docs/pending-requests-store.md` and `apps/api/docs/realtime.md` plus `transfers-api.md:368-369` contradict the new pending-hold timing — follow-up docs writer `my0bnlfz-a-rxf1` fixing them under S9; (b) verifier proposed optional deterministic scheduler probes for S3/S4 edge cases (code has no race; existing concurrent test passes) — not added to avoid duplicating coverage. Parent spot checks: `go -C apps/api vet ./internal/transfers ./internal/httpapi` and `go -C apps/api build ./...` clean. Docs follow-up DONE at `8dd41c7` (`docs(api): describe the pending warehouse stock hold in transfer docs`; 3 docs, +47/-19; writer `my0bnlfz-a-rxf1`; docs-only, no test surface).
- [x] **T3 — Web: pending hold state and insufficient-stock feedback** — DONE: commit `fe2888d`; covers S10; writer Risk: none. Files: 9 paths +156/-29 (`domains/transferModel.ts`, `TransferDetail/Decision/Review/Creation/Pending` and their tests). GREEN (worker): `src/features/transfer` + `transferModel.test.ts` 44 files / 2159 tests passed, 1 skipped; typecheck clean; parent spot check `TransferDetail.test.tsx` + `transferModel.test.ts` 205 passed.
- [x] **T4 — Playwright smoke test for the hold (user follow-up)** — DONE: commit `78e54a7` `test(web): add a Playwright smoke test for the warehouse stock hold`; `apps/web/e2e/transfers/warehouse-stock-hold.spec.ts` (182 lines). Run `./scripts/test-e2e.sh --grep 'warehouse stock hold'` (ephemeral DB, built web, real browser): first run failed only on a spec copy assertion after the hold passed; writer fixed the DOM assertions (and opened branch B's review before branch A's hold so the server decides the refusal); rerun 5 passed (7.7s), spec 2.5s, teardown clean. Proves in the live stack: pending branch→Almacén request holds `reserved +4 / available -4` while pending; branch B above remaining availability refused whole, no second request, hold unchanged; Almacén rejection restores baseline. S6 cancellation not exercised in the browser (rejection path chosen); covers S10.

CI on master run 51384474332: all jobs green except `go-postgresql` (`make test-pg`) failing only in `luson/api/internal/realtime` (tests still encoded the old inventory-invalidation timing). Fixed in a follow-up commit on master: `apps/api/internal/realtime/{broker,transfer_status,dynamic_branches}_test.go` retargeted to the new timing without weakening assertions (worker `my0dev09-d-yvf2`, Risk none; parent spot check `./internal/realtime` exit 0, 15.0s).

## Closing state

All ten specs S1–S10 are implemented, verified and recorded: T1 `bd8d4ee` (verifier PASS), T2 `48ee793` (verifier MET on S2–S7, S9 core), T2 docs `8dd41c7`, T3 `fe2888d` (writer Risk none, 2,159 web tests + typecheck green, parent spot check 205 tests). Slice boundaries: one commit per task, not per 400 authored lines (T1 908, T2 ~1,400, T3 185, docs 66). Feature branch `feat/warehouse-stock-request-hold`; push, PR, merge and runtime deploy remain the user's decisions. Not exercised: full Go suite, the rest of the Playwright suite beyond the new smoke spec, manual runtime acceptance.

## Log

- **L1 (user):** "perfecto pa, ya que ahora estamos en maste, de nuevo quiero hacer un cambio en el motor de transferencias.

actualemente cuando se solucita una trasnferencia, Solamente cuando solicita una trasnferencia una sucursal al Almacen, debe reservarse el stock al momento de solicital, y no al aprobar. 
entiendes? Esto para gestionar posible concurrencia entre varias sucursales solicitando a almacen, si ya no hay stock porque se reservaron entonces no se puede hacer la transferencia."

- **L2 (user):** "explora y dime si entendiste sin tanto tecnisismo"
- **L3 (parent question, user choice):** "Sucursal pide stock al Almacén (reserva el stock del Almacén)" — confirmed direction: `request_stock`, origin = Almacén, destination = requesting branch.
- **L4 (user):** "antes de comenzar a escribir codigo explicame lo que haremos!"
- **L5 (user):** "okey!" after the plan that stated: reserve at creation atomic with the advisory lock; approval no longer re-reserves; reject/cancel pending releases; other directions untouched; default rules (hold does not expire on its own, retry idempotent, no double reservation). Also: "teniendo en cuenta esto, como manerajemos la concurrencia, si dos sucursales solicitan la misma bateria".
- **L6 (parent correction, user informed):** frozen-branch creation guard and branch-closing reserved rule do not change for this direction (hold lives at the Almacén); confirmed by user asking "con cierre/congelamiento a que te refieres? a rendiciones?" and "que tan grave son esos defectos".
- **L7 (user):** "arrancamos entonces" — authorization to start the tracked implementation.
- **Baseline map:** explorer `my06dxm0-1-x9xa` (reservation timing today) and `my06jb9l-2-rwjd` (invariants: `009_transfer_cancellation.sql:198-209` `check_transfer_final_request`, `009:41-81` `admit_transfer_decision`, `009:177-184` `check_transfer_owned_balance`; latest migration 098).

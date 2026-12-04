# Rango consolidado en hora Bolivia, no en UTC

The consolidated metrics screen's calendar mode reads a window of days. Today that window is
composed in UTC, so an operator in Bolivia asking for "hasta el 15" gets a window that ends at
20:59 of the 15th, local time. The four hours of production between that boundary and midnight
are never read.

This fixes the whole path of the range — the instants the client composes, the words the server
labels them with, and the specs that pin both.

## Specs

- **S1** The days the operator types are **Bolivia calendar days**: from 00:00:00 to 23:59:59 of
  `America/La_Paz` (UTC−4, no daylight saving since 1932). The window a range reads is therefore
  `[day T00:00:00−04:00, day T23:59:59−04:00]`. Texto del humano: «tiene que ser zona bolivia».

- **S2** The client composes those two instants with an explicit offset written into the text, never
  a browser-local or UTC default. The offset is part of the string sent, so the server reads the
  window the operator meant and never has to guess a zone.

- **S3** The words the range period publishes name the **same days the instants cover in Bolivia**.
  A window from `2026-11-01T00:00:00-04:00` to `2026-11-30T23:59:59-04:00` is labelled «Del
  01/11/2026 al 30/11/2026». The label is derived from the instants, so the words and the numbers
  can never disagree.

- **S4** The offset is a **fixed** −04:00 in Go, not a named-zone lookup: the production image is
  built `FROM scratch` and carries no `time/tzdata`, so `time.LoadLocation("America/La_Paz")` would
  fail there at runtime while passing on a developer's machine. A fixed offset is the correct
  reading of Bolivia's zone because it has had no DST since 1932.

- **S5** Nothing else about the range changes: the half-open window, the width requirement, the
  refusal of every malformed query, the null cash/fund/materials, and the deep-equality between a
  range covering a settlement's instants and that settlement's own read all stay exactly as they
  are.

- **S6** The existing tests that pin the window are updated to the Bolivia instants rather than
  deleted, and one test proves the boundary: a sale at 21:30 Bolivia time on the last day of the
  range is **inside** the window, where before it fell outside. Texto del humano: «tiene que ser
  zona bolivia».

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 | S1, S2, S5 | inline + worker | client: `windowOf` composes `-04:00` — closed |
| T2 | S1, S3, S4, S5 | inline + worker | server: label rendered in the fixed Bolivia offset — closed |
| T3 | S3, S5 | inline + worker | web harness + Go test helper read the published instants — closed |
| T4 | S6 | inline + worker | boundary test: 21:30 on the last day is inside the window — closed |

## Log

- **L1** «tiene que ser zona bolivia esta implementado el pipeline de CI de esta nueva vertical?» —
  two questions in one message. The CI answer: the vertical is covered by `verify.yml` on every pull
  request (frontend Vitest, `go` gofmt/vet/build, `go-postgresql` `make test-pg`), but the four
  Playwright specs of `metrics-consolidated/` do not run on a pull request because `e2e.yml` is
  nightly-plus-manual by documented decision. This document answers only the time-zone half.

- **L2** The limitation this closes was declared in `odd/tasks/metricas-consolidada.md` as «Known
  limits» item 1: «The range's days are UTC ... an operator in Argentina (UTC−3) asking for "hasta el
  15" gets a window that ends at 20:59 local... The fix is a time zone decision».

- **L3** Evidence the fixed offset is required and not a preference: `apps/api/Dockerfile` line 24 is
  `FROM scratch`, the Go image copies only `/out/`, and `grep` finds no `time/tzdata` import and no
  `LoadLocation` anywhere in `apps/api`. A named-zone load would compile, pass every test on this
  machine (the host has `/usr/share/zoneinfo/America/La_Paz`), and fail in production.

- **L4** The rest of the product already states Bolivia explicitly and gives the precedent to follow:
  `apps/web/src/shared/TransferDate.tsx` formats every timestamp with
  `timeZone: 'America/La_Paz'` and the words «(hora Bolivia)», and `closingModel.ts`,
  `WarehouseWarrantyCases.tsx` and `WarrantyCases.tsx` do the same. The range read is the one place
  that did not.

- **L5** Delivered and merged: **PR #35**, merge commit `7157905`, 2026-12-04T10:37:47Z. Branch
  `fix/rango-hora-bolivia` deleted (local and remote). The single commit `ae4792a` holds all four
  tasks: 7 files, +218/−35, touching `httpapi/metrics.go` + `metrics_test.go`,
  `MetricsConsolidated.tsx` + `.test.tsx`, the e2e `harness.ts`, and the two ODD documents. CI on the
  pull request: `frontend`, `go`, `go-postgresql` all SUCCESS. T1–T4 closed by that commit.

# Correction of the material sheet: the fifth correction kind

A settlement signs four books. Stock, counted cash, commission and fund can be corrected after the
closure, with the branch's approval. The material sheet — the used batteries and the scrap the branch
delivers to the warehouse — cannot: a miscounted line stays signed forever. This document adds that
fifth path without rewriting the signed acta.

## Specs

S1. A closed settlement's material sheet admits a correction. The warehouse proposes it and the
branch decides it, exactly like the other four kinds: one pending correction per settlement, the same
`correction_pending` / `correction_decided` / `correction_not_closed` refusals, the same journal. The
signed acta is history and is never rewritten: `closing_material_lines.counted_quantity` keeps its
value and its guard (045, LC025) untouched.

S2. The proposal carries a fifth payload value, `material_quantities`, with the same line shape the
material sheet already counts (`MaterialBodyLine`), and the corrected quantity is **absolute**, as
`counted_quantities` already is for stock — the operator states what the count should have been, not
the difference:

```json
{"reason":"La chatarra se pesó mal en el corte","payload":{"material_quantities":[
  {"kind":"used","model":"12N5_3B","counted_quantity":"12"},
  {"kind":"scrap","material_id":7,"counted_quantity":"2.500"}]}}
```

The list is canonical: `used` lines by model ascending, then `scrap` lines by material id ascending,
one line per key, and the quantity canonical for its unit (whole units for `used`, three decimals for
`scrap`). The decoders already refuse an unordered or duplicated list for the stock count; the
material list is refused the same way. A key the settlement's sheet does not carry is `400
invalid_request` (`correction_payload`-class refusal), exactly as `CountMaterials` refuses a key the
period never bought. At least one of the five values must be stated, as today.

S3. The accepted correction publishes one effect per corrected line, with its own `kind:

```json
{"kind":"materials","material_kind":"used","model":"12N5_3B","material_id":null,
 "quantity_delta":null,"material_quantity_delta":"3","amount_delta":null}
```

`quantity_delta` stays the stock-only whole-unit integer and is JSON null on a material effect;
`material_quantity_delta` is the difference the correction applied, in the canonical form of the
line's unit (it may be negative), and never zero. `material_kind` is `used` or `scrap`; exactly one
of `model` / `material_id` is stated, the other is JSON null, as the sheet's own lines already do.

S4. The corrected delivery is what every balance reads. The delivered quantity of a line is

```
counted_quantity + the sum of the material_quantity_delta of every accepted correction of that key
```

and it is read by the three readers that read the sheet's delivery today: the next period's
`expected_quantity` seed (used pool and scrap), `used_battery_stock()` (the warehouse's used-battery
stock) and the purchases balance screen. A delta changes nothing else and flips no sign: the value
those readers fold is the delivered quantity, bigger or smaller. The period metrics of
`internal/closings/metrics.go` are **not** rewired: they report what a period signed, which is
history, and a correction is documented there as a later balance movement. This non-goal is stated
in the contract docs so a reviewer sees it was decided, not forgotten.

S5. A correction moves each key once, and successive corrections add up: two lines of the same key
in one payload are refused; a second correction, after the first was accepted, may move the same key
again and its delta is added to the first one's.

S6. The corrections of a sheet are decided by the branch on the screen it already uses, and the
proposal is made on the Almacén screen's own corrections tab. The new form states, in this order and
with these exact strings:

- section heading `Corrección de la planilla de materiales`
- one input per line of the sheet, labelled with the line's own label (the model of a used line, the
  name of the scrap line), and the value it starts with is the count the sheet already carries
- the submit button is the existing `Proponer corrección`

and the branch's preview lists the corrected line under the row label `Materiales` with the delta it
would apply, beside the four rows it already previews.

S7. The contract docs state the fifth value, the `materials` effect, who folds the delta and the
metrics non-goal. `apps/api/docs/closings.md` currently says the sheet is history that "no correction
touches" (L499) and enumerates four values (L1057, L1175): both are rewritten, not deleted.

S8. The browser proof: with a closed settlement on the branch that owns a seeded used line, the
warehouse corrects that line from the screen, the branch accepts it, the warehouse's used-battery
stock moves by the delta, and the closed settlement still publishes its original count.

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 | S1-S5 | two `gentle-ai-worker` (backend), parent for the seam | `3e601ee` (migration 078 + schema tests), `32d5bb2` (domain, store, journal), `dbb9c41` (HTTP, purchases balance, contract) |
| T2 | S2, S3, S6 | `gentle-ai-worker` (web client and screens) | `96bcec9` `feat(web): the material sheet is corrected from its own form` |
| T3 | S8 | `gentle-ai-worker` (Playwright) | `28b8d42` `test(e2e): a material correction moves the delivered sheet` |
| T4 | S7 | inline (docs) | folded into `dbb9c41` |
| T5 | S1-S8 | `gentle-ai-verify`, Risk: item 1 | no commit of its own; its three findings became tests in `3e601ee`/`32d5bb2` and the S6 fix in `96bcec9` |

## Log

L1 (verbatim): «okey comencemos a corregir todos, con sus respectivos test y playwright»

L2: the requirement comes from the measured pending map (`luson/pendientes/mapa-2026-11`): of the
four books a settlement signs, the material sheet is the only one with no correction path, so a
miscounted scrap weight or used-unit count is signed forever.

L3: representation decision (announced, agent-owned): the correction reuses the existing correction
journal and approval flow instead of a second flow of its own, and it is expressed as a delta over
the signed acta instead of an update of it. Updating `counted_quantity` on a closed settlement is
refused by the guard of 045 and would make the acta mutable, which the project forbids; and the
three readers listed in S4 derive their balances from that column, so a delta they fold is the only
shape that reaches stock, the next period's expectation and the purchases balance without a second
source of truth.

L4: measured before writing: `closing_material_lines` is written by the seed (045, rewritten by 066
and 071), the count (`Store.CountMaterials`) and nothing else; `delivered_quantity` is derived, never
stored (`MaterialDelivery`, `closing.go:568`); the three readers of that delivery are the 071 seed
pool, `used_battery_stock()` and `internal/purchases/store.go:596-611`.

L5: implementation split in two writers with disjoint surfaces against this document (backend:
`apps/api/**`; web client: `apps/web/src/**`), plus the browser proof written after both. The split
was worth it and it is also where the interesting defects came from: neither writer could see the
other's half, and the interface between them was stated only in this document.

L6: four defects the parent found by running the whole thing, all fixed in the working tree:
1. the payload guard of 078 named a plpgsql variable `model` while reading `line.model`, so every
   material proposal answered `503` (SQLSTATE 42702, "column reference model is ambiguous"). The e2e
   spec found it at the wire; the migration's own DB tests found it too. Variables renamed
   `line_model` / `line_material`, in the guard and in the application function, which had the same
   pattern one line later.
2. the client's effect parser admitted the four old keys for a stock or money effect while the
   document publishes all eight (the ones the effect does not name, null). A corrected settlement
   could not be re-read, so the pending panel never disappeared. The parser now admits exactly the
   eight keys and refuses a non-null material key on a stock or money effect.
3. the store compared the journal's `numeric(12,3)` text (`2.000` for a used line) against the
   canonical text of the unit (`2`), so reading a material effect failed with `ErrUnavailable`. The
   delta is now read through its thousandths and written back canonical.
4. the branch's preview dropped a correction of a line the sheet never counted, so the branch would
   accept a movement it could not see (S6). An unknown current count is zero, not "nothing to state".

L7: evidence. Go: full suite green under the fixture, including migration 078 executed against a
fresh PostgreSQL (`go test ./migrations`), the store and HTTP tests of the flow and the purchases
balance. Web: 4820 passed, 1 skip, both typechecks and the lint gate clean. Playwright: the whole
closings group 17/17, with `material-correction.spec.ts` proving the act from the two screens, the
eight-key `materials` effect, the warehouse stock moving by the delta and the closed settlement still
publishing its signed count. Two specs of that group (`branch-correction`, `warehouse-correction`)
were failing before this work: the tab refactor of `d2e7c6e` hid the corrections panel and neither
spec selected the tab. Fixed in the same slice.

L8: independent verification (Risk: item 1) confirmed S1-S5 and S7, confirmed that no row shape
written before 078 is refused by the new constraints and that the restated readers differ from 071
only in the delivery source, and named three rules no test covered: a downward used delta through the
readers, the metrics non-goal, and the uncounted-line preview. All three now have a test
(`TestClosingCorrectionMaterialsLowersTheDeliveredSheet`, `TestCorrectionLeavesThePeriodMetricsSigned`,
`previews the correction of a line the sheet never counted (S6)`).

L9: accepted reviewer-facing cost: the migration file is 648 lines, most of them the explanation of
why the shape is a delta and the restatement of what 036/040/045/071 already wrote. It is one slice
because a schema change and its proof cannot land apart, and the four-GREEN evidence sits in the
commits below it.

L10: the migration was executed twice: by the Go fixture on a fresh database (its own schema tests)
and, for the risk it actually carries, against a **copy of the local database** with months of use
(361 settlements, 25.417 material lines, 59 correction effects, migration 77). The probe was a
temporary database created and dropped in the same session, never the developer's own. Result: the
file applies with exit 0, no constraint refuses a row written before it, the view holds exactly one
row per material line, and `delivered_quantity` differs from `counted_quantity` on **zero** rows —
which is the property that matters: on a database where nobody corrected a sheet yet, every reader
returns exactly what it returned before. `used_battery_stock()` still answers 1.032 rows.

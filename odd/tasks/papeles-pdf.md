# Papeles: the four PDFs adopt the paper models, with the data we actually have

The reference models live in `PDF-assets/` (three PDFs plus `icono-empresa.png`). They are a
reference for shape, never a literal copy. Nothing is invented: a block whose data does not exist
today is dropped, not filled. All four existing documents are restyled in place; no new document is
created.

## Specs

S1. Every paper is emitted on **Carta** (612×792 pt = 215.9×279.4 mm), with a content margin of
72 pt on each side (468 pt of usable width, 612 − 72 − 72), matching the reference models. Today all
four call `fpdf.New("P","mm","A4","")` (`apps/api/internal/proforma/render.go:40`,
`transferact/render.go:22`, `warranty/warranty.go:228`, `warrantycase/receipt.go:161`).

S2. The real logo is embedded top-right on all four papers, replacing the wine square with the
letter «L» (`proforma/render.go:70-74`, `transferact/sheet.go:110`). Source file:
`PDF-assets/icono-empresa.png` (1616×656, RGB over white). It ships inside the API binary with
`go:embed` — the Docker build only copies `apps/api/internal`, `cmd`, `migrations` and `fixtures`
(`Dockerfile:16-21`), so `PDF-assets/` does not exist at runtime. `PDF-assets/` stays in the repo as
reference material, untouched.

S3. Paper palette: table header band and the total row in red `#C00000`; alternating rows
`#F2F2F2`; body text black. The existing divergence is fixed on the way:
`warranty/warranty.go:236` and `warrantycase/receipt.go:185` paint `0x7A,0x1F,0x2B`, not
`0x7A,0x1F,0x3D`.

S4. Cotización: adopts the paper shape and **carries no payment block of any kind**. The absence
contracts stay in force (`proforma/proforma_test.go:196` forbids `Forma de pago`, `Efectivo`,
`Transferencia`, `Tarjeta`, `Garantía`, `Pagado`, `Cobro`; `apps/api/docs/proforma-sheet.md:59`;
`design/proformas/04-proforma-a4.html:151`). The total keeps our label, not the model's: the model
says `TOTAL A PAGAR`, a quote pays nothing.

S5. Acta de despacho: adopts the paper shape and **keeps its content unchanged** — reference,
origin→destination, dispatcher, lines with quantity, unit total, observations and the two signature
lines with aclaración, carnet and hora. It still prints no money, no serials, no customer and no
address or phone. Its absence contracts stay in force
(`transferact/render_test.go:362`, `paper_claims_test.go:76-137`, `odd/tasks/acta-de-despacho.md:54`).
The date label stays `Despachada`, not the model's `Fecha de venta`: a transfer has no sale.
Its title stays `ACTA DE DESPACHO`, not the model's `NOTA DE ENTREGA`.

S6. Certificado de garantía adopts the paper shape and gains only what the data supports:
- a `CÓDIGO` column carrying the unit's serial (`sales.Unit.SerialNumber`,
  `httpapi/sales.go:407`), one row per unit;
- a `Vence` column with the expiry **derived per unit** as issue date + that unit's months. Per-unit
  terms are real (`migrations/031_sale_unit_serial_warranty.sql:6-10`), so there is no single header
  date. `Sin garantía` (NULL months) and product rows print the cell empty. No `Vencimiento:` line in
  the header;
- the issuing user (`Usuario:`), from the account that created the sale;
- the nine-cause legend in the two columns of the model (four causes left, five right), the
  twelve-row monthly control table and the footer note, with the model's copy verbatim, accents and
  spellings included. Two counts are recorded here as measured so that nobody "fixes" them later:
  the model's legend carries **nine** causes, not six, and the model's control table rules
  **eleven** empty rows where this sheet rules **twelve**. The twelve is a decision of this spec (a
  full year of months), not a count of the model; the code prints twelve because S6 asks for
  twelve.
Its title becomes `CERTIFICADO DE GARANTÍA`.

S7. The certificate's `Fecha` is printed in Bolivia time (`-04:00`), not UTC. Today
`httpapi/sales.go:2111` passes `detail.CreatedAt` unchanged and `warranty.go:206` formats whatever
zone it carries, while the acta already converts (`transferact/acta.go:80`). Expiry is computed with
Bolivia calendar arithmetic and clamped to the end of the month.

S8. The issuing user is printed on cotización and garantía. If the account record no longer exists,
the line is omitted — never `No registrado`, never an invented name. Data exists
(`proformas.Proforma.CreatedByAccountID`, `httpapi/proformas.go:275`; `sales.Detail.CreatedByAccountID`,
`httpapi/sales.go:624`); the join to `auth_accounts` does not.

S9. The branch block prints the name only. Address and phone do not exist anywhere
(`migrations/001_data_foundation.sql:2-8`, `017_admin_soft_delete.sql:3`; `locations` has `id`,
`name`, `deleted_at`), so they are a future vertical. The dead fields
`proforma.Document.BranchAddress` and `BranchPhone` (`proforma/proforma.go:96-97`, joined at
`sheet.go:77`, never filled) are removed.

S10. The loan receipt (`warrantycase/receipt.go`) inherits the same paper shape without any content
change. Its contracts stay (`receipt_test.go:70-208`).

S11. Each paper's tests are updated to the new page size, the new copy and the new columns, and
assert the new literal strings. No existing absence contract is weakened or deleted.

## Tasks

| ID | Specs | Route | Commit |
|----|-------|-------|--------|
| T1 | S1-S4 | paper package + logo + palette + cotización | `c9bc048` `c8fad1d` `2b8305c` |
| T2 | S1-S3, S5 | acta de despacho | `49652d5` |
| T3a | S1-S3 | garantía: the skin only, content and copy untouched | `08d2458` |
| T3b | S6-S8 | garantía: CÓDIGO, Vence, usuario, the three literal blocks | `b2d2c7c` `18a3f5e` |
| T4 | S1-S3, S10 | comprobante de préstamo | `34bd226` |
| T5 | S8, S9 | cotización: usuario emisor, dead fields | `3802185` |
| T6 | S1-S11 | the four papers' prose docs still say A4 | `f5e29dd` `afb4ef4` |

## Log

L1 (verbatim, user): «mira, he creado una carpeta @PDF-assets en el proyecto. contiene los modelos
que debemos colocar en los PDFs descargables que tiene el proyeco. PDF DE GARANTIA, PDF DE PROFORMA,
PDF DE DESPACHO. podemos explorar para cachar mejor?»

L2 (verbatim): «Va en Bs. tomalos solo como ejemplo claramente no debemos seguirlos al pie de la
letra. ahi puedes valorarlo vos, si podemos mientras aparezca el icono, porque el png es el mismo
que esta embebido en los PDFS. la mision es adaptas estos modelos a lo que nostros tenemos pa, sin
inventarnos nada. entiendes? sigamos explorando aun no toquemos codigo, quiero que quede claro lo que
hay que hacer»

L3 (verbatim): «1. No es necesario. 2. no entiendo esto 3. el vencimiento de la garantia ya se
establece en el punto de venta, explora como esta el PDF hoy en dia, solo es adaptarlo 4. Hoja carta
pa 5. ese texto debe ser tal cual. la idea es trabajar sobre los PDF que ya tenemos.»

L4 (verbatim): «aun no toquemos codigo, seguimos explorando y decidiendo»

L5 (verbatim): «eso de direccion/telefono, lo dejamos para una vertical futura. entonces nos ponemos
al dia con master local y remoto, hacemos rama nueva y comenzamos»

L6. Exploration findings that shape the plan, all with `path:line` in the Specs: four server-side
`fpdf` renderers and no shared helper; no image is registered anywhere; tests are structural (regex
over the uncompressed content stream plus millimetre coordinates), never pixel comparisons, so
fidelity to the model is verified by rendering and looking at the artifact, not by a test.

L7. Decisions taken by the agent where the model and the data disagree: cotización keeps
`Total cotizado` (S4); the acta keeps `ACTA DE DESPACHO` and `Despachada` (S5); the garantía prints
no single `Vencimiento` in the header but a `Vence` column per row (S6); brand on paper is the
model's red `#C00000` with the real logo, recorded as a deliberate divergence from the app's wine
`#7A1F3D`.

L8. Deferred out of scope, by user decision: branch address and phone (needs columns on `locations`,
an admin screen and the data of each branch).

L9. Slice boundary, recorded because T1 alone passes the usual size: from `origin/master`
`e03838c`, T1 lands 1417 authored changed lines in three commits — `c9bc048` the reference assets and
this document, `c8fad1d` the shared package, `2b8305c` the quote on it. The delivery shape (one PR or
chained slices) is chosen when publishing, not here.

L10. Measured on Carta: 190 lines now occupy 6 pages instead of 4, because the sheet is shorter and
the usable band narrower (165.1 mm). The 60-lines-to-2-pages contract holds.

L11. **T3 was attempted as one unit and reverted.** One worker took the certificate from A4 to Carta,
added the two columns, the derived expiry, the user join and the three fixed blocks in a single diff.
After two turns the package was red with ten failures, four of them introduced by the fixes
themselves, and the failing set had moved rather than shrunk. The worker's tracked changes were
reverted to `master` and its four new files quarantined in `/tmp/t3-quarantine/` for the next writer
to mine, not to be trusted. The other three papers stayed green throughout. The unit was too large: the
certificate is the only one of the four that is not a skin swap, and its pagination (the header per
page, the payments block kept together, the closing blocks on a fresh page) is where the assertions
fight. It is split into **T3a** (the skin, content and copy untouched) and **T3b** (the new content),
each with its own writer and its own green.

L12. **The independent verification ran, and four things came back.** It confirmed the four papers on
Carta at the 72 pt margins, the real logo in place of the wine square, the red `#C00000` band with
the striped rows, the acta's money-free content, the quote's empty payment block, the certificate's
`CODIGO` and `Vence` columns with the expiry derived per unit and the `Usuario:` line that disappears
with the account, the Bolivia-time `Fecha`, and the four absence contracts intact. It found four
things, all closed. The certificate still drew the bare `GARANTÍA` of the A4 sheet it replaces,
fixed in `8fff1e8` with a test that pins the drawn title. `measure_test.go` was a probe that measured
and asserted nothing, deleted in that same commit. Two assertions counted bytes over the whole file
where the drawn text is what they mean — the embedded logo's PNG carries `Bs`, `$` and `QR` as pixel
bytes — so they were rewired to count the drawn text. And three numbers in these Specs were wrong on
the sheet: S1's usable width is 468 pt, not 469; S6's legend carries nine causes, not six; and S6's
control table is twelve rows here against the model's eleven. The three sentences are corrected
above: the code was right, the prose was not.

L13. **Slice boundary, measured again at the end.** From `origin/master` `e03838c` the branch carries
5440 authored changed lines (4695 insertions, 745 deletions across 42 files, binaries excluded) in
13 commits: `c9bc048` `c8fad1d` `2b8305c` `34bd226` `49652d5` `f99d3c1` `08d2458` `b2d2c7c`
`18a3f5e` `3802185` `f5e29dd` `afb4ef4` `8fff1e8`. The delivery shape — one PR, or chained slices
cut where a task already ended and each with its own green — is the human's decision at publishing
time. It is **pending, not decided** here, and L9's boundary, taken when T1 was the whole branch, is
superseded by this one.

L14. **What the restyle did not do**, so a later reader does not assume it: the branch block still
prints the name only — address and phone stay deferred to a future vertical as L8 records, and the
dead `BranchAddress`/`BranchPhone` fields were removed rather than filled. No document was created or
removed: the four papers are restyled in place. And the four papers keep the contracts they had — no
money on the acta, no payment block on the cotización, no totals on the loan receipt. The logo is the
`go:embed`-ed `apps/api/internal/paper/logo.png` copied from `PDF-assets/`, not `PDF-assets/` read at
runtime (S2).

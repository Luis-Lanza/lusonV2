# The quote sheet

`internal/proforma` is the printed paper of one quote (proforma/cotización): `Render(doc)` returns the
bytes of a Carta portrait PDF, 215.9×279.4 mm = 612×792 pt. It is a **pure renderer**: it imports the
standard library and `github.com/go-pdf/fpdf` and nothing else — no store, no HTTP layer, no React. The
document arrives already persisted; the sheet prints it and never recalculates a price, a subtotal or a
total.

Nothing of this paper charges money. It states no payment, registers no charge and grants no warranty:
its only closing figure is the quoted total.

## Contract

```go
func Render(doc Document) ([]byte, error)
```

`Document`, `Line`, `Customer`, `Money` and `LineKind` are the package's own plain types, so the sheet
can be rendered from any source that can fill them.

| Field | Meaning |
|---|---|
| `Number` | the quote number of its own series, e.g. `PF-2-000012` (S13) |
| `BranchName` | the branch that quotes (S3); a branch has a name and nothing else in this system (S9) |
| `UserName` | the display name of the account that issued the quote, drawn as `Usuario:` beside the client, and absent when that account is gone (S8) |
| `IssuedAt` | when the quote was issued, in the zone the paper must show |
| `ValidUntil` | until when it is valid (S9) |
| `Customer` | `Name`, `Phone`, `Document` (S6) |
| `Lines` | `Quantity`, `ProductName`, `Kind`, `Detail`, `UnitPrice`, `Subtotal` |
| `Total` | the stored total of the document |

`Kind` is the kind of the quoted product **in the words the paper prints**: `BatteryLine` (`"Batería"`)
or `OtherLine` (`"Otro producto"`). A battery and any other sellable product are both quotable (S10);
the kind is the only difference the paper shows.

`Money` is the canonical amount of the database: exactly two decimals, no symbol, no separator
(`"96000.00"`). `Money.Text()` renders it as the paper prints it — `Bs 96.000,00` — and fails on a
value that is not a canonical amount. Formatting works on integer cents, so no binary float ever
touches an amount and the printed amount is exactly the stored amount.

Amounts are printed as they arrive: the renderer prints, it does not audit. `Total` is not recomputed
from the lines and is not compared with them.

## The sheet

Carta portrait, 612×792 pt, with a content margin of 72 pt (25.4 mm) on each side — a usable band of
165.1 mm (468 pt), from 72 to 540 pt. The header and the stamp band are repeated on **every** page, and
60 lines take exactly two pages while the 190-line maximum takes six:

1. **Header.** The brand block (`Luson` with the branch name, the only data a branch has) and, on the right,
   `Cotización` with the number in large type. The number keeps its own series, so a quote number is
   never styled like, or mistaken for, a sale number (S13).
2. **Stamp band**, directly under the header: `No es comprobante de venta ni factura fiscal` and
   `No reserva mercadería: la disponibilidad se confirma al momento de la venta.` This is the one line
   of the paper that must be impossible to miss, and it appears on every page (S4, S12).
3. **Facts row:** `Sucursal`, `Emitida` (date and time) and `Válida hasta`, the expiry drawn in the
   colour of the document because it is the load-bearing fact of a quote (S9).
4. **Client block:** nombre, teléfono, documento, and under it `Usuario:`, the account that issued the
   quote. A value the client did not give prints as nothing at all, never as a zero.
5. **Lines table:** `Cant.` · `Producto` · `Detalle` · `Precio unit.` · `Subtotal`. The head is redrawn
   on every page, a row is never split across pages, and the amounts are right-aligned in the
   canonical money text.
6. **Closing block:** `Total cotizado` and the amount. There is **no payments block**: nothing was
   charged, so the paper never says how to pay, how much was paid or where the money went.
7. **Footer notes**, pinned to the bottom of the last page with the two signature lines: the prices
   are frozen at issue and a new quote is needed after the expiry (S7, S9), the goods are not reserved
   (S4), this is not a fiscal invoice (S12), and then `Firma del vendedor` and
   `Conformidad del cliente`.

## Refusals

`Render` returns `nil` bytes and an error wrapping `ErrInvalidDocument` instead of printing a broken
sheet when the document:

- has zero lines, or more than 190;
- has an empty or blank number, branch name or customer name;
- has a line with a quantity below 1;
- has a line with a non-positive unit price;
- has a line whose subtotal is not `unit price × quantity`;
- has a `ValidUntil` that is not after `IssuedAt`.

Two values that would print a lie are refused as well: a zero `IssuedAt` (the paper would date
itself `01/01/0001`) and a line without a product name or with a `Kind` outside the two words of the
catalogue. Money outside the canonical form is refused by the same path that formats it.

## Determinism

Compression is off (`SetCompression(false)`), text is translated to cp1252
(`UnicodeTranslatorFromDescriptor("")`) and control characters are stripped, the font and resource
catalogs are sorted (`SetCatalogSort(true)`), and the creation and modification dates of the PDF come
from `IssuedAt`, never from the clock. Two renders of the same `Document` therefore return identical
bytes, and the document stays greppable and structurally testable.

## Visual reference

`design/proformas/04-proforma-a4.html` is the artboard of this sheet. It is the spec of **what the
sheet says**, not HTML to copy.

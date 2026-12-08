# Dispatch act (Acta de despacho)

An **acta de despacho** is the Carta paper of one transfer: what left the origin branch, on which
day, who dispatched it and the whole detail of the merchandise, ready to print. The destination
signs that sheet **by hand**, in the real world, and keeps it as the record of what it received.

The system **generates the paper and can regenerate it forever**. It does not capture a
signature, does not store the signed sheet and does not record who signed (S3). What it already
records — who dispatched, from which branch, at what moment — is the backing of the act, never a
signature. Printing an act is a read: it moves no stock, writes no money and changes no document.

This contract is the fourth document of the house and follows the same family as the
[proforma](proformas.md) and its [sheet](proforma-sheet.md): one route, one Carta sheet, a stable file
name, and a paper that says what it is and what it is not.

## Two facts, one paper

A transfer leaves two different records, and the act is only the first one:

| | what it is | where it lives |
|---|---|---|
| **the dispatch** | what left the origin: lines, quantities, dispatcher, instant | the transfer itself, frozen at dispatch — this act |
| **the receipt** | what the destination counted when it arrived | the transfer's receipt and the [unified reconciliation](unified-reconciliation.md) |

The act says **only what was dispatched** (S4). There is no "Recibido" column on the paper: the
destination's count is loaded in the system, never written on the sheet. A shortage, an excess or
an unexpected line that the receipt records afterwards is **another fact**, with its own record
and its own history, and it never rewrites this paper (S10). The lines of a transfer are immutable
once created, so the sheet and the detail cannot drift apart.

## When the act exists

From the dispatch onward, and never before (S1). A transfer that has not left its origin has no
acta, and asking for one answers exactly what an unknown transfer answers:

| status | acta |
|---|---|
| `pending` | none — `404 not_found` |
| `approved` | none — `404 not_found` |
| `rejected` | none — `404 not_found` |
| `cancelled` | none — `404 not_found` |
| `in_transit` | the paper |
| `received` | the same paper the dispatch produced; the receipt added nothing to it |

The document is built from persisted data only: the reference the transfer already has, the two
locations, the dispatch instant, the dispatch activity and the immutable lines. It never reads
the clock and never recalculates a quantity, so **reprinting years later returns exactly the same
bytes** (S13).

## Who may download it

The acta belongs to the three audiences of a dispatch (S5), with no limit of time and no limit of
attempts:

| audience | how it reads the transfer |
|---|---|
| the **origin branch**, which prints the sheet when the merchandise leaves | as a participant |
| the **destination branch**, which downloads it from the moment it sees the transfer in transit | as a participant |
| the **Almacén** (location `1`), which audits every dispatch and is often neither side | through its own audit read, after the participant read refuses the id |

Any other branch answers **`404 not_found`**, never `403`: a forbidden answer would confirm that
the transfer exists. The refusal is byte-for-byte the one of a transfer that does not exist, and
it is the same refusal the detail route gives.

## Who dispatched

The person who dispatched is not a column of the transfer header: it is the `dispatch` entry of
the transfer's [personal activity](personal-transfer-activity.md), the same evidence the detail
already publishes. The paper prints that person and the branch they dispatched from.

The name is the account's display name, and its **username** when the display name is empty —
exactly the fallback [the personal activity contract](personal-transfer-activity.md) states, and
the reason a fresh installation can print an acta at all: `bootstrap.Provision` creates the first
three accounts with an empty `display_name`. The line is never printed blank. An acta is refused
(`503 service_unavailable`) only when the dispatch has no person at all: no dispatch activity, or
an activity whose account carries neither a display name nor a username. The Almacén may still
name its operators through the administration contract (`PATCH /api/admin/accounts/{id}`, see
[administration](administration.md)); the paper improves, it does not become possible.

## The route

`GET /api/transfers/{id}/dispatch-act.pdf`

| | |
|---|---|
| method | `GET`; any other method is `405 method_not_allowed` with `Allow: GET` |
| authority | a live session; the three audiences above |
| id | a canonical positive `int64` decimal segment. Anything else is `404 not_found`, exactly like an unknown transfer |
| query string | none. A `?` or any parameter is `400 invalid_request` |
| body | never read |

The answer is the paper itself:

| header | value |
|---|---|
| `Content-Type` | `application/pdf` |
| `Content-Disposition` | `attachment; filename="acta-<reference>.pdf"` |
| `Content-Length` | the exact length of the bytes |
| `Cache-Control` | `no-store` |
| `X-Content-Type-Options` | `nosniff` |

The file name is the **reference the transfer already has** (S7): `acta-TR-418.pdf`. The act takes
no numbering of its own, so the sheet and the detail title name the same document and two
downloads of the same transfer never collide. A reference that is not the frozen `TR-<digits>`
shape cannot name a file and is refused as `503 service_unavailable`.

The instant is the dispatch instant read in `America/La_Paz` (S12): a Bolivian day and hour, with
the zone stated under it in its own cell, like every other read of the system.

## The paper

Carta portrait pages — 215.9×279.4 mm = 612×792 pt, a 72 pt (25.4 mm) content margin on each side, a
165.1 mm (468 pt) usable band — in the visual family of the proforma and the warranty, with:

- the business name and the origin branch, the title **Acta de despacho** and the reference in its
  own box;
- a stamp band that cannot be missed: **Salida de mercadería entre sucursales**, and under it
  *No es comprobante de venta ni factura fiscal: deja constancia de lo que salió del origen*;
- three fact boxes: **Entrega** (the origin branch and *Origen del despacho*), **Recibe** (the
  destination branch and *Destino de la mercadería*) and **Despachada** (the Bolivian instant and
  *Hora de Bolivia*);
- the dispatcher line: **Despachó** *name* · *branch* · transferencia *reference*, *kind*. The
  name is the full name of whoever dispatched and, when the account has none, its username: the
  line is never empty;
- the table of what left — **Cant.**, **Producto** (with its kind under the name) and **Detalle** —
  one row per immutable line;
- two closing totals: **Líneas** and **Total de unidades**. There is no amount to close with,
  because a transfer moves no money;
- the **Observaciones** box, written by hand at the dispatch and at the receipt (open packages,
  visible damage, shortages), with the note that what the system records later does not change
  this paper;
- the two signature lines: **Entregado por** and **Recibido conforme**, each with room for
  *Aclaración · Carnet · Hora*, and the closing notes that state what the document is and is not.

### What it does not print

- **No prices and no costs.** The transfer tables hold no price and no cost, and the act prints no
  amount at all (S9). Inventing a figure on a signed sheet is lying.
- **No serial numbers.** A transfer moves catalogue identity and quantity; serials belong to the
  sale and to the warranty (S9).
- **No addresses and no phones.** The locations of this system have a name and nothing more
  (`apps/api/internal/catalog/locations.json` is `id` and `name`), so the act prints the business
  and the two branch names and invents no street and no telephone (S16). Adding them to the paper
  first means loading them into the branches: a different task, with its own migration and screen.
- **No signature.** Nothing is captured, nothing is stored and nobody is recorded as having signed
  (S3). The sheet has lines to sign on paper; the system only makes sure the sheet is there.

## Pagination

A transfer admits up to 190 lines, so the act paginates (S11): a row is never split across a page
break, the title, the stamp band and the table heading are repeated on every sheet — a loose sheet
still says which transfer it belongs to — and every foot carries **Página X de Y**. Measured on
Carta, 11 lines fit on one sheet and 12 open a second, and the 190-line maximum is eight sheets: 23
rows on the first, 27 on each of the next six, and 5 beside the closing block on the last. The closing
block (totals, observations and signatures) is reserved as one block, so the paper never ends on a
bare figure and the box that is filled by hand is never cut.

## The act on screen

The transfer detail publishes a block **Acta de despacho** with the same four facts, the count of
lines and the unit total of the paper, plus the download link and the notes about the two
handwritten signatures and about the act never changing (S6). Nobody has to download the PDF to
know what it carries.

Before the dispatch the same block states that there is no paper to sign yet, with a **disabled**
control and the reason beside it, so nobody looks for the sheet in the print menu. A rejected or a
cancelled transfer shows no block at all. The block reads only the transfer the detail already
holds: it makes no request of its own and prints no money.

## Errors

Every refusal is the house envelope, `{"error": "code"}`, with one code per cause:

| code | status | cause |
|---|---|---|
| `invalid_request` | 400 | the query string, the passive-read selector or the cookie framing is not the contract. |
| `unauthenticated` | 401 | no live session. |
| `not_found` | 404 | an unknown transfer, an id that is not a canonical positive integer, a transfer of another branch, a transfer that never left its origin, an ambiguous or unknown path. |
| `method_not_allowed` | 405 | a method other than `GET`, with `Allow: GET`. |
| `service_unavailable` | 503 | the database could not answer, the paper could not be drawn, the dispatch has no person at all (neither display name nor username), or the reference cannot name a file. The act is never described from a partial read. |

There is no `403` on this route for a transfer: a branch that is not a party is `not_found`.

## Wiring

`httpapi.registerTransfers` mounts the route beside the other transfer routes and
`NewWithTransfers` opts the installation in; `internal/transfers` owns the record and its reads —
`Store.Get` for the participants and `Store.DocumentRecord` for the Almacén's audit — and
`internal/transferact` owns the document (`From`) and the paper (`Render`). Without the transfers
store the routes stay unregistered, exactly like the rest of the vertical.

The acta is a read of the transfer vertical and nothing else: it writes no table, sends no
inventory hint and changes no state.

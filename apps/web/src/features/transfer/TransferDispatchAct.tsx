import { useId } from 'react';
import { transferQuantityTotal, type TransferRecord } from '../../domains/transferModel';
import { transferDispatchActFileName, transferDispatchActPath } from './transferAPI';
import './transfer-acta.css';

/**
 * The acta de despacho on screen (S6): the same facts, lines and totals the paper carries, so
 * nobody has to download the PDF to know what it says. It reads only the transfer the detail
 * already holds -- no request of its own -- and it prints no money at all (S9).
 */

/** The transfer kind in the words the paper prints under the dispatcher. */
const kindLabels: Record<TransferRecord['kind'], string> = {
  request_stock: 'Pedido de stock',
  send_to_warehouse: 'Envío al almacén',
  direct_shipment: 'Envío directo',
};

const beforeDispatch = 'Antes de despachar la transferencia no hay papel que firmar: el acta se genera cuando la mercadería sale de la sucursal.';

/**
 * The dispatch instant in the layout of the paper: a Bolivian day and hour (S12), with the zone
 * stated under it as the paper's own small line. It is not TransferDate because the acta labels
 * the zone in its own cell instead of appending it to the stamp.
 */
function boliviaStamp(value: string): string | null {
  const match = value.match(/^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.\d{1,9})?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/);
  if (!match) return null;
  const date = new Date(value.replace(/\.(\d{3})\d+/, '.$1'));
  if (!Number.isFinite(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat('es-BO', {
    timeZone: 'America/La_Paz', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date);
  const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(entry => entry.type === type)?.value;
  return `${part('day')}/${part('month')}/${part('year')} · ${part('hour')}:${part('minute')}`;
}

/**
 * Who dispatched and from which branch. The person is not a field of the transfer: it is the
 * one `dispatch` entry of the published activity.
 *
 * The name is resolved exactly as the paper resolves it in `apps/api/internal/transferact`
 * (`dispatcherOf`): the actor's display name, and when that is empty after trimming, the
 * account's username -- the accounts a fresh installation creates have no display name, and the
 * PDF prints the username instead of leaving the dispatcher line blank. Keep the two sides in
 * step: a screen that read only the display name would say "not recorded" about a paper that
 * names the person (S6). "No registrado" is only for a dispatched transfer with no `dispatch`
 * activity at all, never for a nameless account, so the cell is never blank.
 */
function dispatcher(record: TransferRecord): { name: string; location: string; recorded: boolean } {
  const entry = record.activity?.find(e => e.action === 'dispatch');
  if (!entry) return { name: 'No registrado', location: record.origin_location_name, recorded: false };
  const name = entry.actor.display_name.trim() || entry.actor.username.trim();
  return name ? { name, location: entry.location_name, recorded: true }
    : { name: 'No registrado', location: record.origin_location_name, recorded: false };
}

function lines(count: number): string {
  return count === 1 ? 'La 1 línea del acta es la de la tabla de arriba' : `Las ${count} líneas del acta son las de la tabla de arriba`;
}

export default function TransferDispatchAct({ record }: { record: TransferRecord }) {
  const titleID = useId();
  // A rejected or cancelled transfer has no acta and no block: nothing to print, nothing to wait.
  if (record.status === 'rejected' || record.status === 'cancelled') return null;
  // The acta exists from the dispatch onward (S1); before it there is only the reason and a
  // disabled control, so nobody looks for the paper in the print menu.
  if (record.status !== 'in_transit' && record.status !== 'received') {
    return <section className="transfer-acta transfer-acta-waiting" data-transfer-stage="acta" aria-labelledby={titleID}>
      <header className="transfer-acta-head">
        <div>
          <h2 id={titleID}>Acta de despacho</h2>
          <p className="transfer-acta-reason">{beforeDispatch}</p>
        </div>
        <div className="transfer-acta-actions">
          <button type="button" disabled>Descargar el acta (PDF)</button>
        </div>
      </header>
    </section>;
  }
  const stamp = boliviaStamp(record.dispatched_at) ?? 'Fecha no disponible';
  const who = dispatcher(record);
  const total = transferQuantityTotal(record);
  return <section className="transfer-acta" data-transfer-stage="acta" aria-labelledby={titleID}>
    <header className="transfer-acta-head">
      <div>
        <h2 id={titleID}>Acta de despacho</h2>
        <p>El papel que viaja con la mercadería y que firma el destino. Se imprime y se firma a mano.</p>
      </div>
      <div className="transfer-acta-actions">
        <span className="transfer-acta-tag">Lista para imprimir</span>
        <a className="transfer-acta-download" href={transferDispatchActPath(record.id)}
          download={transferDispatchActFileName(record.reference)}>Descargar el acta (PDF)</a>
      </div>
    </header>
    {/* The four facts of the paper. A branch prints its name and nothing else, because a name is
        all the system stores (S16). */}
    <dl className="transfer-acta-facts">
      <div><dt>Entrega</dt><dd>{record.origin_location_name}<small>Origen del despacho</small></dd></div>
      <div><dt>Recibe</dt><dd>{record.destination_location_name}<small>Destino de la mercadería</small></dd></div>
      <div><dt>Despachada</dt><dd className="transfer-acta-stamp">{stamp}<small>Hora de Bolivia</small></dd></div>
      <div><dt>Despachó</dt>
        <dd>{who.name}<small>{who.recorded ? `${who.location} · ${kindLabels[record.kind]}` : 'Sin persona registrada en el despacho'}</small></dd></div>
    </dl>
    <div className="transfer-acta-quiet">
      <p><b>{lines(record.items.length)}</b> —producto, detalle y cantidad—, y el acta cierra con {total === 1n
        ? '1 unidad' : `${total.toString()} unidades`}. No lleva importes: una transferencia no registra plata.</p>
      <p>El acta trae un espacio de <b>observaciones</b> y dos firmas, <b>Entregado por</b> y <b>Recibido conforme</b>,
        con lugar para aclaración, carnet y hora. Todo eso se completa a mano sobre el papel impreso.</p>
    </div>
    <p className="transfer-acta-frozen"><b>Esta acta no cambia nunca más.</b> Dice lo que salió de
      {' '}{record.origin_location_name} el {stamp}. Si al recibir faltan unidades o sobran, eso se registra al
      confirmar la recepción y queda como un hecho aparte: este papel sigue diciendo lo mismo, y se puede volver
      a descargar igual dentro de un año.</p>
  </section>;
}

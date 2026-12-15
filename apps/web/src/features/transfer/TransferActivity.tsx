import type { TransferActivityEntry } from '../../domains/transferModel';
import TransferDate from '../../shared/TransferDate';

const labels: Record<string, Record<string, string>> = {
  transfer: { create: 'Transferencia creada', approve: 'Transferencia aprobada', reject: 'Transferencia rechazada', dispatch: 'Transferencia despachada', receive: 'Transferencia recibida', cancel: 'Transferencia cancelada' },
  count: { propose: 'Corrección de conteo propuesta', accept: 'Corrección de conteo aceptada', reject: 'Corrección de conteo rechazada' },
  restitution: { propose: 'Restitución propuesta', accept: 'Restitución aceptada', reject: 'Restitución rechazada' },
  reconciliation: { propose: 'Regularización de despacho propuesta', accept: 'Regularización de despacho aceptada', reject: 'Regularización de despacho rechazada' },
  unified: { propose: 'Conciliación unificada propuesta', accept: 'Conciliación unificada aceptada', reject: 'Conciliación unificada rechazada' },
};

// Rendered inside the detail's existing mount-bound participant/history fence.
// Names are snapshots and React text, never markup or live directory lookups.
// A published event has no id of its own: the identity of the row is the fact it
// records, never its position, so a re-read that grows the list keeps every row's
// React identity and never reuses the row of another event.
function entryKey(event: TransferActivityEntry): string {
  return [event.category, event.action, event.recorded_at, event.location_id, event.actor.account_id, event.variant_id ?? ''].join('|');
}
export default function TransferActivity({ activity }: { activity?: readonly TransferActivityEntry[] }) {
  return <section className="transfer-activity" aria-label="Autoría personal" data-transfer-stage="activity">
    <h3>Autoría personal</h3>
    {activity?.length ? <>
      <ol className="transfer-activity-list">{activity.map(event => <li key={entryKey(event)}>
        <h4>{labels[event.category][event.action]}</h4>
        <p className="transfer-activity-meta"><strong>{event.actor.display_name || event.actor.username}</strong> · Ubicación: {event.location_name}
          {event.variant_id !== undefined && <> · Variante {event.variant_id}</>}</p>
        <TransferDate value={event.recorded_at} />
      </li>)}</ol>
      <p className="transfer-activity-note">Las operaciones sin autor personal registrado conservan únicamente la responsabilidad de la ubicación.</p>
    </> : <p className="transfer-activity-note transfer-activity-empty">Sin autor personal registrado; la responsabilidad histórica corresponde a la ubicación.</p>}
  </section>;
}

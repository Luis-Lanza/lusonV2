import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import TransferDetail from './TransferDetail';
import { transferViewOwner } from './ui';
import { identityOf } from '../../domains/model';
import { parseTransferRecord } from '../../domains/transferModel';
import type { DetailController } from './TransferDetail';
import type { TransferAuthority } from '../../useInventory';

it('T10 shows personal authorship only in participant history and retires it with authority', () => {
  const f = fixture();
  const record = parseTransferRecord(JSON.stringify({ ...wire(1, 2, 'approved'), activity: [{
    category: 'transfer', action: 'create', actor: { account_id: '20', username: 'snapshot', display_name: 'Ana histórica' },
    location_id: 2, location_name: 'Sucursal A', recorded_at: '2028-01-01T00:00:00.123456789Z',
  }] }));
  const view = render(f.element(record));
  expect(screen.queryByText('Ana histórica')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Ver historial' }));
  expect(screen.getByRole('region', { name: 'Autoría personal' })).toHaveTextContent('Ana histórica');
  expect(screen.getByRole('region', { name: 'Productos solicitados' })).toHaveTextContent('9223372036854775807');
  f.env.current = { ...f.env.current, epoch: 2 };
  view.rerender(f.element(record));
  expect(screen.queryByText('Ana histórica')).toBeNull();
});

it('T10 does not render personal evidence for an assigned nonparticipant detail', () => {
  const f = fixture(1, 2, 3);
  const record = parseTransferRecord(JSON.stringify({ ...wire(1, 2, 'approved'), activity: [{
    category: 'transfer', action: 'create', actor: { account_id: '20', username: 'private_actor', display_name: 'Personal privado' },
    location_id: 2, location_name: 'Sucursal A', recorded_at: '2028-01-01T00:00:00.123456789Z',
  }] }));
  render(f.element(record));
  expect(screen.queryByText('Personal privado')).toBeNull();
});

describe('S10 warehouse stock hold presentation', () => {
  it.each([2, 1])('states the pending request stock is already reserved for participant %s', async actor => {
    const f = fixture(1, 2, actor);
    render(f.element());
    await loaded();
    const products = screen.getByRole('region', { name: 'Productos solicitados' });
    expect(products).toHaveTextContent('Disponibilidad orientativa en Almacén. El stock de esta solicitud ya está reservado.');
    expect(products).toHaveTextContent('La solicitud completa ya está reservada en Almacén desde su creación.');
    expect(products).toHaveTextContent('La aprobación solo confirma la solicitud, sin reservar de nuevo ni mover stock.');
    expect(products).not.toHaveTextContent('se valida al aprobar');
    expect(products).not.toHaveTextContent('Al aprobar se reservan las cantidades');
    if (actor === 2) expect(products).toHaveTextContent('Pendiente de aprobación de Almacén.');
    else expect(products).not.toHaveTextContent('Pendiente de aprobación de Almacén.');
    fireEvent.click(screen.getByRole('button', { name: 'Ver historial' }));
    const summary = screen.getByLabelText('Resumen de solicitud');
    expect(summary).toHaveTextContent('La solicitud completa en Almacén ya está reservada desde su creación');
    expect(summary).toHaveTextContent('aprobar solo confirma la solicitud, sin reservar de nuevo ni mover existencias.');
    expect(summary).not.toHaveTextContent('Al aprobar se revalida y reserva');
  });
});

describe('U1 pending approver presentation', () => {
  it('keeps unknown stock advisory and recovers with passive refresh for the approver', async () => {
    let failing = true;
    const f = fixture(1, 2, 1, async () => failing ? Promise.reject(new Error('unavailable')) : catalog(1, 1, 2, '0'));
    render(<TransferDetail controller={f.controller} ownerTag={transferViewOwner(f.env.current)!}
      record={f.record} actions={() => <button type="button">Review sentinel</button>} />);
    await screen.findByRole('alert');
    expect(screen.getByRole('table')).toHaveTextContent('Disponibilidad no disponible');
    expect(screen.getByRole('table')).not.toHaveTextContent('0 uds.');
    expect(screen.getByRole('button', { name: 'Review sentinel' })).toBeEnabled();
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar stock de origen' }));
    await loaded();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('table')).toHaveTextContent('0 uds.');
    expect(screen.getByRole('button', { name: 'Review sentinel' })).toBeEnabled();
    expect(f.fetch).toHaveBeenCalledTimes(2);
    expect(f.fetch.mock.calls.every(([, init]) => init?.method === 'GET'
      && new Headers(init.headers).get('X-Luson-Passive') === '1')).toBe(true);
  });
  it('groups products and actions with compact route and closed discoverable history', async () => {
    const f = fixture();
    render(<TransferDetail controller={f.controller} ownerTag={transferViewOwner(f.env.current)!}
      record={f.record} actions={() => <button type="button">Review sentinel</button>} />);
    await loaded();
    const products = screen.getByRole('region', { name: 'Productos solicitados' });
    expect(products).toHaveTextContent('18446744073709551614');
    const table = within(products).getByRole('table');
    expect(table).toHaveTextContent('9223372036854775807');
    for (const row of table.querySelectorAll('tbody tr')) {
      expect(row.querySelector('[data-label="Solicitadas"]')).toHaveTextContent('9223372036854775807');
      expect(row.querySelector('[data-label="Disponibles en origen"]')).toHaveTextContent('9223372036854775807 uds.');
    }
    expect(within(products).getByRole('button', { name: 'Review sentinel' })).toBeVisible();
    expect(within(products).getByRole('button', { name: 'Actualizar stock de origen' })).toBeEnabled();
    expect(screen.getByLabelText('Ruta física')).toHaveTextContent('Almacén → Sucursal A');
    expect(screen.queryByRole('region', { name: 'Historial de la solicitud' })).not.toBeInTheDocument();
    const history = screen.getByRole('button', { name: 'Ver historial' });
    expect(history).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(history);
    expect(screen.getByRole('region', { name: 'Historial de la solicitud' })).toBeVisible();
    expect(history).toHaveAttribute('aria-expanded', 'true');
    expect(screen.queryByText('Ver desglose')).not.toBeInTheDocument();
    expect(f.fetch).toHaveBeenCalledOnce();
    expect(f.fetch.mock.calls[0][1]?.method ?? 'GET').toBe('GET');
  });
});

describe('F4 pending proposal stock and hierarchy', () => {
  it.each([1, 2])('preserves loading, unknown, zero and exact stock for participant %s', async actor => {
    const waiting = deferred();
    let read = () => waiting.promise;
    const f = fixture(2, 1, actor, () => read());
    render(f.element());
    expect(document.querySelector('.transfer-pending-detail')).not.toBeNull();
    expect(screen.getByRole('region', { name: 'Productos propuestos' })).toBeVisible();
    expect(screen.getByRole('columnheader', { name: 'Propuestas' })).toBeVisible();
    expect(screen.queryByRole('columnheader', { name: /Reservadas/ })).toBeNull();
    expect(screen.getByRole('table')).toHaveTextContent('Consultando stock…');
    expect(screen.getByRole('button', { name: 'Actualizar stock de origen' })).toBeDisabled();
    await act(async () => waiting.reject(new Error('unavailable')));
    expect(screen.getByRole('table')).toHaveTextContent('Disponibilidad no disponible');
    expect(screen.getByRole('alert')).toHaveTextContent('La propuesta completa sigue disponible para revisión.');
    fireEvent.click(screen.getByRole('button', { name: 'Ver historial' }));
    expect(screen.getByLabelText('Resumen de propuesta')).toHaveTextContent('Requiere aprobación deAlmacén');
    read = async () => catalog(2, 1, 2, '0');
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar stock de origen' }));
    await loaded();
    expect(screen.getByRole('table')).toHaveTextContent('0 uds.');
    read = async () => catalog(2);
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar stock de origen' }));
    await loaded();
    expect(screen.getByRole('table')).toHaveTextContent('9223372036854775807 uds.');
    expect(screen.queryByRole('button', { name: /Aprobar/ })).toBeNull();
    expect(f.fetch).toHaveBeenCalledTimes(3);
    expect(f.fetch.mock.calls.every(([url, init]) => String(url).includes('location_id=2')
      && init?.method === 'GET' && new Headers(init.headers).get('X-Luson-Passive') === '1')).toBe(true);
  });
});

describe('U2 approved stock request at physical origin', () => {
  it.each([1, 2])('states the physical-origin dispatch wait once for participant %s', actor => {
    const f = fixture(1, 2, actor);
    render(f.element(parseTransferRecord(JSON.stringify(wire(1, 2, 'approved')))));
    const products = screen.getByRole('region', { name: 'Productos solicitados' });
    expect(products).toHaveTextContent(`Las 18446744073709551614 baterías están reservadas en Almacén. ${actor === 1 ? 'Pendiente de despacho.' : 'Pendiente de despacho desde Almacén.'}`);
    expect(products.textContent?.match(/Pendiente de despacho/g)).toHaveLength(1);
    expect(f.fetch).not.toHaveBeenCalled();
  });
  it.each([[1, 2], [2, 3]])('shows immutable own reservations and closed audit history at origin %s', (origin, destination) => {
    const f = fixture(origin, destination, origin);
    const record = parseTransferRecord(JSON.stringify(wire(origin, destination, 'approved')));
    render(<TransferDetail controller={f.controller} ownerTag={transferViewOwner(f.env.current)!}
      record={record} actions={() => <><button type="button">Dispatch sentinel</button><button type="button">Cancel sentinel</button></>} />);
    const products = screen.getByRole('region', { name: 'Productos solicitados' });
    expect(products).toHaveTextContent('2 variantes · 18446744073709551614 baterías');
    expect(products).toHaveTextContent(`Las 18446744073709551614 baterías están reservadas en ${names[origin - 1]}. Pendiente de despacho.`);
    const table = within(products).getByRole('table');
    expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual([
      'Batería', 'Polaridad', 'Solicitadas', 'Reservadas para esta solicitud',
    ]);
    for (const row of table.querySelectorAll('tbody tr')) {
      expect(row.querySelector('[data-label="Solicitadas"]')).toHaveTextContent(/^9223372036854775807$/);
      expect(row.querySelector('[data-label="Reservadas para esta solicitud"]')).toHaveTextContent(/^9223372036854775807 uds\.$/);
      expect(row.querySelector('td small')).toHaveTextContent(/^75\.125 Ah · [LR]$/);
    }
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(within(products).getByRole('button', { name: 'Dispatch sentinel' })).toBeVisible();
    expect(within(products).getByRole('button', { name: 'Cancel sentinel' })).toBeVisible();
    expect(screen.getByLabelText('Ruta física')).toHaveTextContent(`${names[origin - 1]} → ${names[destination - 1]}`);
    expect(document.querySelector('.transfer-detail-summary')).toBeNull();
    expect(document.querySelector('.transfer-detail-cards')).toBeNull();
    expect(screen.queryByRole('button', { name: /Actualizar/ })).not.toBeInTheDocument();
    const history = screen.getByRole('button', { name: 'Ver historial' });
    expect(history).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Historial de la solicitud' })).not.toBeInTheDocument();
    fireEvent.click(history);
    const audit = screen.getByRole('region', { name: 'Historial de la solicitud' });
    expect(history).toHaveAttribute('aria-controls', audit.id);
    expect(audit).toHaveTextContent(`Ubicación: ${names[destination - 1]}`);
    expect(audit).toHaveTextContent(`Ubicación: ${names[origin - 1]}`);
    expect(within(audit).getByRole('heading', { name: 'Solicitud aprobada y stock reservado' })).toBeVisible();
    expect(audit.querySelectorAll('time')).toHaveLength(2);
    fireEvent.click(history);
    expect(history).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Historial de la solicitud' })).not.toBeInTheDocument();
    expect(f.fetch).not.toHaveBeenCalled();
  });

  it.each(['destination', 'direct', 'send-to-warehouse', 'rejected'])('scopes approved presentation for the %s context', context => {
    const f = fixture(1, 2, context === 'destination' ? 2 : 1);
    const original = wire(context === 'send-to-warehouse' ? 2 : 1, context === 'send-to-warehouse' ? 1 : 2,
      context === 'rejected' ? 'rejected' : 'approved');
    const record = parseTransferRecord(JSON.stringify(context === 'direct' ? { ...original, kind: 'direct_shipment',
      creator_location_id: 1, creator_location_name: 'Almacén', decided_at: original.created_at } : original));
    render(f.element(record));
    expect(!!document.querySelector('.transfer-approved-detail')).toBe(context !== 'rejected');
    fireEvent.click(screen.getByRole('button', { name: 'Ver historial' }));
    expect(screen.getByRole('region', { name: context === 'direct' ? 'Historial del envío' : context === 'send-to-warehouse' ? 'Historial de la propuesta' : 'Historial de la solicitud' })).toBeVisible();
    expect(screen.queryByRole('columnheader', { name: /Reservadas para/ }) !== null).toBe(context !== 'rejected');
    expect(f.fetch).not.toHaveBeenCalled();
  });
});

describe('F1 participant transit detail', () => {
  const routes = [
    ['request_stock', 1, 3], ['request_stock', 2, 3],
    ['direct_shipment', 1, 3], ['send_to_warehouse', 2, 1],
  ] as const;
  it.each(routes.flatMap(([kind, origin, destination]) => [origin, destination].map(actor => ({ kind, origin, destination, actor }))))(
    'shows immutable sent quantities and typed history for $kind at $actor', ({ kind, origin, destination, actor }) => {
    const f = fixture(origin, destination, actor);
    const original = wire(origin, destination, 'approved');
    const record = parseTransferRecord(JSON.stringify({ ...original, kind, status: 'in_transit',
      ...(kind === 'direct_shipment' ? { creator_location_id: origin, creator_location_name: names[origin - 1], decided_at: original.created_at } : {}),
      dispatch_location_id: origin, dispatched_at: '2028-01-03T00:00:00Z' }));
    render(<TransferDetail controller={f.controller} ownerTag={transferViewOwner(f.env.current)!}
      record={record} actions={() => <><button type="button">Receive sentinel</button><p role="alert">Recovery sentinel</p></>} />);
    const products = screen.getByRole('region', { name: 'Productos enviados' });
    expect(products).toHaveTextContent('2 variantes · 18446744073709551614 baterías');
    expect(products).toHaveTextContent(`Pendiente de recepción en ${names[destination - 1]}. El stock todavía no fue acreditado.`);
    const table = within(products).getByRole('table', { name: 'Baterías enviadas' });
    expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Batería', 'Polaridad', 'Enviadas']);
    for (const row of table.querySelectorAll('tbody tr')) {
      expect(row.querySelector('[data-label="Enviadas"]')).toHaveTextContent(/^9223372036854775807$/);
      expect(row.querySelector('td small')).toHaveTextContent(/^75\.125 Ah · [LR]$/);
    }
    expect(table).toHaveTextContent('Original · Immutable-1');
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('spinbutton')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Actualizar/ })).not.toBeInTheDocument();
    expect(document.querySelector('.transfer-detail-summary')).toBeNull();
    expect(products).not.toHaveTextContent(/Reserva propia consumida|Faltante|Exceso|Stock acreditado:/);
    expect(within(products).getByRole('button', { name: 'Receive sentinel' })).toBeVisible();
    expect(within(products).getByRole('alert')).toHaveTextContent('Recovery sentinel');
    expect(screen.getByLabelText('Ruta física')).toHaveTextContent(`${names[origin - 1]} → ${names[destination - 1]}`);
    expect(document.querySelector('.transfer-transit-heading')).toHaveTextContent(kind === 'direct_shipment'
      ? 'Envío directo de Almacén' : kind === 'send_to_warehouse' ? 'Propuesta de envío a Almacén' : 'Solicitud de stock');
    const historyLabel = kind === 'direct_shipment' ? 'Historial del envío'
      : kind === 'send_to_warehouse' ? 'Historial de la propuesta' : 'Historial de la solicitud';
    const toggle = screen.getByRole('button', { name: 'Ver historial' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: historyLabel })).not.toBeInTheDocument();
    fireEvent.click(toggle);
    const history = screen.getByRole('region', { name: historyLabel });
    expect(within(history).getByRole('heading', { level: 2, name: historyLabel })).toBeVisible();
    expect(toggle).toHaveAttribute('aria-controls', history.id);
    expect(within(history).getAllByRole('heading', { level: 3 }).map(heading => heading.textContent)).toEqual(['Autoría personal', ...(kind === 'direct_shipment'
      ? ['Envío creado, autorizado y stock reservado', 'Envío despachado'] : kind === 'send_to_warehouse'
        ? ['Propuesta creada', 'Propuesta aprobada y stock reservado', 'Envío despachado']
        : ['Solicitud creada', 'Solicitud aprobada y stock reservado', 'Solicitud despachada'])]);
    expect(within(history).getByRole('region', { name: 'Autoría personal' })).toHaveTextContent('Sin autor personal registrado');
    expect(Array.from(history.querySelectorAll('time')).map(time => time.getAttribute('title'))).toEqual(kind === 'direct_shipment'
      ? [record.created_at, record.dispatched_at] : [record.created_at, record.decided_at, record.dispatched_at]);
    expect(history).toHaveTextContent(`Ubicación: ${record.creator_location_name}`);
    if (kind === 'direct_shipment') expect(history).not.toHaveTextContent(/aprob|Aprob/);
    else expect(history).toHaveTextContent(`Ubicación: ${record.approver_location_name}`);
    expect(history).toHaveTextContent(`Origen: ${record.origin_location_name}`);
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: historyLabel })).not.toBeInTheDocument();
    expect(f.fetch).not.toHaveBeenCalled();
  });

  it.each(['unrelated', 'approved'])('leaves %s outside the transit adaptation', context => {
    const origin = 1;
    const destination = 3;
    const f = fixture(origin, destination, context === 'unrelated' ? 2 : destination);
    const original = wire(origin, destination, 'approved');
    const record = parseTransferRecord(JSON.stringify({ ...original,
      ...(context === 'approved' ? {} : { status: 'in_transit', dispatch_location_id: origin, dispatched_at: '2028-01-03T00:00:00Z' }),
    }));
    render(f.element(record));
    expect(document.querySelector('.transfer-transit-detail')).toBeNull();
    expect(screen.queryByRole('region', { name: 'Productos enviados' })).not.toBeInTheDocument();
    if (context === 'approved') fireEvent.click(screen.getByRole('button', { name: 'Ver historial' }));
    expect(screen.getByRole('region', { name: 'Historial de la solicitud' })).toBeVisible();
    expect(f.fetch).not.toHaveBeenCalled();
  });
});

describe('F4a original receipt overview', () => {
  it('puts route, immutable totals and comparison before discrepancy lanes without inventing restitution balances', () => {
    const f = fixture(); const original = wire(1, 2, 'approved');
    const record = parseTransferRecord(JSON.stringify({ ...original, status: 'received',
      items: original.items.map(item => ({ ...item, quantity: '5' })),
      dispatch_location_id: 1, dispatched_at: '2028-01-03T00:00:00Z',
      receipt_location_id: 2, received_at: '2028-01-04T00:00:00Z',
      receipt: { items: [
        { variant_id: 1, expected_quantity: '5', actual_quantity: '2', available_quantity: '2' },
        { variant_id: 2, expected_quantity: '5', actual_quantity: '7', available_quantity: '5' },
        { variant_id: 3, expected_quantity: '0', actual_quantity: '4', available_quantity: '0' },
      ], exceptions: [
        { variant_id: 1, kind: 'shortage', quantity: '3' },
        { variant_id: 2, kind: 'excess', quantity: '2' },
        { variant_id: 3, kind: 'unexpected', quantity: '4' },
      ] } }));
    render(f.element(record));
    fireEvent.click(screen.getByText('Ver recepción original'));
    const overview = screen.getByRole('region', { name: 'Recepción original' });
    const metrics = within(overview);
    expect(metrics.getByText('Baterías enviadas').nextElementSibling).toHaveTextContent(/^10$/);
    expect(metrics.getByText('Recibidas físicamente (original)').nextElementSibling).toHaveTextContent(/^13$/);
    expect(metrics.getByText('Stock acreditado (recepción original)').nextElementSibling).toHaveTextContent(/^7$/);
    const table = screen.getByRole('table', { name: 'Detalle de recepción' });
    expect(overview.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(table).toHaveTextContent('75.125 Ah · L');
    expect(table).toHaveTextContent('75.125 Ah · R');
    expect(table).toHaveTextContent('Faltante: 3');
    expect(table).toHaveTextContent('Exceso: 2');
    expect(table).toHaveTextContent('Variante inesperada 3');
    expect(table).toHaveTextContent('Inesperada: 4');
    expect(table.parentElement).toHaveClass('receipt-detail-comparison');
    expect(screen.queryByRole('table', { name: 'Baterías solicitadas' })).not.toBeInTheDocument();
    expect(document.querySelector('.transfer-detail-cards')).toBeNull();
    expect(overview).toHaveTextContent('Las correcciones posteriores muestran el conteo efectivo por separado');
    expect(overview).not.toHaveTextContent(/restituid|restituci|pendiente de resolución/i);
    expect(f.fetch).not.toHaveBeenCalled();
  });
});

describe('W2 direct warehouse history', () => {
  it.each(['approved', 'in_transit', 'cancelled', 'received'])('retains creation authorization truthfully in %s history', status => {
    const f = fixture(); const original = wire(1, 2, 'approved');
    const record = parseTransferRecord(JSON.stringify({ ...original, kind: 'direct_shipment', status,
      creator_location_id: 1, creator_location_name: 'Almacén', decided_at: original.created_at,
      ...(status === 'cancelled' ? { cancellation_location_id: 1, cancelled_at: '2028-01-03T00:00:00Z' } : {}),
      ...(status === 'in_transit' || status === 'received' ? { dispatch_location_id: 1, dispatched_at: '2028-01-03T00:00:00Z' } : {}),
      ...(status === 'received' ? { receipt_location_id: 2, received_at: '2028-01-04T00:00:00Z',
        receipt: { items: original.items.map(item => ({ variant_id: item.variant_id, expected_quantity: item.quantity,
          actual_quantity: item.quantity, available_quantity: item.quantity })), exceptions: [] } } : {}) }));
    render(f.element(record));
    expect(!!document.querySelector('.transfer-received-detail')).toBe(status === 'received');
    if (status === 'received') {
      const summary = screen.getByText('Ver recepción original');
      expect(summary.closest('details')).not.toHaveAttribute('open');
      fireEvent.click(summary);
      expect(screen.getByRole('table', { name: 'Detalle de recepción' })).toBeVisible();
    } else expect(screen.queryByText('Ver recepción original')).not.toBeInTheDocument();
    const historyLabel = 'Historial del envío';
    if (status === 'approved' || status === 'in_transit' || status === 'received' || status === 'cancelled') {
      expect(screen.queryByRole('region', { name: historyLabel })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Ver historial' }));
    }
    const history = within(screen.getByRole('region', { name: historyLabel }));
    expect(history.getByRole('heading', { name: 'Envío creado, autorizado y stock reservado' })).toBeVisible();
    expect(history.queryByRole('heading', { name: 'Solicitud aprobada y stock reservado' })).not.toBeInTheDocument();
    expect(history.getByText('31/12/2027 · 20:00 (hora Bolivia)')).toHaveAttribute('title', original.created_at);
    expect(screen.queryByText('Decidida (UTC):')).not.toBeInTheDocument();
    if (status === 'approved') expect(screen.getAllByText('Pendiente de despacho').length).toBeGreaterThan(0);
    expect(f.fetch).not.toHaveBeenCalled();
  });
});

const names = ['Almacén', 'Sucursal A', 'Sucursal B'];
function wire(origin = 1, destination = 2, status = 'pending') {
  const creator = destination === 1 ? origin : destination;
  const approver = destination === 1 ? 1 : origin;
  return {
    id: '9007199254740993', reference: 'TR-9007199254740993', kind: destination === 1 ? 'send_to_warehouse' : 'request_stock', status,
    created_at: '2028-01-01T00:00:00.123456789Z',
    creator_location_id: creator, creator_location_name: names[creator - 1],
    origin_location_id: origin, origin_location_name: names[origin - 1],
    destination_location_id: destination, destination_location_name: names[destination - 1],
    approver_location_id: approver, approver_location_name: names[approver - 1],
    ...(status === 'pending' ? {} : { decision_location_id: approver, decided_at: '2028-01-02T00:00:00.000000001Z' }),
    items: [1, 2].map(variant_id => ({ ...identityOf({ variant_id, kind: 'battery' as const,
      name: `Original · Immutable-${variant_id}`, detail: `75.125 Ah · ${variant_id === 1 ? 'L' : 'R'}`,
      battery: { brand: 'Original', model: `Immutable-${variant_id}`, capacity_ah: '75.125', polarity: variant_id === 1 ? 'L' as const : 'R' as const },
      fields: null }), quantity: '9223372036854775807' })),
  };
}
function deferred() {
  let resolve!: (value: Response) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Response>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function catalog(source: number, page = 1, total = 2, available = '9223372036854775807') {
  const length = Math.min(50, Math.max(0, total - (page - 1) * 50));
  const items = Array.from({ length }, (_, index) => {
    const variant = (page - 1) * 50 + index + 1;
    return `{"variant_id":${variant},"catalog_entry_id":1,"kind":"battery","name":"LIVE NOT ORIGINAL · Different","detail":"35 Ah · L","battery":{"brand":"LIVE NOT ORIGINAL","model":"Different","capacity_ah":"35","polarity":"L"},"fields":null,"existing":${available},"reserved":0,"available":${available}}`;
  });
  return new Response(`{"location":{"id":${source},"name":"${names[source - 1]}"},"page":${page},"page_size":50,"total_variants":${total},"items":[${items.join(',')}]}`, { headers: { 'Content-Type': 'application/json' } });
}
function fixture(origin = 1, destination = 2, assigned = 1, override?: (url: string, init: RequestInit) => Promise<Response>) {
  const env: { current: TransferAuthority } = { current: { epoch: 1, ready: true, sessionGeneration: 1,
    session: { authenticated: true, csrf_token: 'a'.repeat(43), identity: { account_id: assigned, username: 'test', location: { id: assigned, name: names[assigned - 1] } }, expires_at: '2030-01-01T00:00:00Z' } } };
  const listeners = new Set<() => void>();
  const controller: DetailController = {
    authorityEpoch: 1, getTransferAuthority: () => env.current,
    subscribeTransferInvalidation: () => () => {},
    subscribeSourceInventoryInvalidation: callback => { listeners.add(callback); return () => { listeners.delete(callback); }; },
    settleUnauthorized: vi.fn(async () => 'unavailable' as const),
  };
  const fetch = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = String(input);
    return override ? override(url, init) : Promise.resolve(catalog(origin));
  });
  vi.stubGlobal('fetch', fetch);
  const ownerTag = transferViewOwner(env.current)!;
  const record = parseTransferRecord(JSON.stringify(wire(origin, destination)));
  const element = (value = record) => <TransferDetail controller={controller} ownerTag={ownerTag} record={value} />;
  return { env, controller, listeners, fetch, record, element };
}
async function loaded() { await waitFor(() => expect(screen.getByRole('button', { name: 'Actualizar stock de origen' })).toBeEnabled()); }
afterEach(() => vi.unstubAllGlobals());

describe('A06b persisted outcome and history', () => {
  it('starts closed-outcome history collapsed even when Pending history was open', async () => {
    const f = fixture(); const view = render(f.element()); await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Ver historial' }));
    expect(screen.getByRole('region', { name: 'Historial de la solicitud' })).toBeVisible();
    view.rerender(f.element(parseTransferRecord(JSON.stringify(wire(1, 2, 'rejected')))));
    expect(screen.getByRole('button', { name: 'Ver historial' })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('region', { name: 'Historial de la solicitud' })).toBeNull();
    expect(f.fetch).toHaveBeenCalledOnce();
  });
  it.each(['pending', 'approved', 'rejected'])('renders only persisted %s events and request-owned whole quantities', async status => {
    for (const [origin, destination] of [[1, 2], [1, 3], [2, 3], [3, 2], [2, 1], [3, 1]]) {
      for (const assigned of [origin, destination]) {
        const f = fixture(origin, destination, assigned);
        const record = parseTransferRecord(JSON.stringify(wire(origin, destination, status)));
        const view = render(f.element(record));
        if (status === 'pending') await loaded();
        const historyToggle = screen.queryByRole('button', { name: 'Ver historial' });
        if (historyToggle) fireEvent.click(historyToggle);
        const proposal = destination === 1;
        const history = screen.getByRole('region', { name: proposal ? 'Historial de la propuesta' : 'Historial de la solicitud' });
        const events = within(history).getAllByRole('listitem');
        expect(events).toHaveLength(status === 'pending' ? 1 : 2);
        expect(within(history).getAllByRole('list')).toHaveLength(1);
        expect(events[0]).toHaveTextContent(proposal ? 'Propuesta creada' : 'Solicitud creada');
        expect(events[0]).toHaveTextContent(`Ubicación: ${record.creator_location_name}`);
        expect(events[0].querySelector('time')).toHaveTextContent('31/12/2027 · 20:00 (hora Bolivia)');
        expect(events[0].querySelector('time')).toHaveAttribute('datetime', record.created_at);
        const metrics = screen.getByRole('region', { name: historyToggle ? proposal ? 'Productos propuestos' : 'Productos solicitados' : 'Cantidades de la solicitud' });
        expect(within(metrics).getByLabelText(proposal ? 'Baterías propuestas' : 'Baterías solicitadas')).toHaveTextContent(/^18446744073709551614$/);
        if (record.status === 'pending') {
          expect(within(metrics).queryByLabelText('Baterías reservadas en esta solicitud')).not.toBeInTheDocument();
          if (origin === 1 && record.kind === 'request_stock') expect(history).toHaveTextContent('La solicitud completa en Almacén ya está reservada desde su creación');
          else expect(history).not.toHaveTextContent(/reservad/i);
          expect(history).not.toHaveTextContent(/aprobada|rechazada/i);
        } else {
          if (record.status !== 'approved' && record.status !== 'rejected') throw new Error('Expected persisted Approved or Rejected decision');
          expect(events[1]).toHaveTextContent(record.status === 'approved' ? proposal ? 'Propuesta aprobada y stock reservado' : 'Solicitud aprobada y stock reservado' : proposal ? 'Propuesta rechazada' : 'Solicitud rechazada');
          expect(events[1]).toHaveTextContent(`Ubicación: ${names[record.decision_location_id - 1]}`);
          expect(events[1].querySelector('time')).toHaveTextContent('01/01/2028 · 20:00 (hora Bolivia)');
          expect(events[1].querySelector('time')).toHaveAttribute('datetime', record.decided_at);
          if (record.status === 'approved') {
            const reservations = metrics.querySelectorAll(`[data-label="Reservadas para esta ${proposal ? 'propuesta' : 'solicitud'}"]`);
            expect(reservations).toHaveLength(2);
            for (const quantity of reservations) expect(quantity).toHaveTextContent(/^9223372036854775807 uds\.$/);
          } else {
            expect(within(metrics).queryByRole('columnheader', { name: /Reservadas/ })).toBeNull();
            expect(metrics).toHaveTextContent('No reserva ni mueve stock.');
          }
          expect(f.fetch).not.toHaveBeenCalled();
        }
        expect(history).not.toHaveTextContent(/test|Encargado|Empleado|motivo|despacho|recepción|cancel/i);
        expect(document.body).not.toHaveTextContent(/Disponible actual|Disponible restante|Reserva total/);
        expect(screen.queryByRole('button', { name: /Despachar|Recibir|Cancelar|Aprobar|Rechazar/ })).not.toBeInTheDocument();
        expect(screen.getByRole('table')).toHaveTextContent('75.125 Ah');
        view.unmount();
      }
    }
  });
  it('keeps unknown Pending stock separate from a persisted Rejected outcome without live stock metrics', async () => {
    const f = fixture(2, 1, 1, async () => catalog(2, 1, 0));
    const view = render(f.element());
    await loaded();
    expect(screen.getByRole('table')).toHaveTextContent('Disponibilidad no disponible');
    expect(screen.queryByLabelText('Baterías reservadas en esta solicitud')).not.toBeInTheDocument();
    const rejected = parseTransferRecord(JSON.stringify(wire(2, 1, 'rejected')));
    view.rerender(f.element(rejected));
    expect(screen.queryByLabelText('Baterías reservadas en esta solicitud')).toBeNull();
    expect(screen.getByRole('table')).not.toHaveTextContent('Disponible');
    expect(screen.getByLabelText('Productos propuestos')).toHaveTextContent('No reserva ni mueve stock');
    expect(f.fetch).toHaveBeenCalledOnce();
  });
  it.each(['location', 'generation', 'unready'])('removes persisted private history and metrics after %s authority changes', mode => {
    const f = fixture(3, 2, 2);
    const record = parseTransferRecord(JSON.stringify(wire(3, 2, 'approved')));
    const view = render(f.element(record));
    fireEvent.click(screen.getByRole('button', { name: 'Ver historial' }));
    expect(screen.getByRole('region', { name: 'Historial de la solicitud' })).toBeVisible();
    if (mode === 'unready') f.env.current.ready = false;
    if (mode === 'generation') f.env.current.sessionGeneration = 2;
    if (mode === 'location' && f.env.current.session?.authenticated) f.env.current.session.identity.location.id = 1;
    view.rerender(f.element(record));
    expect(screen.queryByRole('region', { name: 'Historial de la solicitud' })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Cantidades de la solicitud' })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/9007199254740993|2028-01|Immutable/);
    expect(f.fetch).not.toHaveBeenCalled();
  });
});

describe('A06a immutable physical review', () => {
  it.each([[1, 2, 1], [1, 3, 3], [2, 3, 2], [3, 2, 3], [2, 1, 1], [3, 1, 3]])('reviews %s → %s for participant %s without a client actor substitution', async (origin, destination, assigned) => {
    const f = fixture(origin, destination, assigned);
    render(f.element());
    await loaded();
    const table = screen.getByRole('table', { name: destination === 1 ? 'Baterías propuestas' : 'Baterías solicitadas' });
    expect(document.body).toHaveTextContent('18446744073709551614');
    expect(within(table).getAllByText('9223372036854775807')).toHaveLength(2);
    expect(within(table).getAllByText(/^75\.125 Ah · [LR]$/)).toHaveLength(2);
    expect(Array.from(table.querySelectorAll('tbody tr')).map(row => row.getAttribute('data-variant-id'))).toEqual(['1', '2']);
    expect(table).toHaveTextContent('Original · Immutable-1');
    expect(table).toHaveTextContent('Izquierda [L]');
    expect(table).toHaveTextContent('Derecha [R]');
    expect(document.body).not.toHaveTextContent('LIVE NOT ORIGINAL');
    const historyToggle = screen.queryByRole('button', { name: 'Ver historial' });
    if (historyToggle) fireEvent.click(historyToggle);
    const metadata = screen.getByLabelText(historyToggle ? destination === 1 ? 'Historial de la propuesta' : 'Historial de la solicitud' : 'Resumen de solicitud');
    expect(within(metadata).getByText('31/12/2027 · 20:00 (hora Bolivia)')).toHaveAttribute('title', '2028-01-01T00:00:00.123456789Z');
    const summary = screen.getByLabelText(destination === 1 ? 'Resumen de propuesta' : 'Resumen de solicitud');
    expect(summary).toHaveTextContent(`Ubicación creadora${names[(destination === 1 ? origin : destination) - 1]}`);
    expect(summary).toHaveTextContent(`Requiere aprobación de${names[(destination === 1 ? 1 : origin) - 1]}`);
    expect(summary).toHaveTextContent(`${destination === 1 ? 'propuesta' : 'solicitud'} completa en ${names[origin - 1]}`);
    expect(summary).toHaveTextContent('no mueve existencias ni aumenta el stock del destino');
    const url = new URL(String(f.fetch.mock.calls[0][0]), 'http://localhost');
    expect(url.searchParams.get('location_id')).toBe(String(origin));
    expect(url.searchParams.get('page_size')).toBe('50');
    expect(f.fetch.mock.calls[0][1]).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect(new Headers(f.fetch.mock.calls[0][1]?.headers).get('X-Luson-Passive')).toBe('1');
    expect(document.querySelector('.transfer-detail-cards') !== null).toBe(assigned === 1 && !historyToggle);
    expect(document.body).not.toHaveTextContent('Verificadas en origen');
  });
  it.each(['approved', 'rejected'])('preserves truthful %s terminal metadata without loading a fabricated stock snapshot', async status => {
    for (const [origin, destination] of [[1, 2], [1, 3], [2, 3], [3, 2], [2, 1], [3, 1]]) {
      for (const assigned of [origin, destination]) {
        const f = fixture(origin, destination, assigned);
        const view = render(f.element(parseTransferRecord(JSON.stringify(wire(origin, destination, status)))));
        expect(f.fetch).not.toHaveBeenCalled();
        const historyToggle = screen.queryByRole('button', { name: 'Ver historial' });
        if (historyToggle) fireEvent.click(historyToggle);
        const metadata = screen.getByLabelText(historyToggle ? destination === 1 ? 'Historial de la propuesta' : 'Historial de la solicitud' : 'Resumen de solicitud');
        expect(within(metadata).getByText('01/01/2028 · 20:00 (hora Bolivia)')).toHaveAttribute('title', '2028-01-02T00:00:00.000000001Z');
        expect(within(metadata).getByText('31/12/2027 · 20:00 (hora Bolivia)')).toHaveAttribute('title', '2028-01-01T00:00:00.123456789Z');
        expect(screen.queryByText('Esta solicitud todavía no reserva ni mueve stock.')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Actualizar stock de origen' })).not.toBeInTheDocument();
        expect(historyToggle ? screen.getByLabelText(destination === 1 ? 'Productos propuestos' : 'Productos solicitados') : metadata).toHaveTextContent(
          status === 'approved' ? historyToggle ? `baterías están reservadas en ${names[origin - 1]}` : `solicitud completa está reservada en ${names[origin - 1]}` : 'No reserva ni mueve stock');
        expect(historyToggle ? screen.getByLabelText(destination === 1 ? 'Productos propuestos' : 'Productos solicitados') : screen.getByRole('table')).toHaveTextContent('18446744073709551614');
        expect(screen.getByRole('table')).not.toHaveTextContent('Disponible');
        expect(screen.queryByText(/Encargado|Empleado|usuario/)).not.toBeInTheDocument();
        view.unmount();
      }
    }
  });
  it('loads the complete origin catalog across pages without changing original item order', async () => {
    const f = fixture(2, 1, 1, async url => catalog(2, Number(new URL(url, 'http://localhost').searchParams.get('page')), 51));
    render(f.element());
    await loaded();
    expect(f.fetch).toHaveBeenCalledTimes(2);
    expect(String(f.fetch.mock.calls[1][0])).toContain('page=2');
    expect(screen.getByRole('table')).toHaveTextContent('Original · Immutable-2');
    expect(screen.getByRole('table')).not.toHaveTextContent('Different');
  });
  it('never invents zero or a verified badge while loading', async () => {
    const d = deferred();
    const f = fixture(1, 2, 1, () => d.promise);
    render(f.element());
    expect(screen.getByRole('table')).toHaveTextContent('Consultando stock…');
    expect(screen.getByRole('table')).not.toHaveTextContent('0 disponibles');
    expect(screen.getByRole('table')).toHaveTextContent('9223372036854775807');
    await act(async () => d.resolve(catalog(1)));
    await loaded();
  });
  it.each([0, 1])('missing original variants in a valid catalog of %s rows remain unknown, not zero', async total => {
    const f = fixture(1, 2, 2, async () => catalog(1, 1, total));
    render(f.element());
    await loaded();
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('Disponibilidad no disponible');
    expect(table).not.toHaveTextContent('0 disponibles');
    expect(within(table).getAllByText('9223372036854775807')).toHaveLength(2);
  });
  it.each([401, 403, 404, 503])('sanitizes stock HTTP %s without reading a private body or hiding immutable items', async status => {
    const text = vi.fn(async () => 'PRIVATE STOCK BODY');
    const response = { status, text } as unknown as Response;
    const f = fixture(1, 2, 2, async () => response);
    render(f.element());
    await screen.findByRole('alert');
    expect(text).not.toHaveBeenCalled();
    expect(document.body).not.toHaveTextContent('PRIVATE');
    expect(screen.getByRole('table')).toHaveTextContent('Original · Immutable-1');
    expect(screen.getByRole('table')).not.toHaveTextContent('0 disponibles');
    expect(f.controller.settleUnauthorized).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
  });
  it('keeps all items visible under advisory shortage and never gates approval by a live catalog quantity', async () => {
    const f = fixture(1, 2, 2, async () => catalog(1, 1, 2, '0'));
    render(<TransferDetail controller={f.controller} ownerTag={transferViewOwner(f.env.current)!} record={f.record} actions={() => <button type="button">Review sentinel</button>} />);
    await loaded();
    expect(screen.getByRole('table')).toHaveTextContent('0 uds.');
    expect(screen.getByRole('region', { name: 'Productos solicitados' })).toHaveTextContent('18446744073709551614');
    expect(screen.getByRole('button', { name: 'Review sentinel' })).toBeEnabled();
  });
  it('clears stale catalog immediately, coalesces dirty invalidations, and ignores the dirty result', async () => {
    let next: ReturnType<typeof deferred> | null = null;
    const f = fixture(1, 2, 2, async () => next ? next.promise : catalog(1));
    render(f.element());
    await loaded();
    next = deferred();
    act(() => { for (const listener of f.listeners) listener(); });
    await waitFor(() => expect(f.fetch).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('table')).not.toHaveTextContent('9223372036854775807 uds.');
    act(() => { for (const listener of f.listeners) { listener(); listener(); } });
    expect(f.fetch).toHaveBeenCalledTimes(2);
    const dirty = next;
    next = null;
    await act(async () => dirty.resolve(catalog(1, 1, 2, '17')));
    await waitFor(() => expect(f.fetch).toHaveBeenCalledTimes(3));
    await loaded();
    expect(screen.getByRole('table')).not.toHaveTextContent('17 uds.');
    expect(screen.getByRole('table')).toHaveTextContent('9223372036854775807 uds.');
    expect(f.fetch.mock.calls.every(([, init]) => new Headers(init?.headers).get('X-Luson-Passive') === '1')).toBe(true);
  });
  it('a failed refresh removes old advisory values, and manual retry remains passive', async () => {
    let failing = false;
    const f = fixture(1, 2, 2, async () => failing ? Promise.reject(new Error('PRIVATE')) : catalog(1));
    render(f.element());
    await loaded();
    failing = true;
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar stock de origen' }));
    await screen.findByRole('alert');
    expect(screen.getByRole('table')).not.toHaveTextContent('9223372036854775807 uds.');
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Actualizar stock de origen' }));
    await loaded();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(new Headers(f.fetch.mock.calls.at(-1)![1]?.headers).get('X-Luson-Passive')).toBe('1');
  });
  it.each(['unready', 'account', 'location', 'csrf', 'generation', 'username', 'expiry'])('fences retained stock callback and private render on in-place %s mutation', async mode => {
    const f = fixture(1, 2, 2);
    const view = render(f.element());
    await loaded();
    const button = screen.getByRole('button', { name: 'Actualizar stock de origen' });
    const session = f.env.current.session!;
    if (!session.authenticated) throw new Error('fixture');
    if (mode === 'unready') f.env.current.ready = false;
    if (mode === 'account') session.identity.account_id = 3;
    if (mode === 'location') session.identity.location.id = 3;
    if (mode === 'csrf') session.csrf_token = 'b'.repeat(43);
    if (mode === 'generation') f.env.current.sessionGeneration = 2;
    if (mode === 'username') session.identity.username = 'replacement';
    if (mode === 'expiry') session.expires_at = '2031-01-01T00:00:00Z';
    fireEvent.click(button);
    act(() => { for (const listener of f.listeners) listener(); });
    expect(f.fetch).toHaveBeenCalledOnce();
    view.rerender(f.element());
    expect(document.body).not.toHaveTextContent('Immutable');
    expect(document.body).not.toHaveTextContent('9007199254740993');
  });
  it.each(['success', '401'])('ignores an abort-ignoring old-authority %s stock completion', async outcome => {
    const d = deferred();
    const f = fixture(1, 2, 2, () => d.promise);
    const view = render(f.element());
    await waitFor(() => expect(f.fetch).toHaveBeenCalledOnce());
    f.env.current.ready = false;
    view.rerender(f.element());
    expect(f.fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => d.resolve(outcome === 'success' ? catalog(1) : new Response('PRIVATE', { status: 401 })));
    expect(document.body).not.toHaveTextContent('Immutable');
    expect(f.controller.settleUnauthorized).not.toHaveBeenCalled();
  });
  it('aborts on unmount and detaches passive subscriptions without altering the original record', async () => {
    const d = deferred();
    const f = fixture(1, 2, 2, () => d.promise);
    const before = JSON.stringify(f.record, (_key, value) => typeof value === 'bigint' ? value.toString() : value);
    const view = render(f.element());
    await waitFor(() => expect(f.fetch).toHaveBeenCalledOnce());
    view.unmount();
    expect(f.listeners.size).toBe(0);
    expect(f.fetch.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => d.resolve(catalog(1)));
    expect(JSON.stringify(f.record, (_key, value) => typeof value === 'bigint' ? value.toString() : value)).toBe(before);
  });
});

describe('T3 extracts another kind', () => {
  const product = (variant_id: number, name: string, detail: string, number: string) => ({ variant_id, kind: 'other' as const,
    name, detail, battery: null, fields: [{ name: 'volumen en L', kind: 'number' as const, unit: 'L', number }], quantity: '3' });
  it('labels a product line by its name and detail without inventing a battery cell', async () => {
    const f = fixture();
    const record = parseTransferRecord(JSON.stringify({ ...wire(1, 2, 'pending'),
      catalogue_kind: 'other', items: [product(210, 'Agua acidulada', 'volumen en L: 5 L', '5')] }));
    render(f.element(record));
    const products = screen.getByRole('region', { name: 'Productos solicitados' });
    const row = within(products).getByRole('row', { name: /Agua acidulada/ });
    expect(row).toHaveAttribute('data-kind', 'other');
    expect(row.querySelector('strong')).toHaveAttribute('title', 'Agua acidulada');
    expect(row.querySelector('small')).toHaveAttribute('title', 'volumen en L: 5 L');
    expect(row).toHaveTextContent('volumen en L: 5 L');
    expect(row).not.toHaveTextContent('Ah');
    expect(row).not.toHaveTextContent('Izquierda'); expect(row).not.toHaveTextContent('Derecha');
    expect(within(products).queryByText('LIVE NOT ORIGINAL')).not.toBeInTheDocument();
  });
  it('renders every line of a document whose catalogue kind is empty by its own identity', () => {
    const f = fixture();
    const record = parseTransferRecord(JSON.stringify({ ...wire(1, 2, 'pending'), catalogue_kind: '',
      items: [{ ...wire(1, 2).items[0], quantity: '2' }, product(210, 'Agua acidulada', 'volumen en L: 5 L', '5')] }));
    expect(record.catalogue_kind).toBe('');
    render(f.element(record));
    const products = screen.getByRole('region', { name: 'Productos solicitados' });
    const battery = within(products).getByRole('row', { name: /Original · Immutable-1/ });
    const other = within(products).getByRole('row', { name: /Agua acidulada/ });
    expect(battery).toHaveAttribute('data-kind', 'battery');
    expect(battery).toHaveTextContent('75.125 Ah · L'); expect(battery).toHaveTextContent('Izquierda [L]');
    expect(other).toHaveAttribute('data-kind', 'other');
    expect(other).toHaveTextContent('volumen en L: 5 L'); expect(other).not.toHaveTextContent('Izquierda');
  });
});

describe('T2 redesigned detail stage', () => {
  it.each(['pending', 'approved', 'in_transit', 'received', 'rejected'] as const)(
    'marks the %s detail root and keeps the state and route at the top of the stage header', async status => {
      const f = fixture(1, 2, 1);
      const base = wire(1, 2, status === 'pending' ? 'pending' : status);
      const record = parseTransferRecord(JSON.stringify({
        ...base,
        ...(status === 'in_transit' || status === 'received'
          ? { dispatch_location_id: 1, dispatched_at: '2028-01-03T00:00:00Z' } : {}),
        ...(status === 'received'
          ? { receipt_location_id: 2, received_at: '2028-01-04T00:00:00Z',
            receipt: { items: base.items.map(item => ({ variant_id: item.variant_id,
              expected_quantity: item.quantity, actual_quantity: item.quantity,
              available_quantity: item.quantity })), exceptions: [] } } : {}),
      }));
      render(f.element(record));
      if (status === 'pending') await loaded();
      const root = document.querySelector<HTMLElement>('[data-transfer-stage="detail"]');
      expect(root).not.toBeNull();
      expect(root).toHaveClass('transfer-detail');
      const head = root!.querySelector<HTMLElement>('.transfer-stage-head');
      expect(head).not.toBeNull();
      expect(within(head!).getByRole('heading', { level: 1, name: record.reference })).toBeVisible();
      const route = screen.getByLabelText('Ruta física');
      expect(head!.contains(route)).toBe(true);
      expect(route).toHaveTextContent(`${names[0]} → ${names[1]}`);
    });
});

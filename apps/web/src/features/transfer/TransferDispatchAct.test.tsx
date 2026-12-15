import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import TransferDispatchAct from './TransferDispatchAct';
import TransferDetail from './TransferDetail';
import { transferViewOwner } from './ui';
import { identityOf } from '../../domains/model';
import { parseTransferRecord, type TransferRecord, type TransferStatus } from '../../domains/transferModel';
import type { DetailController } from './TransferDetail';
import type { TransferAuthority } from '../../useInventory';

// The acta is a screen of persisted data only (S6): every fixture below is what the server
// publishes, and no test downloads anything.

const names = ['Almacén', 'Sucursal A', 'Sucursal B'];
const heading = 'Acta de despacho';
const download = 'Descargar el acta (PDF)';
const beforeDispatch = 'Antes de despachar la transferencia no hay papel que firmar: el acta se genera cuando la mercadería sale de la sucursal.';

function line(variant_id: number, quantity: string) {
  const polarity = variant_id % 2 === 0 ? 'R' as const : 'L' as const;
  return { ...identityOf({ variant_id, kind: 'battery' as const, name: `Marca · Modelo-${variant_id}`,
    detail: `75 Ah · ${polarity}`,
    battery: { brand: 'Marca', model: `Modelo-${variant_id}`, capacity_ah: '75', polarity }, fields: null }), quantity };
}

const activity = [
  { category: 'transfer', action: 'create', actor: { account_id: '7', username: 'creadora', display_name: 'Ana Creadora' },
    location_id: 3, location_name: names[2], recorded_at: '2028-01-01T12:00:00Z' },
  { category: 'transfer', action: 'approve', actor: { account_id: '8', username: 'aprobador', display_name: 'Beto Aprobador' },
    location_id: 2, location_name: names[1], recorded_at: '2028-01-02T12:00:00Z' },
  { category: 'transfer', action: 'dispatch', actor: { account_id: '9', username: 'despachante', display_name: 'Marta Giménez' },
    location_id: 2, location_name: names[1], recorded_at: '2028-01-03T14:04:00Z' },
];

function wire(status: TransferStatus, extra: Record<string, unknown> = {}) {
  const decided = status === 'pending' ? {} : { decision_location_id: 2, decided_at: '2028-01-02T12:00:00Z' };
  const dispatched = status === 'in_transit' || status === 'received'
    ? { dispatch_location_id: 2, dispatched_at: '2028-01-03T14:04:00Z' } : {};
  const received = status === 'received' ? { receipt_location_id: 3, received_at: '2028-01-04T12:00:00Z',
    receipt: { items: [
      { variant_id: 1, expected_quantity: '12', actual_quantity: '12', available_quantity: '12' },
      { variant_id: 2, expected_quantity: '8', actual_quantity: '6', available_quantity: '6' },
    ], exceptions: [{ variant_id: 2, kind: 'shortage', quantity: '2' }] } } : {};
  const cancelled = status === 'cancelled'
    ? { cancellation_location_id: 3, cancelled_at: '2028-01-03T12:00:00Z' } : {};
  return {
    id: '418', reference: 'TR-418', kind: 'request_stock', status,
    created_at: '2028-01-01T12:00:00Z',
    creator_location_id: 3, creator_location_name: names[2],
    origin_location_id: 2, origin_location_name: names[1],
    destination_location_id: 3, destination_location_name: names[2],
    approver_location_id: 2, approver_location_name: names[1],
    items: [line(1, '12'), line(2, '8')],
    ...decided, ...dispatched, ...received, ...cancelled, ...extra,
  };
}
function record(status: TransferStatus, extra: Record<string, unknown> = {}): TransferRecord {
  return parseTransferRecord(JSON.stringify(wire(status, extra)));
}
function panel(): HTMLElement {
  return screen.getByRole('region', { name: heading });
}
function fact(label: string): HTMLElement {
  const term = within(panel()).getByText(label);
  const cell = term.closest('div');
  if (!cell) throw new Error(`No fact cell for ${label}`);
  return cell as HTMLElement;
}


describe('stage-audit acta redesign', () => {
  it.each(['in_transit', 'received'] as const)('marks the printable acta as the %s stage document', status => {
    render(<TransferDispatchAct record={record(status, { activity })} />);
    const section = panel();
    expect(section).toHaveAttribute('data-transfer-stage', 'acta');
    expect(section).toHaveClass('transfer-acta');
    expect(section.querySelector(':scope > header.transfer-acta-head')).not.toBeNull();
    expect(section.querySelector(':scope > dl.transfer-acta-facts')).not.toBeNull();
  });

  it.each(['pending', 'approved'] as const)('marks the waiting acta block as the acta stage on a %s transfer', status => {
    render(<TransferDispatchAct record={record(status)} />);
    expect(panel()).toHaveAttribute('data-transfer-stage', 'acta');
    expect(panel()).toHaveClass('transfer-acta-waiting');
  });
});

describe('T5 the acta block before the dispatch', () => {
  it.each(['rejected', 'cancelled'] as const)('renders nothing at all on a %s transfer', status => {
    const { container } = render(<TransferDispatchAct record={record(status)} />);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByRole('region', { name: heading })).toBeNull();
  });

  it.each(['pending', 'approved'] as const)('states that the paper does not exist yet on a %s transfer', status => {
    render(<TransferDispatchAct record={record(status)} />);
    expect(within(panel()).getByRole('heading', { level: 2, name: heading })).toBeVisible();
    expect(panel()).toHaveTextContent(beforeDispatch);
    const button = within(panel()).getByRole('button', { name: download });
    expect(button).toHaveAttribute('type', 'button');
    expect(button).toBeDisabled();
    // The reason sits beside the disabled control, exactly as the artboard shows it.
    expect(button.closest('div')).not.toBe(panel());
    expect(screen.queryByRole('link', { name: download })).toBeNull();
  });

  it.each(['pending', 'approved'] as const)('withholds every fact and the file name on a %s transfer', status => {
    render(<TransferDispatchAct record={record(status)} />);
    for (const label of ['Entrega', 'Recibe', 'Despachada', 'Despachó']) expect(panel()).not.toHaveTextContent(label);
    expect(panel()).not.toHaveTextContent('Lista para imprimir');
    expect(panel()).not.toHaveTextContent('acta-TR-418.pdf');
    expect(panel()).not.toHaveTextContent('unidades');
  });
});

describe('T5 the acta block once the transfer was dispatched', () => {
  it.each(['in_transit', 'received'] as const)('carries the four facts of the paper on a %s transfer', status => {
    render(<TransferDispatchAct record={record(status, { activity })} />);
    expect(within(panel()).getByRole('heading', { level: 2, name: heading })).toBeVisible();
    expect(panel()).toHaveTextContent('El papel que viaja con la mercadería y que firma el destino. Se imprime y se firma a mano.');
    expect(panel()).toHaveTextContent('Lista para imprimir');
    expect(fact('Entrega')).toHaveTextContent(names[1]);
    expect(fact('Recibe')).toHaveTextContent(names[2]);
    // 14:04 UTC is 10:04 in Bolivia, and the small line under the stamp names the zone.
    expect(fact('Despachada')).toHaveTextContent('03/01/2028 · 10:04');
    expect(fact('Despachada')).toHaveTextContent('Hora de Bolivia');
    expect(fact('Despachó')).toHaveTextContent('Marta Giménez');
    expect(fact('Despachó')).toHaveTextContent(`${names[1]} · Pedido de stock`);
  });

  it('takes the dispatcher from the dispatch activity and from no other action', () => {
    render(<TransferDispatchAct record={record('in_transit', { activity })} />);
    const cell = fact('Despachó');
    expect(cell).toHaveTextContent('Marta Giménez');
    expect(cell).not.toHaveTextContent('Beto Aprobador');
    expect(cell).not.toHaveTextContent('Ana Creadora');
  });

  it('falls back to the account username when the dispatcher has no display name, as the paper does', () => {
    // The accounts a fresh installation creates have no display name; the PDF prints the username
    // rather than an empty line, so the block prints the same fact (S6).
    const nameless = activity.map(entry => entry.action === 'dispatch'
      ? { ...entry, actor: { ...entry.actor, display_name: '', username: 'sucursal.b' } } : entry);
    render(<TransferDispatchAct record={record('in_transit', { activity: nameless })} />);
    const cell = fact('Despachó');
    expect(cell).toHaveTextContent('sucursal.b');
    expect(cell).toHaveTextContent(`${names[1]} · Pedido de stock`);
    expect(cell).not.toHaveTextContent('No registrado');
    expect(panel()).not.toHaveTextContent('Sin persona registrada en el despacho');
  });

  it('prefers the display name when the account has both, ignoring surrounding blanks', () => {
    const spaced = activity.map(entry => entry.action === 'dispatch'
      ? { ...entry, actor: { ...entry.actor, display_name: '  Marta Giménez  ', username: 'sucursal.b' } } : entry);
    render(<TransferDispatchAct record={record('in_transit', { activity: spaced })} />);
    expect(fact('Despachó')).toHaveTextContent('Marta Giménez');
    expect(fact('Despachó')).not.toHaveTextContent('sucursal.b');
  });

  it('says the lines of the acta are the table above and closes with the unit total', () => {
    render(<TransferDispatchAct record={record('in_transit')} />);
    expect(panel()).toHaveTextContent('Las 2 líneas del acta son las de la tabla de arriba');
    expect(panel()).toHaveTextContent('producto, detalle y cantidad');
    expect(panel()).toHaveTextContent('el acta cierra con 20 unidades');
    expect(panel()).toHaveTextContent('un espacio de observaciones');
    expect(panel()).toHaveTextContent('Entregado por');
    expect(panel()).toHaveTextContent('Recibido conforme');
    expect(panel()).toHaveTextContent('aclaración, carnet y hora');
  });

  it('freezes the paper in a quiet note apart from what the receipt registers', () => {
    render(<TransferDispatchAct record={record('received')} />);
    expect(panel()).toHaveTextContent('Esta acta no cambia nunca más');
    expect(panel()).toHaveTextContent(`Dice lo que salió de ${names[1]}`);
    expect(panel()).toHaveTextContent('un hecho aparte');
  });

  it('downloads by plain anchor with the reference as the file name', () => {
    render(<TransferDispatchAct record={record('in_transit')} />);
    const link = within(panel()).getByRole('link', { name: download });
    expect(link).toHaveAttribute('href', '/api/transfers/418/dispatch-act.pdf');
    expect(link).toHaveAttribute('download', 'acta-TR-418.pdf');
    // A plain link, never a fetch: the block owns no request.
    expect(link.tagName).toBe('A');
  });

  it('renders the block and says so when the dispatch has no recorded person', () => {
    render(<TransferDispatchAct record={record('in_transit', { activity: [] })} />);
    const cell = fact('Despachó');
    expect(cell).toHaveTextContent('No registrado');
    expect(cell.textContent).not.toBe('Despachó');
    expect(fact('Entrega')).toHaveTextContent(names[1]);
    expect(within(panel()).getByRole('link', { name: download })).toBeVisible();
  });

  it('prints no money anywhere in the block', () => {
    for (const status of ['in_transit', 'received'] as const) {
      const { unmount } = render(<TransferDispatchAct record={record(status)} />);
      const text = panel().textContent ?? '';
      expect(text).not.toMatch(/Bs|\$|USD|€/);
      expect(text).not.toMatch(/precio|costo|subtotal|importe de|total en bolivianos/i);
      // The facts band is a definition list, not an invoice: no figure is ever a cell of its own.
      expect(within(panel()).queryAllByRole('table')).toHaveLength(0);
      unmount();
    }
  });
});

// ---------------------------------------------------------------------------------
// The detail owns the placement: the block appears only where the paper can be printed.
// ---------------------------------------------------------------------------------

function fixture(assigned: number, origin = 2, destination = 3) {
  const env: { current: TransferAuthority } = { current: { epoch: 1, ready: true, sessionGeneration: 1,
    session: { authenticated: true, csrf_token: 'a'.repeat(43),
      identity: { account_id: assigned, username: 'test', location: { id: assigned, name: names[assigned - 1] } },
      expires_at: '2030-01-01T00:00:00Z' } } };
  const controller: DetailController = {
    authorityEpoch: 1, getTransferAuthority: () => env.current,
    subscribeTransferInvalidation: () => () => {},
    subscribeSourceInventoryInvalidation: () => () => {},
    settleUnauthorized: vi.fn(async () => 'unavailable' as const),
  };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(
    `{"location":{"id":${origin},"name":"${names[origin - 1]}"},"page":1,"page_size":50,"total_variants":0,"items":[]}`,
    { headers: { 'Content-Type': 'application/json' } })));
  const ownerTag = transferViewOwner(env.current)!;
  return { env, controller, ownerTag, origin, destination };
}
function detail(f: ReturnType<typeof fixture>, status: TransferStatus, extra: Record<string, unknown> = {}) {
  return <TransferDetail controller={f.controller} ownerTag={f.ownerTag} record={record(status, extra)} />;
}

describe('T5 the detail places the block', () => {
  it.each(['pending', 'approved'] as const)('shows the waiting block to a participant of a %s transfer', status => {
    const f = fixture(2);
    render(detail(f, status));
    expect(within(panel()).getByRole('button', { name: download })).toBeDisabled();
    expect(panel()).toHaveTextContent(beforeDispatch);
  });
  it.each(['rejected', 'cancelled'] as const)('shows no block at all on a %s transfer', status => {
    const f = fixture(2);
    const { container } = render(detail(f, status));
    expect(container.querySelector('.transfer-dispatch-act')).toBeNull();
    expect(screen.queryByRole('region', { name: heading })).toBeNull();
  });
  it.each(['in_transit', 'received'] as const)('shows the printable block to the origin, the destination and the warehouse of a %s transfer', status => {
    // S5: the three accounts download the paper, and the warehouse audits a dispatch where it is
    // neither side of the route.
    for (const assigned of [2, 3, 1]) {
      const f = fixture(assigned);
      const view = render(detail(f, status, { activity }));
      expect(within(panel()).getByRole('link', { name: download })).toHaveAttribute('href', '/api/transfers/418/dispatch-act.pdf');
      expect(fact('Despachó')).toHaveTextContent('Marta Giménez');
      view.unmount();
    }
  });
});

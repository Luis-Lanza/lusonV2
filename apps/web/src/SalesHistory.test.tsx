import { readFileSync } from 'node:fs';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import SalesHistory from './features/pos/SalesHistory';
import { anonymousCustomerLabel } from './domains/pointOfSaleModel';
import { salesHistoryUnavailable } from './domains/salesAPI';
import {
  saleReturnCompleteReason, saleReturnExpiredReason, saleReturnReasonMessage, saleReturnSessionMessage,
  saleReturnUnknownReason,
} from './domains/saleReturnModel';

const csrf = 'c'.repeat(43);

const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });

const summary = (overrides: Record<string, unknown> = {}) => ({
  id: 2, branch_sequence: 126, warranty_number: '2-000126', payment_method: 'mixed',
  customer_name: 'Marta Giménez', total: '96000.00', created_at: '2026-11-04T17:42:00Z', lines: 1,
  units_total: 3, units_with_warranty: 2,
  // T4/S15: every row of the page states what its sale already returned, zero included.
  returns: { returned_amount: '0.00', fully_returned: false }, ...overrides,
});
/** La segunda venta del historial: la que no se devuelve en estas pruebas. */
const secondSale = {
  id: 1, branch_sequence: 125, warranty_number: '2-000125', payment_method: 'cash',
  customer_name: 'Ramón Ibarra', total: '214000.00', created_at: '2026-11-04T16:10:00Z', lines: 2,
  units_total: 2, units_with_warranty: 0, returns: { returned_amount: '0.00', fully_returned: false },
};
const pageBody = (sales: readonly unknown[] = [summary(), summary(secondSale)],
  overrides: Record<string, unknown> = {}) => JSON.stringify({
  page: 1, page_size: 10, total_sales: 87, sales, ...overrides,
});
const detailBody = (overrides: Record<string, unknown> = {}) => JSON.stringify({
  id: 2, branch_sequence: 126, warranty_number: '2-000126', payment_method: 'cash',
  payments: [{ method: 'cash', amount: '320000.00' }],
  customer_name: 'Marta Giménez',
  customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310', address: 'Av. América 123' },
  total: '320000.00', created_at: '2026-11-04T17:42:00Z',
  lines: [
    {
      variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
      quantity: 1, unit_price: '96000.00', min_price: '85000.00', subtotal: '96000.00',
      units: [{ serial_number: 'ABC123', warranty_months: 12 }],
    },
    {
      variant_id: 3, catalog_entry_id: 3, brand: 'TOYO', model: 'NS60L', capacity_ah: '45', polarity: 'R',
      quantity: 2, unit_price: '112000.00', min_price: '100000.00', subtotal: '224000.00',
      units: [{ serial_number: 'TOYO-9', warranty_months: null }, { serial_number: 'TOYO-10', warranty_months: 24 }],
    },
  ],
  ...overrides,
});

/** The returns block the detail publishes: nothing came back yet and the month is open (S15). */
const openReturns = (overrides: Record<string, unknown> = {}) => ({
  returned_amount: '0.00', fully_returned: false, deadline: '2026-12-04T23:35:02Z', expired: false,
  lines: [{ variant_id: 1, sold: 1, returned: 0, remaining: 1 },
    { variant_id: 3, sold: 2, returned: 0, remaining: 2 }],
  units: [{ variant_id: 1, ordinal: 1, serial_number: 'ABC123', returned: false },
    { variant_id: 3, ordinal: 1, serial_number: 'TOYO-9', returned: false },
    { variant_id: 3, ordinal: 2, serial_number: 'TOYO-10', returned: false }],
  ...overrides,
});
const detailWithReturns = (returns: Record<string, unknown> = openReturns()) => detailBody({ returns });
/** One persisted return document, as the route answers it: the whole sale coming back. */
const returnReply = (overrides: Record<string, unknown> = {}) => JSON.stringify({ return: {
  id: 4, sale_id: 2, branch_location_id: 2, kind: 'cancelacion', amount: '320000.00',
  reason: 'Cliente devuelve todo', created_by_account_id: 2, created_at: '2026-11-05T15:10:00Z',
  lines: [
    { variant_id: 1, quantity: 1, unit_price: '96000.00', subtotal: '96000.00',
      units: [{ ordinal: 1, serial_number: 'ABC123' }] },
    { variant_id: 3, quantity: 2, unit_price: '112000.00', subtotal: '224000.00',
      units: [{ ordinal: 1, serial_number: 'TOYO-9' }, { ordinal: 2, serial_number: 'TOYO-10' }] },
  ],
  ...overrides,
} });
const posted = (init: RequestInit) => JSON.parse(String(init.body)) as Record<string, unknown>;

function harness(options: {
  page?: () => Response | Promise<Response>;
  detail?: () => Response | Promise<Response>;
  returns?: (url: string, body: string) => Response | Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (/^\/api\/sales\/[1-9]\d*\/returns$/.test(url)) {
      return options.returns?.(url, String(init.body ?? '')) ?? json(returnReply(), 201);
    }
    if (/^\/api\/sales\/[1-9]\d*$/.test(url)) return options.detail?.() ?? json(detailBody());
    if (url.startsWith('/api/sales?')) return options.page?.() ?? json(pageBody());
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls,
    reads: () => calls.filter(call => call.url.startsWith('/api/sales?')),
    details: () => calls.filter(call => /^\/api\/sales\/[1-9]\d*$/.test(call.url)),
    posts: () => calls.filter(call => call.init?.method === 'POST') };
}
const rowOf = (sequence: number) => screen.getByText(`#${sequence}`).closest('tr')!;
async function ready(h: ReturnType<typeof harness>) {
  render(<SalesHistory branch="Sucursal A" csrf={csrf} fetcher={h.fetcher} />);
  await screen.findByRole('table');
}
/** Opens the sale detail in the lateral drawer and returns the dialog, its detail region and the row button. */
async function openDetail(sequence = 126) {
  const trigger = screen.getByRole('button', { name: `Ver la venta ${sequence}` });
  trigger.focus();
  fireEvent.click(trigger);
  const dialog = await screen.findByRole('dialog', { name: `Venta #${sequence}` });
  expect(dialog).toHaveAttribute('aria-modal', 'true');
  const detail = await within(dialog).findByRole('region', { name: `Venta ${sequence}` });
  return { dialog, detail, trigger };
}
/** Closes the detail drawer through its own close button. */
async function closeDetail() {
  fireEvent.click(screen.getByRole('button', { name: 'Cerrar el detalle de la venta' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
}

describe('the sales history', () => {
  it('lists one row per sale with its number, its client, its label and both actions', async () => {
    const h = harness();
    await ready(h);
    const row = rowOf(126);
    expect(within(row).getByText('2-000126')).toBeInTheDocument();
    expect(within(row).getByText(/04\/11\/2026/)).toBeInTheDocument();
    expect(within(row).getByText('Marta Giménez')).toBeInTheDocument();
    expect(within(row).getByText('Mixto')).toBeInTheDocument();
    expect(within(row).getByText('1')).toBeInTheDocument();
    expect(within(row).getByText('Bs 96.000,00')).toBeInTheDocument();
    // The list states the warranty position without unfolding the document (S5).
    expect(within(row).getByText('2 de 3 con garantía')).toBeInTheDocument();
    expect(within(rowOf(125)).getByText('Sin garantía')).toBeInTheDocument();
    // Ver y PDF, both from the same row.
    expect(within(row).getByRole('button', { name: 'Ver la venta 126' })).toBeEnabled();
    const pdf = within(row).getByRole('link', { name: 'Descargar la garantía 2-000126' });
    expect(pdf).toHaveAttribute('href', '/api/sales/2/warranty.pdf');
    expect(pdf).toHaveTextContent('PDF');
    expect(within(rowOf(125)).getByText('Efectivo')).toBeInTheDocument();
    expect(screen.getByText(/87 ventas/)).toBeInTheDocument();
    expect(h.reads()[0].url).toBe('/api/sales?page=1&page_size=10');
    expect(h.reads()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
  });

  it('unfolds the document under its own row when Ver is used', async () => {
    const h = harness();
    await ready(h);
    const { detail } = await openDetail();
    expect(within(detail).getByText('CAR NS40ZL')).toBeInTheDocument();
    expect(within(detail).getByText('35 Ah · L')).toBeInTheDocument();
    expect(within(detail).getByText('1 × Bs 96.000,00')).toBeInTheDocument();
    // Every physical battery is named with its serial and its term or its absence.
    expect(within(detail).getByText('ABC123')).toBeInTheDocument();
    expect(within(detail).getByText('12 meses')).toBeInTheDocument();
    expect(within(detail).getByText('TOYO-9')).toBeInTheDocument();
    expect(within(detail).getByText('TOYO-10')).toBeInTheDocument();
    expect(within(detail).getByText('24 meses')).toBeInTheDocument();
    expect(within(detail).getByText('Sin garantía')).toBeInTheDocument();
    expect(within(detail).getByText('Efectivo')).toBeInTheDocument();
    expect(within(detail).getAllByText('Bs 320.000,00').length).toBeGreaterThanOrEqual(2);
    // The unit price, the subtotal and the total all read the frozen amount.
    expect(within(detail).getAllByText('Bs 96.000,00').length).toBeGreaterThanOrEqual(2);
    expect(within(detail).getByText(/381 555 0198 · 27.884.310/)).toBeInTheDocument();
    // The address the seller wrote is part of the document.
    expect(within(detail).getByText(/Av\. América 123/)).toBeInTheDocument();
    expect(h.details().map(call => call.url)).toEqual(['/api/sales/2']);
    // The row keeps working while its document is unfolded.
    expect(within(rowOf(126)).getByRole('link', { name: 'Descargar la garantía 2-000126' }))
      .toHaveAttribute('href', '/api/sales/2/warranty.pdf');
    await closeDetail();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Venta 126' })).not.toBeInTheDocument());
  });

  it('shows no address line for a sale registered without one', async () => {
    const h = harness({ detail: () => json(detailBody({ customer: { name: 'Marta Giménez', phone: '', document: '',
      address: '' } })) });
    await ready(h);
    const { detail } = await openDetail();
    expect(within(detail).getByText(/Marta Giménez/)).toBeInTheDocument();
    expect(within(detail).queryByText(/Av\. América 123/)).not.toBeInTheDocument();
  });

  it('names a sale issued before per-unit series as having no recorded series', async () => {
    // T12/S7: the sale was stored before the counter registered the series and the term of
    // each battery, so nothing was ever recorded for it. Calling it "Sin garantía" would
    // claim an absent warranty that was never stated; the list and the detail name the
    // document instead.
    const staggered = {
      id: 2, branch_sequence: 126, warranty_number: '2-000126', payment_method: 'cash',
      customer_name: 'Marta Giménez', total: '320000.00', created_at: '2026-11-04T17:42:00Z', lines: 2,
      units_total: 0, units_with_warranty: 0,
    };
    const h = harness({
      page: () => json(pageBody([staggered])),
      detail: () => json(detailBody({ total: '320000.00', lines: [
        { variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35',
          polarity: 'L', quantity: 1, unit_price: '96000.00', min_price: '85000.00',
          subtotal: '96000.00', units: [] },
        { variant_id: 3, catalog_entry_id: 3, brand: 'TOYO', model: 'NS60L', capacity_ah: '45',
          polarity: 'R', quantity: 2, unit_price: '112000.00', min_price: '100000.00',
          subtotal: '224000.00', units: [] },
      ] })),
    });
    await ready(h);
    const row = rowOf(126);
    expect(within(row).getByText('Sin series registradas')).toBeInTheDocument();
    expect(within(row).queryByText('Sin garantía')).not.toBeInTheDocument();
    const { detail } = await openDetail();
    expect(within(detail).getByText(/Venta emitida antes de que el punto de venta registrara la serie y la garantía de cada batería/)).toBeInTheDocument();
    expect(within(detail).queryByText('Sin garantía')).not.toBeInTheDocument();
    // Its lines and its frozen prices are still the document's own.
    expect(within(detail).getByText('CAR NS40ZL')).toBeInTheDocument();
    expect(within(detail).getByText('2 × Bs 112.000,00')).toBeInTheDocument();
  });

  it('states when every battery of the sale carries a warranty', async () => {
    const h = harness({ page: () => json(pageBody([summary({ units_total: 2, units_with_warranty: 2 })])) });
    await ready(h);
    expect(within(rowOf(126)).getByText('2 con garantía')).toBeInTheDocument();
  });

  it('filters by search and by payment method, including Mixto', async () => {
    const h = harness();
    await ready(h);
    fireEvent.change(screen.getByLabelText('Buscar venta'), { target: { value: '2-00012' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/sales?search=2-00012&page=1&page_size=10'));
    fireEvent.change(screen.getByLabelText('Forma de pago'), { target: { value: 'mixed' } });
    await waitFor(() => expect(h.reads().at(-1)?.url)
      .toBe('/api/sales?search=2-00012&payment_method=mixed&page=1&page_size=10'));
    const options = within(screen.getByLabelText('Forma de pago')).getAllByRole('option').map(option => option.textContent);
    expect(options).toEqual(['Todas', 'Efectivo', 'Transferencia', 'Tarjeta', 'Cheque', 'Mixto']);
  });

  // S4: a sale collected by cheque reads like the others, and the filter admits it.
  it('shows a cheque payment like the others and filters by it', async () => {
    const h = harness({
      page: () => json(pageBody([summary({ payment_method: 'cheque' })])),
      detail: () => json(detailBody({
        payment_method: 'mixed',
        payments: [{ method: 'cash', amount: '100000.00' }, { method: 'cheque', amount: '220000.00' }],
      })),
    });
    await ready(h);
    expect(within(rowOf(126)).getByText('Cheque')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Forma de pago'), { target: { value: 'cheque' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/sales?payment_method=cheque&page=1&page_size=10'));
    // The unfolded document names the cheque amount beside the cash one.
    const { detail } = await openDetail();
    expect(within(detail).getByText('Cheque')).toBeInTheDocument();
    expect(within(detail).getByText('Bs 220.000,00')).toBeInTheDocument();
  });

  it('paginates the branch history', async () => {
    const h = harness();
    await ready(h);
    expect(screen.getByRole('button', { name: 'Página anterior' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/sales?page=2&page_size=10'));
  });

  it('states what could not be loaded when the history fails, and retries', async () => {
    let failing = true;
    const h = harness({ page: () => failing ? json('{"error":"service_unavailable"}', 503) : json(pageBody()) });
    render(<SalesHistory branch="Sucursal A" fetcher={h.fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(salesHistoryUnavailable);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    failing = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar historial' }));
    await screen.findByRole('table');
    expect(h.reads()).toHaveLength(2);
  });

  it('says so when the branch has no sale for this query', async () => {
    const h = harness({ page: () => json(pageBody([], { total_sales: 0 })) });
    render(<SalesHistory branch="Sucursal A" fetcher={h.fetcher} />);
    expect(await screen.findByText('Sin ventas para esta consulta.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });
});

describe('the sale detail drawer and its pager', () => {
  it('opens the detail as a modal drawer from the row, moves focus inside, closes with Escape and returns focus to the row button', async () => {
    const h = harness();
    await ready(h);
    const trigger = screen.getByRole('button', { name: 'Ver la venta 126' });
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Venta #126' });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog.contains(document.activeElement)).toBe(true);
    const detail = await within(dialog).findByRole('region', { name: 'Venta 126' });
    expect(within(detail).getByRole('link', { name: 'Descargar la garantía 2-000126' }))
      .toHaveAttribute('href', '/api/sales/2/warranty.pdf');
    expect(within(detail).getByRole('button', { name: 'Devolver la venta 126' })).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes with its close button and returns focus to the row button that opened it', async () => {
    const h = harness();
    await ready(h);
    const { dialog, trigger } = await openDetail();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar el detalle de la venta' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('opens the existing return modal from the detail drawer', async () => {
    const h = harness({ detail: () => json(detailWithReturns()) });
    await ready(h);
    const { detail } = await openDetail();
    fireEvent.click(within(detail).getByRole('button', { name: 'Devolver la venta 126' }));
    const modal = await screen.findByRole('dialog', { name: 'Devolver la venta #126' });
    expect(modal).toBeInTheDocument();
  });

  it('offers 100 per page and asks the server for that page size', async () => {
    const h = harness();
    await ready(h);
    const select = screen.getByLabelText('Ventas por página');
    expect(within(select).getAllByRole('option').map(option => option.textContent))
      .toEqual(['10', '25', '50', '100']);
    expect(select).toHaveValue('10');
    fireEvent.change(select, { target: { value: '100' } });
    await waitFor(() => expect(h.reads().at(-1)?.url).toBe('/api/sales?page=1&page_size=100'));
  });
});

// A header is read as words. The list squeezes nine columns into the width the counter gives it, so a
// column can end up narrower than its own title: the word then has to stay whole and the label wrap at
// its spaces. jsdom lays nothing out, so the break itself is pinned on the rule the sheet gives the
// header, exactly as the difference row of the branch panel pins its spacing.
describe('the columns of the list', () => {
  const styles = () => readFileSync(`${import.meta.dirname}/shared/point-of-sale.css`, 'utf8');

  it('prints every header as the word it is, and never breaks one inside the column', async () => {
    const h = harness();
    await ready(h);
    // What the reader sees above the row: one title per column, each one a word of its own.
    const headers = screen.getAllByRole('columnheader').map(th => th.textContent?.trim());
    expect(headers).toEqual(['Venta', 'Garantía', 'Fecha y hora', 'Cliente', 'Forma de pago',
      'Líneas', 'Garantías', 'Total', 'Acciones']);
    // The three titles that were printed chopped in the middle of the word (VENT A, GARANTÍ A,
    // LÍNEA S) are whole in the markup, and the sheet is what keeps them whole: a header may wrap at
    // its spaces and never inside a word, while a cell keeps the per-character break that a long
    // serial or an address needs.
    expect(styles()).toMatch(/\.sales-table th, \.sales-detail-lines th\s*\{[^}]*overflow-wrap:\s*normal/);
    // The cell keeps breaking a long token where it must: the header's floor is its own word, the
    // cell's is still the column it got.
    expect(styles()).toMatch(
      /\.sales-table th, \.sales-table td, \.sales-detail-lines th, \.sales-detail-lines td\s*\{[^}]*overflow-wrap:\s*anywhere/);
  });
});

describe('the two kinds in one sale', () => {
  const productIdentity = {
    variant_id: 191, kind: 'other', name: 'Agua acidulada', detail: 'volumen en L: 5 L', battery: null,
    fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }],
  };
  const productLine = {
    variant_id: 191, catalog_entry_id: 96, identity: productIdentity, quantity: 3,
    unit_price: '1900.00', min_price: '1500.00', units: [], subtotal: '5700.00',
  };
  const batteryLine = {
    variant_id: 1, catalog_entry_id: 1, brand: 'CAR', model: 'NS40ZL', capacity_ah: '35', polarity: 'L',
    quantity: 1, unit_price: '96000.00', min_price: '85000.00', subtotal: '96000.00',
    units: [{ serial_number: 'ABC123', warranty_months: 12 }],
  };
  const mixedBody = () => json(detailBody({
    total: '101700.00', payments: [{ method: 'cash', amount: '101700.00' }],
    lines: [batteryLine, productLine],
  }));
  const mixedSummary = summary({ lines: 2, units_total: 1, units_with_warranty: 1, total: '101700.00' });

  it('renders a product line by its name and detail and never as a battery', async () => {
    const h = harness({ page: () => json(pageBody([mixedSummary])), detail: mixedBody });
    await ready(h);
    const { detail } = await openDetail();
    const productRow = within(detail).getByText('Agua acidulada').closest('tr')!;
    expect(within(productRow).getByText('volumen en L: 5 L')).toBeInTheDocument();
    expect(within(productRow).getByText('3 × Bs 1.900,00')).toBeInTheDocument();
    // A product carries no serial and no term: nothing battery-shaped is invented for it.
    expect(within(productRow).getByText('Sin serie: alcanza la cantidad')).toBeInTheDocument();
    expect(within(productRow).queryByText(/Ah/)).not.toBeInTheDocument();
    expect(within(productRow).queryByText(/Polaridad/)).not.toBeInTheDocument();
    expect(within(productRow).queryByText('Sin garantía')).not.toBeInTheDocument();
    expect(within(productRow).queryByText('Sin series registradas')).not.toBeInTheDocument();
    // The battery line of the same sale still reads exactly as it always did.
    const batteryRow = within(detail).getByText('CAR NS40ZL').closest('tr')!;
    expect(within(batteryRow).getByText('35 Ah · L')).toBeInTheDocument();
    expect(within(batteryRow).getByText('ABC123')).toBeInTheDocument();
    expect(within(batteryRow).getByText('12 meses')).toBeInTheDocument();
    await closeDetail();
  });

  it('does not call a new product-only document a pre-vertical sale', async () => {
    const h = harness({
      page: () => json(pageBody([summary({ lines: 1, units_total: 0, units_with_warranty: 0, total: '5700.00' })])),
      detail: () => json(detailBody({
        total: '5700.00', payments: [{ method: 'cash', amount: '5700.00' }], lines: [productLine],
      })),
    });
    await ready(h);
    const { detail } = await openDetail();
    expect(within(detail).getByText('Agua acidulada')).toBeInTheDocument();
    expect(within(detail).getByText('volumen en L: 5 L')).toBeInTheDocument();
    expect(within(detail).queryByTestId('pre-vertical-note')).not.toBeInTheDocument();
  });
});

// S9: a sale of products alone names nobody, so its row and its detail say so instead of
// inventing a name. The paper's own text belongs to the server, never to this screen.
describe('a sale that names nobody', () => {
  const nobody = { name: '', phone: '', document: '', address: '' };
  const productLine = {
    variant_id: 191, catalog_entry_id: 96,
    identity: { variant_id: 191, kind: 'other', name: 'Agua acidulada', detail: 'volumen en L: 5 L',
      battery: null, fields: [{ name: 'volumen en L', kind: 'number', unit: 'L', number: '5' }] },
    quantity: 3, unit_price: '1900.00', min_price: '1500.00', units: [], subtotal: '5700.00',
  };

  it('renders its row and its detail without inventing a name', async () => {
    const h = harness({
      page: () => json(pageBody([summary({ customer_name: '', lines: 1, units_total: 0,
        units_with_warranty: 0, total: '5700.00' })])),
      detail: () => json(detailBody({ customer_name: '', customer: nobody, total: '5700.00',
        payments: [{ method: 'cash', amount: '5700.00' }], lines: [productLine] })),
    });
    await ready(h);
    const row = rowOf(126);
    expect(within(row).getByText(anonymousCustomerLabel)).toBeInTheDocument();
    expect(row.textContent).not.toContain('Marta Giménez');
    expect(anonymousCustomerLabel).toBe('Sin cliente');
    const { detail } = await openDetail();
    expect(within(detail).getByText(/Sin cliente/)).toBeInTheDocument();
    expect(within(detail).queryByText(/Marta Giménez/)).not.toBeInTheDocument();
    // The document is still its own: the product line reads by its identity.
    expect(within(detail).getByText('Agua acidulada')).toBeInTheDocument();
  });
});

// T4/S13: every row of the history offers the return, and the modal is the one door of it.
// S5 and S15 are the server's answers: the screen neither computes the month nor decides how
// much is left, it only stops offering what the server no longer admits.
describe('the return of a sale', () => {
  const returnButton = () => screen.getByRole('button', { name: 'Devolver la venta 126' });
  const dialog = () => screen.findByRole('dialog', { name: 'Devolver la venta #126' });

  it('offers Devolver on every row and cancels the whole sale with no lines at all', async () => {
    // The page answers what the server keeps: the cancelled sale comes back whole on the next read,
    // so the row reads itself as returned from the page and not from this screen (S15).
    let cancelled = false;
    const h = harness({
      page: () => cancelled
        ? json(pageBody([summary({ returns: { returned_amount: '96000.00', fully_returned: true } }),
          summary(secondSale)]))
        : json(pageBody()),
      detail: () => json(detailWithReturns()),
      returns: () => { cancelled = true; return json(returnReply(), 201); },
    });
    await ready(h);
    expect(within(rowOf(126)).getByRole('button', { name: 'Devolver la venta 126' })).toBeInTheDocument();
    expect(within(rowOf(125)).getByRole('button', { name: 'Devolver la venta 125' })).toBeInTheDocument();

    fireEvent.click(returnButton());
    const modal = await dialog();
    // S14: the money that comes back is the money of the sale, never the price of today.
    expect(within(modal).getByText('Bs 320.000,00')).toBeInTheDocument();
    expect(within(modal).getByRole('radio', { name: 'Devolución total (cancelación)' })).toBeChecked();

    // S16: the motive is mandatory.
    fireEvent.click(within(modal).getByRole('button', { name: 'Devolver la venta entera' }));
    expect(within(modal).getByRole('alert')).toHaveTextContent(saleReturnReasonMessage);
    expect(h.posts()).toHaveLength(0);

    fireEvent.change(within(modal).getByLabelText('Motivo de la devolución'),
      { target: { value: '  Cliente devuelve todo  ' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Devolver la venta entera' }));
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    const post = h.posts()[0];
    expect(post.url).toBe('/api/sales/2/returns');
    expect(post.init).toMatchObject({
      method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
    });
    const body = posted(post.init);
    expect(body).toEqual({
      kind: 'cancelacion',
      operation_key: expect.stringMatching(/^[A-Za-z0-9_-]{16,128}$/),
      reason: 'Cliente devuelve todo',
    });
    expect(body).not.toHaveProperty('lines');

    // S15: nothing is left, so the row reads as returned and no longer offers returning. What the row
    // says comes from the page it is read from, so the assertion waits for that read.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(within(rowOf(126)).getByText('Devuelta')).toBeInTheDocument());
    expect(within(rowOf(126)).queryByRole('button', { name: 'Devolver la venta 126' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Devolución registrada: documento #4 · Bs 320.000,00');
  });

  it('posts the quantities of a partial return and shows the money of those quantities', async () => {
    let returned = false;
    const h = harness({
      page: () => returned
        ? json(pageBody([summary({ total: '320000.00',
          returns: { returned_amount: '96000.00', fully_returned: false } }), summary(secondSale)]))
        : json(pageBody()),
      detail: () => json(detailWithReturns()),
      returns: () => {
        returned = true;
        return json(returnReply({
          kind: 'devolucion', amount: '96000.00', reason: 'Cliente devuelve una batería',
          lines: [{ variant_id: 1, quantity: 1, unit_price: '96000.00', subtotal: '96000.00',
            units: [{ ordinal: 1, serial_number: 'ABC123' }] }],
        }), 201);
      },
    });
    await ready(h);
    fireEvent.click(returnButton());
    const modal = await dialog();
    fireEvent.click(within(modal).getByRole('radio', { name: 'Devolución parcial' }));
    fireEvent.change(within(modal).getByLabelText('Unidades de CAR NS40ZL'), { target: { value: '1' } });
    // The money of one battery of the sale, at the price it was sold for.
    expect(within(modal).getByText('Bs 96.000,00')).toBeInTheDocument();
    fireEvent.change(within(modal).getByLabelText('Motivo de la devolución'),
      { target: { value: 'Cliente devuelve una batería' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Devolver las unidades elegidas' }));
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    expect(posted(h.posts()[0].init)).toMatchObject({
      kind: 'devolucion', reason: 'Cliente devuelve una batería', lines: [{ variant_id: 1, quantity: 1 }],
    });
    // Two units of the other line are still in the sale: the row keeps offering the rest, and the
    // partial state it states comes from the page the history is read from.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(within(rowOf(126)).getByText('Devolución parcial')).toBeInTheDocument());
    expect(within(rowOf(126)).getByRole('button', { name: 'Devolver la venta 126' })).toBeInTheDocument();
  });

  it('offers only the rest once a partial return exists', async () => {
    // S1: a cancellation is the only return of its sale, so the modal no longer offers it.
    const h = harness({
      detail: () => json(detailWithReturns(openReturns({
        returned_amount: '96000.00',
        lines: [{ variant_id: 1, sold: 1, returned: 1, remaining: 0 },
          { variant_id: 3, sold: 2, returned: 0, remaining: 2 }],
        units: [{ variant_id: 1, ordinal: 1, serial_number: 'ABC123', returned: true },
          { variant_id: 3, ordinal: 1, serial_number: 'TOYO-9', returned: false },
          { variant_id: 3, ordinal: 2, serial_number: 'TOYO-10', returned: false }],
      }))),
      returns: () => json(returnReply({
        kind: 'devolucion', amount: '112000.00', reason: 'Cliente devuelve una batería',
        lines: [{ variant_id: 3, quantity: 1, unit_price: '112000.00', subtotal: '112000.00',
          units: [{ ordinal: 1, serial_number: 'TOYO-9' }] }],
      }), 201),
    });
    await ready(h);
    fireEvent.click(returnButton());
    const modal = await dialog();
    expect(within(modal).queryByRole('radio', { name: 'Devolución total (cancelación)' })).not.toBeInTheDocument();
    expect(within(modal).getByRole('radio', { name: 'Devolución parcial' })).toBeChecked();
    // The line that already came back is not offered again, and it reads as returned.
    expect(within(modal).getByLabelText('Unidades de CAR NS40ZL')).toBeDisabled();
    expect(within(modal).getByText('Ya volvió entera')).toBeInTheDocument();
    fireEvent.change(within(modal).getByLabelText('Unidades de TOYO NS60L'), { target: { value: '1' } });
    expect(within(modal).getByText('Bs 112.000,00')).toBeInTheDocument();
    fireEvent.change(within(modal).getByLabelText('Motivo de la devolución'),
      { target: { value: 'Cliente devuelve una batería' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Devolver las unidades elegidas' }));
    await waitFor(() => expect(h.posts()).toHaveLength(1));
    expect(posted(h.posts()[0].init)).toMatchObject({
      kind: 'devolucion', lines: [{ variant_id: 3, quantity: 1 }],
    });
  });

  it('names the battery a refusal points at, by its serial', async () => {
    const h = harness({
      detail: () => json(detailWithReturns()),
      returns: () => json('{"error":"unit_under_claim","serial_number":"ABC123"}', 409),
    });
    await ready(h);
    fireEvent.click(returnButton());
    const modal = await dialog();
    fireEvent.change(within(modal).getByLabelText('Motivo de la devolución'),
      { target: { value: 'Cliente devuelve una batería' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Devolver la venta entera' }));
    const alert = await within(modal).findByRole('alert');
    expect(alert).toHaveTextContent('ABC123');
    expect(alert).toHaveTextContent('reclamo de garantía abierto');
    // The modal stays open: the counter has to tell the client which battery it is.
    expect(screen.getByRole('dialog', { name: 'Devolver la venta #126' })).toBeInTheDocument();
  });

  it('says which battery came back already when the server refuses a repeated unit', async () => {
    const h = harness({
      detail: () => json(detailWithReturns()),
      returns: () => json('{"error":"unit_already_returned","serial_number":"ABC124"}', 409),
    });
    await ready(h);
    fireEvent.click(returnButton());
    const modal = await dialog();
    fireEvent.change(within(modal).getByLabelText('Motivo de la devolución'),
      { target: { value: 'Cliente devuelve una batería' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Devolver la venta entera' }));
    const alert = await within(modal).findByRole('alert');
    expect(alert).toHaveTextContent('ABC124');
    expect(alert).toHaveTextContent('una sola vez');
  });

  it('reuses the key of an uncertain attempt and mints a new one for a fresh intent', async () => {
    let attempts = 0;
    const h = harness({
      detail: () => json(detailWithReturns()),
      returns: (_, body) => {
        attempts += 1;
        return attempts < 3
          ? json('{"error":"service_unavailable"}', 503)
          // The persisted document echoes the motive it was stated with.
          : json(returnReply({ reason: (JSON.parse(body) as { reason: string }).reason }), 201);
      },
    });
    await ready(h);
    fireEvent.click(returnButton());
    const modal = await dialog();
    fireEvent.change(within(modal).getByLabelText('Motivo de la devolución'),
      { target: { value: 'Cliente devuelve todo' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Devolver la venta entera' }));
    await within(modal).findByRole('alert');
    // The same intent stated again is the same attempt: the retry replays the document (S16).
    fireEvent.click(within(modal).getByRole('button', { name: 'Devolver la venta entera' }));
    await waitFor(() => expect(h.posts()).toHaveLength(2));
    expect(posted(h.posts()[1].init).operation_key).toBe(posted(h.posts()[0].init).operation_key);
    // Another motive is another intent, and it mints its own key.
    fireEvent.change(within(modal).getByLabelText('Motivo de la devolución'),
      { target: { value: 'Cliente cambió de opinión' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Devolver la venta entera' }));
    await waitFor(() => expect(h.posts()).toHaveLength(3));
    expect(posted(h.posts()[2].init).operation_key).not.toBe(posted(h.posts()[0].init).operation_key);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('reads a returned battery as returned instead of with its term still running', async () => {
    // S12: the warranty of a returned unit is cancelled, so the document does not print the months it no
    // longer covers. The wire states which unit came back, and the row says that instead.
    const h = harness({
      detail: () => json(detailWithReturns(openReturns({
        returned_amount: '96000.00',
        lines: [{ variant_id: 1, sold: 1, returned: 1, remaining: 0 },
          { variant_id: 3, sold: 2, returned: 0, remaining: 2 }],
        units: [{ variant_id: 1, ordinal: 1, serial_number: 'ABC123', returned: true },
          { variant_id: 3, ordinal: 1, serial_number: 'TOYO-9', returned: false },
          { variant_id: 3, ordinal: 2, serial_number: 'TOYO-10', returned: false }],
      }))),
    });
    await ready(h);
    const { detail } = await openDetail();
    const cameBack = within(detail).getByText('ABC123').closest('li')!;
    expect(within(cameBack).getByText('Devuelta: la garantía se anuló')).toBeInTheDocument();
    expect(within(cameBack).queryByText('12 meses')).not.toBeInTheDocument();
    // The two units that stayed keep the term frozen in the sale, alive and written as it always was.
    const stayed = within(detail).getByText('TOYO-10').closest('li')!;
    expect(within(stayed).getByText('24 meses')).toBeInTheDocument();
    expect(within(stayed).queryByText('Devuelta: la garantía se anuló')).not.toBeInTheDocument();
  });

  it('explains that the month of the sale is over instead of offering the return', async () => {
    // S5: the deadline is the server's answer and the screen never decides it.
    const h = harness({ detail: () => json(detailWithReturns(openReturns({ expired: true }))) });
    await ready(h);
    fireEvent.click(returnButton());
    const modal = await dialog();
    expect(within(modal).getByText(/Pasó el mes desde la venta/)).toBeInTheDocument();
    expect(within(modal).queryByRole('radio')).not.toBeInTheDocument();
    expect(within(modal).queryByRole('button', { name: 'Devolver la venta entera' })).not.toBeInTheDocument();
    expect(within(rowOf(126)).getByText('Fuera de plazo')).toBeInTheDocument();
    expect(within(rowOf(126)).queryByRole('button', { name: 'Devolver la venta 126' })).not.toBeInTheDocument();
  });

  it('stops offering the return of a sale past its month, straight from the page', async () => {
    // S5: the deadline is the page's own fact and the screen never computes it, so the row states the
    // reason instead of offering a button whose modal could only refuse it. Nothing is opened: no detail
    // read and no modal. A row inside its month keeps the offer, and so does the row of a page published
    // before the fact, because an older server never promised the month (S13).
    const h = harness({ page: () => json(pageBody([
      summary({ id: 3, branch_sequence: 127, warranty_number: '2-000127',
        returns: { returned_amount: '0.00', fully_returned: false, expired: false } }),
      summary({ returns: { returned_amount: '0.00', fully_returned: false, expired: true } }),
      summary(secondSale),
    ])) });
    await ready(h);
    const expired = rowOf(126);
    expect(within(expired).getByText('Fuera de plazo')).toBeInTheDocument();
    expect(within(expired).getByText(saleReturnExpiredReason)).toBeInTheDocument();
    expect(within(expired).queryByRole('button', { name: 'Devolver la venta 126' })).not.toBeInTheDocument();
    expect(h.details()).toHaveLength(0);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(within(rowOf(127)).queryByText(saleReturnExpiredReason)).not.toBeInTheDocument();
    expect(within(rowOf(127)).getByRole('button', { name: 'Devolver la venta 127' })).toBeInTheDocument();
    expect(within(rowOf(125)).getByRole('button', { name: 'Devolver la venta 125' })).toBeInTheDocument();
  });

  it('reads a sale that came back whole as returned and offers nothing', async () => {
    const h = harness({
      detail: () => json(detailWithReturns(openReturns({
        returned_amount: '320000.00', fully_returned: true,
        lines: [{ variant_id: 1, sold: 1, returned: 1, remaining: 0 },
          { variant_id: 3, sold: 2, returned: 2, remaining: 0 }],
        units: [{ variant_id: 1, ordinal: 1, serial_number: 'ABC123', returned: true },
          { variant_id: 3, ordinal: 1, serial_number: 'TOYO-9', returned: true },
          { variant_id: 3, ordinal: 2, serial_number: 'TOYO-10', returned: true }],
      }))),
    });
    await ready(h);
    fireEvent.click(returnButton());
    const modal = await dialog();
    expect(within(modal).getByText(saleReturnCompleteReason)).toBeInTheDocument();
    expect(within(modal).queryByRole('button', { name: 'Devolver la venta entera' })).not.toBeInTheDocument();
    expect(within(rowOf(126)).getByText('Devuelta')).toBeInTheDocument();
    expect(within(rowOf(126)).queryByRole('button', { name: 'Devolver la venta 126' })).not.toBeInTheDocument();
  });

  it('offers nothing when the server published no return status for the sale', async () => {
    // The key is additive: a detail published before it carries no deadline and no expiration,
    // so this screen does not guess that the month is open (S5).
    const h = harness();
    await ready(h);
    fireEvent.click(returnButton());
    const modal = await dialog();
    expect(within(modal).getByText(saleReturnUnknownReason)).toBeInTheDocument();
    expect(within(modal).queryByRole('button', { name: 'Devolver la venta entera' })).not.toBeInTheDocument();
  });

  it('does not offer to sign a return without the token of the session', async () => {
    // The mutation guard of the collection requires the token: a screen without it never offers
    // the act instead of sending a body the server will refuse.
    const h = harness({ detail: () => json(detailWithReturns()) });
    render(<SalesHistory branch="Sucursal A" fetcher={h.fetcher} />);
    await screen.findByRole('table');
    fireEvent.click(returnButton());
    const modal = await dialog();
    expect(within(modal).getByRole('alert')).toHaveTextContent(saleReturnSessionMessage);
    expect(within(modal).queryByRole('button', { name: 'Devolver la venta entera' })).not.toBeInTheDocument();
    expect(within(modal).queryByRole('radio')).not.toBeInTheDocument();
  });

  it('refuses to state a partial return without a single unit chosen', async () => {
    const h = harness({ detail: () => json(detailWithReturns()) });
    await ready(h);
    fireEvent.click(returnButton());
    const modal = await dialog();
    fireEvent.click(within(modal).getByRole('radio', { name: 'Devolución parcial' }));
    fireEvent.change(within(modal).getByLabelText('Motivo de la devolución'),
      { target: { value: 'Cliente devuelve una batería' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Devolver las unidades elegidas' }));
    expect(within(modal).getByRole('alert')).toHaveTextContent('Elegí al menos una unidad para devolver.');
    expect(h.posts()).toHaveLength(0);
    // The quantity the sale no longer holds is refused before it leaves the counter.
    fireEvent.change(within(modal).getByLabelText('Unidades de TOYO NS60L'), { target: { value: '3' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Devolver las unidades elegidas' }));
    expect(within(modal).getByRole('alert'))
      .toHaveTextContent('Revisá las cantidades: cada línea lleva entre 0 y lo que queda por devolver.');
    expect(h.posts()).toHaveLength(0);
  });
});

// T7/S2, S3: the return dialog belongs to the same overlay family as the charge confirmation
// and the shared drawers: the shared modal primitive, a labelled dialog, trapped focus and
// Escape closing with focus back on the button of the row.
describe('the return dialog in the overlay family', () => {
  const returnButton = () => screen.getByRole('button', { name: 'Devolver la venta 126' });
  const dialog = () => screen.findByRole('dialog', { name: 'Devolver la venta #126' });

  it('mounts the shared confirmation modal with the pinned labels and its footer actions', async () => {
    const h = harness({ detail: () => json(detailWithReturns()) });
    await ready(h);
    fireEvent.click(returnButton());
    const modal = await dialog();
    expect(modal).toHaveClass('ui-modal', 'sales-return-modal');
    expect(modal.parentElement).toHaveClass('ui-overlay-backdrop', 'ui-modal-backdrop');
    expect(modal).toHaveAttribute('aria-modal', 'true');
    expect(within(modal).getByRole('heading', { level: 2 })).toHaveTextContent('Devolver la venta #126');
    expect(within(modal).getByText('2-000126 · Marta Giménez')).toBeInTheDocument();
    const choice = await within(modal).findByRole('group', { name: 'Qué vuelve' });
    expect(within(choice).getByRole('radio', { name: 'Devolución total (cancelación)' })).toBeChecked();
    expect(within(choice).getByRole('radio', { name: 'Devolución parcial' })).not.toBeChecked();
    expect(modal.querySelector('dl.sales-return-money')).not.toBeNull();
    expect(within(modal).getByLabelText('Motivo de la devolución').tagName).toBe('TEXTAREA');
    const actions = modal.querySelector('.ui-modal-actions');
    expect(actions).not.toBeNull();
    expect(within(actions as HTMLElement).getByRole('button', { name: 'Cancelar' })).toBeVisible();
    expect(within(actions as HTMLElement).getByRole('button', { name: 'Devolver la venta entera' })).toBeVisible();
  });

  it('moves focus inside, traps Tab, closes with Escape and restores focus to the row button', async () => {
    const h = harness({ detail: () => json(detailWithReturns()) });
    await ready(h);
    const trigger = returnButton();
    trigger.focus();
    fireEvent.click(trigger);
    const modal = await dialog();
    const cancelKind = await within(modal).findByRole('radio', { name: 'Devolución total (cancelación)' });
    const submit = within(modal).getByRole('button', { name: 'Devolver la venta entera' });
    expect(modal.contains(document.activeElement)).toBe(true);
    submit.focus();
    fireEvent.keyDown(submit, { key: 'Tab' });
    expect(cancelKind).toHaveFocus();
    fireEvent.keyDown(cancelKind, { key: 'Tab', shiftKey: true });
    expect(submit).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });

  it('closes from Cancelar and from the backdrop without posting anything', async () => {
    const h = harness({ detail: () => json(detailWithReturns()) });
    await ready(h);
    const trigger = returnButton();
    fireEvent.click(trigger);
    const modal = await dialog();
    await within(modal).findByRole('radio', { name: 'Devolución parcial' });
    fireEvent.click(within(modal).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    const reopened = await dialog();
    await within(reopened).findByRole('radio', { name: 'Devolución parcial' });
    fireEvent.click(reopened.parentElement!);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(h.posts()).toHaveLength(0);
    expect(trigger).toHaveFocus();
  });
});

// D1 and D2: the row of a sale reads itself from the page the history is built from, so leaving the
// section and coming back does not resurrect «Devolver» on a sale that came back whole, and the PDF
// of a warranty that no longer exists is not offered either. Nothing of a row lives in the screen.
describe('the row read from the page it came from', () => {
  const wholeRow = (overrides: Record<string, unknown> = {}) => summary({
    returns: { returned_amount: '96000.00', fully_returned: true }, ...overrides,
  });

  it('reads a sale that came back whole as returned, with no offer and no warranty', async () => {
    const h = harness({ page: () => json(pageBody([wholeRow(), summary(secondSale)])) });
    const view = render(<SalesHistory branch="Sucursal A" csrf={csrf} fetcher={h.fetcher} />);
    await screen.findByRole('table');
    const row = rowOf(126);
    expect(within(row).getByText('Devuelta')).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Devolver la venta 126' })).not.toBeInTheDocument();
    // D2: the warranty of a sale that came back whole is gone with its units (S12), so the row does
    // not link to a document that answers 410 warranty_cancelled.
    expect(within(row).queryByRole('link', { name: 'Descargar la garantía 2-000126' })).not.toBeInTheDocument();
    // The row that returned nothing keeps both offers: the rule is the sale that came back whole.
    const other = rowOf(125);
    expect(within(other).getByRole('button', { name: 'Devolver la venta 125' })).toBeInTheDocument();
    expect(within(other).getByRole('link', { name: 'Descargar la garantía 2-000125' }))
      .toHaveAttribute('href', '/api/sales/1/warranty.pdf');
    // A fresh mount of the same page reads the same row: the tag was never the screen's memory.
    view.unmount();
    render(<SalesHistory branch="Sucursal A" csrf={csrf} fetcher={h.fetcher} />);
    await screen.findByRole('table');
    expect(within(rowOf(126)).getByText('Devuelta')).toBeInTheDocument();
    expect(within(rowOf(126)).queryByRole('button', { name: 'Devolver la venta 126' })).not.toBeInTheDocument();
    expect(within(rowOf(126)).queryByRole('link', { name: 'Descargar la garantía 2-000126' }))
      .not.toBeInTheDocument();
    expect(h.posts()).toHaveLength(0);
  });

  it('says a sale that came back whole returned, instead of reading like one sold without warranty', async () => {
    // S15: the warranted count of a sale that returned everything is zero, and "Sin garantía" would claim
    // it was sold that way. It came back, and its warranty is dead for that reason and no other (S6, S12).
    const h = harness({ page: () => json(pageBody([
      wholeRow({ units_total: 3, units_with_warranty: 0 }), summary(secondSale),
    ])) });
    await ready(h);
    const row = rowOf(126);
    expect(within(row).getByText('Devuelta entera: garantía anulada')).toBeInTheDocument();
    expect(within(row).queryByText('Sin garantía')).not.toBeInTheDocument();
    expect(within(row).queryByText('Sin series registradas')).not.toBeInTheDocument();
    // The sale that simply carried no warranty keeps reading exactly as it always did.
    expect(within(rowOf(125)).getByText('Sin garantía')).toBeInTheDocument();
  });

  it('keeps the warranty of a sale returned in part, because the document covers what stayed', async () => {
    // S12: a partly returned sale still has a warranty — the PDF prints only the units still sold — so
    // the row keeps offering it and keeps offering the rest of the return (S15).
    const h = harness({ page: () => json(pageBody([
      summary({ total: '320000.00', returns: { returned_amount: '96000.00', fully_returned: false } }),
      summary(secondSale),
    ])) });
    await ready(h);
    const row = rowOf(126);
    expect(within(row).getByText('Devolución parcial')).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Devolver la venta 126' })).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Descargar la garantía 2-000126' }))
      .toHaveAttribute('href', '/api/sales/2/warranty.pdf');
  });

  it('offers the return again when the page says the sale returned nothing', async () => {
    // The page is the only source: the same screen, told by the server that nothing came back, offers
    // the button again and draws no tag at all.
    const h = harness({ page: () => json(pageBody()) });
    await ready(h);
    const row = rowOf(126);
    expect(within(row).queryByText('Devuelta')).not.toBeInTheDocument();
    expect(within(row).queryByText('Devolución parcial')).not.toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Devolver la venta 126' })).toBeInTheDocument();
    expect(within(row).getByRole('link', { name: 'Descargar la garantía 2-000126' })).toBeInTheDocument();
  });
});

// T8 (S3): the narrow 390–767px history and its overlays. jsdom does not run the media query, so the
// card presentation, the stacked filters, the readable pager and the full-screen drawer are pinned on
// the stylesheet rules, while the data-label contract and the header semantics stay exercised in
// the component.
describe('T8 narrow layout and accessibility (S3)', () => {
  const styles = () => readFileSync(`${import.meta.dirname}/shared/point-of-sale.css`, 'utf8');
  const narrowBlock = () => {
    const sheet = styles();
    const start = sheet.lastIndexOf('@media (max-width: 767px)');
    expect(start).toBeGreaterThanOrEqual(0);
    return sheet.slice(start);
  };

  it('turns the history table into card rows while keeping data-label and header semantics', async () => {
    const h = harness();
    await ready(h);
    const table = screen.getByRole('table', { name: /Ventas de Sucursal A/ });
    expect(within(table).getAllByRole('columnheader').map(th => th.textContent?.trim()))
      .toEqual(['Venta', 'Garantía', 'Fecha y hora', 'Cliente', 'Forma de pago',
        'Líneas', 'Garantías', 'Total', 'Acciones']);
    const cells = within(rowOf(126)).getAllByRole('cell');
    expect(cells.map(cell => cell.getAttribute('data-label'))).toEqual([
      'Venta', 'Garantía', 'Fecha y hora', 'Cliente', 'Forma de pago',
      'Líneas', 'Garantías', 'Total', 'Acciones']);
    const narrow = narrowBlock();
    expect(narrow).toMatch(/\.sales-table thead[^{]*\{[^}]*clip:\s*rect\(0,\s*0,\s*0,\s*0\)/);
    expect(narrow).toMatch(/\.sales-table\s*\{[^}]*display:\s*block/);
    expect(narrow).toMatch(/\.sales-table tr\.sales-row\s*\{[^}]*display:\s*grid/);
    expect(narrow).toMatch(/\.sales-table tr\.sales-row > td\[data-label[^{]*\{[^}]*display:\s*block/);
    expect(narrow).toMatch(/\.sales-table tr\.sales-row > td\[data-label\]::before\s*\{[^}]*content:\s*attr\(data-label\)/);
  });

  it('keeps the pinned overflow-wrap rules and stacks filters, pager and 44px actions', () => {
    const sheet = styles();
    // The pinned rules stay intact in the base sheet.
    expect(sheet).toMatch(/\.sales-table th, \.sales-detail-lines th\s*\{[^}]*overflow-wrap:\s*normal/);
    expect(sheet).toMatch(/\.sales-table th, \.sales-table td, \.sales-detail-lines th, \.sales-detail-lines td\s*\{[^}]*overflow-wrap:\s*anywhere/);
    const narrow = narrowBlock();
    expect(narrow).toMatch(/\.pos-history-filters\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
    expect(narrow).toMatch(/\.sales-table \.sales-actions > \.pos-quiet\s*\{[^}]*min-height:\s*44px/);
    expect(narrow).toMatch(/\.pos-panel \.pager \.page-controls button[\s\S]*?\{[^}]*min-height:\s*44px/);
    expect(narrow).toMatch(/\.pos-panel \.pager \.current-page[^{]*\{[^}]*min-height:\s*44px/);
  });

  it('gives the detail drawer and return modal full width on narrow and keeps focus and reduced motion', () => {
    const narrow = narrowBlock();
    expect(narrow).toMatch(/\.sales-detail-drawer[\s\S]*?\{[^}]*width:\s*100%/);
    expect(narrow).toMatch(/\.sales-return-modal[\s\S]*?\{[^}]*width:\s*100%/);
    expect(narrow).toMatch(/\.sales-detail-lines tbody tr\s*\{[^}]*display:\s*grid/);
    const sheet = styles();
    expect(sheet).toMatch(/\.point-of-sale :is\(button, input, select, textarea, a\):focus-visible\s*\{[^}]*outline:\s*2px solid var\(--wine\)/);
    expect(sheet).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.point-of-sale \*/);
  });
});

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import WarehouseTransferAudit from './WarehouseTransferAudit';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** One row of the audit exactly as the contract publishes it, dispatched only when the case says so. */
const row = (overrides: Record<string, unknown> = {}) => ({
  id: '431', reference: 'TR-431', kind: 'request_stock', status: 'received',
  origin_location_id: 1, origin_location_name: 'Almacén',
  destination_location_id: 2, destination_location_name: 'Sucursal A',
  // The two instants as the server writes them (`Z`); the screen prints them on the Bolivia calendar.
  created_at: '2026-12-07T12:52:00Z', dispatched_at: '2026-12-07T14:14:00Z',
  line_count: '3', units: '18', ...overrides,
});

/** A transfer that never left: the contract publishes no `dispatched_at` key at all. */
const never = (overrides: Record<string, unknown> = {}) => {
  const { dispatched_at: _omitted, ...rest } = row(overrides);
  return rest;
};

const answerOf = (records: readonly unknown[], overrides: Record<string, unknown> = {}) => ({
  page: 1, page_size: 25, status: 'all', total_count: String(records.length), records,
  ...overrides,
});

/** The answer a read of the path asked for: the page, its size and the state echo the request. */
function echo(url: string, records: readonly unknown[]) {
  const params = new URL(url, 'http://localhost').searchParams;
  return json(answerOf(records, {
    page: Number(params.get('page') ?? '1'),
    page_size: Number(params.get('page_size') ?? '25'),
    status: params.get('status') ?? 'all',
  }));
}

function setup(reply: (url: string) => Response) {
  const calls: string[] = [];
  const fetcher = vi.fn<typeof fetch>(async input => {
    calls.push(String(input));
    return reply(String(input));
  });
  render(<WarehouseTransferAudit fetcher={fetcher} />);
  return { calls, fetcher };
}

const dataRows = () => screen.getAllByRole('row').slice(1);

describe('the dispatch audit screen', () => {
  it('states the four facts of S1 and the range note of S7, once', async () => {
    setup(url => echo(url, [row()]));
    expect(await screen.findByRole('heading', { name: 'Auditoría de despachos' })).toBeInTheDocument();
    expect(screen.getByText('Solo lectura')).toBeInTheDocument();
    // The sentence that says what the range filters, in the artboard's own words.
    expect(screen.getByText(/filtra por la fecha de/)).toHaveTextContent(
      'El rango de fechas filtra por la fecha de creación de la transferencia, no por la de despacho');
    // Nothing here writes: no primary action is offered at all (S1).
    expect(screen.queryByRole('button', { name: /guardar|aprobar|despachar|anular/i })).toBeNull();
  });

  it('reads the first page of every transfer by default and paints the columns of the artboard', async () => {
    const { calls } = setup(url => echo(url, [row()]));
    const table = await screen.findByRole('table');
    expect(calls[0]).toBe('/api/warehouse/transfers?page=1&page_size=25');
    for (const head of ['Referencia', 'Tipo', 'Estado', 'Origen', 'Destino', 'Creada', 'Despachada',
      'Líneas', 'Unidades', 'Acta']) {
      expect(within(table).getByRole('columnheader', { name: head })).toBeInTheDocument();
    }
    const [first] = dataRows();
    expect(within(first).getByRole('rowheader')).toHaveTextContent('TR-431');
    expect(first).toHaveTextContent('Pedido de stock');
    expect(first).toHaveTextContent('Recibida');
    expect(first).toHaveTextContent('Almacén');
    expect(first).toHaveTextContent('Sucursal A');
    expect(first).toHaveTextContent('07/12/2026 · 08:52 (hora Bolivia)');
    expect(first).toHaveTextContent('07/12/2026 · 10:14 (hora Bolivia)');
    expect(first).toHaveTextContent('3');
    expect(first).toHaveTextContent('18');
  });

  it('offers the acta as a plain anchor to the shipped PDF route', async () => {
    setup(url => echo(url, [row()]));
    const link = await screen.findByRole('link', { name: 'Descargar el acta de TR-431 en PDF' });
    expect(link).toHaveAttribute('href', '/api/transfers/431/dispatch-act.pdf');
    expect(link).toHaveAttribute('download', 'acta-TR-431.pdf');
    expect(link).toHaveTextContent('Descargar el acta (PDF)');
  });

  it('disables the acta of every transfer that never left and states its reason beside it', async () => {
    setup(url => echo(url, [
      row({ id: '430', reference: 'TR-430', status: 'in_transit' }),
      never({ id: '429', reference: 'TR-429', status: 'cancelled' }),
      never({ id: '428', reference: 'TR-428', status: 'rejected' }),
      never({ id: '427', reference: 'TR-427', status: 'approved' }),
      never({ id: '425', reference: 'TR-425', status: 'pending' }),
    ]));
    await screen.findAllByRole('link');
    const rows = dataRows();
    // The one in transit has paper; the four that never left keep the button disabled with its reason.
    expect(within(rows[0]).getByRole('link')).toBeInTheDocument();
    const reasons = ['Se anuló sin despachar', 'Rechazada: nunca salió', 'Aprobada, sin despachar',
      'Pendiente de aprobación'];
    rows.slice(1).forEach((dataRow, index) => {
      const button = within(dataRow).getByRole('button', { name: 'Descargar el acta (PDF)' });
      expect(button).toBeDisabled();
      const described = button.getAttribute('aria-describedby');
      expect(described).toBeTruthy();
      expect(within(dataRow).getByText(reasons[index])).toHaveAttribute('id', described);
    });
    // The dispatch column of a row that never left is a dash, and never a guessed date.
    expect(rows[1]).toHaveTextContent('Sin despacho');
  });

  it('changes a filter immediately, from the first page, and echoes it in the path', async () => {
    const { calls } = setup(url => echo(url, [never({ id: '425', reference: 'TR-425', status: 'pending' })]));
    await screen.findAllByRole('row');
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'pending' } });
    await waitFor(() => expect(calls.at(-1)).toBe(
      '/api/warehouse/transfers?status=pending&page=1&page_size=25'));
    expect(calls.filter(call => call.includes('status=pending'))).toHaveLength(1);
  });

  it('returns to the first page when a filter changes, and keeps the page on the pager only', async () => {
    const many = Array.from({ length: 25 }, (_, index) =>
      row({ id: String(900 - index), reference: `TR-${String(900 - index).padStart(3, '0')}` }));
    // Sixty transfers match the filter: the pager is the only control that moves the page.
    const { calls } = setup(url => {
      const params = new URL(url, 'http://localhost').searchParams;
      return json(answerOf(many, { total_count: '60', page: Number(params.get('page') ?? '1') }));
    });
    await screen.findAllByRole('row');
    fireEvent.click(screen.getByRole('button', { name: 'Página siguiente' }));
    await waitFor(() => expect(calls.at(-1)).toBe('/api/warehouse/transfers?page=2&page_size=25'));
    fireEvent.change(screen.getByLabelText('Sucursal de origen'), { target: { value: '1' } });
    await waitFor(() => expect(calls.at(-1)).toBe(
      '/api/warehouse/transfers?origin=1&page=1&page_size=25'));
  });

  it('states the filters that are set in the empty state and offers the way back', async () => {
    const { calls } = setup(url => echo(url, []));
    fireEvent.change(screen.getByLabelText('Estado'), { target: { value: 'in_transit' } });
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-07' } });
    const empty = (await screen.findByText(/Ninguna transferencia coincide con estos filtros/))
      .closest('p')!;
    expect(empty).toHaveTextContent(
      'Ninguna transferencia coincide con estos filtros. Estado: En tránsito · '
      + 'Fechas: 01/12/2026 – 07/12/2026.');
    // The way back is offered in the same place the empty state names the filters, beside the strip's own.
    fireEvent.click(within(empty.closest('.audit-empty') as HTMLElement)
      .getByRole('button', { name: 'Limpiar filtros' }));
    await waitFor(() => expect(calls.at(-1)).toBe('/api/warehouse/transfers?page=1&page_size=25'));
    expect(screen.getByLabelText('Estado')).toHaveValue('all');
  });

  it('states the refusal of a range with no width instead of asking the server', async () => {
    const { calls } = setup(url => echo(url, [row()]));
    await screen.findAllByRole('row');
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-08' } });
    // One end alone is a legal range: it reads.
    await waitFor(() => expect(calls.at(-1)).toBe(
      '/api/warehouse/transfers?created_from=2026-12-08&page=1&page_size=25'));
    const read = calls.length;
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-01' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'La fecha de inicio no puede ser posterior a la de fin.');
    // An inverted range is refused before it becomes a request: nothing new leaves the screen.
    expect(calls).toHaveLength(read);
  });

  it('states the refusal of a branch session in the words of every other private screen', async () => {
    setup(() => json({ error: 'forbidden' }, 403));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'No tenés permiso para auditar los despachos de todas las sucursales.');
    // Nothing of an answer it never received is painted.
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByText(/Ninguna transferencia/)).toBeNull();
  });

  it('offers a retry that reads the same filter again after a refusal', async () => {
    let failed = false;
    const { calls } = setup(url => {
      if (!failed) { failed = true; return json({ error: 'service_unavailable' }, 503); }
      return echo(url, [row()]);
    });
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByRole('link')).toBeInTheDocument();
    expect(calls.filter(call => call.includes('/api/warehouse/transfers'))).toHaveLength(2);
  });

  it('refuses an untrustworthy answer whole, painting no row and no count', async () => {
    setup(() => json(answerOf([row({ reference: 'TR-431-lost' })])));
    expect(await screen.findByRole('alert')).toHaveTextContent('Respuesta inválida del servidor.');
    expect(screen.queryByRole('table')).toBeNull();
  });
});

describe('the width the row needs at 1440 px', () => {
  const styles = () => readFileSync(`${import.meta.dirname}/warehouse-transfer-audit.css`, 'utf8');
  // The sheet, without its comments: a rule is asserted, not the prose that explains it.
  const rules = () => styles().replace(/\/\*[\s\S]*?\*\//g, '');

  it('carries the date columns on a class of their own, so their minimum width can be stated without jsdom',
    async () => {
      setup(url => echo(url, [row(), never({ id: '430', reference: 'TR-430', status: 'pending' })]));
      const rows = (await screen.findAllByRole('row')).slice(1);
      for (const dataRow of rows) {
        for (const label of ['Creada', 'Despachada']) {
          const cell = within(dataRow).getByText((_, node) =>
            node?.getAttribute('data-label') === label, { selector: 'td' });
          // jsdom applies no stylesheet, so the separation is pinned on the class the cell carries and on the
          // rule the sheet gives that class: the markup stays exactly what it was, this is width only.
          expect(cell).toHaveClass('audit-when', 'audit-date');
        }
      }
      // The two date columns are what gives up width at 1440 px, so their minimum keeps each fragment whole.
      expect(rules()).toMatch(/\.audit-grid \.audit-date\s*\{[^}]*min-width:\s*1[0-9]{2}px/);
      expect(styles()).not.toMatch(/\.audit-grid \.audit-date[^{]*\{[^}]*white-space:\s*nowrap/);
    });

  it('keeps a branch name on one line and never breaks inside a word', async () => {
    setup(url => echo(url, [row()]));
    const cell = (await screen.findAllByRole('row')).slice(1)
      .flatMap(dataRow => within(dataRow).getAllByText('Sucursal A').map(node => node.closest('td')))
      .at(0)!;
    expect(cell).toHaveClass('audit-branch');
    const branch = rules().match(/^\s*\.audit-branch\s*\{([^}]*)\}/m)?.[1] ?? '';
    expect(branch).toMatch(/white-space:\s*nowrap/);
    expect(branch).not.toMatch(/overflow-wrap:\s*anywhere/);
    // The narrow screen stacks the row: there a name wraps, and only at its own space.
    expect(rules()).toMatch(/@media \(max-width: 1080px\)[\s\S]*\.audit-grid \.audit-branch\s*\{[^}]*white-space:\s*normal/);
  });

  it('leaves the ACTA column nowrap and uncapped: only Tipo and the dates give up width', () => {
    const sheet = rules();
    const rule = (selector: string) =>
      sheet.match(new RegExp(`^\\s*${selector}\\s*\\{([^}]*)\\}`, 'm'))?.[1] ?? '';
    // The acta wraps nowhere and the sheet never caps it: at 1440 px it is the card that is wide enough.
    expect(rule('\\.audit-acta-cell')).toMatch(/white-space:\s*nowrap/);
    expect(rule('\\.audit-acta-cell')).not.toMatch(/max-width/);
    expect(rule('\\.audit-acta')).not.toMatch(/max-width/);
    // Tipo keeps its chip on one line, so its column is the one that yields instead of the acta's.
    expect(rule('\\.audit-kind')).toMatch(/white-space:\s*nowrap/);
    // The reason line of a disabled acta stays, with its own cap and its own size (S5).
    expect(rule('\\.audit-acta-reason')).toMatch(/font-size:\s*11px/);
    expect(rule('\\.audit-acta-reason')).toMatch(/max-width:\s*22ch/);
    // Nothing in the sheet lowers the type of the table to make it fit.
    expect(rule('\\.audit-grid')).toMatch(/font-size:\s*13px/);
  });
});

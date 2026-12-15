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
  it('states the four facts of S1 and the two date windows of S7, once', async () => {
    setup(url => echo(url, [row()]));
    expect(await screen.findByRole('heading', { name: 'Auditoría de despachos' })).toBeInTheDocument();
    expect(screen.getByText('Solo lectura')).toBeInTheDocument();
    // The sentence that says what each window filters, in the artboard's own words: both are independent and
    // they intersect, and a transfer that never left is outside every dispatch window (S7, S12).
    expect(screen.getByText(/Los dos rangos/)).toHaveTextContent(
      'Los dos rangos de fechas son independientes y se combinan');
    expect(screen.getByText(/Los dos rangos/)).toHaveTextContent(
      'el de despacho por la fecha en que salió');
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

describe('the dispatch window beside the creation window (S7, S12)', () => {
  it('renders one group per window, each unmistakably about its own date', async () => {
    setup(url => echo(url, [row()]));
    await screen.findAllByRole('row');
    const creation = screen.getByRole('group', { name: 'Fecha de creación' });
    const dispatch = screen.getByRole('group', { name: 'Fecha de despacho' });
    for (const label of ['Desde', 'Hasta']) {
      expect(within(creation).getByLabelText(label)).toHaveAttribute('type', 'date');
    }
    for (const label of ['Inicial', 'Final']) {
      expect(within(dispatch).getByLabelText(label)).toHaveAttribute('type', 'date');
    }
    // The creation fields keep the labels the shipped browser locators find, and the dispatch pair never
    // repeats either word: no locator of «Desde» or «Hasta» can become ambiguous.
    expect(screen.getAllByLabelText('Desde')).toHaveLength(1);
    expect(screen.getAllByLabelText('Hasta')).toHaveLength(1);
  });

  it('reads the dispatch window as calendar days, from the first page', async () => {
    const { calls } = setup(url => echo(url, [row()]));
    await screen.findAllByRole('row');
    fireEvent.change(screen.getByLabelText('Inicial'), { target: { value: '2026-12-05' } });
    await waitFor(() => expect(calls.at(-1)).toBe(
      '/api/warehouse/transfers?dispatched_from=2026-12-05&page=1&page_size=25'));
    fireEvent.change(screen.getByLabelText('Final'), { target: { value: '2026-12-06' } });
    await waitFor(() => expect(calls.at(-1)).toBe(
      '/api/warehouse/transfers?dispatched_from=2026-12-05&dispatched_until=2026-12-06&page=1&page_size=25'));
    // The days leave the browser as days and never as an instant the screen composed itself (S7, S12).
    expect(calls.at(-1)).not.toMatch(/dispatched_(from|until)=\d{4}-\d{2}-\d{2}T/);
  });

  it('states both windows in one read without dropping either of them', async () => {
    const { calls } = setup(url => echo(url, [row()]));
    await screen.findAllByRole('row');
    fireEvent.change(screen.getByLabelText('Desde'), { target: { value: '2026-12-01' } });
    fireEvent.change(screen.getByLabelText('Hasta'), { target: { value: '2026-12-07' } });
    await waitFor(() => expect(calls.at(-1)).toBe(
      '/api/warehouse/transfers?created_from=2026-12-01&created_until=2026-12-07&page=1&page_size=25'));
    fireEvent.change(screen.getByLabelText('Inicial'), { target: { value: '2026-12-05' } });
    await waitFor(() => expect(calls.at(-1)).toBe(
      '/api/warehouse/transfers?created_from=2026-12-01&created_until=2026-12-07'
      + '&dispatched_from=2026-12-05&page=1&page_size=25'));
    // Both pairs are still on screen, each in its own field.
    expect(screen.getByLabelText('Desde')).toHaveValue('2026-12-01');
    expect(screen.getByLabelText('Hasta')).toHaveValue('2026-12-07');
    expect(screen.getByLabelText('Inicial')).toHaveValue('2026-12-05');
  });

  it('refuses an inverted dispatch window the way the creation window is refused', async () => {
    const { calls } = setup(url => echo(url, [row()]));
    await screen.findAllByRole('row');
    fireEvent.change(screen.getByLabelText('Inicial'), { target: { value: '2026-12-08' } });
    // One end alone is a legal window: it reads.
    await waitFor(() => expect(calls.at(-1)).toBe(
      '/api/warehouse/transfers?dispatched_from=2026-12-08&page=1&page_size=25'));
    const read = calls.length;
    fireEvent.change(screen.getByLabelText('Final'), { target: { value: '2026-12-01' } });
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'La fecha de inicio del despacho no puede ser posterior a la de fin.');
    // An inverted window is refused before it becomes a request: nothing new leaves the screen.
    expect(calls).toHaveLength(read);
    // And the creation window's own words are not reused for it: the two refusals stay distinguishable.
    expect(screen.queryByText('La fecha de inicio no puede ser posterior a la de fin.')).toBeNull();
  });

  it('names the dispatch window in the empty state and clears it with the rest', async () => {
    const { calls } = setup(url => echo(url, []));
    fireEvent.change(screen.getByLabelText('Inicial'), { target: { value: '2026-12-05' } });
    const empty = (await screen.findByText(/Ninguna transferencia coincide con estos filtros/))
      .closest('p')!;
    expect(empty).toHaveTextContent(
      'Ninguna transferencia coincide con estos filtros. Despacho: Desde el 05/12/2026.');
    fireEvent.click(within(empty.closest('.audit-empty') as HTMLElement)
      .getByRole('button', { name: 'Limpiar filtros' }));
    await waitFor(() => expect(calls.at(-1)).toBe('/api/warehouse/transfers?page=1&page_size=25'));
    expect(screen.getByLabelText('Inicial')).toHaveValue('');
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

describe('the width the filter strip needs', () => {
  const styles = () => readFileSync(`${import.meta.dirname}/warehouse-transfer-audit.css`, 'utf8');
  const rules = () => styles().replace(/\/\*[\s\S]*?\*\//g, '');
  const rule = (selector: string) =>
    rules().match(new RegExp(`^\\s*${selector}\\s*\\{([^}]*)\\}`, 'm'))?.[1] ?? '';

  it('keeps each window a unit that wraps, so the fourth field never squeezes the table', () => {
    // The strip wrapped with five fields and the second window makes it seven: each window wraps as a unit
    // and each day keeps the same minimum, instead of every field shrinking to fit one line at 1440 px.
    expect(rule('\\.audit-filters')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('\\.audit-group-days')).toMatch(/flex-wrap:\s*wrap/);
    expect(rule('\\.audit-group-days')).not.toMatch(/width:\s*[0-9]{3}px/);
    expect(rule('\\.audit-field-date input')).toMatch(/min-width:\s*150px/);
  });

  it('stacks both windows full width on a phone', () => {
    const sheet = rules();
    const phone = sheet.slice(sheet.indexOf('@media (max-width: 560px)'));
    expect(phone).not.toBe('');
    // Each window owns the whole row there, and the day controls already fill the width inside it.
    expect(phone).toMatch(/\.audit-group\s*\{[^}]*width:\s*100%/);
    expect(phone).toMatch(/\.audit-group-days\s*\{[^}]*width:\s*100%/);
    expect(phone).toMatch(/\.audit-field input\s*\{[^}]*width:\s*100%/);
  });
});

describe('the redesign of the audit stage (T7, S2-S6, S8, S9)', () => {
  const styles = () => readFileSync(`${import.meta.dirname}/warehouse-transfer-audit.css`, 'utf8');
  const rules = () => styles().replace(/\/\*[\s\S]*?\*\//g, '');

  it('anchors the workspace as the audit stage and groups the results as dispatch records', async () => {
    setup(url => echo(url, [row()]));
    const heading = await screen.findByRole('heading', { name: 'Auditoría de despachos' });
    const stage = heading.closest('[data-transfer-stage="audit"]');
    expect(stage).not.toBeNull();
    expect(stage).toHaveClass('audit-workspace');
    const table = within(stage as HTMLElement).getByRole('table');
    expect(table.closest('.audit-results')).not.toBeNull();
    // Every rule of the redesign is scoped to the stage marker, so it wins by specificity and leaks nowhere.
    expect(rules()).toMatch(/\.audit-workspace\[data-transfer-stage="audit"\]/);
  });

  it('keeps quiet hover/press motion and a reduced-motion rest inside the stage', () => {
    const sheet = rules();
    expect(sheet).toMatch(/\.audit-workspace\[data-transfer-stage="audit"\] \.audit-acta\s*\{[^}]*transition:/);
    expect(sheet).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*\.audit-workspace\[data-transfer-stage="audit"\][\s\S]*transition:\s*none/);
  });

  it('gives each narrow record an auto-height card with a gap, so badge and caption stay inside', () => {
    const sheet = rules();
    const narrow = sheet.slice(sheet.indexOf('@media (max-width: 1080px)'));
    expect(narrow).toMatch(/\.audit-grid tbody th,\s*[^}]*\.audit-grid tbody td\s*\{[^}]*height:\s*auto/);
    expect(narrow).toMatch(/\.audit-grid tbody tr\s*\{[^}]*margin:\s*0 0 1[0-9]px/);
  });
});

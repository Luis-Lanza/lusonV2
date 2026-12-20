import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import ProformaHistory from './ProformaHistory';

const csrf = 'c'.repeat(43);
const json = (body: unknown, status = 200) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json' } });

const summary = (overrides: Record<string, unknown> = {}) => ({
  id: 12, number: 'PF-2-000012', origin_location_id: 2, origin_name: 'Sucursal A',
  quoted_branch_location_id: 2, quoted_branch_name: 'Sucursal A', customer_name: 'Marta Giménez',
  total: '192000.00', status: 'issued', void_motive: '', issued_at: '2026-12-06T10:04:00Z',
  valid_until: '2026-12-21T10:04:00Z', lines: 2, ...overrides,
});
const pageBody = (rows: readonly unknown[] = [summary()]) => JSON.stringify({
  page: 1, page_size: 25, total: rows.length, proformas: rows,
});
const line = (overrides: Record<string, unknown> = {}) => ({
  ordinal: 1, catalog_entry_id: 1, kind: 'battery', name: 'CAR · NS40ZL', detail: '35 Ah',
  quantity: 2, unit_price: '96000.00', min_price: '85000.00', subtotal: '192000.00', ...overrides,
});
const documentJSON = (overrides: Record<string, unknown> = {}) => ({
  id: 12, number: 'PF-2-000012', origin_location_id: 2, origin_name: 'Sucursal A',
  quoted_branch_location_id: 2, quoted_branch_name: 'Sucursal A',
  issued_at: '2026-12-06T10:04:00Z', valid_days: 15, valid_until: '2026-12-21T10:04:00Z',
  customer: { name: 'Marta Giménez', phone: '381 555 0198', document: '27.884.310' },
  total: '192000.00', status: 'issued', void_motive: '', void_note: '',
  voided_at: null, voided_by_account_id: null, created_by_account_id: 2,
  created_at: '2026-12-06T10:04:00Z', lines: [line()], ...overrides,
});
const voidedDocument = (overrides: Record<string, unknown> = {}) => documentJSON({
  status: 'voided', void_motive: 'El cliente no compró', void_note: 'Volvió al día siguiente',
  voided_at: '2026-12-07T09:00:00Z', voided_by_account_id: 2, ...overrides,
});

function harness(options: { page?: (url: string) => Response | Promise<Response>;
  detail?: (id: number) => Response | Promise<Response>;
  void?: (init: RequestInit) => Response | Promise<Response> } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.startsWith('/api/proformas?')) return options.page?.(url) ?? json(pageBody());
    const voidMatch = /^\/api\/proformas\/(\d+)\/void$/.exec(url);
    if (voidMatch) {
      return options.void?.(init) ?? json(JSON.stringify({ proforma: voidedDocument({ id: Number(voidMatch[1]) }) }));
    }
    const detailMatch = /^\/api\/proformas\/(\d+)$/.exec(url);
    if (detailMatch) return options.detail?.(Number(detailMatch[1])) ?? json(documentJSON());
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls,
    reads: () => calls.filter(call => call.url.startsWith('/api/proformas?')),
    writes: () => calls.filter(call => call.url.endsWith('/void')) };
}

const rowButton = (number = 'PF-2-000012') => screen.getByRole('button', { name: `Ver la proforma ${number}` });
const rowOf = (number = 'PF-2-000012') => rowButton(number).closest('tr') as HTMLElement;
const voidModal = () => screen.getByRole('dialog', { name: 'Anular esta proforma' });

async function historyScreen(h: ReturnType<typeof harness>) {
  render(<ProformaHistory csrf={csrf} branches={[]} branch="Sucursal A" fetcher={h.fetcher} />);
  await screen.findByRole('button', { name: 'Ver la proforma PF-2-000012' });
}

async function openDrawer(number = 'PF-2-000012') {
  fireEvent.click(rowButton(number));
  const drawer = await screen.findByRole('dialog', { name: number });
  await within(drawer).findByRole('heading', { name: number });
  return drawer;
}

async function openAnnulmentModal() {
  const drawer = await openDrawer();
  fireEvent.click(within(drawer).getByRole('button', { name: 'Anular' }));
  const modal = voidModal();
  expect(modal).toBeVisible();
  return modal;
}

describe('the history overlays never nest', () => {
  it('closes the detail drawer before opening the annulment modal and returns Escape focus to the row', async () => {
    const h = harness();
    await historyScreen(h);
    const trigger = rowButton();
    const modal = await openAnnulmentModal();
    expect(screen.queryByRole('dialog', { name: 'PF-2-000012' })).not.toBeInTheDocument();
    expect(document.querySelector('#proformas-detail-drawer')).toBeNull();
    expect(within(modal).getByLabelText('Motivo')).toHaveFocus();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Anular esta proforma' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'PF-2-000012' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(h.writes()).toHaveLength(0);
  });

  it('keeps Tab and Shift+Tab cycling inside the modal from Motivo through Nota and the actions', async () => {
    const h = harness();
    await historyScreen(h);
    const modal = await openAnnulmentModal();
    const motive = within(modal).getByLabelText('Motivo');
    const note = within(modal).getByLabelText('Nota (opcional)');
    const cancel = within(modal).getByRole('button', { name: 'Cancelar' });
    const confirm = within(modal).getByRole('button', { name: 'Confirmar anulación' });
    const user = userEvent.setup();
    expect(motive).toHaveFocus();

    await user.tab();
    expect(note).toHaveFocus();
    await user.tab();
    expect(cancel).toHaveFocus();
    await user.tab();
    expect(confirm).toHaveFocus();
    await user.tab();
    expect(motive).toHaveFocus();
    await user.tab({ shift: true });
    expect(confirm).toHaveFocus();
  });

  it('closes only the modal on a backdrop click and returns focus to the row', async () => {
    const h = harness();
    await historyScreen(h);
    const trigger = rowButton();
    const modal = await openAnnulmentModal();
    fireEvent.click(modal.parentElement!);
    expect(screen.queryByRole('dialog', { name: 'Anular esta proforma' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'PF-2-000012' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(h.writes()).toHaveLength(0);
  });

  it('closes only the modal from Cancelar and returns focus to the row', async () => {
    const h = harness();
    await historyScreen(h);
    const trigger = rowButton();
    const modal = await openAnnulmentModal();
    fireEvent.change(within(modal).getByLabelText('Motivo'), { target: { value: 'A medias' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog', { name: 'Anular esta proforma' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'PF-2-000012' })).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(h.writes()).toHaveLength(0);
  });

  it('falls back to the history search box when the row trigger is gone on modal exit', async () => {
    let hideRows = false;
    const h = harness({ page: () => json(pageBody(hideRows ? [] : [summary()])) });
    await historyScreen(h);
    await openAnnulmentModal();
    hideRows = true;
    fireEvent.change(screen.getByLabelText('Buscar proforma'), { target: { value: 'no-existe' } });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ver la proforma PF-2-000012' }))
      .not.toBeInTheDocument());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Anular esta proforma' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Buscar proforma')).toHaveFocus();
  });

  it('confirms the annulment, updates the row, and reopens the drawer on the voided facts', async () => {
    let annulled = false;
    const h = harness({
      page: () => json(pageBody([annulled
        ? summary({ status: 'voided', void_motive: 'El cliente no compró' })
        : summary()])),
      void: () => { annulled = true; return json(JSON.stringify({ proforma: voidedDocument() })); },
    });
    await historyScreen(h);
    const modal = await openAnnulmentModal();
    fireEvent.change(within(modal).getByLabelText('Motivo'), { target: { value: 'El cliente no compró' } });
    fireEvent.change(within(modal).getByLabelText('Nota (opcional)'), { target: { value: 'Volvió al día siguiente' } });
    const readsBefore = h.reads().length;
    fireEvent.click(within(modal).getByRole('button', { name: 'Confirmar anulación' }));

    expect(await screen.findByText(
      'Proforma PF-2-000012 anulada: El cliente no compró. Sigue en el historial y su PDF se descarga igual.'))
      .toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Anular esta proforma' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'PF-2-000012' })).not.toBeInTheDocument();
    expect(h.writes()).toHaveLength(1);
    await waitFor(() => expect(h.reads().length).toBeGreaterThan(readsBefore));
    await waitFor(() => expect(rowOf()).toHaveClass('voided'));
    expect(screen.queryByRole('button', { name: 'Anular' })).not.toBeInTheDocument();
    expect(rowButton()).toHaveFocus();

    fireEvent.click(rowButton());
    const reopened = await screen.findByRole('dialog', { name: 'PF-2-000012' });
    expect(within(reopened).getByRole('heading', { level: 3, name: 'Anulada' })).toBeInTheDocument();
    expect(within(reopened).getByText('El cliente no compró')).toBeInTheDocument();
    expect(within(reopened).getByText('Volvió al día siguiente')).toBeInTheDocument();
    expect(within(reopened).getByRole('link', { name: 'Descargar PDF' }))
      .toHaveAttribute('href', '/api/proformas/12/proforma.pdf');
  });

  it('moves focus to the search box when a valid annulment empties the filtered page', async () => {
    let annulled = false;
    const h = harness({
      page: url => {
        const query = new URL(url, 'http://localhost').searchParams;
        return json(pageBody(query.get('status') === 'issued' && annulled ? [] : [summary()]));
      },
      void: () => { annulled = true; return json(JSON.stringify({ proforma: voidedDocument({ void_note: '' }) })); },
    });
    await historyScreen(h);
    fireEvent.click(screen.getByRole('button', { name: 'Vigentes' }));
    await waitFor(() => expect(h.reads().at(-1)?.url).toContain('status=issued'));
    expect(rowButton()).toBeInTheDocument();
    const modal = await openAnnulmentModal();
    fireEvent.change(within(modal).getByLabelText('Motivo'), { target: { value: 'El cliente no compró' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Confirmar anulación' }));
    expect(await screen.findByText(
      'Proforma PF-2-000012 anulada: El cliente no compró. Sigue en el historial y su PDF se descarga igual.'))
      .toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Ver la proforma PF-2-000012' }))
      .not.toBeInTheDocument());
    expect(screen.queryByRole('dialog', { name: 'Anular esta proforma' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'PF-2-000012' })).not.toBeInTheDocument();
    expect(screen.getByLabelText('Buscar proforma')).toHaveFocus();
  });

  it('keeps the modal open with its refusal message when the void is refused', async () => {
    const h = harness({ void: () => json({ error: 'already_voided' }, 409) });
    await historyScreen(h);
    const modal = await openAnnulmentModal();
    fireEvent.change(within(modal).getByLabelText('Motivo'), { target: { value: 'El cliente no compró' } });
    fireEvent.click(within(modal).getByRole('button', { name: 'Confirmar anulación' }));
    expect(await within(voidModal()).findByRole('alert')).toHaveTextContent(
      'La proforma ya fue anulada: se anula una sola vez y nunca se borra. No se registró nada.');
    expect(screen.queryByRole('dialog', { name: 'PF-2-000012' })).not.toBeInTheDocument();
    expect(within(voidModal()).getByLabelText('Motivo')).toHaveValue('El cliente no compró');
  });
});

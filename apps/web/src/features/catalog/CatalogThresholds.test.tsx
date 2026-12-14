import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import CatalogThresholds from './CatalogThresholds';
import {
  catalogThresholdsErrorMessages, catalogThresholdsIntegerMessage, catalogThresholdsLoadUnavailable,
} from './catalogThresholdsModel';

const csrf = 'c'.repeat(43);
const json = (body: string, status = 200) => new Response(body, { status, headers: { 'Content-Type': 'application/json' } });
// The one document of this contract: the global pair, both counters as JSON numbers.
const pairBody = (battery = 3, other = 3) => JSON.stringify({ battery_threshold: battery, other_threshold: other });

function harness(options: {
  read?: () => Response | Promise<Response>;
  save?: (body: string) => Response | Promise<Response>;
} = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const method = init.method ?? 'GET';
    if (url !== '/api/inventory/thresholds') throw new Error('Unexpected mocked URL: ' + method + ' ' + url);
    if (method === 'GET') return options.read?.() ?? json(pairBody());
    // By default the server answers the pair it stored: exactly the one that was written.
    if (method === 'PUT') return options.save?.(String(init.body)) ?? json(String(init.body));
    throw new Error('Unexpected mocked method: ' + method);
  });
  return {
    fetcher, calls,
    reads: () => calls.filter(call => (call.init.method ?? 'GET') === 'GET'),
    writes: () => calls.filter(call => call.init.method === 'PUT'),
  };
}

const block = () => within(screen.getByRole('region', { name: 'Umbral de stock bajo' }));
const battery = () => block().getByLabelText('Umbral de baterías');
const other = () => block().getByLabelText('Umbral de otros productos');
const saveButton = () => block().getByRole('button', { name: 'Guardar umbrales' });
async function ready(h: ReturnType<typeof harness>) {
  render(<CatalogThresholds csrf={csrf} fetcher={h.fetcher} />);
  await waitFor(() => expect(battery()).toHaveValue('3'));
}

describe('the low stock thresholds block', () => {
  it('shows the pair the server answers and offers nothing to save yet', async () => {
    const h = harness({ read: () => json(pairBody(5, 2)) });
    render(<CatalogThresholds csrf={csrf} fetcher={h.fetcher} />);
    await waitFor(() => expect(battery()).toHaveValue('5'));
    expect(h.reads()).toHaveLength(1);
    expect(h.reads()[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect(other()).toHaveValue('2');
    // The loaded pair is what is on screen: saving it again would write nothing new.
    expect(saveButton()).toBeDisabled();
    expect(h.writes()).toHaveLength(0);
  });

  it('refuses a negative, a fractional and an empty value without sending anything', async () => {
    const h = harness();
    await ready(h);
    for (const value of ['-1', '1.5', '', '@']) {
      fireEvent.change(battery(), { target: { value } });
      expect(battery()).toHaveValue(value);
      expect(saveButton()).toBeDisabled();
      expect(block().getByRole('alert')).toHaveTextContent(catalogThresholdsIntegerMessage);
    }
    // A valid battery counter does not make the pair valid on its own.
    fireEvent.change(battery(), { target: { value: '4' } });
    fireEvent.change(other(), { target: { value: '' } });
    expect(saveButton()).toBeDisabled();
    fireEvent.submit(saveButton().closest('form')!);
    expect(h.writes()).toHaveLength(0);
    expect(h.reads()).toHaveLength(1);
  });

  it('writes exactly one PUT with the pair the server expects and then shows the saved pair', async () => {
    const h = harness();
    await ready(h);
    fireEvent.change(battery(), { target: { value: '5' } });
    fireEvent.change(other(), { target: { value: '2' } });
    expect(saveButton()).toBeEnabled();
    fireEvent.click(saveButton());
    await waitFor(() => expect(h.writes()).toHaveLength(1));
    const write = h.writes()[0];
    expect(write.url).toBe('/api/inventory/thresholds');
    expect(write.init).toMatchObject({ method: 'PUT', credentials: 'same-origin', cache: 'no-store',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } });
    expect(JSON.parse(String(write.init.body))).toEqual({ battery_threshold: 5, other_threshold: 2 });
    // The block shows the pair the server answered, without reading it again.
    expect(await block().findByText('Umbrales guardados: baterías 5 · otros productos 2.')).toBeInTheDocument();
    expect(battery()).toHaveValue('5');
    expect(other()).toHaveValue('2');
    expect(saveButton()).toBeDisabled();
    expect(h.writes()).toHaveLength(1);
    expect(h.reads()).toHaveLength(1);
  });

  it('surfaces the refusal of a PUT and leaves the displayed values as they were', async () => {
    const h = harness({ save: () => json('{"error":"forbidden"}', 403) });
    await ready(h);
    fireEvent.change(battery(), { target: { value: '4' } });
    fireEvent.change(other(), { target: { value: '2' } });
    fireEvent.click(saveButton());
    expect(await block().findByRole('alert')).toHaveTextContent(catalogThresholdsErrorMessages.forbidden);
    // Nothing was written, so nothing on screen moves: only the message changed.
    expect(battery()).toHaveValue('4');
    expect(other()).toHaveValue('2');
    expect(h.writes()).toHaveLength(1);
    expect(h.reads()).toHaveLength(1);
    expect(block().queryByText(/Umbrales guardados/)).not.toBeInTheDocument();
  });

  it('refuses an answer that does not repeat the pair it wrote', async () => {
    const h = harness({ save: () => json(pairBody(9, 9)) });
    await ready(h);
    fireEvent.change(battery(), { target: { value: '4' } });
    fireEvent.click(saveButton());
    expect(await block().findByRole('alert')).toHaveTextContent(catalogThresholdsErrorMessages.invalid_response);
    expect(battery()).toHaveValue('4');
    expect(other()).toHaveValue('3');
    expect(h.writes()).toHaveLength(1);
  });

  it('reports an unavailable read and reads the pair again on demand', async () => {
    let failing = true;
    const h = harness({ read: () => failing ? json('{"error":"service_unavailable"}', 503) : json(pairBody()) });
    render(<CatalogThresholds csrf={csrf} fetcher={h.fetcher} />);
    expect(await block().findByRole('alert')).toHaveTextContent(catalogThresholdsLoadUnavailable);
    failing = false;
    fireEvent.click(block().getByRole('button', { name: 'Reintentar umbrales' }));
    await waitFor(() => expect(battery()).toHaveValue('3'));
    expect(h.reads()).toHaveLength(2);
    expect(h.writes()).toHaveLength(0);
  });
});

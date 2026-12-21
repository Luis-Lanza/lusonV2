import { describe, expect, it, vi } from 'vitest';
import { createChatarraAPI, ChatarraAPIError } from './chatarraAPI';

const csrf = 'c'.repeat(43);
const key = 'sale-000001-recicladora';
const json = (body: string, status = 200, type = 'application/json') =>
  new Response(body, { status, headers: { 'Content-Type': type } });

const balancesBody = JSON.stringify({
  scrap: [
    { material_id: 1, material: 'Cobre', delivered: '15.000', sold: '12.500', available: '2.500' },
  ],
  used: [
    { model: 'NS60ZL', delivered: '6', factory_returns: '0', loans_returned: '0', loans_given: '0',
      sold: '4', available: '2' },
  ],
  page: 1, page_size: 25, total_used: 1,
});
const ingresosBody = JSON.stringify({
  page: 1, page_size: 25, total_ingresos: 0, ingresos: [],
});
const saleSummary = {
  id: 1, number: 'CH-000001', buyer_id: 1, buyer_name: 'Recicladora del Sur',
  issued_at: '2026-02-03T10:00:00Z', total: '17700.00', reverses_sale_id: null, corrected_by: null,
};
const saleDoc = {
  id: 1, number: 'CH-000001', buyer_id: 1, buyer_name: 'Recicladora del Sur',
  issued_at: '2026-02-03T10:00:00Z', issued_by_account_id: 1, total: '17700.00',
  reverses_sale_id: null, corrected_by: null, motive: '',
  scrap_lines: [
    { material_id: 1, material: 'Cobre', kg: '12.500', price_per_kg: '1200.00', amount: '15000.00' },
  ],
  used_lines: [],
};
const buyersPage = JSON.stringify({
  buyers: [{ id: 1, name: 'Recicladora del Sur', contact: 'Marta' }],
  page: 1, page_size: 10, total_buyers: 1,
});
const buyer = JSON.stringify({ id: 1, name: 'Recicladora del Sur', contact: '' });

function harness(reply: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return reply(String(input), init);
  });
  return { fetcher, calls, api: createChatarraAPI(fetcher) };
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try { await promise; return 'resolved'; } catch (failure) {
    if (failure instanceof ChatarraAPIError) return failure.code;
    return 'unexpected: ' + String(failure);
  }
}

describe('the chatarra API client', () => {
  it('reads balances with the frozen query and echoes the page', async () => {
    const h = harness(() => json(balancesBody));
    const page = await h.api.balances({ search: 'NS60', page: 1, page_size: 25 });
    expect(h.calls[0].url).toBe('/api/chatarra/balances?search=NS60&page=1&page_size=25');
    expect(h.calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect(page.scrap[0].available).toBe('2.500');
  });

  it('never sends an inadmissible query and refuses a mismatched page echo', async () => {
    const h = harness(() => json(balancesBody));
    expect(await codeOf(h.api.balances({ page: 0, page_size: 25 }))).toBe('invalid_request');
    expect(await codeOf(h.api.balances({ page: 1, page_size: 15 }))).toBe('invalid_request');
    expect(await codeOf(h.api.balances({ search: 'x'.repeat(129), page: 1, page_size: 25 })))
      .toBe('invalid_request');
    expect(h.calls).toHaveLength(0);
    const off = harness(() => json(balancesBody));
    expect(await codeOf(off.api.balances({ page: 2, page_size: 25 }))).toBe('invalid_response');
  });

  it('reads ingresos and the sales history and one sale document', async () => {
    const h = harness((url) => {
      if (url.startsWith('/api/chatarra/ingresos?')) return json(ingresosBody);
      if (url === '/api/chatarra/sales?page=1&page_size=25') {
        return json(JSON.stringify({ page: 1, page_size: 25, total_sales: 1, sales: [saleSummary] }));
      }
      if (url === '/api/chatarra/sales/1') return json(JSON.stringify(saleDoc));
      throw new Error('unexpected ' + url);
    });
    expect((await h.api.ingresos({ page: 1, page_size: 25 })).total_ingresos).toBe(0);
    expect((await h.api.sales({ page: 1, page_size: 25 })).sales[0].number).toBe('CH-000001');
    expect((await h.api.sale(1)).scrap_lines[0].material).toBe('Cobre');
    expect(h.calls.map(call => call.url)).toEqual([
      '/api/chatarra/ingresos?page=1&page_size=25',
      '/api/chatarra/sales?page=1&page_size=25',
      '/api/chatarra/sales/1',
    ]);
    expect(await codeOf(h.api.sale(0))).toBe('invalid_request');
  });

  it('creates a sale with canonical lines, CSRF and accepts 201 or exact 200 replay', async () => {
    const created = harness(() => json(JSON.stringify(saleDoc), 201));
    const doc = await created.api.createSale({
      operation_key: key, buyer_id: 1,
      scrap_lines: [{ material_id: 1, kg: '12.500', price_per_kg: '1200.00' }],
    }, csrf);
    expect(created.calls[0].url).toBe('/api/chatarra/sales');
    expect(created.calls[0].init).toMatchObject({ method: 'POST', credentials: 'same-origin', cache: 'no-store' });
    expect(created.calls[0].init.headers).toMatchObject({
      'Content-Type': 'application/json', 'X-CSRF-Token': csrf,
    });
    expect(JSON.parse(String(created.calls[0].init.body))).toEqual({
      operation_key: key, buyer_id: 1,
      scrap_lines: [{ material_id: 1, kg: '12.500', price_per_kg: '1200.00' }],
    });
    expect(doc.number).toBe('CH-000001');
    const replay = harness(() => json(JSON.stringify(saleDoc), 200));
    expect((await replay.api.createSale({
      operation_key: key, buyer_id: 1,
      scrap_lines: [{ material_id: 1, kg: '12.500', price_per_kg: '1200.00' }],
    }, csrf)).number).toBe('CH-000001');
  });

  it('refuses missing CSRF or invalid input before sending and maps sale refusals with oversell detail', async () => {
    const h = harness(() => json('{"error":"invalid_request"}', 400));
    expect(await codeOf(h.api.createSale({
      operation_key: key, buyer_id: 1,
      scrap_lines: [{ material_id: 1, kg: '1.000', price_per_kg: '1.00' }],
    }, 'bad csrf'))).toBe('invalid_request');
    expect(await codeOf(h.api.createSale({
      operation_key: key, buyer_id: 1, scrap_lines: [],
    }, csrf))).toBe('invalid_request');
    expect(h.calls).toHaveLength(0);

    const material = harness(() => json('{"error":"insufficient_stock","material_id":1}', 409));
    try {
      await material.api.createSale({
        operation_key: key, buyer_id: 1,
        scrap_lines: [{ material_id: 1, kg: '160.000', price_per_kg: '1200.00' }],
      }, csrf);
      throw new Error('expected refusal');
    } catch (failure) {
      expect(failure).toBeInstanceOf(ChatarraAPIError);
      expect((failure as ChatarraAPIError).code).toBe('insufficient_stock');
      expect((failure as ChatarraAPIError).materialId).toBe(1);
      expect((failure as ChatarraAPIError).status).toBe(409);
    }
    const model = harness(() => json('{"error":"insufficient_stock","model":"NS60ZL"}', 409));
    try {
      await model.api.createSale({
        operation_key: key, buyer_id: 1,
        used_lines: [{ model: 'ns60zl', units: 8, price_per_unit: '8000.00' }],
      }, csrf);
      throw new Error('expected refusal');
    } catch (failure) {
      expect((failure as ChatarraAPIError).model).toBe('NS60ZL');
      expect((failure as ChatarraAPIError).materialId).toBeNull();
    }
    expect(JSON.parse(String(model.calls[0].init.body))).toEqual({
      operation_key: key, buyer_id: 1,
      used_lines: [{ model: 'NS60ZL', units: 8, price_per_unit: '8000.00' }],
    });
  });

  it('emits the unique correction with its motive and maps already_corrected', async () => {
    const counter = { ...saleDoc, id: 2, number: 'CH-000001-C', total: '-17700.00',
      reverses_sale_id: 1, motive: 'se cargó de más',
      scrap_lines: [{ ...saleDoc.scrap_lines[0], kg: '-12.500', amount: '-15000.00' }] };
    const h = harness(() => json(JSON.stringify(counter), 201));
    const doc = await h.api.correctSale(1, { operation_key: key, motive: '  se cargó de más ' }, csrf);
    expect(h.calls[0].url).toBe('/api/chatarra/sales/1/corrections');
    expect(h.calls[0].init).toMatchObject({ method: 'POST' });
    expect(JSON.parse(String(h.calls[0].init.body))).toEqual({ operation_key: key, motive: 'se cargó de más' });
    expect(doc.number).toBe('CH-000001-C');
    const once = harness(() => json('{"error":"already_corrected"}', 409));
    expect(await codeOf(once.api.correctSale(1, { operation_key: key, motive: 'otra' }, csrf)))
      .toBe('already_corrected');
    const conflict = harness(() => json('{"error":"retry_conflict"}', 409));
    expect(await codeOf(conflict.api.correctSale(1, { operation_key: key, motive: 'otra' }, csrf)))
      .toBe('retry_conflict');
  });

  it('lists, creates and edits buyers with their exact trimmed bodies', async () => {
    const h = harness((url, init) => {
      if (url === `/api/chatarra/buyers?search=Rec&page=1&page_size=10`) return json(buyersPage);
      if (url === '/api/chatarra/buyers' && init.method === 'POST') {
        return json(buyer, 201);
      }
      if (url === '/api/chatarra/buyers/1' && init.method === 'PUT') return json(buyer);
      throw new Error('unexpected ' + (init.method ?? 'GET') + ' ' + url);
    });
    expect((await h.api.buyers({ search: 'Rec', page: 1, page_size: 10 })).buyers[0].name)
      .toBe('Recicladora del Sur');
    expect((await h.api.createBuyer({ name: '  Recicladora del Sur ', contact: '' }, csrf)).id).toBe(1);
    expect(JSON.parse(String(h.calls[1].init.body))).toEqual({ name: 'Recicladora del Sur', contact: '' });
    expect((await h.api.updateBuyer(1, { name: 'Recicladora del Sur', contact: '' }, csrf)).contact).toBe('');
    expect(h.calls[2].url).toBe('/api/chatarra/buyers/1');
    expect(h.calls[2].init).toMatchObject({ method: 'PUT' });
  });

  it('downloads a sale paper as PDF bytes and maps its refusals', async () => {
    const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x33]);
    const h = harness((url, init) => {
      expect(url).toBe('/api/chatarra/sales/1/paper');
      expect(init.method ?? 'GET').toBe('GET');
      return new Response(pdf, { status: 200, headers: { 'Content-Type': 'application/pdf' } });
    });
    const bytes = await h.api.salePaper(1);
    expect(h.calls[0].url).toBe('/api/chatarra/sales/1/paper');
    expect(h.calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin', cache: 'no-store' });
    expect([...bytes.slice(0, 5)]).toEqual([0x25, 0x50, 0x44, 0x46, 0x2d]);
    expect(await codeOf(h.api.salePaper(0))).toBe('invalid_request');
    expect(h.calls).toHaveLength(1);
    const missing = harness(() => json('{"error":"not_found"}', 404));
    expect(await codeOf(missing.api.salePaper(99))).toBe('not_found');
    const broken = harness(() => json('not a pdf', 200, 'text/plain'));
    expect(await codeOf(broken.api.salePaper(1))).toBe('invalid_response');
  });

  it('keeps transport failures, aborts and non-JSON answers apart', async () => {
    const network = harness(() => { throw new Error('offline'); });
    expect(await codeOf(network.api.sales({ page: 1, page_size: 25 }))).toBe('network');
    const aborted = harness(() => { throw Object.assign(new Error('x'), { name: 'AbortError' }); });
    expect(await codeOf(aborted.api.sales({ page: 1, page_size: 25 }, new AbortController().signal)))
      .toBe('aborted');
    const html = harness(() => json('{}', 200, 'text/html'));
    expect(await codeOf(html.api.buyers({ page: 1, page_size: 10 }))).toBe('invalid_response');
    const forbidden = harness(() => json('{"error":"forbidden"}', 403));
    expect(await codeOf(forbidden.api.balances({ page: 1, page_size: 25 }))).toBe('forbidden');
  });
});

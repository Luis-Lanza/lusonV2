import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import ClosingWorkspace from './ui';
import {
  closingCatalogueEmpty, closingCatalogueHelp, closingMaterialShelfHelp, closingStatusLabels,
} from './model';
import { notifyClosingInvalidation } from '../../useInventory';

const csrf = 'c'.repeat(43);
const cleanupT4 = () => cleanup();
const branches = [{ id: 2, name: 'Sopocachi' }, { id: 3, name: 'Miraflores' }];
const json = (body: unknown, status = 200) => new Response(
  typeof body === 'string' ? body : JSON.stringify(body),
  { status, headers: { 'Content-Type': 'application/json' } });

const countedLine = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 1, catalog_entry_id: 1, brand: 'Bosch', model: 'S4', capacity_ah: '45',
  polarity: 'L', expected_quantity: 12, counted_quantity: 12, held_in_case_quantity: 0, ...overrides,
});

/** One line of the second kind: the name of the product and the detail of its typed fields (S3). */
const productCountedLine = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 40, catalog_entry_id: 20, name: 'Agua acidulada', detail: '1 L',
  expected_quantity: 5, counted_quantity: 5, held_in_case_quantity: 0, ...overrides,
});

/** One product of the branch catalogue as the inventory read publishes it (S3, S4). */
const productCatalogueItem = (overrides: Record<string, unknown> = {}) => ({
  variant_id: 40, catalog_entry_id: 20, kind: 'other', name: 'Agua acidulada', detail: '1 L',
  battery: null, fields: [{ name: 'volumen', kind: 'number', unit: 'L', number: '1' }],
  existing: 0, reserved: 0, available: 0, ...overrides,
});

/** One row of the branch's own catalogue: every variant of the branch, stock or not, as the
 * inventory read publishes it: the variant identity of its kind plus its three stock numbers. */
const catalogueItem = ({ brand = 'Bosch', model = 'S4', capacity_ah = '45', polarity = 'L',
  ...overrides }: Record<string, unknown> = {}) => ({
  variant_id: 1, catalog_entry_id: 1, kind: 'battery', name: `${brand} · ${model}`,
  detail: `${capacity_ah} Ah · ${polarity}`,
  battery: { brand, model, capacity_ah, polarity }, fields: null,
  existing: 12, reserved: 0, available: 12, ...overrides,
});

/** One used line of the material sheet: whole units per model (S7, S8). */
const usedMaterial = (model: string, expected: string, counted: string | null) => ({
  kind: 'used', model, material_id: null, material: null, unit: 'unit', expected_quantity: expected,
  counted_quantity: counted,
  difference: counted === null ? null : String(Number(counted) - Number(expected)),
  delivered_quantity: counted });

/** One scrap line of the material sheet: kilograms per material, at three decimals (S7, S8). */
const scrapMaterial = (material_id: number, material: string, expected: string,
  counted: string | null) => ({ kind: 'scrap', model: null, material_id, material, unit: 'kg',
  expected_quantity: expected, counted_quantity: counted,
  difference: counted === null ? null : (Number(counted) - Number(expected)).toFixed(3),
  delivered_quantity: counted });

/** The sheet of the artboard: one battery of the 31-100 and 4,300 kg of lead are missing (S8). */
const materialSheet = (counts: ReadonlyMap<string, string | null>,
  options: { accented?: boolean; extraUsed?: number } = {}) => [
  usedMaterial('24F-45', '6', counts.get('used:24F-45') ?? null),
  usedMaterial('27-60', '12', counts.get('used:27-60') ?? null),
  usedMaterial('31-100', '9', counts.get('used:31-100') ?? null),
  ...Array.from({ length: options.extraUsed ?? 0 }, (_, index) => {
    const model = `EXTRA-${String(index + 1).padStart(2, '0')}`;
    return usedMaterial(model, '1', counts.get(`used:${model}`) ?? null);
  }),
  scrapMaterial(1, options.accented ? 'Ácido' : 'Cobre', '12.400', counts.get('scrap:1') ?? null),
  scrapMaterial(2, options.accented ? 'Plástico' : 'Aluminio', '8.750', counts.get('scrap:2') ?? null),
  scrapMaterial(3, 'Plomo', '84.500', counts.get('scrap:3') ?? null),
  scrapMaterial(4, 'Bronce', '3.100', counts.get('scrap:4') ?? null),
];

/**
 * One complete settlement document for the board's own rows: every derived amount agrees with its
 * own identities so the strict parser accepts it, and a row can override only what it states.
 */
const closingDocument = (overrides: Record<string, unknown> = {}) => ({
  id: 1, branch_location_id: 2, branch_name: 'Sopocachi', status: 'open',
  period_start: '2026-08-12T18:00:00Z', cut_at: '2026-09-12T18:30:00Z', closed_at: null,
  commission_rate_percent: null,
  opening_cash: '0.00', cash_sales: '0.00', cash_expenses: '0.00', cash_effective: '0.00',
  expected_cash: '0.00', cash_movement_totals: [], counted_cash: null, cash_difference: null,
  contributed_cash: '0.00', closing_cash: null, taken_cash: null,
  sales_total: '0.00', commission_base: '0.00', commission_amount: '0.00',
  transfer_total: '0.00', cheque_total: '0.00', observation: '',
  opened_by_account_id: 1,
  count_lines: [countedLine({ expected_quantity: 4, counted_quantity: null })],
  material_lines: [], rounds: [], expenses: [], corrections: [],
  ...overrides,
});

/** One row of the board plus the document its own detail route answers with. */
const boardRowFixture = (overrides: Record<string, unknown> = {}) => {
  const status = (overrides.status as string | undefined) ?? 'open';
  const closed = status === 'closed';
  return {
    id: 1, branch_location_id: 2, branch_name: 'Sopocachi', status,
    period_start: '2026-08-12T18:00:00Z', cut_at: '2026-09-12T18:30:00Z',
    closed_at: closed ? '2026-09-12T18:31:00Z' : null,
    count_differences: 0, cash_difference: closed ? '0.00' : null, ...overrides,
  };
};

/** The detail document that matches one board row. */
const documentForBoardRow = (row: Record<string, unknown>) => {
  const status = row.status as string;
  return closingDocument({
    id: row.id, branch_location_id: row.branch_location_id, branch_name: row.branch_name,
    status, period_start: row.period_start, cut_at: row.cut_at, closed_at: row.closed_at,
    ...(status === 'open' ? {} : { commission_rate_percent: '4.50' }),
    ...(status === 'closed' ? {
      counted_cash: '0.00', closing_cash: '0.00', cash_difference: '0.00', taken_cash: '0.00',
    } : {}),
  });
};

/**
 * The board server of the bandeja tests: one page of rows across branches, filtered by state on
 * the server exactly like `GET /api/closings/board`, and a detail document per row on demand.
 */
function boardServer(rows: readonly Record<string, unknown>[],
  options: { failBoard?: () => boolean; failDetail?: (id: number) => boolean } = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const parsed = new URL(url, 'http://localhost');
    if (parsed.pathname === '/api/closings/board') {
      if (options.failBoard?.()) return json({ error: 'service_unavailable' }, 503);
      const page = Number(parsed.searchParams.get('page'));
      const pageSize = Number(parsed.searchParams.get('page_size'));
      const status = parsed.searchParams.get('status');
      const all = rows.filter(row => status === null || row.status === status);
      const start = (page - 1) * pageSize;
      return json({ page, page_size: pageSize, total_closings: all.length,
        closings: all.slice(start, start + pageSize) });
    }
    const commission = /^\/api\/closings\/branches\/(\d+)\/commission$/.exec(parsed.pathname);
    if (commission) {
      return json({ branch_location_id: Number(commission[1]), commission_rate_percent: '4.50' });
    }
    const detail = /^\/api\/closings\/(\d+)$/.exec(parsed.pathname);
    if (detail) {
      const id = Number(detail[1]);
      if (options.failDetail?.(id)) return json({ error: 'service_unavailable' }, 503);
      const row = rows.find(entry => entry.id === id);
      if (row) return json(documentForBoardRow(row));
    }
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls };
}

/**
 * The branch catalogue as the screen reads it (`/api/inventory`): the three variants the sheet of
 * the cut already holds, the battery the branch counted and the system had none of (variant 20) and
 * a sibling variant the branch does hold (21), so an addition is never offered for it.
 */
const cataloguePage = (search: string, page: number, pageSize: number, extra = 0) => {
  const generated = Array.from({ length: extra }, (_, index) => catalogueItem({
    variant_id: 1000 + index, catalog_entry_id: 1000 + index, brand: 'Willard',
    model: `M${String(index + 1).padStart(3, '0')}`, capacity_ah: '75',
    polarity: index % 2 === 0 ? 'L' : 'R', existing: 0, available: 0,
  }));
  const all = [catalogueItem(),
    catalogueItem({ variant_id: 2, polarity: 'R', model: 'Power', capacity_ah: '110', existing: 9, available: 9 }),
    catalogueItem({ variant_id: 3, model: 'Blue', capacity_ah: '60', existing: 14, available: 14 }),
    catalogueItem({ variant_id: 20, catalog_entry_id: 11, brand: 'Toyo', model: 'NS60',
      capacity_ah: '65', polarity: 'R', existing: 0, available: 0 }),
    catalogueItem({ variant_id: 21, catalog_entry_id: 11, brand: 'Toyo', model: 'NS60',
      capacity_ah: '65', polarity: 'L', existing: 4, available: 4 }),
    productCatalogueItem(), ...generated].filter(item => {
    if (search === '') return true;
    const battery = item.battery as { brand: string; model: string; capacity_ah: string;
      polarity: string } | null;
    const label = battery === null ? `${item.name} ${item.detail}`
      : `${battery.brand} ${battery.model} ${battery.capacity_ah} Ah ${battery.polarity}`;
    return label.toLowerCase().includes(search.toLowerCase());
  });
  const start = (page - 1) * pageSize;
  return { location: { id: 2, name: 'Sopocachi' }, page, page_size: pageSize,
    total_variants: all.length, items: all.slice(start, start + pageSize) };
};

/**
 * The server of these tests: it holds the settlement of Sopocachi and applies the requests the
 * screen sends, so a save, a refusal and a reload are the real conversation and not a stub.
 * `bootstrap` is the first settlement of the branch (S11): no inherited fund, no sales, an
 * empty till, where only a contribution the Admin declares can leave a fund behind.
 * `uncounted` leaves one line without a quantity on purpose: the sheet is seeded with the expected
 * one on every opening (S1), so that shape is only the leftover of a settlement older than the
 * seed and it is read defensively (L3).
 * `countSeed` starts chosen lines with a counted quantity that differs from the expected one, the
 * count differences the new sheet criterion reads (S5, S7).
 */
function server(options: { opened?: boolean, status?: string, refuse?: unknown, bootstrap?: boolean,
  contributed?: string, countedCash?: string, fund?: string, uncounted?: number,
  countSeed?: Readonly<Record<number, number | null>>,
  purchaseCounted?: string | null, purchaseCash?: string | null,
  materials?: 'sheet' | 'empty',
  // Some lines of the material sheet still uncounted, to read the pending-first order (S9).
  pendingMaterials?: boolean,
  // Accented names of the scrap materials, to exercise the accent-insensitive search (S9).
  accentedMaterials?: boolean,
  // Extra used lines, to exercise the per-table page size of a long material sheet (S9).
  extraUsedMaterials?: number,
  // The cash purchases of the period: a branch with an empty envelope can still spend of it, and
  // its expectation is then negative — the envelope carries its sign (S3, S11).
  purchases?: string,
  // The signed effect of the period's non-closing fund movements (aportes and corrections): the
  // expectation is opening + effect - purchases (S9).
  fundEffect?: string,
  // Whether the branch has a commission the warehouse fixed: without one it cannot propose.
  commission?: string | null,
  // Whether the branch also holds a product of the second kind, which the sheet lists beside the
  // batteries (S2, S3).
  product?: boolean,
  // The expenses of the window as the document publishes them: each one with the motive it was
  // recorded with and the note beside it (S8, S13).
  expenses?: unknown[],
  corrections?: unknown[],
  // The money the window moved by kind, and the signed effect those terms produce: the acta prints one
  // line per kind present and its expectation is the one rule over them (S17).
  movementTotals?: unknown[],
  effective?: string,
  // Extra rows the bandeja lists across branches in place of the branch's own settlement.
  boardRows?: readonly Record<string, unknown>[],
  // The documents the detail route answers for rows other than the branch's own.
  documents?: Readonly<Record<number, unknown>>,
  // Extra lines of the count sheet: a sheet longer than one page or than one saved batch (S7).
  extraCountLines?: readonly Record<string, unknown>[],
  // A refusal the correction route answers: the drawer must keep it on screen (T8).
  refuseCorrection?: unknown,
  // Extra catalogue entries, to read the total and paginate over 100+ variants (T9).
  catalogueExtra?: number } = {}) {
  const seeded: readonly (readonly [number, number])[] = options.product
    ? [[1, 12], [2, 9], [3, 14], [40, 5]] : [[1, 12], [2, 9], [3, 14]];
  const extraLines = (options.extraCountLines ?? []).map(overrides => countedLine(overrides));
  const extraIDs = new Set(extraLines.map(line => line.variant_id as number));
  const state = {
    opened: options.opened ?? true,
    status: options.status ?? 'open',
    bootstrap: options.bootstrap ?? false,
    // The seed of the count sheet: every line carries the quantity the system expected (S1).
    counted: new Map<number, number | null>([
      ...seeded.map(([id, value]): readonly [number, number | null] =>
        [id, options.countSeed !== undefined && id in options.countSeed
          ? options.countSeed[id]
          : id === options.uncounted ? null : value]),
      ...extraLines.map((line): readonly [number, number | null] =>
        [line.variant_id as number, line.counted_quantity as number | null]),
    ]),
    // A settlement that was already proposed states its drawer; an open one does not.
    countedCash: options.countedCash
      ?? ((options.status ?? 'open') === 'open' ? null : '6980.00'),
    contributedCash: options.contributed ?? '0.00',
    fund: options.fund ?? ((options.status ?? 'open') === 'open' ? null : '900.00'),
    // The second envelope: the warehouse's own draft, frozen by the proposal (S1, S5, S6).
    purchaseCounted: options.purchaseCounted
      ?? ((options.status ?? 'open') === 'open' ? null : '375.00'),
    purchaseCash: options.purchaseCash
      ?? ((options.status ?? 'open') === 'open' ? null : '1500.00'),
    observation: '',
    closed: (options.status ?? 'open') === 'closed',
    rounds: [] as unknown[],
    // The published corrections of the closed settlement: the accepted ones and the pending one.
    corrections: (options.corrections ?? []) as unknown[],
    // The third account: what the warehouse typed into the material sheet (S7, S8, S9).
    materialCounts: options.materials === 'empty' ? null
      : new Map<string, string | null>([
        ['used:24F-45', '6'],
        ['used:27-60', options.pendingMaterials ? null : '12'],
        ['used:31-100', '8'],
        ['scrap:1', '12.400'], ['scrap:2', '8.750'], ['scrap:3', '80.200'],
        ['scrap:4', options.pendingMaterials ? null : '3.100'],
        ...Array.from({ length: options.extraUsedMaterials ?? 0 },
          (_, index): readonly [string, string | null] =>
            [`used:EXTRA-${String(index + 1).padStart(2, '0')}`, '1']),
      ]),
    // The rows the admin added by hand: a variant the cut did not know, so no expected quantity.
    added: new Map<number, number>(),
  };
  const calls: { url: string; init: RequestInit }[] = [];
  const document = () => {
    const lines = [countedLine({ variant_id: 1, counted_quantity: state.counted.get(1) ?? null }),
      countedLine({ variant_id: 2, polarity: 'R', expected_quantity: 9, model: 'Power', capacity_ah: '110',
        counted_quantity: state.counted.get(2) ?? null }),
      countedLine({ variant_id: 3, polarity: 'L', expected_quantity: 14, model: 'Blue', capacity_ah: '60',
        counted_quantity: state.counted.get(3) ?? null }),
      ...(options.product ? [productCountedLine({
        counted_quantity: state.counted.get(40) ?? null })] : []),
      ...[...state.added.entries()].filter(([id]) => id !== 40).map(([id, counted]) =>
        countedLine({ variant_id: id, catalog_entry_id: 11, brand: 'Toyo', model: 'NS60',
          capacity_ah: '65', polarity: 'R', expected_quantity: 0, counted_quantity: counted })),
      ...(state.added.has(40) ? [productCountedLine({ expected_quantity: 0,
        counted_quantity: state.added.get(40)! })] : []),
      ...extraLines.map(line => ({ ...line,
        counted_quantity: state.counted.get(line.variant_id as number) ?? null }))];
    const opened = state.status !== 'open';
    const bootstrap = state.bootstrap;
    // An open settlement publishes the period's totals as zero: they are recorded at the proposal.
    const opening = bootstrap ? '0.00' : '800.00';
    const cashSales = !bootstrap && opened ? '6430.00' : '0.00';
    const cashExpenses = !bootstrap && opened ? '215.00' : '0.00';
    // The effect is the term the expectation is built from, so the stub derives the expectation from the
    // terms it publishes instead of restating one of them (S4, S17).
    const cashEffective = options.effective ?? (!bootstrap && opened ? '-215.00' : '0.00');
    const expected = (Math.round(Number(opening) * 100) + Math.round(Number(cashSales) * 100)
      + Math.round(Number(cashEffective) * 100)) / 100;
    const expectedText = expected.toFixed(2);
    const countedCash = state.countedCash;
    const contributedCash = state.contributedCash;
    const fund = state.fund;
    const difference = countedCash === null ? null
      : (Number(countedCash) - Number(expected)).toFixed(2);
    // A published derived amount carries its sign only when it is negative.
    const signed = difference;
    // counted + contribution − fund: the contribution lifts the bound the fund is taken from.
    const taken = countedCash === null || fund === null
      ? null : (Number(countedCash) + Number(contributedCash) - Number(fund)).toFixed(2);
    // The purchase fund is derived on every read: the previous closure's new amount, minus the cash
    // purchases of the window, plus the signed effect of the period's non-closing fund movements
    // (aportes and corrections included) (S3, S5, S9).
    const purchaseOpening = bootstrap ? '0.00' : '2000.00';
    const purchases = options.purchases ?? (bootstrap ? '0.00' : '1621.00');
    const fundEffect = options.fundEffect ?? '0.00';
    const purchaseExpected = (Number(purchaseOpening) + Number(fundEffect) - Number(purchases)).toFixed(2);
    const purchaseCounted = state.purchaseCounted;
    const purchaseDifference = purchaseCounted === null ? null
      : (Number(purchaseCounted) - Number(purchaseExpected)).toFixed(2);
    return {
      id: 1, branch_location_id: 2, branch_name: 'Sopocachi', status: state.closed ? 'closed' : state.status,
      period_start: '2026-08-12T18:00:00Z', cut_at: '2026-09-12T18:30:00Z',
      closed_at: state.closed ? '2026-09-12T18:31:00Z' : null,
      commission_rate_percent: opened ? '4.50' : null,
      opening_cash: opening,
      cash_sales: cashSales,
      cash_expenses: cashExpenses,
      cash_effective: cashEffective,
      expected_cash: expectedText,
      cash_movement_totals: options.movementTotals ?? [],
      counted_cash: countedCash,
      cash_difference: signed,
      contributed_cash: contributedCash,
      closing_cash: fund,
      taken_cash: taken,
      sales_total: !bootstrap && opened ? '32480.00' : '0.00',
      commission_base: !bootstrap && opened ? '32480.00' : '0.00',
      commission_amount: !bootstrap && opened ? '1461.60' : '0.00',
      transfer_total: !bootstrap && opened ? '1180.00' : '0.00',
      cheque_total: !bootstrap && opened ? '2760.00' : '0.00',
      observation: state.observation, opened_by_account_id: 1,
      purchase_fund_opening: purchaseOpening, purchases_total: purchases, purchases_cash: purchases,
      purchase_fund_expected: purchaseExpected, purchase_fund_counted: purchaseCounted,
      purchase_fund_difference: purchaseDifference, purchase_fund_cash: state.purchaseCash,
      count_lines: lines,
      material_lines: state.materialCounts === null ? [] : materialSheet(state.materialCounts,
        { accented: options.accentedMaterials, extraUsed: options.extraUsedMaterials }),
      rounds: state.rounds, expenses: options.expenses ?? [], corrections: state.corrections,
    };
  };
  const boardRow = (doc: ReturnType<typeof document>) => ({
    id: doc.id, branch_location_id: doc.branch_location_id, branch_name: doc.branch_name,
    status: doc.status, period_start: doc.period_start, cut_at: doc.cut_at, closed_at: doc.closed_at,
    count_differences: doc.count_lines.filter(line =>
      (line.counted_quantity ?? line.expected_quantity) !== line.expected_quantity).length,
    cash_difference: doc.cash_difference,
  });
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const parsed = new URL(url, 'http://localhost');
    if (parsed.pathname === '/api/closings/board') {
      const page = Number(parsed.searchParams.get('page'));
      const pageSize = Number(parsed.searchParams.get('page_size'));
      const status = parsed.searchParams.get('status');
      const rows = options.boardRows !== undefined
        ? options.boardRows
        : (state.opened ? [boardRow(document())] : []);
      const all = rows.filter(row => status === null || row.status === status);
      const start = (page - 1) * pageSize;
      return json({ page, page_size: pageSize, total_closings: all.length,
        closings: all.slice(start, start + pageSize) });
    }
    if (url.startsWith('/api/closings?')) {
      return json({ page: 1, page_size: 25, total_closings: state.opened ? 1 : 0,
        closings: state.opened ? [{ ...document(), count_lines: [], rounds: [] }] : [] });
    }
    if (url === '/api/closings' && init.method === 'POST') {
      state.opened = true;
      return json(document(), 201);
    }
    const detail = /^\/api\/closings\/(\d+)$/.exec(parsed.pathname);
    if (detail) {
      const id = Number(detail[1]);
      if (id === 1) return json(document());
      const extra = options.documents?.[id];
      if (extra !== undefined) return json(extra);
    }
    const commission = /^\/api\/closings\/branches\/(\d+)\/commission$/.exec(parsed.pathname);
    if (commission) {
      const rate = options.commission === undefined ? '4.50' : options.commission;
      return rate === null ? json({ error: 'not_found' }, 404)
        : json({ branch_location_id: Number(commission[1]), commission_rate_percent: rate });
    }
    if (url === '/api/closings/1/count' && init.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { lines: { variant_id: number; counted_quantity: number }[] };
      for (const line of body.lines) {
        // A variant the cut did not know is added to the sheet with no expected quantity at all.
        if (line.variant_id > 3 && !extraIDs.has(line.variant_id)) {
          state.added.set(line.variant_id, line.counted_quantity);
        } else state.counted.set(line.variant_id, line.counted_quantity);
      }
      return json(document());
    }
    if (url.startsWith('/api/inventory?')) {
      const query = new URL(url, 'http://localhost').searchParams;
      const search = query.get('search') ?? '';
      const page = Number(query.get('page') ?? '1');
      const pageSize = Number(query.get('page_size') ?? '50');
      return json(cataloguePage(search, page, pageSize, options.catalogueExtra ?? 0));
    }
    if (url === '/api/closings/1/materials' && init.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { lines: { kind: string; model?: string;
        material_id?: number; counted_quantity: string }[] };
      // A sheet the period bought nothing into is the sheet this route writes into: the line the
      // warehouse counted is added to it, never refused for being new.
      state.materialCounts ??= new Map<string, string | null>();
      for (const line of body.lines) {
        const key = line.kind === 'used' ? `used:${line.model}` : `scrap:${line.material_id}`;
        state.materialCounts.set(key, line.counted_quantity);
      }
      return json(document());
    }
    if (url === '/api/closings/1/cash' && init.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { counted_cash: string | null;
        contributed_cash: string; closing_cash: string | null; observation: string;
        purchase_fund_counted?: string | null; purchase_fund_cash?: string | null };
      state.countedCash = body.counted_cash;
      state.contributedCash = body.contributed_cash;
      state.fund = body.closing_cash;
      state.observation = body.observation;
      // An absent key is the contract's own "nobody counted the envelope", never a zero.
      state.purchaseCounted = body.purchase_fund_counted ?? null;
      state.purchaseCash = body.purchase_fund_cash ?? null;
      return json(document());
    }
    if (url === '/api/closings/1/propose' && init.method === 'POST') {
      if (options.refuse) return json(options.refuse, 409);
      state.status = 'proposed';
      state.rounds = [{ id: 1, round: 1, offer: {
        period_start: '2026-08-12T18:00:00Z', cut_at: '2026-09-12T18:30:00Z',
        sales_total: state.bootstrap ? '0.00' : '32480.00',
        commission_rate_percent: '4.50', commission_amount: state.bootstrap ? '0.00' : '1461.60',
        cash_sales: state.bootstrap ? '0.00' : '6430.00',
        cash_expenses: state.bootstrap ? '0.00' : '215.00',
        transfer_total: '1180.00', cheque_total: '2760.00',
        counted_cash: state.countedCash, contributed_cash: state.contributedCash,
        closing_cash: state.fund,
        purchase_fund_counted: state.purchaseCounted, purchase_fund_cash: state.purchaseCash,
        observation: '', count_lines: [] }, proposed_by_account_id: 1,
        proposed_at: '2026-09-12T18:31:00Z', decision: '', decision_reason: '',
        decided_by_account_id: null, decided_at: null }];
      return json(document());
    }
    if (url === '/api/closings/1/corrections' && init.method === 'POST') {
      if (options.refuseCorrection) return json(options.refuseCorrection, 409);
      const body = JSON.parse(String(init.body)) as
        { reason: string; payload: Record<string, unknown> };
      const correction = { id: state.corrections.length + 1, closing_id: 1, status: 'proposed',
        reason: body.reason, payload: body.payload, proposed_by_account_id: 1,
        proposed_at: '2026-09-12T19:00:00Z', decided_by_account_id: null, decided_at: null,
        decision_reason: '', effects: [] };
      state.corrections = [...state.corrections, correction];
      return json(correction, 201);
    }
    throw new Error('Unexpected mocked URL: ' + url);
  });
  return { fetcher, calls, state, document,
    posts: (suffix: string) => calls.filter(call => call.url.endsWith(suffix) && call.init.method === 'POST') };
}

async function ready(h: ReturnType<typeof server>) {
  const view = render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={h.fetcher} />);
  const document = h.document();
  const status = document.status as keyof typeof closingStatusLabels;
  await screen.findByRole('heading', {
    name: `${document.branch_name} · ${closingStatusLabels[status]}` });
  return view;
}
const sheet = () => screen.findByRole('region', { name: 'Conteo de baterías' });
const rail = () => {
  if (screen.queryByRole('complementary', { name: 'Números de la caja' }) === null) openCashTab();
  return screen.getByRole('complementary', { name: 'Números de la caja' });
};
const chatarraRail = () => {
  if (screen.queryByRole('complementary', { name: 'Números del fondo de compras' }) === null) {
    openCashTab();
  }
  return screen.getByRole('complementary', { name: 'Números del fondo de compras' });
};
const actionBar = () => screen.getByRole('region', { name: 'Acciones de la rendición' });
const proposeButton = () => within(actionBar()).getByRole('button', { name: 'Proponer rendición' });
const proposeDialog = () => screen.getByRole('dialog', { name: 'Proponer rendición' });
/** Opens the proposal confirmation the way the action bar does; the modal is the one that writes. */
async function openProposeDialog() {
  fireEvent.click(proposeButton());
  return screen.findByRole('dialog', { name: 'Proponer rendición' });
}
/** Confirms the proposal from inside the shared modal (T10, S10). */
async function confirmPropose() {
  const dialog = await openProposeDialog();
  fireEvent.click(within(dialog).getByRole('button', { name: 'Proponer rendición' }));
  return dialog;
}
const tabList = () => screen.getByRole('tablist', { name: 'Rendición' });
const cashTab = () => within(tabList()).getByRole('tab', { name: /^Caja y fondo/ });
const materialsTab = () => within(tabList()).getByRole('tab', { name: /^Materiales/ });
const correctionsTab = () => within(tabList()).getByRole('tab', { name: /^Correcciones/ });
const balanceStrip = () => screen.getByRole('group', {
  name: 'Resumen de la rendición seleccionada' });
const materials = () => screen.findByRole('region', { name: /^Materiales rendidos/ });
/** The materials panel and the purchase-fund envelope now live in their own tabs (T4, S6). */
function openScrapTab() { fireEvent.click(materialsTab()); }
function openCashTab() { fireEvent.click(cashTab()); }
/** The corrections of a closed settlement live behind their own tab, not below the sheets (S16). */
async function openCorrectionsTab() {
  fireEvent.click(await screen.findByRole('tab', { name: /^Correcciones/ }));
}

/** States the drawer of the artboard; the sheet already coincides with the system (S1). */
async function completeTheSheet() {
  fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '6.980,00' } });
  fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '900,00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
  await waitFor(() => expect(proposeButton()).toBeEnabled());
}

describe('S5 the renditions board (bandeja de rendiciones)', () => {
  const statuses = ['open', 'proposed', 'proposed', 'closed', 'proposed', 'closed', 'open',
    'proposed', 'closed', 'rejected', 'closed', 'closed'] as const;
  const names = ['Sopocachi', 'Sucursal Ávila', 'Miraflores', 'Sucursal Centro', 'Sucursal Norte',
    'San Pedro', 'Sucursal Sur', 'Sucursal A', 'Sucursal B', 'Sucursal C', 'Sucursal D', 'Miraflores'];
  const countDifferences = [6, 0, 0, 0, 0, 2, 1, 0, 0, 0, 0, 0];
  const differences = [null, '-20.00', '0.00', '-35.00', '-15.00', '-60.00', null, '0.00',
    '0.00', '12.00', '-8.00', '25.00'];
  const rows = () => statuses.map((status, index) => boardRowFixture({
    id: 12 - index,
    branch_location_id: index % 2 === 0 ? 2 : 3,
    branch_name: names[index],
    status,
    cut_at: `2026-09-${String(20 - Math.floor(index / 3)).padStart(2, '0')}T${String(18 - (index % 3)).padStart(2, '0')}:00:00Z`,
    closed_at: status === 'closed' ? '2026-09-21T18:31:00Z' : null,
    count_differences: countDifferences[index],
    cash_difference: differences[index],
  }));

  it('renders the Bandeja de rendiciones heading and the branch opening control', async () => {
    const h = boardServer(rows());
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={h.fetcher} />);
    const headings = await screen.findAllByRole('heading', { level: 1 });
    expect(headings).toHaveLength(1);
    expect(headings[0]).toHaveTextContent('Bandeja de rendiciones');
    expect(screen.getByText(
      'Todas las sucursales a la vista: estado, período, diferencias de conteo y diferencia de caja. Elegí una fila y la rendición se abre en la región de abajo.'))
      .toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Rendiciones por sucursal' })).toBeInTheDocument();
    const table = await screen.findByRole('table');
    expect(within(table).getAllByRole('columnheader').map(header => header.textContent))
      .toEqual(['Sucursal', 'Estado', 'Período', 'Diferencias de conteo', 'Diferencia de caja',
        'Última acción']);
    const firstRow = within(table).getAllByRole('row')[1];
    expect(within(firstRow).getAllByRole('cell')[0]).toHaveTextContent('Sopocachi');
    expect(within(firstRow).getAllByRole('cell')[3]).toHaveTextContent('6');
    const select = screen.getByLabelText('Nueva rendición por sucursal');
    expect(within(select).getAllByRole('option').map(option => option.textContent))
      .toEqual(['Elegí la sucursal que vas a rendir', 'Sopocachi', 'Miraflores']);
    const open = screen.getByRole('button', { name: 'Abrir rendición' });
    expect(open).toBeDisabled();
    fireEvent.change(select, { target: { value: '2' } });
    expect(open).toBeEnabled();
    expect(h.calls.some(call => call.url === '/api/closings/board?page=1&page_size=25')).toBe(true);
    expect(h.calls.some(call => call.init.method === 'POST')).toBe(false);
  });

  it('shows the five state filters with counts and asks the server for the chosen state', async () => {
    const h = boardServer(rows());
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={h.fetcher} />);
    const group = await screen.findByRole('group', { name: 'Filtrar por estado' });
    await waitFor(() => expect(within(group).getByRole('button', { name: /^Todas/ }))
      .toHaveTextContent('12'));
    expect(within(group).getByRole('button', { name: /^Todas/ })).toHaveTextContent('Todas');
    expect(within(group).getByRole('button', { name: /^Abierta/ })).toHaveTextContent('2');
    expect(within(group).getByRole('button', { name: /^Propuesta a la sucursal/ })).toHaveTextContent('4');
    expect(within(group).getByRole('button', { name: /^Devuelta por la sucursal/ })).toHaveTextContent('1');
    expect(within(group).getByRole('button', { name: /^Cerrada/ })).toHaveTextContent('5');
    const all = within(group).getByRole('button', { name: /^Todas/ });
    expect(all).toHaveAttribute('aria-pressed', 'true');
    const proposed = within(group).getByRole('button', { name: /^Propuesta a la sucursal/ });
    fireEvent.click(proposed);
    await waitFor(() => expect(proposed).toHaveAttribute('aria-pressed', 'true'));
    expect(all).toHaveAttribute('aria-pressed', 'false');
    expect(h.calls.some(call =>
      call.url === '/api/closings/board?page=1&page_size=25&status=proposed')).toBe(true);
    await waitFor(() => expect(screen.getAllByRole('button', { name: /^Abrir rendición de / }))
      .toHaveLength(4));
  });

  it('searches branches on the loaded page without rereading the server and clears a filtered empty',
    async () => {
      const h = boardServer(rows());
      render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={h.fetcher} />);
      await screen.findByRole('button', { name: 'Abrir rendición de Sucursal Ávila' });
      const reads = h.calls.length;
      const search = screen.getByLabelText('Buscar sucursal');
      fireEvent.change(search, { target: { value: 'avila' } });
      expect(h.calls).toHaveLength(reads);
      expect(screen.getByRole('button', { name: 'Abrir rendición de Sucursal Ávila' }))
        .toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Abrir rendición de Sopocachi' }))
        .not.toBeInTheDocument();
      expect(screen.getByText(/mostrando 1 de 12 rendiciones/)).toBeInTheDocument();
      fireEvent.change(search, { target: { value: 'zzz' } });
      expect(screen.getByText(/Ninguna rendición de esta página coincide/i)).toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Limpiar búsqueda' }));
      expect(screen.getByRole('button', { name: 'Abrir rendición de Sopocachi' })).toBeInTheDocument();
      expect(search).toHaveValue('');
    });

  it('paginates 10/25/50 on the server and shows the visible total', async () => {
    const h = boardServer(rows());
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={h.fetcher} />);
    const pager = () => screen.getByRole('navigation', { name: 'Paginación de la bandeja' });
    await screen.findByRole('navigation', { name: 'Paginación de la bandeja' });
    expect(within(pager()).getByText(/Mostrando 1–12 de 12 rendiciones/)).toBeInTheDocument();
    const size = within(pager()).getByLabelText('Rendiciones por página');
    expect(within(size).getAllByRole('option').map(option => option.getAttribute('value')))
      .toEqual(['10', '25', '50']);
    fireEvent.change(size, { target: { value: '10' } });
    await waitFor(() => expect(h.calls.some(call =>
      call.url === '/api/closings/board?page=1&page_size=10')).toBe(true));
    await waitFor(() => expect(within(pager()).getByText(/Mostrando 1–10 de 12 rendiciones/))
      .toBeInTheDocument());
    fireEvent.click(within(pager()).getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(h.calls.some(call =>
      call.url === '/api/closings/board?page=2&page_size=10')).toBe(true));
    await waitFor(() => expect(within(pager()).getByText(/Mostrando 11–12 de 12 rendiciones/))
      .toBeInTheDocument());
    expect(within(pager()).getByText('2', { selector: '.current-page' })).toBeInTheDocument();
    fireEvent.change(within(pager()).getByLabelText('Rendiciones por página'),
      { target: { value: '50' } });
    await waitFor(() => expect(h.calls.some(call =>
      call.url === '/api/closings/board?page=1&page_size=50')).toBe(true));
  });

  it('marks the selected row with aria-pressed and loads its detail once in the workspace region',
    async () => {
      const h = boardServer(rows());
      render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={h.fetcher} />);
      await screen.findByRole('heading', { name: /^Sopocachi · / });
      const sopo = screen.getByRole('button', { name: 'Abrir rendición de Sopocachi' });
      expect(sopo).toHaveAttribute('aria-pressed', 'true');
      expect(h.calls.filter(call => call.url === '/api/closings/12')).toHaveLength(1);
      const centro = screen.getByRole('button', { name: 'Abrir rendición de Sucursal Centro' });
      fireEvent.click(centro);
      await screen.findByRole('heading', { name: /^Sucursal Centro · / });
      expect(centro).toHaveAttribute('aria-pressed', 'true');
      expect(sopo).toHaveAttribute('aria-pressed', 'false');
      expect(h.calls.filter(call => call.url === '/api/closings/9')).toHaveLength(1);
      const selected = screen.getByRole('region', { name: /^Sucursal Centro · / });
      expect(within(selected).getByText('Cerrada')).toBeInTheDocument();
      expect(within(selected).getByText(/Mostrando la rendición #9 cerrada/)).toBeInTheDocument();
    });

  it('shows the empty state when there are no renditions', async () => {
    const h = boardServer([]);
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={h.fetcher} />);
    expect(await screen.findByText('No hay rendiciones registradas todavía.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Abrir rendición de / })).not.toBeInTheDocument();
    expect(await screen.findByRole('navigation', { name: 'Paginación de la bandeja' }))
      .toHaveTextContent(/Mostrando 0–0 de 0 rendiciones/);
  });

  it('keeps a state filter with no rows as filtered empty and offers to clear it', async () => {
    const h = boardServer(rows().filter(row => row.status !== 'rejected'));
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={h.fetcher} />);
    const group = await screen.findByRole('group', { name: 'Filtrar por estado' });
    await screen.findByRole('button', { name: 'Abrir rendición de Sopocachi' });
    fireEvent.click(within(group).getByRole('button', { name: /^Devuelta por la sucursal/ }));
    expect(await screen.findByText('Ninguna rendición coincide con el filtro.')).toBeInTheDocument();
    expect(h.calls.some(call =>
      call.url === '/api/closings/board?page=1&page_size=25&status=rejected')).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Limpiar filtros' }));
    await screen.findByRole('button', { name: 'Abrir rendición de Sopocachi' });
    expect(within(group).getByRole('button', { name: /^Todas/ })).toHaveAttribute('aria-pressed', 'true');
  });

  it('shows the detail loading state while the chosen row is read', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const base = boardServer(rows());
    const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      if (String(input) === '/api/closings/9') await gate;
      return base.fetcher(input as string, init as RequestInit);
    });
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={fetcher} />);
    await screen.findByRole('heading', { name: /^Sopocachi · / });
    fireEvent.click(screen.getByRole('button', { name: 'Abrir rendición de Sucursal Centro' }));
    expect(await screen.findByText('Consultando la rendición…')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Rendición de cuentas' })).toBeInTheDocument();
    release();
    expect(await screen.findByRole('heading', { name: /^Sucursal Centro · / }))
      .toBeInTheDocument();
  });

  it('announces the board while it loads, then shows the error and retries the read', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const server = boardServer(rows());
    const loadingFetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      if (String(input).startsWith('/api/closings/board')) await gate;
      return server.fetcher(input as string, init as RequestInit);
    });
    const view = render(<ClosingWorkspace csrf={csrf} branches={branches}
      fetcher={loadingFetcher} />);
    expect(await screen.findByText('Consultando la bandeja de rendiciones…')).toBeInTheDocument();
    release();
    view.unmount();

    let fail = true;
    const h = boardServer(rows());
    const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      if (String(input).startsWith('/api/closings/board') && fail) {
        return json({ error: 'service_unavailable' }, 503);
      }
      return h.fetcher(input as string, init as RequestInit);
    });
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'El servicio no está disponible. No pudimos confirmar la operación.');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Reintentar' }));
    await screen.findByRole('table');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Abrir rendición de Sopocachi' }))
      .toBeInTheDocument();
  });

  it('shows the detail error with a retry and loads the settlement after it', async () => {
    let fail = true;
    const h = boardServer(rows(), { failDetail: id => fail && id === 12 });
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={h.fetcher} />);
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'El servicio no está disponible. No pudimos confirmar la operación.');
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: 'Recargar la rendición' }));
    expect(await screen.findByRole('heading', { name: /^Sopocachi · / }))
      .toBeInTheDocument();
  });

  it('keeps the opening flow of the chosen branch: resumes a live rendition without opening',
    async () => {
      const h = server({ status: 'proposed' });
      await ready(h);
      fireEvent.change(screen.getByLabelText('Nueva rendición por sucursal'),
        { target: { value: '2' } });
      fireEvent.click(screen.getByRole('button', { name: 'Abrir rendición' }));
      await waitFor(() => expect(h.calls.some(call => call.url.startsWith('/api/closings?')))
        .toBe(true));
      expect(h.posts('/api/closings')).toHaveLength(0);
      expect(await screen.findByRole('heading', { name: /^Sopocachi · / }))
        .toBeInTheDocument();
      expect(screen.getByText(/ya tenía la rendición #1 abierta/)).toBeInTheDocument();
    });
});

describe('the settlement arrives on the branch stream (S10)', () => {
  it('resumes the settlement another window opened without a reload', async () => {
    const h = server({ opened: false });
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={h.fetcher} />);
    expect(await screen.findByText('No hay rendiciones registradas todavía.')).toBeInTheDocument();
    // The settlement is opened elsewhere -- another window, or the API -- and its trigger (058)
    // rides the branch's stream: the board reads again and resumes the document instead of waiting
    // for a reload.
    h.state.opened = true;
    act(() => notifyClosingInvalidation());
    expect(await screen.findByRole('heading', { name: /^Sopocachi · / }))
      .toBeInTheDocument();
    const scope = screen.getByRole('region', { name: /^Sopocachi · / });
    expect(within(scope).getByText(/ya tenía la rendición #1 abierta/)).toBeInTheDocument();
    // And the sheet it resumes is the one the server holds, not a blank copy of it.
    expect(within(await sheet()).getByLabelText('Contado de Bosch Power R · 110 Ah')).toHaveValue('9');
  });

  it('never discards the work typed here when the stream speaks', async () => {
    const h = server();
    await ready(h);
    const blue = within(await sheet()).getByLabelText('Contado de Bosch Blue L · 60 Ah');
    fireEvent.change(blue, { target: { value: '13' } });
    const reads = h.calls.length;
    // The warehouse is typing the sheet: the hint reads the document again only when that read
    // cannot throw away a count it has already written.
    h.state.status = 'proposed';
    act(() => notifyClosingInvalidation());
    expect(h.calls).toHaveLength(reads);
    expect(within(await sheet()).getByLabelText('Contado de Bosch Blue L · 60 Ah')).toHaveValue('13');
  });

  it('applies the frame that arrived while the sheet was typed once the draft is cleared', async () => {
    const h = server();
    await ready(h);
    fireEvent.change(within(await sheet()).getByLabelText('Contado de Bosch Blue L · 60 Ah'),
      { target: { value: '13' } });
    // The warehouse proposes the settlement while the admin is typing a count: the frame cannot
    // land over the draft, so it waits instead of being lost.
    h.state.status = 'proposed';
    const details = () => h.calls.filter(call => call.url === '/api/closings/1');
    expect(details()).toHaveLength(1);
    act(() => notifyClosingInvalidation());
    expect(details()).toHaveLength(1);
    expect(within(await sheet()).getByLabelText('Contado de Bosch Blue L · 60 Ah')).toHaveValue('13');
    // The draft is back to the document the screen already holds, so nothing is being typed: the
    // frame that waited lands now, once, and the proposal is on screen without a reload (S10).
    fireEvent.change(within(await sheet()).getByLabelText('Contado de Bosch Blue L · 60 Ah'),
      { target: { value: '14' } });
    await waitFor(() => expect(details()).toHaveLength(2));
    expect(within(await sheet()).queryByLabelText('Contado de Bosch Blue L · 60 Ah'))
      .not.toBeInTheDocument();
    expect(proposeButton()).toHaveAccessibleDescription(/decisión de la sucursal/);
  });
});

describe('opening and resuming a settlement', () => {
  it('opens the settlement of the chosen branch with the only field the contract takes', async () => {
    const h = server({ opened: false });
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={h.fetcher} />);
    expect(await screen.findByText('No hay rendiciones registradas todavía.')).toBeInTheDocument();
    expect(h.posts('/api/closings')).toHaveLength(0);
    fireEvent.change(screen.getByLabelText('Nueva rendición por sucursal'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Abrir rendición' }));
    await screen.findByRole('heading', { name: /^Sopocachi · / });
    expect(h.posts('/api/closings')).toHaveLength(1);
    expect(h.posts('/api/closings')[0].init.body).toBe('{"branch_location_id":2}');
    expect(new Headers(h.posts('/api/closings')[0].init.headers).get('X-CSRF-Token')).toBe(csrf);
    // The sheet is the one the opening returned, not a client copy of it: every line arrives with
    // the quantity the system expected, so the admin writes nothing to make it coincide (S1).
    expect(within(await sheet()).getByLabelText('Contado de Bosch Power R · 110 Ah')).toHaveValue('9');
  });

  it('resumes the live settlement of a branch and says it holds the branch', async () => {
    const h = server({ status: 'proposed' });
    await ready(h);
    await screen.findByRole('heading', { name: /^Sopocachi · / });
    const scope = screen.getByRole('region', { name: /^Sopocachi · / });
    expect(within(scope).getByText(/ya tenía la rendición #1 abierta/)).toBeInTheDocument();
    expect(within(scope).getByText('Sucursal congelada')).toBeInTheDocument();
    expect(within(scope).getByText('12 ago 2026 → 12 sept 2026')).toBeInTheDocument();
    expect(h.posts('/api/closings')).toHaveLength(0);
    // A settlement the branch is deciding is read-only: no count field, no second proposal.
    expect(within(await sheet()).queryByLabelText('Contado de Bosch Power R · 110 Ah')).not.toBeInTheDocument();
    expect(proposeButton()).toBeDisabled();
    expect(proposeButton()).toHaveAccessibleDescription(/decisión de la sucursal/);
  });

  it('names the live settlement when the server refuses a second opening', async () => {
    const h = server({ opened: false });
    const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      const url = String(input);
      if (url === '/api/closings' && init?.method === 'POST') {
        // The branch now holds a settlement: the history that follows has to name it.
        h.state.opened = true;
        return json({ error: 'settlement_live', branch_location_id: 2, closing_id: 1 }, 409);
      }
      return h.fetcher(input as string, init as RequestInit);
    });
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={fetcher} />);
    expect(await screen.findByText('No hay rendiciones registradas todavía.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nueva rendición por sucursal'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Abrir rendición' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/la rendición #1 abierta/);
    // The refusal sends the operator to the document that holds the branch.
    expect(await screen.findByRole('heading', { name: /^Sopocachi · / })).toBeInTheDocument();
  });
});

describe('the count sheet (S4)', () => {
  it('shows the frozen expected quantity, the seeded count and the running difference', async () => {
    const h = server();
    await ready(h);
    const count = await sheet();
    const power = within(count).getByLabelText('Contado de Bosch Power R · 110 Ah').closest('tr')!;
    // The row opens carrying the expected quantity: it is no longer a cell waiting to be filled.
    expect(within(power).getByLabelText('Contado de Bosch Power R · 110 Ah')).toHaveValue('9');
    expect(within(power).getAllByRole('cell')[1]).toHaveTextContent('9');
    expect(within(power).getByText('—')).toBeInTheDocument();
    expect(within(power).getByText('Coincide')).toBeInTheDocument();
    expect(within(power).queryByText('Sin contar')).not.toBeInTheDocument();
    expect(power).toHaveAttribute('data-state', 'ok');
    fireEvent.change(within(power).getByLabelText('Contado de Bosch Power R · 110 Ah'), { target: { value: '8' } });
    expect(within(power).getByText('−1')).toBeInTheDocument();
    fireEvent.change(within(power).getByLabelText('Contado de Bosch Power R · 110 Ah'), { target: { value: '11' } });
    expect(within(power).getByText('+2')).toBeInTheDocument();
    // The expected quantity is the database's snapshot and never follows the count (S4).
    expect(within(power).getByText('9')).toBeInTheDocument();
  });

  it('counts the differences against the system in the draft and marks the changed rows (S2)', async () => {
    const h = server();
    await ready(h);
    const count = await sheet();
    const power = within(count).getByLabelText('Contado de Bosch Power R · 110 Ah').closest('tr')!;
    // Nothing was written yet: the sheet coincides with the system, and the rail says so (S1).
    expect(within(count).getByText('Conteo coincidente')).toBeInTheDocument();
    expect(within(actionBar()).getByText('Conteo coincidente')).toBeInTheDocument();
    expect(power).not.toHaveClass('changed');
    fireEvent.change(within(power).getByLabelText('Contado de Bosch Power R · 110 Ah'), { target: { value: '8' } });
    // One difference: the rail counts it and the row itself says it, in words and not by colour (S2).
    expect(within(count).getByText('1 diferencia contra el sistema')).toBeInTheDocument();
    expect(within(actionBar()).getByText('1 diferencia contra el sistema')).toBeInTheDocument();
    expect(power).toHaveClass('changed');
    expect(within(power).getByText('No coincide')).toBeInTheDocument();
    expect(within(power).getByText('Diferencia')).toBeInTheDocument();
    // A line edited back to the expected quantity is not a difference any more.
    fireEvent.change(within(power).getByLabelText('Contado de Bosch Power R · 110 Ah'), { target: { value: '9' } });
    expect(within(count).getByText('Conteo coincidente')).toBeInTheDocument();
    expect(power).not.toHaveClass('changed');
    expect(within(power).queryByText('No coincide')).not.toBeInTheDocument();
    expect(within(power).getByText('Coincide')).toBeInTheDocument();
    // The count is the client's own draft: nothing of it was sent to the server (S2).
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });

  it('reads a line the document does not state as the expected quantity (S1)', async () => {
    // Defensive only: the seed gives every line a quantity, so a line without one is the leftover
    // of a settlement opened before the seed (L3), and it is read as coinciding.
    const h = server({ uncounted: 3 });
    await ready(h);
    const count = await sheet();
    const blue = within(count).getByLabelText('Contado de Bosch Blue L · 60 Ah').closest('tr')!;
    expect(within(blue).getByLabelText('Contado de Bosch Blue L · 60 Ah')).toHaveValue('14');
    expect(within(blue).getByText('—')).toBeInTheDocument();
    expect(within(blue).getByText('Coincide')).toBeInTheDocument();
    expect(within(blue).queryByText('Sin contar')).not.toBeInTheDocument();
    expect(blue).toHaveAttribute('data-state', 'ok');
    expect(within(count).getByText('Conteo coincidente')).toBeInTheDocument();
    // The drawer alone gates the offer: the line that carries no quantity blocks nothing (S1, S3).
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '800,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '500,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await waitFor(() => expect(proposeButton()).toBeEnabled());
    expect(proposeButton()).not.toHaveAccessibleDescription(/por contar/);
  });

  it('writes a zero the admin counted as an explicit zero (S4)', async () => {
    const h = server();
    await ready(h);
    const count = await sheet();
    const blue = within(count).getByLabelText('Contado de Bosch Blue L · 60 Ah').closest('tr')!;
    fireEvent.change(within(blue).getByLabelText('Contado de Bosch Blue L · 60 Ah'), { target: { value: '0' } });
    expect(within(blue).getByText('−14')).toBeInTheDocument();
    expect(within(count).getByText('1 diferencia contra el sistema')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '6.980,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '900,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await waitFor(() => expect(h.posts('/api/closings/1/count')).toHaveLength(1));
    // Zero is a count like any other: it leaves the screen as the explicit 0, never as an absent one.
    expect(JSON.parse(String(h.posts('/api/closings/1/count')[0].init.body)))
      .toEqual({ lines: [{ variant_id: 3, counted_quantity: 0 }] });
  });

  it('filters the sheet locally, without reading the server again', async () => {
    const h = server();
    await ready(h);
    const count = await sheet();
    const reads = h.calls.length;
    fireEvent.change(within(count).getByLabelText('Buscar en la planilla'), { target: { value: 'Blue' } });
    expect(within(count).getByText(/Blue/)).toBeInTheDocument();
    expect(within(count).queryByText(/Power/)).not.toBeInTheDocument();
    expect(h.calls).toHaveLength(reads);
  });

  it('walks the counted cells of the stock sheet with the arrows, as it always did (S1, S2)', async () => {
    const h = server();
    await ready(h);
    const count = await sheet();
    const first = within(count).getByLabelText('Contado de Bosch S4 L · 45 Ah');
    const second = within(count).getByLabelText('Contado de Bosch Power R · 110 Ah');
    const third = within(count).getByLabelText('Contado de Bosch Blue L · 60 Ah');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: 'Enter' });
    expect(document.activeElement).toBe(third);
    fireEvent.keyDown(third, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(third);
    fireEvent.keyDown(third, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(second);
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });

  it('reads a sheet of both kinds and counts a product like any other row (S2, S3, S4)', async () => {
    const h = server({ product: true });
    await ready(h);
    const count = await sheet();
    // The column of the sheet no longer names only batteries: it counts the whole catalogue.
    expect(within(count).getByRole('columnheader', { name: 'Batería' })).toBeInTheDocument();
    // The product row says its own identity, and the local search reaches it by its name.
    fireEvent.change(within(count).getByLabelText('Buscar en la planilla'), { target: { value: 'agua' } });
    const product = within(count).getByLabelText('Contado de Agua acidulada · 1 L').closest('tr')!;
    expect(within(product).getAllByRole('cell')[0]).toHaveTextContent('Agua acidulada');
    expect(within(product).getAllByRole('cell')[0]).toHaveTextContent('1 L');
    expect(within(product).getAllByRole('cell')[1]).toHaveTextContent('5');
    // Counting it is a difference of the draft, with the meaning it has for a battery (S5).
    fireEvent.change(within(product).getByLabelText('Contado de Agua acidulada · 1 L'),
      { target: { value: '4' } });
    expect(within(product).getByText('−1')).toBeInTheDocument();
    expect(within(count).getByText('1 diferencia contra el sistema')).toBeInTheDocument();
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });
});

describe('proposing (S14)', () => {
  it('blocks the proposal only for the drawer it does not have, never for a sheet line (S1, S3)', async () => {
    const h = server();
    await ready(h);
    await sheet();
    // The sheet of the cut coincides with the system: the count side of the gate has no arm at all.
    expect(proposeButton()).toBeDisabled();
    expect(proposeButton()).toHaveAccessibleDescription(/Falta la caja contada y el fondo/);
    expect(proposeButton()).not.toHaveAccessibleDescription(/por contar/);
    expect(h.posts('/api/closings/1/propose')).toHaveLength(0);
  });

  it('enables the proposal without a single quantity written once the drawer is declared (S1, S3)', async () => {
    const h = server();
    await ready(h);
    fireEvent.change(await screen.findByLabelText('Lo que contaste en la caja'), { target: { value: '6.980,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '900,00' } });
    // Unsaved work is not an offer: the drawer is saved explicitly first.
    expect(proposeButton()).toBeDisabled();
    expect(proposeButton()).toHaveAccessibleDescription(/cambios sin guardar/);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await waitFor(() => expect(proposeButton()).toBeEnabled());
    // Not one line changed, so not one line is sent: the sheet already coincides with the system.
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
    expect(JSON.parse(String(h.posts('/api/closings/1/cash')[0].init.body))).toEqual({
      counted_cash: '6980.00', contributed_cash: '0.00', closing_cash: '900.00', observation: '' });
    const dialog = await confirmPropose();
    expect(dialog).toBeVisible();
    await waitFor(() => expect(h.posts('/api/closings/1/propose')).toHaveLength(1));
    expect(h.posts('/api/closings/1/propose')[0].init.body).toBeUndefined();
    expect(await screen.findByText(/espera su aceptación o su rechazo/)).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Proponer rendición' })).not.toBeInTheDocument();
  });

  it('publishes the refusal of the server by the fact it names, even when the sheet looks complete', async () => {
    // The screen cannot know this variant: only the settlement the server holds names it.
    const h = server({ refuse: { error: 'count_pending', variant_id: 9 } });
    await ready(h);
    await completeTheSheet();
    const dialog = await confirmPropose();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Falta contar la variante 9 del conteo: sin el conteo completo no se puede proponer.');
    expect(proposeDialog()).toBeVisible();
  });

  it('shows the refusal of the server, named, when the proposal is rejected', async () => {
    const h = server({ refuse: { error: 'commission_rate_missing' } });
    await ready(h);
    await completeTheSheet();
    const dialog = await confirmPropose();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'La sucursal no tiene porcentaje de comisión configurado: sin eso no se puede proponer.');
    expect(proposeDialog()).toBeVisible();
  });

  it('states the refusal inside the confirmation modal that caused it, not at the top of the sheet', async () => {
    const h = server({ refuse: { error: 'commission_rate_missing' } });
    await ready(h);
    await completeTheSheet();
    const dialog = await confirmPropose();
    // The confirmation lives over the sheet: the refusal is read where the action was confirmed,
    // and the action bar does not repeat it underneath.
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'La sucursal no tiene porcentaje de comisión configurado: sin eso no se puede proponer.');
    expect(screen.getAllByRole('alert')).toHaveLength(1);
  });

  it('keeps the refusal at the top, with a reload, when no settlement is on screen', async () => {
    // Nothing to attach the refusal to: the operator is told why the branch has no document and
    // offered the read again.
    const h = server({ opened: false });
    const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      if (String(input) === '/api/closings' && init?.method === 'POST') {
        return json({ error: 'service_unavailable' }, 503);
      }
      return h.fetcher(input as string, init as RequestInit);
    });
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={fetcher} />);
    expect(await screen.findByText('No hay rendiciones registradas todavía.')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Nueva rendición por sucursal'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Abrir rendición' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('El servicio no está disponible. No pudimos confirmar la operación.');
    expect(within(alert).getByRole('button', { name: 'Recargar la rendición' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Acciones de la rendición' })).not.toBeInTheDocument();
  });
});

describe('the numbers rail (S8, S9, S13)', () => {
  it('shows the expected drawer, the counted one and the difference of both signs', async () => {
    const h = server();
    await ready(h);
    await sheet();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '795,00' } });
    expect(within(rail()).getByText('− Bs 5,00')).toBeInTheDocument();
    expect(within(rail()).getByText('Faltante')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '810,00' } });
    expect(within(rail()).getByText('+ Bs 10,00')).toBeInTheDocument();
    expect(within(rail()).getByText('Sobrante')).toBeInTheDocument();
    expect(within(rail()).getByText('Caja esperada').parentElement).toHaveTextContent('Bs 800,00');
  });

  it('prints every kind the window moved and the terms add up to the expected drawer (S17)', async () => {
    // The window of the reproduced defect: 800.00 inherited, 6.430.00 collected in cash, 215.00 of gastos,
    // an aporte of 200.00, a recaudación of 100.00 and the 25.00 of a sale that came back. The effect is
    // −215.00 + 200.00 − 100.00 − 25.00 = −140.00 and the expectation is 800.00 + 6.430.00 − 140.00 = 7.090,00.
    const h = server({ status: 'proposed', effective: '-140.00', movementTotals: [
      { kind: 'aporte', effective: '200.00' },
      { kind: 'recaudacion', effective: '-100.00' },
      { kind: 'devolucion', effective: '-25.00' },
    ] });
    await ready(h);
    await screen.findByRole('heading', { name: /^Sopocachi · / });
    const aside = rail();
    // One line per kind present, each with the label it is written with and its own sign.
    expect(within(aside).getByText('Aportes del período').parentElement).toHaveTextContent('+ Bs 200,00');
    expect(within(aside).getByText('Recaudaciones del período').parentElement)
      .toHaveTextContent('− Bs 100,00');
    expect(within(aside).getByText('Devoluciones del período').parentElement)
      .toHaveTextContent('− Bs 25,00');
    // The terms the acta prints produce the drawer it prints: no line is missing and none is counted twice.
    expect(within(aside).getByText('Fondo heredado (apertura)').parentElement).toHaveTextContent('Bs 800,00');
    expect(within(aside).getByText('Ventas en efectivo').parentElement).toHaveTextContent('Bs 6.430,00');
    expect(within(aside).getByText('Gastos del período').parentElement).toHaveTextContent('− Bs 215,00');
    expect(within(aside).getByText('Caja esperada').parentElement).toHaveTextContent('Bs 7.090,00');
  });

  it('prints no line for a kind the window never moved (S17)', async () => {
    // A period that paid only gastos: the acta prints the four terms it always printed and no zero for a
    // movement nobody made.
    const h = server({ status: 'proposed' });
    await ready(h);
    await screen.findByRole('heading', { name: /^Sopocachi · / });
    const aside = rail();
    expect(within(aside).queryByText('Aportes del período')).not.toBeInTheDocument();
    expect(within(aside).queryByText('Recaudaciones del período')).not.toBeInTheDocument();
    expect(within(aside).queryByText('Devoluciones del período')).not.toBeInTheDocument();
    expect(within(aside).getByText('Caja esperada').parentElement).toHaveTextContent('Bs 7.015,00');
  });

  it('names the motive of every expense of the window, with the note under it (S8)', async () => {
    const h = server({ status: 'proposed', expenses: [
      { id: 7, branch_location_id: 2, kind: 'gasto', amount: '100.00', description: 'Detergente',
        occurred_at: '2026-09-12T10:00:00Z', created_by_account_id: 2, corrects_id: null,
        category_id: 5, category_label: 'Limpieza',
        evidence: { type: 'image/png', size: 1_500_000, sha256: 'b'.repeat(64) } },
      { id: 8, branch_location_id: 2, kind: 'gasto', amount: '20.00', description: '',
        occurred_at: '2026-09-12T10:05:00Z', created_by_account_id: 2, corrects_id: null,
        category_id: 1, category_label: 'Alquiler', evidence: null },
      { id: 9, branch_location_id: 2, kind: 'correccion', amount: '40.00',
        description: 'Detergente mal cargado', occurred_at: '2026-09-12T10:06:00Z',
        created_by_account_id: 2, corrects_id: 7, category_id: null, category_label: null,
        evidence: null },
    ] });
    await ready(h);
    await screen.findByRole('heading', { name: /^Sopocachi · / });
    const list = within(rail()).getByRole('group', { name: 'Gastos del período' });
    // The motive is the reason the row states and the note is read under it (S3, S8).
    expect(within(list).getByText('Limpieza')).toBeInTheDocument();
    expect(within(list).getByText('Detergente')).toBeInTheDocument();
    // An expense with no note is still an expense: the motive above it says what the money paid for.
    expect(within(list).getByText('Alquiler')).toBeInTheDocument();
    // The correction of an expense names the row it answers and no motive of its own (S10).
    expect(within(list).getByText('Corrige el gasto #7')).toBeInTheDocument();
    expect(within(list).getByText('Detergente mal cargado')).toBeInTheDocument();
    expect(within(list).getByText('− Bs 100,00')).toBeInTheDocument();
    expect(within(list).getByText('+ Bs 40,00')).toBeInTheDocument();
    // The ticket of the pay-out opens from the row that carries it, served by the movement's own route,
    // and the acta publishes its metadata alone (S7).
    const row = list.querySelector('[data-expense-id="7"]') as HTMLElement;
    const open = within(row).getByRole('link', { name: 'Ver el comprobante del gasto #7' });
    expect(open).toHaveAttribute('href', '/api/closings/cash-movements/7/evidence');
    expect(open).toHaveAttribute('target', '_blank');
    expect(open).toHaveAttribute('title', 'Comprobante PNG · 1,4 MB');
    expect(row.textContent).not.toContain('sha256');
    // A pay-out with no photo, and the correction that answers one, show nothing extra at all.
    for (const id of [8, 9]) {
      const without = list.querySelector(`[data-expense-id="${id}"]`) as HTMLElement;
      expect(within(without).queryByRole('link')).not.toBeInTheDocument();
      expect(without.textContent).not.toContain('comprobante');
    }
  });

  it('derives the expected drawer from the facts and never from the commission', async () => {
    const h = server({ status: 'proposed' });
    await ready(h);
    await screen.findByRole('heading', { name: /^Sopocachi · / });
    const aside = rail();
    expect(within(aside).getByText('Fondo heredado (apertura)').parentElement).toHaveTextContent('Bs 800,00');
    expect(within(aside).getByText('Ventas en efectivo').parentElement).toHaveTextContent('Bs 6.430,00');
    expect(within(aside).getByText('Gastos del período').parentElement).toHaveTextContent('− Bs 215,00');
    // 800 + 6.430 − 215: the commission of Bs 1.461,60 is inside no part of it (S9).
    expect(within(aside).getByText('Caja esperada').parentElement).toHaveTextContent('Bs 7.015,00');
    expect(within(aside).getByText('Comisión').parentElement).toHaveTextContent('Bs 1.461,60');
    expect(within(aside).getByText('Porcentaje congelado').parentElement).toHaveTextContent('4,50 %');
    expect(within(aside).getByText('Ventas del período').parentElement).toHaveTextContent('Bs 32.480,00');
    // The commission base is every sale of the period, so the electronic collection is inside it:
    // the note states it where the warehouse reads the commission (S13).
    expect(within(aside).getByText(/también lo cobrado por cheque/)).toBeInTheDocument();
    expect(aside).not.toHaveTextContent('8.476,60');
  });

  it('states that only the batteries of the period pay the commission', async () => {
    const h = server({ status: 'proposed', product: true });
    await ready(h);
    await screen.findByRole('heading', { name: /^Sopocachi · / });
    const commission = within(rail()).getByText('Comisión del período').closest('.closing-group')!;
    // The commission is paid on the battery lines of the settled window, so the acta states that base
    // on a line of its own and the note never claims the whole sale pays again (S1, S5).
    expect(commission).toHaveTextContent(/Sólo las baterías pagan comisión/i);
    expect(commission).not.toHaveTextContent(/La base es todo lo vendido/i);
    expect(within(commission as HTMLElement).getByText('Baterías del período (base)')).toBeInTheDocument();
    // The rest of the note is the one it already stated: the cheque money is inside the base and
    // the commission is reported apart from the drawer.
    expect(commission).toHaveTextContent(/también lo cobrado por cheque/);
    expect(commission).toHaveTextContent(/no se descuenta de la caja/);
  });

  it('reports Cheque as money collected outside the drawer and never adds it to the till', async () => {
    const h = server({ status: 'proposed' });
    await ready(h);
    await screen.findByRole('heading', { name: /^Sopocachi · / });
    const aside = rail();
    const electronic = within(aside).getByText('Electrónico fuera de caja').closest('.closing-group')!;
    expect(within(electronic as HTMLElement).getByText('Cheque').parentElement).toHaveTextContent('Bs 2.760,00');
    expect(within(electronic as HTMLElement).getByText('Transferencia').parentElement).toHaveTextContent('Bs 1.180,00');
    expect(within(electronic as HTMLElement).queryByText('Tarjeta')).toBeNull();
    expect(within(aside).getByText('Caja esperada').parentElement).not.toHaveTextContent('2.760,00');
    expect(within(aside).getByText('Caja contada').parentElement).not.toHaveTextContent('2.760,00');
    // The commission block is read before the electronic collection it is calculated over: the
    // warehouse sees the rate first and the cheque amount right after, neither below the fund (S13).
    const commission = within(aside).getByText('Comisión del período').closest('.closing-group')!;
    expect(commission.compareDocumentPosition(electronic) & Node.DOCUMENT_POSITION_FOLLOWING)
      .toBeTruthy();
  });

  it('takes the fund out of the counted drawer and leaves the difference alone', async () => {
    const h = server({ status: 'proposed' });
    await ready(h);
    await screen.findByRole('heading', { name: /^Sopocachi · / });
    const aside = rail();
    expect(within(aside).getByText('Caja contada').parentElement).toHaveTextContent('Bs 6.980,00');
    const fundRow = within(aside).getAllByText('Fondo que queda en la caja')
      .find(element => element.closest('.closing-summary'))!;
    expect(fundRow.parentElement).toHaveTextContent('− Bs 900,00');
    expect(within(aside).getByText('Te llevás al Almacén').parentElement).toHaveTextContent('Bs 6.080,00');
    // The difference of the drawer is not discounted from the fund nor absorbed by anything. The
    // drawer's block is scoped because the envelope below it publishes its own difference (S1, S8).
    const drawer = within(aside).getByText('Diferencia').closest('.closing-diffbox') as HTMLElement;
    expect(within(drawer).getByText('− Bs 35,00')).toBeInTheDocument();
    expect(within(drawer).getByText('Faltante')).toBeInTheDocument();
  });
});

describe('the purchase fund, the second envelope (S1, S5, S6)', () => {
  // The envelope lives in the scrap tab, beside the material sheet it bought (S10, S13).
  const envelope = () => within(chatarraRail()).getByRole('region', { name: 'Fondo de compras' });
  const countedField = () => screen.getByLabelText('Lo que contaste en el fondo');
  const newField = () => screen.getByLabelText('Lo que dejás en el fondo');

  it('shows the inherited balance, the purchases and the expectation of the envelope', async () => {
    const h = server();
    await ready(h);
    await sheet();
    // Not one number of the envelope is inside the drawer of the other tab (S12).
    const aside = rail();
    expect(within(aside).getByText('Caja esperada').parentElement).toHaveTextContent('Bs 800,00');
    expect(within(aside).getByText('Caja esperada').parentElement).not.toHaveTextContent('379,00');
    openScrapTab();
    const group = envelope();
    expect(within(group).getByText('Saldo heredado').parentElement).toHaveTextContent('Bs 2.000,00');
    expect(within(group).getByText('Compras del período').parentElement)
      .toHaveTextContent('− Bs 1.621,00');
    // 2.000,00 inherited − 1.621,00 spent in cash, with no fund movements: Bs 379,00 (S3, S9).
    expect(within(group).getAllByText('Fondo esperado').find(el => el.tagName === 'DT')!.parentElement).toHaveTextContent('Bs 379,00');
    // The envelope is settled apart from the till, and it says so where the warehouse reads it.
    expect(group).toHaveTextContent(/sobre aparte/i);
    expect(group).toHaveTextContent(/ninguna venta lo alimenta/i);
  });

  it('shows an expectation that includes the period\'s aportes and corrections (S9)', async () => {
    // Bs 2.000,00 inherited, no cash purchases and a Bs 250,00 signed effect from fund movements:
    // the server publishes Bs 2.250,00 expected and the screen reads it instead of re-deriving it.
    const h = server({ purchases: '0.00', fundEffect: '250.00', purchaseCounted: '2240.00' });
    await ready(h);
    await sheet();
    openScrapTab();
    const group = envelope();
    expect(within(group).getByText('Compras del período').parentElement)
      .toHaveTextContent('Bs 0,00');
    expect(within(group).getAllByText('Fondo esperado').find(el => el.tagName === 'DT')!.parentElement)
      .toHaveTextContent('Bs 2.250,00');
    expect(within(group).getByText('− Bs 10,00')).toBeInTheDocument();
  });

  it('publishes the difference of the envelope with its sign and its name, like the drawer\'s', async () => {
    const h = server();
    await ready(h);
    await sheet();
    openScrapTab();
    fireEvent.change(countedField(), { target: { value: '375,00' } });
    expect(within(envelope()).getByText('− Bs 4,00')).toBeInTheDocument();
    expect(within(envelope()).getByText('Faltante')).toBeInTheDocument();
    fireEvent.change(countedField(), { target: { value: '400,00' } });
    expect(within(envelope()).getByText('+ Bs 21,00')).toBeInTheDocument();
    expect(within(envelope()).getByText('Sobrante')).toBeInTheDocument();
    // It is a reading of the draft: nothing of it left the screen yet.
    expect(h.posts('/api/closings/1/cash')).toHaveLength(0);
  });

  it('posts both keys of the envelope through the drawer draft', async () => {
    const h = server();
    await ready(h);
    await sheet();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '6.980,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '900,00' } });
    openScrapTab();
    fireEvent.change(countedField(), { target: { value: '375,00' } });
    fireEvent.change(newField(), { target: { value: '1.500,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await screen.findByText(/Borrador guardado/);
    expect(JSON.parse(String(h.posts('/api/closings/1/cash')[0].init.body))).toEqual({
      counted_cash: '6980.00', contributed_cash: '0.00', closing_cash: '900.00', observation: '',
      purchase_fund_counted: '375.00', purchase_fund_cash: '1500.00' });
    // The envelope the server now holds is the one the rail reads back after the save.
    expect(countedField()).toHaveValue('375,00');
    expect(newField()).toHaveValue('1.500,00');
    expect(within(envelope()).getByText('− Bs 4,00')).toBeInTheDocument();
    // The new amount opens the next period and buys used batteries and scrap only (S5, S6).
    expect(envelope()).toHaveTextContent(/baterías usadas y chatarra/i);
    expect(envelope()).toHaveTextContent(/período siguiente/i);
  });

  it('shows an envelope nobody counted as empty, with no difference text at all', async () => {
    const h = server();
    await ready(h);
    await sheet();
    openScrapTab();
    expect(h.state.purchaseCounted).toBeNull();
    expect(countedField()).toHaveValue('');
    expect(newField()).toHaveValue('');
    const group = envelope();
    expect(within(group).getByText('Sin contar')).toBeInTheDocument();
    // No name of a difference is published for an amount nobody counted (S8).
    expect(within(group).queryByText('Faltante')).not.toBeInTheDocument();
    expect(within(group).queryByText('Sobrante')).not.toBeInTheDocument();
    expect(within(group).queryByText('Sin diferencia')).not.toBeInTheDocument();
  });

  it('never blocks the proposal for the envelope (S5)', async () => {
    // The warehouse counted Bs 375,00 over an expectation of Bs 379,00: a shortage of Bs 4,00.
    const h = server({ purchaseCounted: '375.00' });
    await ready(h);
    await sheet();
    openScrapTab();
    expect(within(envelope()).getByText('− Bs 4,00')).toBeInTheDocument();
    await completeTheSheet();
    expect(h.posts('/api/closings/1/cash')[0].init.body).toBe(JSON.stringify({
      counted_cash: '6980.00', contributed_cash: '0.00', closing_cash: '900.00', observation: '',
      purchase_fund_counted: '375.00', purchase_fund_cash: null }));
    // The difference of the envelope is informed and never gates the offer, exactly like the till's
    // (S8): the proposal is enabled by the drawer alone.
    expect(proposeButton()).toBeEnabled();
    expect(proposeButton()).toHaveAccessibleDescription(
      'La rendición se puede proponer: la caja está declarada.');
    expect(h.posts('/api/closings/1/propose')).toHaveLength(0);
  });
});

describe('the four workspace tabs and the band (S6, S10, S13, S16)', () => {
  it('opens on the count panel and switches panels with the mouse, one at a time', async () => {
    const h = server();
    await ready(h);
    await sheet();
    const tabs = within(tabList()).getAllByRole('tab');
    expect(tabs).toHaveLength(3);
    expect(within(tabList()).getByRole('tab', { name: /^Conteo de baterías/ }))
      .toHaveAttribute('aria-selected', 'true');
    expect(within(tabList()).getByRole('tab', { name: /^Conteo de baterías/ }))
      .toHaveAttribute('aria-controls', 'closing-panel-conteo');
    expect(within(tabList()).getByRole('tab', { name: /^Caja y fondo/ }))
      .toHaveAttribute('aria-controls', 'closing-panel-caja');
    expect(within(tabList()).getByRole('tab', { name: /^Materiales/ }))
      .toHaveAttribute('aria-controls', 'closing-panel-materiales');
    expect(screen.getByRole('tabpanel', { name: /^Conteo de baterías/ })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /^Materiales rendidos/ })).not.toBeInTheDocument();
    openCashTab();
    expect(cashTab()).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('complementary', { name: 'Números de la caja' })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Números del fondo de compras' }))
      .toBeInTheDocument();
    openScrapTab();
    expect(materialsTab()).toHaveAttribute('aria-selected', 'true');
    expect(cashTab()).toHaveAttribute('aria-selected', 'false');
    expect(await materials()).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Conteo de baterías' })).not.toBeInTheDocument();
    // One document, one closure, one acceptance: the tabs are navigation, never two life cycles
    // (S10), so switching between them writes nothing at all.
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
    expect(h.posts('/api/closings/1/cash')).toHaveLength(0);
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
  });

  it('moves between the offered tabs with the arrows and keeps Home and End in bounds (S6)', async () => {
    const h = server();
    await ready(h);
    await sheet();
    const begun = within(tabList()).getByRole('tab', { name: /^Conteo de baterías/ });
    begun.focus();
    fireEvent.keyDown(tabList(), { key: 'ArrowRight' });
    expect(cashTab()).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(cashTab());
    fireEvent.keyDown(tabList(), { key: 'ArrowRight' });
    expect(materialsTab()).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(materialsTab());
    fireEvent.keyDown(tabList(), { key: 'ArrowRight' });
    expect(begun).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(tabList(), { key: 'ArrowLeft' });
    expect(materialsTab()).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(tabList(), { key: 'Home' });
    expect(begun).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(tabList(), { key: 'End' });
    expect(materialsTab()).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(tabList(), { key: 'Enter' });
    expect(materialsTab()).toHaveAttribute('aria-selected', 'true');
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
  });

  it('offers the corrections tab only on a closed settlement (S16)', async () => {
    const h = server();
    await ready(h);
    await sheet();
    // A live settlement has no corrections at all, so the tab is not offered and nothing of the
    // corrections panel is in the document: the panels keep the room it used to take.
    expect(within(tabList()).getAllByRole('tab')).toHaveLength(3);
    expect(within(tabList()).queryByRole('tab', { name: /^Correcciones/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'Correcciones de la rendición' })).not.toBeInTheDocument();
    expect(document.getElementById('closing-panel-correcciones')).toBeNull();
    // The arrows never select a tab the settlement does not offer.
    openCashTab();
    cashTab().focus();
    fireEvent.keyDown(tabList(), { key: 'ArrowLeft' });
    expect(within(tabList()).getByRole('tab', { name: /^Conteo de baterías/ }))
      .toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement)
      .toBe(within(tabList()).getByRole('tab', { name: /^Conteo de baterías/ }));
    expect(screen.queryByRole('region', { name: 'Correcciones de la rendición' })).not.toBeInTheDocument();
  });

  it('keeps the corrections of a closed settlement behind their own tab (S16)', async () => {
    const h = server({ status: 'closed' });
    await ready(h);
    await sheet();
    expect(within(tabList()).getAllByRole('tab')).toHaveLength(4);
    expect(correctionsTab()).toHaveAttribute('aria-selected', 'false');
    expect(correctionsTab()).toHaveAttribute('tabindex', '-1');
    expect(correctionsTab()).toHaveAttribute('aria-controls', 'closing-panel-correcciones');
    // The panel is behind the tab: on any other tab it is not in the document at all.
    expect(screen.queryByRole('region', { name: 'Correcciones de la rendición' })).not.toBeInTheDocument();
    await openCorrectionsTab();
    expect(correctionsTab()).toHaveAttribute('aria-selected', 'true');
    expect(correctionsTab()).toHaveAttribute('tabindex', '0');
    const panel = screen.getByRole('region', { name: 'Correcciones de la rendición' });
    expect(within(panel).getByText(/El cierre no tiene correcciones/)).toBeInTheDocument();
    // The trigger opens the wide drawer: the tab itself carries no inline form (T8).
    expect(within(panel).getByRole('button', { name: 'Proponer corrección' })).toBeEnabled();
    expect(within(panel).queryByLabelText('Motivo de la corrección')).not.toBeInTheDocument();
    expect(within(panel).queryByRole('textbox')).not.toBeInTheDocument();
    // One document, one closure: opening the tab writes nothing.
    expect(h.posts('/api/closings/1/corrections')).toHaveLength(0);
    // The arrows walk the four tabs and wrap around, taking the focus with them.
    openCashTab();
    cashTab().focus();
    fireEvent.keyDown(tabList(), { key: 'ArrowRight' });
    expect(materialsTab()).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(tabList(), { key: 'ArrowRight' });
    expect(correctionsTab()).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(correctionsTab());
    fireEvent.keyDown(tabList(), { key: 'ArrowRight' });
    expect(within(tabList()).getByRole('tab', { name: /^Conteo de baterías/ }))
      .toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement)
      .toBe(within(tabList()).getByRole('tab', { name: /^Conteo de baterías/ }));
  });
});

describe('the material sheet of the Materials tab (S9)', () => {
  const table = async (name: string) => within(await materials()).getByRole('table', { name });
  const materialSearch = async () => within(await materials())
    .getByLabelText('Buscar variante o material');
  const usedInput = (used: HTMLElement, model: string) =>
    within(used).getByLabelText(`Contadas de ${model}`);
  const scrapInput = (scrap: HTMLElement, material: string) =>
    within(scrap).getByLabelText(`Contadas kg de ${material}`);

  it('states the branch heading and the honest subtitle over the two real tables (S9)', async () => {
    const h = server();
    await ready(h);
    await sheet();
    openScrapTab();
    const panel = await materials();
    expect(within(panel).getByRole('heading', { name: 'Materiales rendidos · Sopocachi' }))
      .toBeInTheDocument();
    expect(within(panel).getByText(
      'Las compradas vienen de la rendición de la sucursal; acá sólo se escriben las cantidades contadas.'))
      .toBeInTheDocument();
    // S9 deviation: the model has no received quantities, so the screen never invents them.
    expect(document.body).not.toHaveTextContent(/recibidas/i);
    expect(document.body).not.toHaveTextContent(/sin recibir/i);
    expect(within(panel).getByRole('heading', { name: 'Baterías usadas rendidas' }))
      .toBeInTheDocument();
    expect(within(panel).getByRole('heading', { name: 'Chatarra rendida' })).toBeInTheDocument();
    const used = await table('Baterías usadas rendidas');
    const scrap = await table('Chatarra rendida');
    expect(used.querySelector('caption')).toHaveTextContent('Baterías usadas rendidas');
    expect(scrap.querySelector('caption')).toHaveTextContent('Chatarra rendida');
    for (const heading of ['Variante', 'Compradas', 'Contadas (escribí acá)', 'Diferencia', 'Estado']) {
      expect(within(used).getByRole('columnheader', { name: heading })).toBeInTheDocument();
    }
    for (const heading of ['Material', 'Compradas (kg)', 'Contadas (escribí acá)', 'Diferencia', 'Estado']) {
      expect(within(scrap).getByRole('columnheader', { name: heading })).toBeInTheDocument();
    }
    const missing = usedInput(used, '31-100').closest('tr')!;
    expect(within(missing).getByText('Diferencia')).toBeInTheDocument();
    const matching = usedInput(used, '24F-45').closest('tr')!;
    expect(within(matching).getByText('Contada')).toBeInTheDocument();
    expect(missing).toHaveAttribute('data-state', 'diff');
    expect(matching).toHaveAttribute('data-state', 'ok');
  });

  it('searches both tables with case-insensitive text and narrows each total to the visible rows (S9)', async () => {
    const h = server();
    await ready(h);
    await sheet();
    openScrapTab();
    const used = await table('Baterías usadas rendidas');
    const scrap = await table('Chatarra rendida');
    const reads = h.calls.length;
    fireEvent.change(await materialSearch(), { target: { value: '31' } });
    expect(usedInput(used, '31-100')).toBeInTheDocument();
    expect(within(used).queryByLabelText('Contadas de 24F-45')).not.toBeInTheDocument();
    expect(within(scrap).queryByLabelText('Contadas kg de Cobre')).not.toBeInTheDocument();
    expect(used.querySelector('tbody tr')).toHaveTextContent('31-100');
    // The total row is the total of the rows that remain visible, never the whole sheet under one row.
    const usedTotal = used.querySelector('tfoot')!;
    expect(usedTotal).toHaveTextContent('9');
    expect(usedTotal).toHaveTextContent('8');
    expect(usedTotal).toHaveTextContent('−1');
    expect(scrap.querySelector('tfoot')).toBeNull();
    // A scrap row answers to its material in any case the operator writes it.
    fireEvent.change(await materialSearch(), { target: { value: 'PLOMO' } });
    expect(scrapInput(scrap, 'Plomo')).toBeInTheDocument();
    expect(within(scrap).queryByLabelText('Contadas kg de Cobre')).not.toBeInTheDocument();
    expect(within(used).queryByLabelText('Contadas de 31-100')).not.toBeInTheDocument();
    const scrapTotal = scrap.querySelector('tfoot')!;
    expect(scrapTotal).toHaveTextContent('84,500 kg');
    expect(scrapTotal).toHaveTextContent('80,200 kg');
    expect(scrapTotal).toHaveTextContent('−4,300');
    expect(used.querySelector('tfoot')).toBeNull();
    // The filter is local: the sheet is already here, so nothing is read from the server again.
    expect(h.calls).toHaveLength(reads);
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
    // An empty search brings the whole sheet back, its totals with the numbers they always had.
    fireEvent.change(await materialSearch(), { target: { value: '' } });
    expect(usedInput(used, '24F-45')).toBeInTheDocument();
    expect(scrapInput(scrap, 'Cobre')).toBeInTheDocument();
    const restoredUsed = used.querySelector('tfoot')!;
    expect(restoredUsed).toHaveTextContent('27');
    expect(restoredUsed).toHaveTextContent('26');
    expect(restoredUsed).toHaveTextContent('−1');
    const restoredScrap = scrap.querySelector('tfoot')!;
    expect(restoredScrap).toHaveTextContent('108,750 kg');
    expect(restoredScrap).toHaveTextContent('104,450 kg');
  });

  it('folds accents in the search while keeping whitespace and an invalid term harmless (S9)', async () => {
    const h = server({ accentedMaterials: true });
    await ready(h);
    await sheet();
    openScrapTab();
    const used = await table('Baterías usadas rendidas');
    const scrap = await table('Chatarra rendida');
    fireEvent.change(await materialSearch(), { target: { value: 'acido' } });
    expect(scrapInput(scrap, 'Ácido')).toBeInTheDocument();
    expect(within(scrap).queryByLabelText('Contadas kg de Plástico')).not.toBeInTheDocument();
    expect(within(used).queryByLabelText('Contadas de 24F-45')).not.toBeInTheDocument();
    fireEvent.change(await materialSearch(), { target: { value: 'PLASTICO' } });
    expect(scrapInput(scrap, 'Plástico')).toBeInTheDocument();
    expect(within(scrap).queryByLabelText('Contadas kg de Ácido')).not.toBeInTheDocument();
    // Whitespace is not a search: the sheet is whole and so are its totals.
    fireEvent.change(await materialSearch(), { target: { value: '   ' } });
    expect(usedInput(used, '24F-45')).toBeInTheDocument();
    expect(used.querySelector('tfoot')).toHaveTextContent('27');
    expect(scrap.querySelector('tfoot')).toHaveTextContent('108,750 kg');
    // A term the sheet refuses leaves the sheet and its totals as they are.
    fireEvent.change(await materialSearch(), { target: { value: 'x'.repeat(129) } });
    expect(within(await materials()).getByRole('alert'))
      .toHaveTextContent('La búsqueda admite hasta 128 bytes UTF-8');
    expect(used.querySelector('tfoot')).toHaveTextContent('27');
    expect(scrap.querySelector('tfoot')).toHaveTextContent('108,750 kg');
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
  });

  it('keeps the shelf baseline readable inside the panel, under the regions (S7, S9)', async () => {
    const h = server();
    await ready(h);
    await sheet();
    openScrapTab();
    const panel = await materials();
    const help = within(panel).getByText(closingMaterialShelfHelp);
    expect(help.tagName).toBe('P');
    const region = within(panel).getByRole('table', { name: 'Baterías usadas rendidas' });
    expect(region.compareDocumentPosition(help) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the artboard help with the button that switches to Caja y fondo (S9)', async () => {
    const h = server();
    await ready(h);
    await sheet();
    openScrapTab();
    const panel = await materials();
    const help = within(panel).getByText(
      'La chatarra se pesa acá; lo comprado sale del fondo de compras, no de la caja del período. La sucursal rinde lo comprado y el almacén escribe acá las cantidades contadas.');
    expect(help.tagName).toBe('P');
    const button = within(panel).getByRole('button', { name: 'Ver Caja y fondo' });
    fireEvent.click(button);
    expect(cashTab()).toHaveAttribute('aria-selected', 'true');
    expect(materialsTab()).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('tabpanel', { name: /^Caja y fondo/ })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /^Materiales rendidos/ })).not.toBeInTheDocument();
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
    expect(h.posts('/api/closings/1/cash')).toHaveLength(0);
  });

  it('scrolls inside its own region and walks its counted cells with the arrows (S7, S9)', async () => {
    const h = server();
    await ready(h);
    await sheet();
    openScrapTab();
    const used = await table('Baterías usadas rendidas');
    const scrap = await table('Chatarra rendida');
    expect(used.closest('.closing-table-wrap')).not.toBeNull();
    expect(scrap.closest('.closing-table-wrap')).not.toBeNull();
    expect(used.closest('.closing-table-wrap.closing-materials-wrap')).not.toBeNull();
    expect(scrap.closest('.closing-table-wrap.closing-materials-wrap')).not.toBeNull();
    expect((await materials()).closest('.closing-panel')?.className)
      .toBe('closing-panel closing-materials-panel');
    const first = usedInput(used, '24F-45');
    const second = usedInput(used, '27-60');
    const third = usedInput(used, '31-100');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: 'Enter' });
    expect(document.activeElement).toBe(third);
    fireEvent.keyDown(third, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(third);
    fireEvent.keyDown(third, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(second);
    fireEvent.keyDown(second, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(first);
    const cobre = scrapInput(scrap, 'Cobre');
    const aluminio = scrapInput(scrap, 'Aluminio');
    cobre.focus();
    fireEvent.keyDown(cobre, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(aluminio);
    fireEvent.keyDown(aluminio, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(cobre);
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
  });

  it('orders pending rows first in both tables, states them Sin contar and counts them when typed (S9)', async () => {
    const h = server({ pendingMaterials: true });
    await ready(h);
    await sheet();
    openScrapTab();
    const used = await table('Baterías usadas rendidas');
    const scrap = await table('Chatarra rendida');
    const usedRows = Array.from(used.querySelectorAll('tbody tr'));
    expect(usedRows.map(row => row.getAttribute('data-material-key')))
      .toEqual(['used:27-60', 'used:24F-45', 'used:31-100']);
    const scrapRows = Array.from(scrap.querySelectorAll('tbody tr'));
    expect(scrapRows.map(row => row.getAttribute('data-material-key')))
      .toEqual(['scrap:4', 'scrap:1', 'scrap:2', 'scrap:3']);
    // Every pending row is amber, empty and says Sin contar; the counted rows state their result.
    expect(usedRows[0]).toHaveAttribute('data-state', 'pending');
    expect(usedRows[0]).toHaveTextContent('Sin contar');
    expect(usedInput(used, '27-60')).toHaveValue('');
    expect(scrapRows[0]).toHaveAttribute('data-state', 'pending');
    expect(scrapRows[0]).toHaveTextContent('Sin contar');
    expect(scrapInput(scrap, 'Bronce')).toHaveValue('');
    expect(used.querySelector('tfoot')).toHaveTextContent('Sin contar');
    expect(scrap.querySelector('tfoot')).toHaveTextContent('Sin contar');
    // Typing the pending row counts it without moving it out of the pending-first order.
    fireEvent.change(usedInput(used, '27-60'), { target: { value: '12' } });
    const typedRow = usedInput(used, '27-60').closest('tr')!;
    expect(typedRow).toHaveAttribute('data-state', 'ok');
    expect(within(typedRow).getByText('Contada')).toBeInTheDocument();
    expect(usedRows[0]).toBe(typedRow);
    expect(used.querySelector('tfoot')).toHaveTextContent('26');
    expect(used.querySelector('tfoot')).toHaveTextContent('−1');
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
  });

  it('renders both tables with their totals and the sign of every difference (S8, S9)', async () => {
    const h = server();
    await ready(h);
    await sheet();
    openScrapTab();
    const used = await table('Baterías usadas rendidas');
    const missing = usedInput(used, '31-100').closest('tr')!;
    expect(within(missing).getByText('9')).toBeInTheDocument();
    expect(usedInput(used, '31-100')).toHaveValue('8');
    expect(within(missing).getByText('−1')).toBeInTheDocument();
    expect(within(missing).getByText('Diferencia')).toBeInTheDocument();
    const usedTotal = used.querySelector('tfoot')!;
    expect(usedTotal).toHaveTextContent('27');
    expect(usedTotal).toHaveTextContent('26');
    expect(usedTotal).toHaveTextContent('−1');
    expect(usedTotal).not.toHaveTextContent('kg');
    const scrap = await table('Chatarra rendida');
    const plomo = scrapInput(scrap, 'Plomo').closest('tr')!;
    expect(within(plomo).getByText('84,500 kg')).toBeInTheDocument();
    expect(scrapInput(scrap, 'Plomo')).toHaveValue('80,200');
    expect(within(plomo).getByText('−4,300')).toBeInTheDocument();
    expect(within(plomo).getByText('Diferencia')).toBeInTheDocument();
    // A line that coincides shows a dash, never a zero dressed as a difference.
    expect(scrapInput(scrap, 'Cobre').closest('tr')).toHaveTextContent('—');
    expect(within(scrapInput(scrap, 'Cobre').closest('tr')!).getByText('Contada'))
      .toBeInTheDocument();
    const scrapTotal = scrap.querySelector('tfoot')!;
    expect(scrapTotal).toHaveTextContent('108,750 kg');
    expect(scrapTotal).toHaveTextContent('104,450 kg');
    expect(scrapTotal).toHaveTextContent('−4,300');
    expect(scrapTotal).not.toHaveTextContent('26');
    expect(usedTotal).not.toHaveTextContent('108,750');
    expect(await materials()).toHaveTextContent(
      'Se lleva todo lo contado: 26 usadas y 104,450 kg de chatarra.');
    expect(await materials()).toHaveTextContent(/la sucursal queda en cero/);
  });

  it('reads the typed counts and the difference they leave, in the unit of the line (S8, S9)', async () => {
    const h = server();
    await ready(h);
    await sheet();
    openScrapTab();
    const used = await table('Baterías usadas rendidas');
    fireEvent.change(usedInput(used, '31-100'), { target: { value: '11' } });
    const row = usedInput(used, '31-100').closest('tr')!;
    expect(within(row).getByText('+2')).toBeInTheDocument();
    expect(within(row).getByText('Diferencia')).toBeInTheDocument();
    expect(used.querySelector('tfoot')).toHaveTextContent('+2');
    // A fraction of a battery is not a count and is never typed into the cell.
    fireEvent.change(usedInput(used, '31-100'), { target: { value: '7,5' } });
    expect(usedInput(used, '31-100')).toHaveValue('11');
    const scrap = await table('Chatarra rendida');
    // A weight is typed with the decimal comma of the screen; the dot is not a separator here.
    fireEvent.change(scrapInput(scrap, 'Plomo'), { target: { value: '84.5' } });
    expect(scrapInput(scrap, 'Plomo')).toHaveValue('80,200');
    fireEvent.change(scrapInput(scrap, 'Plomo'), { target: { value: '84,5' } });
    expect(scrapInput(scrap, 'Plomo')).toHaveValue('84,5');
    expect(scrapInput(scrap, 'Plomo').closest('tr')).toHaveTextContent('—');
    expect(within(scrapInput(scrap, 'Plomo').closest('tr')!).getByText('Contada'))
      .toBeInTheDocument();
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
  });

  it('shows the counted cells disabled with their saved values on a read-only settlement (S6, S9)', async () => {
    const h = server({ status: 'proposed' });
    await ready(h);
    await sheet();
    openScrapTab();
    const used = await table('Baterías usadas rendidas');
    const scrap = await table('Chatarra rendida');
    expect(usedInput(used, '31-100')).toBeDisabled();
    expect(usedInput(used, '31-100')).toHaveValue('8');
    expect(scrapInput(scrap, 'Plomo')).toBeDisabled();
    expect(scrapInput(scrap, 'Plomo')).toHaveValue('80,200');
    for (const input of within(used).getAllByRole('textbox')) expect(input).toBeDisabled();
    for (const input of within(scrap).getAllByRole('textbox')) expect(input).toBeDisabled();
    expect(within(usedInput(used, '31-100').closest('tr')!).getByText('Diferencia'))
      .toBeInTheDocument();
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
  });

  it('says plainly that the period bought no materials, instead of an empty table (S9)', async () => {
    const h = server({ materials: 'empty' });
    await ready(h);
    await sheet();
    openScrapTab();
    const panel = await materials();
    expect(within(panel).getByRole('heading', { name: 'Materiales rendidos · Sopocachi' }))
      .toBeInTheDocument();
    expect(within(panel).getByText(/El período no compró materiales/)).toBeInTheDocument();
    expect(within(panel).queryByRole('table')).not.toBeInTheDocument();
    expect(within(balanceStrip()).getAllByRole('button')[2]).toHaveTextContent('Sin materiales');
    expect(materialsTab()).not.toHaveTextContent('con diferencia');
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
  });

  it('posts the material counts beside the drawer, in the shape each kind takes (S8, S9)', async () => {
    const h = server();
    await ready(h);
    await sheet();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '6.980,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'),
      { target: { value: '900,00' } });
    openScrapTab();
    const used = await table('Baterías usadas rendidas');
    fireEvent.change(usedInput(used, '31-100'), { target: { value: '7' } });
    fireEvent.change(scrapInput(await table('Chatarra rendida'), 'Plomo'), { target: { value: '80,1' } });
    // The counts of the third account are unsaved work exactly like the drawer's, and the offer
    // waits for them: one draft, one save, both sheets (S9, S10).
    expect(proposeButton()).toBeDisabled();
    expect(proposeButton()).toHaveAccessibleDescription(/cambios sin guardar/);
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await screen.findByText(/Borrador guardado/);
    expect(h.posts('/api/closings/1/materials')).toHaveLength(1);
    expect(JSON.parse(String(h.posts('/api/closings/1/materials')[0].init.body))).toEqual({
      lines: [
        { kind: 'used', model: '31-100', counted_quantity: '7' },
        { kind: 'scrap', material_id: 3, counted_quantity: '80.100' },
      ] });
    // The drawer travelled in the same save, and the sheet on screen is now the server's own.
    expect(h.posts('/api/closings/1/cash')).toHaveLength(1);
    const plomo = (await table('Chatarra rendida'))
      .querySelector('[data-material-key="scrap:3"]')!;
    expect(within(plomo as HTMLElement).getByText('−4,400')).toBeInTheDocument();
    await waitFor(() => expect(proposeButton()).toBeEnabled());
  });

  it('paginates long material groups with the count sheet page sizes (S9)', async () => {
    const h = server({ extraUsedMaterials: 30 });
    await ready(h);
    await sheet();
    openScrapTab();
    const panel = await materials();
    const used = await table('Baterías usadas rendidas');
    expect(used.querySelectorAll('tbody tr')).toHaveLength(25);
    const usedPager = within(panel)
      .getByRole('navigation', { name: 'Paginación de baterías usadas rendidas' });
    expect(within(usedPager).getByText('Mostrando 1–25 de 33 baterías usadas')).toBeInTheDocument();
    const usedSize = within(usedPager).getByLabelText('Baterías usadas por página');
    expect(Array.from(usedSize.querySelectorAll('option')).map(option => option.value))
      .toEqual(['25', '50', '100']);
    fireEvent.click(within(usedPager).getByRole('button', { name: 'Siguiente página' }));
    expect(used.querySelectorAll('tbody tr')).toHaveLength(8);
    expect(within(usedPager).getByText('Mostrando 26–33 de 33 baterías usadas')).toBeInTheDocument();
    const scrapPager = within(panel)
      .getByRole('navigation', { name: 'Paginación de chatarra rendida' });
    expect(within(scrapPager).getByText('Mostrando 1–4 de 4 materiales')).toBeInTheDocument();
    const scrapSize = within(scrapPager).getByLabelText('Materiales por página');
    expect(Array.from(scrapSize.querySelectorAll('option')).map(option => option.value))
      .toEqual(['25', '50', '100']);
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
  });

  it('never blocks the proposal for a material difference (S8)', async () => {
    const h = server();
    await ready(h);
    await sheet();
    openScrapTab();
    expect(await materials()).toHaveTextContent('−4,300');
    await completeTheSheet();
    // The sheet of the shelf differs in two kinds and the offer is still made: the difference is
    // informed exactly like the drawer's, and the stock count sheet stays the only gate (S8).
    expect(proposeButton()).toBeEnabled();
    expect(proposeButton()).toHaveAccessibleDescription(
      'La rendición se puede proponer: la caja está declarada.');
    await confirmPropose();
    await waitFor(() => expect(h.posts('/api/closings/1/propose')).toHaveLength(1));
    expect(await screen.findByText(/espera su aceptación o su rechazo/)).toBeInTheDocument();
    // The difference stays published after the offer: it is recorded, not corrected away.
    expect(await materials()).toHaveTextContent('−4,300');
  });
});

describe('the drawer draft (S10)', () => {
  it('restores the saved work after a reload', async () => {
    const h = server();
    const view = await ready(h);
    await sheet();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '6.980,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '900,00' } });
    fireEvent.change(screen.getByLabelText('Observación del cierre'), { target: { value: 'contado en persona' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await screen.findByText(/Borrador guardado/);
    expect(JSON.parse(String(h.posts('/api/closings/1/cash')[0].init.body))).toEqual({
      counted_cash: '6980.00', contributed_cash: '0.00', closing_cash: '900.00',
      observation: 'contado en persona' });
    view.unmount();
    // A reload: the same admin, the same settlement, and the draft the server already holds.
    await ready(h);
    await screen.findByRole('heading', { name: /^Sopocachi · / });
    expect(screen.getByLabelText('Lo que contaste en la caja')).toHaveValue('6.980,00');
    expect(screen.getByLabelText('Monto que dejás en la caja (Bs)')).toHaveValue('900,00');
    expect(screen.getByLabelText('Observación del cierre')).toHaveValue('contado en persona');
  });

  it('names the amount the fund exceeds the drawer by instead of saving it silently', async () => {
    const h = server();
    await ready(h);
    await sheet();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '795,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '900,00' } });
    expect(proposeButton()).toBeDisabled();
    expect(proposeButton()).toHaveAccessibleDescription(
      /El fondo supera la caja contada más el aporte en Bs 105,00/);
  });
});

describe('the contribution the Admin declares (S10, S11)', () => {
  const contributionField = () => screen.getByLabelText('Aporte del Almacén (Bs)');

  it('starts from the contribution the settlement already reports and keeps it on save', async () => {
    const h = server({ contributed: '500.00' });
    await ready(h);
    await sheet();
    expect(contributionField()).toHaveValue('500,00');
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '6.980,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '900,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await screen.findByText(/Borrador guardado/);
    // The field is not an invention of the screen: what it shows is what it sends (S10).
    expect(JSON.parse(String(h.posts('/api/closings/1/cash')[0].init.body))).toEqual({
      counted_cash: '6980.00', contributed_cash: '500.00', closing_cash: '900.00', observation: '' });
  });

  it('lets an empty drawer reach a fund and be proposed once the Admin declares the contribution (S11)',
    async () => {
      const h = server({ bootstrap: true });
      await ready(h);
      await sheet();
      fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '0,00' } });
      fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '500,00' } });
      // An empty till bounds the fund at zero, and the screen names the excess before the server.
      expect(proposeButton()).toBeDisabled();
      expect(proposeButton()).toHaveAccessibleDescription(
        /El fondo supera la caja contada más el aporte en Bs 500,00/);
      // The money the Admin puts into the till is what makes the fund reachable.
      fireEvent.change(contributionField(), { target: { value: '500,00' } });
      expect(proposeButton()).not.toHaveAccessibleDescription(/supera la caja contada/);
      expect(proposeButton()).toHaveAccessibleDescription(/cambios sin guardar/);
      fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
      await waitFor(() => expect(proposeButton()).toBeEnabled());
      expect(JSON.parse(String(h.posts('/api/closings/1/cash')[0].init.body))).toEqual({
        counted_cash: '0.00', contributed_cash: '500.00', closing_cash: '500.00', observation: '' });
      await confirmPropose();
      await waitFor(() => expect(h.posts('/api/closings/1/propose')).toHaveLength(1));
      expect(await screen.findByText(/espera su aceptación o su rechazo/)).toBeInTheDocument();
    });

  it('keeps the declared contribution when the draft is saved and reopened', async () => {
    const h = server({ bootstrap: true });
    const view = await ready(h);
    await sheet();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '0,00' } });
    fireEvent.change(contributionField(), { target: { value: '500,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '500,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await screen.findByText(/Borrador guardado/);
    view.unmount();
    await ready(h);
    await screen.findByRole('heading', { name: /^Sopocachi · / });
    // Reopening a saved draft does not silently zero the money the warehouse put in.
    expect(contributionField()).toHaveValue('500,00');
    expect(screen.getByLabelText('Monto que dejás en la caja (Bs)')).toHaveValue('500,00');
    // The bound it lifted is still lifted, so the first settlement is still offerable.
    expect(proposeButton()).toBeEnabled();
  });

  it('refuses a fund above the counted cash plus the contribution, naming the excess', async () => {
    const h = server({ bootstrap: true });
    await ready(h);
    await sheet();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '0,00' } });
    fireEvent.change(contributionField(), { target: { value: '300,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '500,00' } });
    expect(proposeButton()).toBeDisabled();
    expect(proposeButton()).toHaveAccessibleDescription(
      /El fondo supera la caja contada más el aporte en Bs 200,00/);
    // Nothing leaves the screen: the refusal is the screen's own reading of its own draft.
    expect(h.posts('/api/closings/1/propose')).toHaveLength(0);
  });

  it('shows the contribution as money put into the till, never as money collected', async () => {
    const h = server({ bootstrap: true });
    await ready(h);
    await sheet();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '0,00' } });
    fireEvent.change(contributionField(), { target: { value: '500,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '500,00' } });
    const aside = rail();
    expect(within(aside).getByText('Aporte del Almacén').parentElement).toHaveTextContent('Bs 500,00');
    // It is not cash sales, it is not in the expected drawer and it is in no commission (S9, S10).
    expect(within(aside).getByText('Ventas en efectivo').parentElement).toHaveTextContent('Bs 0,00');
    expect(within(aside).getByText('Caja esperada').parentElement).toHaveTextContent('Bs 0,00');
    expect(within(aside).getByText('Ventas del período').parentElement).toHaveTextContent('Bs 0,00');
    expect(within(aside).getByText('Comisión').parentElement).toHaveTextContent('Bs 0,00');
    // Bs 0,00 counted + Bs 500,00 put in − Bs 500,00 left behind: nothing is taken out.
    expect(within(aside).getByText('Te llevás al Almacén').parentElement).toHaveTextContent('Bs 0,00');
    // The field that declares it says what it is, beside the fund and not among the cash facts.
    expect(contributionField().closest('.closing-group')).toHaveTextContent(/no es venta ni comisión/i);
  });

  it('publishes the server refusal of the fund bound when the screen cannot tell it', async () => {
    const h = server({ refuse: { error: 'fund_exceeds_drawer', excess: '50.00' } });
    await ready(h);
    await completeTheSheet();
    const dialog = await confirmPropose();
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'El fondo supera la caja contada más el aporte en Bs 50,00: corregí el fondo.');
    expect(proposeDialog()).toBeVisible();
  });
});

describe('corrections of a closed settlement (S16, T8)', () => {
  const corrections = () => screen.getByRole('region', { name: 'Correcciones de la rendición' });
  const proposeCorrection = () => within(corrections()).getByRole('button', { name: 'Proponer corrección' });
  const drawer = () => screen.getByRole('dialog', { name: 'Proponer una corrección' });
  const reason = () => within(drawer()).getByLabelText('Motivo de la corrección');
  const confirmCorrection = () => within(drawer())
    .getByRole('button', { name: 'Enviar corrección a la sucursal' });
  const cancelCorrection = () => within(drawer()).getByRole('button', { name: 'Cancelar' });
  async function openCorrectionDrawer() {
    const trigger = proposeCorrection();
    trigger.focus();
    fireEvent.click(trigger);
    return screen.findByRole('dialog', { name: 'Proponer una corrección' });
  }

  /** One accepted correction of the drawer: the warehouse counted Bs 6.950,00 and not Bs 6.980,00. */
  const acceptedDrawer = () => ({
    id: 1, closing_id: 1, status: 'accepted', reason: 'conté mal el cajón, faltaba plata',
    payload: { counted_cash: '6950.00' },
    proposed_by_account_id: 1, proposed_at: '2026-09-12T19:00:00Z',
    decided_by_account_id: 2, decided_at: '2026-09-12T19:10:00Z',
    decision_reason: '',
    effects: [{ kind: 'counted_cash', variant_id: null, quantity_delta: null, amount_delta: '-30.00',
      material_kind: null, model: null, material_id: null, material_quantity_delta: null }],
  });

  const pendingDrawer = () => ({
    id: 2, closing_id: 1, status: 'proposed', reason: 'la caja estaba mal contada',
    payload: { counted_cash: '6900.00' },
    proposed_by_account_id: 1, proposed_at: '2026-09-12T20:00:00Z',
    decided_by_account_id: null, decided_at: null, decision_reason: '', effects: [],
  });

  it('shows the compact corrections panel with its empty text and no inline form', async () => {
    const h = server({ status: 'closed' });
    await ready(h);
    // The drawer of the closed settlement is the signed one, on the tab it always was.
    expect(within(rail()).getByText('Caja contada').parentElement).toHaveTextContent('Bs 6.980,00');
    await openCorrectionsTab();
    const panel = await screen.findByRole('region', { name: 'Correcciones de la rendición' });
    expect(within(panel).getByRole('heading', { name: 'Correcciones de la rendición' }))
      .toBeInTheDocument();
    expect(within(panel).getByText(/Una corrección queda pendiente hasta que la sucursal/))
      .toBeInTheDocument();
    expect(within(panel).getByText(/El cierre no tiene correcciones/)).toBeInTheDocument();
    // The trigger is the only entry to the form; the inline form is no longer in the tab.
    const trigger = within(panel).getByRole('button', { name: 'Proponer corrección' });
    expect(trigger).toBeEnabled();
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    expect(within(panel).queryByLabelText('Motivo de la corrección')).not.toBeInTheDocument();
    expect(within(panel).queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Proponer una corrección' })).not.toBeInTheDocument();
    // No corrected figure is published when nothing was corrected: the numbers are the signed ones.
    expect(within(panel).queryByRole('table', { name: 'Números corregidos del cierre' }))
      .not.toBeInTheDocument();
    expect(h.posts('/api/closings/1/corrections')).toHaveLength(0);
  });

  it('shows a corrected number as corrected, with its delta beside the signed one', async () => {
    const h = server({ status: 'closed', countedCash: '6950.00', corrections: [acceptedDrawer()] });
    await ready(h);
    await openCorrectionsTab();
    const panel = await screen.findByRole('region', { name: 'Correcciones de la rendición' });
    // The corrected figures are the effects table of the panel, kept as it was.
    expect(within(panel).getByRole('table', { name: 'Números corregidos del cierre' }))
      .toBeInTheDocument();
    const row = within(panel).getByText('Caja contada').closest('.closing-correction-value')!;
    // The three numbers of a corrected figure, together: what was signed, what it reads today and the
    // delta that produced it.
    expect(within(row as HTMLElement).getByText('Bs 6.980,00')).toBeInTheDocument();
    expect(within(row as HTMLElement).getByText('Bs 6.950,00')).toBeInTheDocument();
    expect(within(row as HTMLElement).getByText('− Bs 30,00')).toBeInTheDocument();
    // The accepted correction is legible beside it, with the model's status label and its accounts.
    expect(within(panel).getByText('conté mal el cajón, faltaba plata')).toBeInTheDocument();
    expect(within(panel).getByText('Aceptada')).toBeInTheDocument();
    expect(within(panel).getByText(/Propuesta por/)).toBeInTheDocument();
    expect(within(panel).getByText(/Aceptada por/)).toBeInTheDocument();
    // The rail keeps the identities over the corrected drawer, never over the signed one: it lives
    // on the cash tab, so the drawer is read there, one panel at a time.
    openCashTab();
    expect(within(rail()).getByText('Caja contada').parentElement).toHaveTextContent('Bs 6.950,00');
    expect(within(rail()).getByText('− Bs 65,00')).toBeInTheDocument();
    expect(within(rail()).getByText('Te llevás al Almacén').parentElement).toHaveTextContent('Bs 6.050,00');
  });

  it('opens the wide drawer with every field, focus inside, and closes without writing', async () => {
    const h = server({ status: 'closed' });
    await ready(h);
    await openCorrectionsTab();
    const dialog = await openCorrectionDrawer();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('heading', { name: 'Proponer una corrección' })).toBeInTheDocument();
    // The drawer takes the focus: the reason is the first field the operator writes.
    expect(document.activeElement).toBe(within(dialog).getByLabelText('Motivo de la corrección'));
    expect(within(dialog).getByLabelText('Motivo de la corrección')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Caja contada corregida (Bs)')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Comisión corregida (Bs)')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Fondo que queda corregido (Bs)')).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Contado corregido de Bosch Power R · 110 Ah')).toBeInTheDocument();
    expect(within(dialog).getByRole('region', { name: 'Corrección de la planilla de materiales' }))
      .toBeInTheDocument();
    // Cancel closes without sending and returns focus to the trigger.
    fireEvent.click(cancelCorrection());
    expect(screen.queryByRole('dialog', { name: 'Proponer una corrección' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(proposeCorrection());
    expect(h.posts('/api/closings/1/corrections')).toHaveLength(0);
    // Escape closes the drawer exactly like the shared primitive does.
    await openCorrectionDrawer();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Proponer una corrección' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(proposeCorrection());
    // Backdrop click closes too, and never writes.
    await openCorrectionDrawer();
    fireEvent.click(drawer().parentElement!);
    expect(screen.queryByRole('dialog', { name: 'Proponer una corrección' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(proposeCorrection());
    expect(h.posts('/api/closings/1/corrections')).toHaveLength(0);
  });

  it('updates the review tables live as the correction fields change', async () => {
    const h = server({ status: 'closed' });
    await ready(h);
    await openCorrectionsTab();
    const dialog = await openCorrectionDrawer();
    const review = () => within(dialog)
      .getByRole('table', { name: 'Qué cambiaría en la rendición #1 al proponer la corrección' });
    // The seeded values are the settlement's own: nothing would change yet.
    expect(review().querySelectorAll('tbody tr')).toHaveLength(0);
    fireEvent.change(within(dialog).getByLabelText('Caja contada corregida (Bs)'),
      { target: { value: '6.900,00' } });
    const cashRow = review().querySelector('tbody tr[data-kind="counted_cash"]')!;
    expect(cashRow).toHaveTextContent('Bs 6.980,00');
    expect(cashRow).toHaveTextContent('Bs 6.900,00');
    expect(cashRow).toHaveTextContent('− Bs 80,00');
    fireEvent.change(within(dialog).getByLabelText('Comisión corregida (Bs)'),
      { target: { value: '1.500,00' } });
    expect(review().querySelector('tbody tr[data-kind="commission"]'))
      .toHaveTextContent('Bs 1.500,00');
    fireEvent.change(within(dialog).getByLabelText('Fondo que queda corregido (Bs)'),
      { target: { value: '950,00' } });
    expect(review().querySelector('tbody tr[data-kind="fund"]'))
      .toHaveTextContent('+ Bs 50,00');
    fireEvent.change(within(dialog).getByLabelText('Contado corregido de Bosch Power R · 110 Ah'),
      { target: { value: '8' } });
    const countRow = review().querySelector('tbody tr[data-variant-id="2"]')!;
    expect(countRow).toHaveTextContent('9');
    expect(countRow).toHaveTextContent('8');
    expect(countRow).toHaveTextContent('−1');
    fireEvent.change(within(dialog).getByLabelText('Plomo'), { target: { value: '82,5' } });
    const materialRow = review().querySelector('tbody tr[data-material-key="scrap:3"]')!;
    expect(materialRow).toHaveTextContent('80,200 kg');
    expect(materialRow).toHaveTextContent('82,500 kg');
    expect(materialRow).toHaveTextContent('+ 2,300 kg');
    // Typing a value back to the signed one removes its row live.
    fireEvent.change(within(dialog).getByLabelText('Caja contada corregida (Bs)'),
      { target: { value: '6.980,00' } });
    expect(review().querySelector('tbody tr[data-kind="counted_cash"]')).toBeNull();
  });

  it('will not propose a correction without a reason, and says so inside the drawer', async () => {
    const h = server({ status: 'closed' });
    await ready(h);
    await openCorrectionsTab();
    const dialog = await openCorrectionDrawer();
    fireEvent.change(within(dialog).getByLabelText('Caja contada corregida (Bs)'),
      { target: { value: '6.900,00' } });
    expect(confirmCorrection()).toBeDisabled();
    expect(confirmCorrection()).toHaveAccessibleDescription(/sin motivo no se puede proponer/);
    expect(within(dialog).getByText(/sin motivo no se puede proponer/)).toBeInTheDocument();
    expect(h.posts('/api/closings/1/corrections')).toHaveLength(0);
  });

  it('will not propose a correction that changes no value, and says so inside the drawer', async () => {
    const h = server({ status: 'closed' });
    await ready(h);
    await openCorrectionsTab();
    const dialog = await openCorrectionDrawer();
    fireEvent.change(reason(), { target: { value: 'revisé todo y estaba bien' } });
    expect(confirmCorrection()).toBeDisabled();
    expect(confirmCorrection()).toHaveAccessibleDescription(/al menos un valor/);
    expect(within(dialog).getByText(/al menos un valor/)).toBeInTheDocument();
    expect(h.posts('/api/closings/1/corrections')).toHaveLength(0);
  });

  it('proposes the correction with its reason and only the values that changed, once', async () => {
    const h = server({ status: 'closed' });
    await ready(h);
    await openCorrectionsTab();
    const dialog = await openCorrectionDrawer();
    fireEvent.change(within(dialog).getByLabelText('Caja contada corregida (Bs)'),
      { target: { value: '6.900,00' } });
    fireEvent.change(within(dialog).getByLabelText('Contado corregido de Bosch Power R · 110 Ah'),
      { target: { value: '8' } });
    fireEvent.change(reason(), { target: { value: '  conté mal la caja y una batería  ' } });
    expect(confirmCorrection()).toBeEnabled();
    // The review before sending states the exact change the branch will see.
    const review = within(dialog)
      .getByRole('table', { name: 'Qué cambiaría en la rendición #1 al proponer la corrección' });
    expect(review.querySelector('tbody tr[data-kind="counted_cash"]')!).toHaveTextContent('Bs 6.900,00');
    fireEvent.click(confirmCorrection());
    fireEvent.click(confirmCorrection());
    await waitFor(() => expect(h.posts('/api/closings/1/corrections')).toHaveLength(1));
    // The untouched values are absent, never restated: the fund and the commission are not sent.
    expect(JSON.parse(String(h.posts('/api/closings/1/corrections')[0].init.body))).toEqual({
      reason: 'conté mal la caja y una batería',
      payload: { counted_quantities: [{ variant_id: 2, counted_quantity: 8 }],
        counted_cash: '6900.00' },
    });
    // The drawer closes only after the server accepts, and the panel publishes what waits.
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Proponer una corrección' }))
      .not.toBeInTheDocument());
    expect(await screen.findByText(/Corrección propuesta a la sucursal/)).toBeInTheDocument();
    const panel = corrections();
    expect(within(panel).getByText('conté mal la caja y una batería')).toBeInTheDocument();
    expect(within(panel).getByText('Corrección pendiente')).toBeInTheDocument();
    expect(within(panel).getByText('Todavía no aplicada')).toBeInTheDocument();
    expect(within(panel).getByText('Espera la decisión de la sucursal')).toBeInTheDocument();
  });

  it('keeps a server refusal inside the open drawer and leaves the typed values', async () => {
    const h = server({ status: 'closed', refuseCorrection: { error: 'correction_pending' } });
    await ready(h);
    await openCorrectionsTab();
    const dialog = await openCorrectionDrawer();
    fireEvent.change(within(dialog).getByLabelText('Caja contada corregida (Bs)'),
      { target: { value: '6.900,00' } });
    fireEvent.change(reason(), { target: { value: 'corregir la caja' } });
    fireEvent.click(confirmCorrection());
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'La rendición ya tiene una corrección esperando la decisión de la sucursal.');
    expect(screen.getByRole('dialog', { name: 'Proponer una corrección' })).toBeInTheDocument();
    expect(within(dialog).getByLabelText('Caja contada corregida (Bs)')).toHaveValue('6.900,00');
    expect(within(dialog).getByLabelText('Motivo de la corrección')).toHaveValue('corregir la caja');
    // Cancel closes without trying again.
    fireEvent.click(cancelCorrection());
    expect(screen.queryByRole('dialog', { name: 'Proponer una corrección' })).not.toBeInTheDocument();
    expect(h.posts('/api/closings/1/corrections')).toHaveLength(1);
  });

  it('shows the correction that waits for the branch and refuses a second one', async () => {
    const h = server({ status: 'closed', corrections: [pendingDrawer()] });
    await ready(h);
    // The tab says a correction waits before it is opened, so nothing is hidden behind it (S16).
    expect(await screen.findByRole('tab', { name: /^Correcciones/ }))
      .toHaveTextContent('Corrección pendiente');
    expect(screen.queryByRole('region', { name: 'Correcciones de la rendición' })).not.toBeInTheDocument();
    await openCorrectionsTab();
    const panel = await screen.findByRole('region', { name: 'Correcciones de la rendición' });
    expect(within(panel).getByText('Espera la decisión de la sucursal')).toBeInTheDocument();
    expect(within(panel).getByText('Corrección pendiente')).toBeInTheDocument();
    expect(within(panel).getByText('Todavía no aplicada')).toBeInTheDocument();
    expect(within(panel).getByText('la caja estaba mal contada')).toBeInTheDocument();
    // What it would change is stated before the branch answers, and nothing is applied yet.
    const pendingPreview = within(panel)
      .getByRole('table', { name: 'Qué cambiaría la corrección pendiente' });
    const pendingCash = pendingPreview.querySelector('tbody tr[data-kind="counted_cash"]')!;
    expect(pendingCash).toHaveTextContent('Bs 6.980,00');
    expect(pendingCash).toHaveTextContent('Bs 6.900,00');
    expect(pendingCash).toHaveTextContent('− Bs 80,00');
    expect(within(panel).getByText('Bs 6.900,00')).toBeInTheDocument();
    // One correction waits at a time: there is no second proposal to make.
    expect(within(panel).queryByRole('button', { name: 'Proponer corrección' })).not.toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Proponer una corrección' })).not.toBeInTheDocument();
    // The drawer still reads the signed amount: it is the cash tab that carries the rail.
    openCashTab();
    expect(within(rail()).getByText('Caja contada').parentElement).toHaveTextContent('Bs 6.980,00');
    expect(h.posts('/api/closings/1/corrections')).toHaveLength(0);
  });
});

// The fifth book the closure signs: the material sheet is corrected from the Almacén screen's own
// corrections panel, with one absolute count per line, exactly like the stock sheet (S2, S6).
describe('the material correction of a closed settlement (S2, S6, T8)', () => {
  const corrections = () => screen.getByRole('region', { name: 'Correcciones de la rendición' });
  const drawer = () => screen.getByRole('dialog', { name: 'Proponer una corrección' });
  const materialForm = () => within(drawer())
    .getByRole('region', { name: 'Corrección de la planilla de materiales' });
  const confirmCorrection = () => within(drawer())
    .getByRole('button', { name: 'Enviar corrección a la sucursal' });
  const reason = () => within(drawer()).getByLabelText('Motivo de la corrección');
  async function openCorrectionDrawer() {
    const trigger = within(corrections()).getByRole('button', { name: 'Proponer corrección' });
    trigger.focus();
    fireEvent.click(trigger);
    return screen.findByRole('dialog', { name: 'Proponer una corrección' });
  }

  it('writes one input per line, labelled with the line and seeded with its count (S6)', async () => {
    const h = server({ status: 'closed' });
    await ready(h);
    await openCorrectionsTab();
    await openCorrectionDrawer();
    const form = materialForm();
    expect(within(form).getByRole('heading',
      { name: 'Corrección de la planilla de materiales' })).toBeInTheDocument();
    // The model of a used line and the name of a scrap one, each starting from the count the sheet
    // already carries: the correction is absolute, as the stock one already is (S2).
    expect(within(form).getByLabelText('24F-45')).toHaveValue('6');
    expect(within(form).getByLabelText('31-100')).toHaveValue('8');
    expect(within(form).getByLabelText('Plomo')).toHaveValue('80,200');
    expect(within(form).getAllByRole('textbox')).toHaveLength(7);
    // Nothing was typed, so there is no correction to propose yet.
    expect(confirmCorrection()).toBeDisabled();
    expect(h.posts('/api/closings/1/corrections')).toHaveLength(0);
  });

  it('posts the corrected lines beside the drawer values and nothing that did not change', async () => {
    const h = server({ status: 'closed' });
    await ready(h);
    await openCorrectionsTab();
    await openCorrectionDrawer();
    fireEvent.change(within(materialForm()).getByLabelText('31-100'),
      { target: { value: '7' } });
    fireEvent.change(within(materialForm()).getByLabelText('Plomo'),
      { target: { value: '82,5' } });
    fireEvent.change(within(drawer()).getByLabelText('Caja contada corregida (Bs)'),
      { target: { value: '6.900,00' } });
    fireEvent.change(reason(), { target: { value: '  se pesó mal la chatarra  ' } });
    expect(confirmCorrection()).toBeEnabled();
    fireEvent.click(confirmCorrection());
    await waitFor(() => expect(h.posts('/api/closings/1/corrections')).toHaveLength(1));
    // The two material lines in the sheet's own shape and order, canonical for their unit, beside the
    // drawer value that changed; the commission and the fund are absent because nobody touched them.
    expect(JSON.parse(String(h.posts('/api/closings/1/corrections')[0].init.body))).toEqual({
      reason: 'se pesó mal la chatarra',
      payload: { counted_cash: '6900.00', material_quantities: [
        { kind: 'used', model: '31-100', counted_quantity: '7' },
        { kind: 'scrap', material_id: 3, counted_quantity: '82.500' }] },
    });
    // The settlement is read again, so the panel publishes the correction the server holds: the
    // corrected line under its own row label with the delta it would apply (S3, S6).
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Proponer una corrección' }))
      .not.toBeInTheDocument());
    expect(await screen.findByText(/Corrección propuesta a la sucursal/)).toBeInTheDocument();
    // One row per corrected line, all of them under the row label the branch reads them by (S6).
    expect(within(corrections()).getAllByText('Materiales')).toHaveLength(2);
    expect(within(corrections()).getByText('− 1 unidad')).toBeInTheDocument();
    expect(within(corrections()).getByText('+ 2,300 kg')).toBeInTheDocument();
  });

  it('will not propose a correction that changes no value, nor take a fraction of a unit', async () => {
    const h = server({ status: 'closed' });
    await ready(h);
    await openCorrectionsTab();
    await openCorrectionDrawer();
    const form = materialForm();
    // A battery is not divisible: the cell refuses the keystroke instead of rounding the count.
    fireEvent.change(within(form).getByLabelText('31-100'), { target: { value: '7,5' } });
    expect(within(form).getByLabelText('31-100')).toHaveValue('8');
    // Restating the count the sheet carries is not a correction of it, and the reason alone is not
    // a value either: the button of the screen waits for a real change (S2).
    fireEvent.change(within(form).getByLabelText('Plomo'), { target: { value: '80,2' } });
    fireEvent.change(reason(), { target: { value: 'revisé la planilla y estaba bien' } });
    expect(confirmCorrection()).toBeDisabled();
    expect(confirmCorrection()).toHaveAccessibleDescription(/al menos un valor/);
    expect(h.posts('/api/closings/1/corrections')).toHaveLength(0);
  });
});

// The upward half of S5: the sheet only lists what the cut knew, so the admin has to be able to
// count a battery that exists physically and the system does not have (L38).
describe('a battery the system did not have (S4, S5, T9)', () => {
  const catalogueTrigger = (count: HTMLElement) => within(count)
    .getByRole('button', { name: 'Agregar batería' });
  const catalogueSearchInput = (dialog: HTMLElement) => within(dialog)
    .getByLabelText('Buscar batería o producto');
  const catalogueResults = (dialog: HTMLElement) => within(dialog)
    .getByRole('list', { name: 'Variantes del catálogo para agregar' });
  const cataloguePager = (dialog: HTMLElement) => within(dialog)
    .getByRole('navigation', { name: 'Paginación del catálogo de la sucursal' });
  const closeCatalogue = (dialog: HTMLElement) =>
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cerrar' }));
  const openCatalogue = async () => {
    const count = await sheet();
    const trigger = catalogueTrigger(count);
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Agregar batería' });
    return { count, dialog, trigger };
  };
  const searchCatalogue = async (dialog: HTMLElement, term: string, expectedRows: number) => {
    fireEvent.change(catalogueSearchInput(dialog), { target: { value: term } });
    await waitFor(() => expect(within(dialog).getAllByRole('listitem'))
      .toHaveLength(expectedRows));
    return catalogueResults(dialog);
  };
  const inventoryRequest = (h: ReturnType<typeof server>, page: number, pageSize: number,
    search?: string) => h.calls.some(call => {
    if (!call.url.startsWith('/api/inventory?')) return false;
    const query = new URL(call.url, 'http://localhost').searchParams;
    return query.get('location_id') === '2' && query.get('page') === String(page)
      && query.get('page_size') === String(pageSize)
      && (search === undefined ? query.get('search') === null : query.get('search') === search);
  });

  it('replaces the always-open catalogue block with a trigger that opens the drawer (S10)', async () => {
    const h = server();
    await ready(h);
    const count = await sheet();
    // No inline search or catalogue block remains in the Conteo tab: only the trigger and the hint.
    expect(within(count).queryByLabelText('Buscar en el catálogo de la sucursal'))
      .not.toBeInTheDocument();
    expect(within(count).queryByLabelText('Buscar batería o producto')).not.toBeInTheDocument();
    expect(within(count).queryByRole('list', { name: 'Variantes del catálogo para agregar' }))
      .not.toBeInTheDocument();
    expect(within(count).getByText(closingCatalogueHelp)).toBeInTheDocument();
    const { dialog, trigger } = await openCatalogue();
    expect(trigger).toHaveAttribute('aria-haspopup', 'dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByRole('heading', { name: 'Agregar batería' })).toBeInTheDocument();
    expect(within(dialog).getByText('Sopocachi · catálogo de la sucursal')).toBeInTheDocument();
    // The search is the initial focus and the first read asks for page 1 of the 50-row page.
    expect(catalogueSearchInput(dialog)).toHaveFocus();
    await catalogueResults(dialog);
    expect(inventoryRequest(h, 1, 50)).toBe(true);
    // The total found is visible, both in the result line and in the shared pager.
    expect(within(dialog).getByText(/Mostrando 1–6 coincidencias de 6 en el catálogo/))
      .toBeInTheDocument();
    expect(within(cataloguePager(dialog)).getByText('Mostrando 1–6 de 6 resultados'))
      .toBeInTheDocument();
    // Escape closes the shared drawer and gives focus back to the trigger.
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Agregar batería' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
    // The backdrop closes too, and still never writes.
    fireEvent.click(trigger);
    const reopened = await screen.findByRole('dialog', { name: 'Agregar batería' });
    fireEvent.click(reopened.parentElement!);
    expect(screen.queryByRole('dialog', { name: 'Agregar batería' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });

  it('sends page, page_size and the search term to the paged catalogue and shows the total', async () => {
    const h = server({ catalogueExtra: 120 });
    await ready(h);
    const { dialog } = await openCatalogue();
    const pager = () => cataloguePager(dialog);
    await waitFor(() => expect(within(dialog)
      .getByText(/Mostrando 1–50 coincidencias de 126 en el catálogo/)).toBeInTheDocument());
    expect(within(pager()).getByText('Mostrando 1–50 de 126 resultados')).toBeInTheDocument();
    expect(within(dialog).getByText(/46 disponibles para agregar/)).toBeInTheDocument();
    const size = within(pager()).getByLabelText('Resultados por página');
    expect(within(size).getAllByRole('option').map(option => option.getAttribute('value')))
      .toEqual(['25', '50']);
    expect(size).toHaveValue('50');
    // Page two asks the server for page 2, not another 50 of a truncated list.
    fireEvent.click(within(pager()).getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(within(dialog)
      .getByText(/Mostrando 51–100 coincidencias de 126 en el catálogo/)).toBeInTheDocument());
    expect(inventoryRequest(h, 2, 50)).toBe(true);
    // Changing the page size resets to page 1 and asks for the chosen 25.
    fireEvent.change(size, { target: { value: '25' } });
    await waitFor(() => expect(within(dialog)
      .getByText(/Mostrando 1–25 coincidencias de 126 en el catálogo/)).toBeInTheDocument());
    expect(inventoryRequest(h, 1, 25)).toBe(true);
    // Moving to page 2 and then typing resets to page 1 with the search term on the request.
    fireEvent.click(within(pager()).getByRole('button', { name: 'Siguiente página' }));
    await waitFor(() => expect(within(dialog)
      .getByText(/Mostrando 26–50 coincidencias de 126/)).toBeInTheDocument());
    fireEvent.change(catalogueSearchInput(dialog), { target: { value: 'Willard' } });
    await waitFor(() => expect(within(dialog)
      .getByText(/Mostrando 1–25 coincidencias de 120 en el catálogo/)).toBeInTheDocument());
    expect(inventoryRequest(h, 1, 25, 'Willard')).toBe(true);
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });

  it('adds the first addable option with Enter, keeps the drawer open and flips its state', async () => {
    const h = server();
    await ready(h);
    const { dialog } = await openCatalogue();
    const input = catalogueSearchInput(dialog);
    const results = await searchCatalogue(dialog, 'NS60', 2);
    // The sibling the branch holds is never offered, and the only addition is the other one.
    expect(within(results).getByText('La sucursal ya tiene stock')).toBeInTheDocument();
    expect(within(results).queryByRole('button', { name: 'Agregar Toyo NS60 L · 65 Ah' }))
      .not.toBeInTheDocument();
    fireEvent.keyDown(input, { key: 'Enter' });
    await waitFor(() => expect(within(dialog).getByText('Agregada: Toyo NS60 R · 65 Ah'))
      .toBeInTheDocument());
    // The drawer stays open, the row flips to on the sheet in place and the line appears in Conteo.
    expect(screen.getByRole('dialog', { name: 'Agregar batería' })).toBeInTheDocument();
    const updated = catalogueResults(dialog);
    const addedRow = within(updated).getByText('Toyo NS60 R · 65 Ah').closest('li')!;
    expect(within(addedRow).getByText('Ya está en la planilla')).toBeInTheDocument();
    expect(within(addedRow).queryByRole('button')).not.toBeInTheDocument();
    const count = await sheet();
    const countRow = within(count).getByLabelText('Contado de Toyo NS60 R · 65 Ah').closest('tr')!;
    expect(within(countRow).getByText('Fuera del sistema')).toBeInTheDocument();
    expect(within(countRow).getAllByRole('cell')[1]).toHaveTextContent('—');
    // A second Enter with no addable match says so honestly instead of duplicating.
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(within(dialog).getByText(
      'Ninguna coincidencia disponible para agregar; probá con otra marca o capacidad.'))
      .toBeInTheDocument();
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });

  it('adds several lines by click and closes with Cerrar, keeping the sheet state in place', async () => {
    const h = server();
    await ready(h);
    const { count, dialog, trigger } = await openCatalogue();
    await catalogueResults(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar Toyo NS60 R · 65 Ah' }));
    await waitFor(() => expect(within(dialog).getByText('Agregada: Toyo NS60 R · 65 Ah'))
      .toBeInTheDocument());
    const toyRow = within(catalogueResults(dialog)).getByText('Toyo NS60 R · 65 Ah').closest('li')!;
    expect(within(toyRow).getByText('Ya está en la planilla')).toBeInTheDocument();
    expect(screen.getByRole('dialog', { name: 'Agregar batería' })).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Agregar Agua acidulada · 1 L' }));
    await waitFor(() => expect(within(dialog).getByText('Agregada: Agua acidulada · 1 L'))
      .toBeInTheDocument());
    const waterRow = within(catalogueResults(dialog)).getByText('Agua acidulada · 1 L').closest('li')!;
    expect(within(waterRow).getByText('Ya está en la planilla')).toBeInTheDocument();
    for (const label of ['Toyo NS60 R · 65 Ah', 'Agua acidulada · 1 L']) {
      const row = within(count).getByLabelText(`Contado de ${label}`).closest('tr')!;
      expect(within(row).getByText('Fuera del sistema')).toBeInTheDocument();
    }
    closeCatalogue(dialog);
    expect(screen.queryByRole('dialog', { name: 'Agregar batería' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });

  it('adds it as a row with no expected quantity and sends only what was counted', async () => {
    const h = server();
    const view = await ready(h);
    const { count, dialog } = await openCatalogue();
    const results = await searchCatalogue(dialog, 'NS60', 2);
    fireEvent.click(within(results).getByRole('button', { name: 'Agregar Toyo NS60 R · 65 Ah' }));
    closeCatalogue(dialog);
    const row = within(count).getByLabelText('Contado de Toyo NS60 R · 65 Ah').closest('tr')!;
    // It carries no expected quantity at all, and says why it is different from a sheet row.
    expect(within(row).getAllByRole('cell')[1]).toHaveTextContent('—');
    expect(within(row).getByText('Fuera del sistema')).toBeInTheDocument();
    // The row is a change of the draft and not a line waiting to be counted: what holds the offer
    // back is that it is not saved yet, never a variant the sheet has to cover (S1, S3).
    expect(proposeButton()).toBeDisabled();
    expect(proposeButton()).toHaveAccessibleDescription(/cambios sin guardar/);
    expect(proposeButton()).not.toHaveAccessibleDescription(/por contar/);
    fireEvent.change(within(row).getByLabelText('Contado de Toyo NS60 R · 65 Ah'),
      { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await screen.findByText(/Borrador guardado/);
    // The added row travels like every other row: its variant and its counted quantity, nothing else.
    expect(JSON.parse(String(h.posts('/api/closings/1/count').at(-1)!.init.body)))
      .toEqual({ lines: [{ variant_id: 20, counted_quantity: 4 }] });
    // The row survives the reload of the draft, still outside the system.
    view.unmount();
    await ready(h);
    const reloaded = within(await sheet()).getByLabelText('Contado de Toyo NS60 R · 65 Ah').closest('tr')!;
    expect(within(reloaded).getByText('Fuera del sistema')).toBeInTheDocument();
    expect(within(reloaded).getByLabelText('Contado de Toyo NS60 R · 65 Ah')).toHaveValue('4');
    expect(within(reloaded).getAllByRole('cell')[1]).toHaveTextContent('—');
  });

  it('offers a product of the branch and adds it with its own identity (S3, S4)', async () => {
    const h = server();
    await ready(h);
    const { count, dialog } = await openCatalogue();
    const results = await searchCatalogue(dialog, 'agua', 1);
    // The catalogue read offers the second kind with the identity the sheet will publish of it.
    fireEvent.click(within(results).getByRole('button', { name: 'Agregar Agua acidulada · 1 L' }));
    closeCatalogue(dialog);
    fireEvent.change(within(count).getByLabelText('Contado de Agua acidulada · 1 L'),
      { target: { value: '4' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await screen.findByText(/Borrador guardado/);
    // The added product travels like any other row: its variant and its counted quantity, nothing else.
    expect(JSON.parse(String(h.posts('/api/closings/1/count').at(-1)!.init.body)))
      .toEqual({ lines: [{ variant_id: 40, counted_quantity: 4 }] });
    const reloaded = within(await sheet()).getByLabelText('Contado de Agua acidulada · 1 L').closest('tr')!;
    expect(within(reloaded).getAllByRole('cell')[0]).toHaveTextContent('Agua acidulada');
    expect(within(reloaded).getAllByRole('cell')[1]).toHaveTextContent('—');
    expect(within(reloaded).getByText('Fuera del sistema')).toBeInTheDocument();
  });

  it('never offers a variant the sheet already lists, nor a held one', async () => {
    const h = server();
    await ready(h);
    const { dialog } = await openCatalogue();
    const listed = await searchCatalogue(dialog, 'Bosch', 3);
    expect(within(listed).getAllByText('Ya está en la planilla')).toHaveLength(3);
    expect(within(listed).queryAllByRole('button')).toHaveLength(0);
    const held = await searchCatalogue(dialog, 'NS60', 2);
    expect(within(held).getByText('La sucursal ya tiene stock')).toBeInTheDocument();
    expect(within(held).queryByRole('button', { name: 'Agregar Toyo NS60 L · 65 Ah' }))
      .not.toBeInTheDocument();
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });

  it('shows the loading and empty states of the catalogue', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const h = server();
    const gated = vi.fn<typeof fetch>(async (input, init = {}) => {
      if (String(input).startsWith('/api/inventory?')) await gate;
      return h.fetcher(input as string, init as RequestInit);
    });
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={gated} />);
    await screen.findByRole('heading', { name: /Sopocachi · / });
    const count = await sheet();
    fireEvent.click(catalogueTrigger(count));
    const dialog = await screen.findByRole('dialog', { name: 'Agregar batería' });
    expect(within(dialog).getByText('Consultando el catálogo de la sucursal…')).toBeInTheDocument();
    release();
    await waitFor(() => expect(catalogueResults(dialog)).toBeInTheDocument());
    fireEvent.change(catalogueSearchInput(dialog), { target: { value: 'zzz' } });
    expect(await within(dialog).findByText(closingCatalogueEmpty)).toBeInTheDocument();
    expect(within(dialog).getByText('Sin coincidencias para «zzz».')).toBeInTheDocument();
    expect(within(dialog).queryByRole('list', { name: 'Variantes del catálogo para agregar' }))
      .not.toBeInTheDocument();
    expect(within(cataloguePager(dialog)).getByText('Mostrando 0–0 de 0 resultados'))
      .toBeInTheDocument();
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });

  it('says why the catalogue could not be read and retries in place', async () => {
    let fail = true;
    const h = server();
    const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      const url = String(input);
      if (url.startsWith('/api/inventory?') && fail) {
        return json({ error: 'service_unavailable' }, 503);
      }
      return h.fetcher(input as string, init as RequestInit);
    });
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={fetcher} />);
    await screen.findByRole('heading', { name: /Sopocachi · / });
    const count = await sheet();
    fireEvent.click(catalogueTrigger(count));
    const dialog = await screen.findByRole('dialog', { name: 'Agregar batería' });
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveTextContent(
      'No se pudo consultar el catálogo de la sucursal. Revisá la conexión e intentá de nuevo.');
    // A failed read offers nothing to add, and it never touches the count of the cut.
    expect(within(dialog).queryByRole('list', { name: 'Variantes del catálogo para agregar' }))
      .not.toBeInTheDocument();
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
    fail = false;
    fireEvent.click(within(alert).getByRole('button', { name: 'Reintentar' }));
    await waitFor(() => expect(catalogueResults(dialog)).toBeInTheDocument());
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });

  it('offers the trigger only while the settlement is editable', async () => {
    const h = server({ status: 'proposed' });
    await ready(h);
    const count = await sheet();
    expect(within(count).queryByRole('button', { name: 'Agregar batería' }))
      .not.toBeInTheDocument();
  });

  it('takes the offer back while the added row travels unsaved', async () => {
    const h = server();
    await ready(h);
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '800,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '500,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await waitFor(() => expect(proposeButton()).toBeEnabled());
    const { dialog } = await openCatalogue();
    const results = await searchCatalogue(dialog, 'NS60', 2);
    fireEvent.click(within(results).getByRole('button', { name: 'Agregar Toyo NS60 R · 65 Ah' }));
    closeCatalogue(dialog);
    // The added row is not of the cut, so it is no variant to count: it is an unsaved change.
    expect(proposeButton()).toBeDisabled();
    expect(proposeButton()).toHaveAccessibleDescription(/cambios sin guardar/);
    expect(proposeButton()).not.toHaveAccessibleDescription(/por contar/);
    fireEvent.change(screen.getByLabelText('Contado de Toyo NS60 R · 65 Ah'), { target: { value: '4' } });
    // Counted and unsaved is still not an offer: the closure has no count for it yet.
    expect(proposeButton()).toBeDisabled();
    expect(proposeButton()).toHaveAccessibleDescription(/cambios sin guardar/);
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await waitFor(() => expect(proposeButton()).toBeEnabled());
  });

  it('drops a row that is not saved yet and never one of the cut', async () => {
    const h = server();
    await ready(h);
    const { count, dialog } = await openCatalogue();
    const results = await searchCatalogue(dialog, 'NS60', 2);
    fireEvent.click(within(results).getByRole('button', { name: 'Agregar Toyo NS60 R · 65 Ah' }));
    closeCatalogue(dialog);
    // A line of the cut is never removable: it is the snapshot the closure has to settle.
    const bosch = within(count).getByLabelText('Contado de Bosch Power R · 110 Ah').closest('tr')!;
    expect(within(bosch).queryAllByRole('button')).toHaveLength(0);
    fireEvent.click(within(count).getByRole('button', { name: 'Quitar Toyo NS60 R · 65 Ah del borrador' }));
    expect(within(count).queryByLabelText('Contado de Toyo NS60 R · 65 Ah')).not.toBeInTheDocument();
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });
});

describe('S5 the commission a branch needs to be settled', () => {
  it('blocks the proposal and names where the rate is fixed when the branch has none', async () => {
    const h = server({ commission: null });
    await ready(h);
    // The drawer is stated and saved; the proposal is what the missing rate holds back.
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '6.980,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'), { target: { value: '900,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await waitFor(() => expect(within(actionBar()).getByText(/comisión configurado/)).toBeInTheDocument());

    // The rate the branch lacks is a blocker of the bar, not a refusal after pressing: the button
    // is disabled, the reason is the sentence the panel answers with, and the way to fix it is a
    // link to the screen that writes it.
    expect(proposeButton()).toBeDisabled();
    expect(within(actionBar()).getByText(
      'La sucursal no tiene porcentaje de comisión configurado: sin eso no se puede proponer.')).toBeInTheDocument();
    const link = within(actionBar()).getByRole('link', { name: 'Configurar la comisión de esta sucursal' });
    expect(link).toHaveAttribute('href', '#/administracion/sucursales');
    expect(h.posts('/api/closings/1/propose')).toHaveLength(0);
  });

  it('offers the proposal when the warehouse did fix a rate, with no link and no blocker', async () => {
    const h = server({ commission: '4.50' });
    await ready(h);
    await completeTheSheet();

    expect(proposeButton()).toBeEnabled();
    expect(within(actionBar()).queryByRole('link')).toBeNull();
    expect(within(actionBar()).queryByText(/comisión configurado/)).toBeNull();
  });

  it('renders a live settlement without a rate whose envelope is signed', async () => {
    // The branch holds a live settlement and no configured rate, so the configured read answers the
    // 404 the API maps to `null`. The period spent Bs 120,50 of its empty purchase envelope, so the
    // envelope's expectation is negative — a derived amount that carries its sign (S3, S11) — and
    // the screen reads it instead of going blank over a money figure it cannot format.
    const h = server({ commission: null, bootstrap: true, purchases: '120.50' });
    await ready(h);

    // The document of the live settlement is on screen: the sheet is the one the cut snapshot.
    expect(await sheet()).toBeInTheDocument();
    // A signed expectation is shown with its sign in the head of the balance it belongs to.
    expect(within(balanceStrip()).getByText(/esperado − Bs 120,50/)).toBeInTheDocument();
    // The absence of the rate is named, and the action that needs it is refused with the reason at
    // hand instead of a refusal the warehouse reads after pressing the button.
    expect(within(actionBar()).getByText(
      /La sucursal no tiene porcentaje de comisión configurado: sin eso no se puede proponer\./))
      .toBeInTheDocument();
    expect(proposeButton()).toBeDisabled();
    expect(proposeButton()).toHaveAccessibleDescription(/porcentaje de comisión configurado/);
    expect(within(actionBar()).getByRole('link', { name: 'Configurar la comisión de esta sucursal' }))
      .toHaveAttribute('href', '#/administracion/sucursales');
  });
});

// T4 · S6, S11: the selected settlement's workspace region is the artboard's band, tablist and
// four panels, with the header, badges, keyboard and read-only states the spec names.
describe('T4 the settlement workspace structure (S6, S11)', () => {
  const renderWorkspace = async (h: ReturnType<typeof server>) => {
    render(<ClosingWorkspace csrf={csrf} branches={branches} fetcher={h.fetcher} />);
    await screen.findByRole('heading', { name: /Sopocachi · / });
  };
  const workTabs = () => {
    const list = screen.getByRole('tablist');
    return {
      list,
      tabs: within(list).getAllByRole('tab'),
      conteo: () => within(list).getByRole('tab', { name: /^Conteo de baterías/ }),
      caja: () => within(list).getByRole('tab', { name: /^Caja y fondo/ }),
      materiales: () => within(list).getByRole('tab', { name: /^Materiales/ }),
      correcciones: () => within(list).getByRole('tab', { name: /^Correcciones/ }),
    };
  };

  it('renders the selected header with branch, state, period, last action and honest tags', async () => {
    const h = server({ countSeed: { 3: 13 } });
    await renderWorkspace(h);
    const workspace = screen.getByRole('region', { name: 'Sopocachi · Abierta' });
    expect(within(workspace).getByText(/Período/)).toHaveTextContent('12 ago 2026 → 12 sept 2026');
    expect(within(workspace).getByText(/última acción/)).toHaveTextContent(/12 sept 2026/);
    expect(within(workspace).getByText('Sucursal congelada')).toBeInTheDocument();
    expect(within(workspace).getByText('Abierta')).toBeInTheDocument();
    const tag = within(workspace).getByText('1 con diferencia');
    expect(tag).toHaveClass('warn');
    expect(within(workspace).queryByText(/pendiente/i)).not.toBeInTheDocument();
  });

  it('labels a sheet without count differences as Sin diferencias with a neutral tag', async () => {
    const h = server();
    await renderWorkspace(h);
    const workspace = screen.getByRole('region', { name: 'Sopocachi · Abierta' });
    const tag = within(workspace).getByText('Sin diferencias');
    expect(tag).toHaveClass('closing-tag');
    expect(tag).not.toHaveClass('warn');
  });

  it('offers four clickable band cells that activate their tabs and mark the active one pressed', async () => {
    const h = server({ countSeed: { 3: 13 } });
    await renderWorkspace(h);
    const band = screen.getByRole('group', { name: 'Resumen de la rendición seleccionada' });
    const cells = within(band).getAllByRole('button');
    expect(cells).toHaveLength(4);
    expect(cells[0]).toHaveAccessibleName('Diferencias de conteo: 1');
    expect(cells[0]).toHaveTextContent('Diferencias de conteo');
    expect(cells[0]).toHaveTextContent('1');
    expect(cells[1]).toHaveAccessibleName(/Diferencia de caja/);
    expect(cells[1]).toHaveTextContent('Sin contar');
    expect(cells[2]).toHaveAccessibleName(/Materiales/);
    expect(cells[2]).toHaveTextContent('2 cuentas con diferencia');
    expect(cells[3]).toHaveAccessibleName(/Fondo de compras/);
    expect(cells[3]).toHaveTextContent(/esperado/i);
    expect(cells[0]).toHaveAttribute('aria-pressed', 'true');
    expect(cells[1]).toHaveAttribute('aria-pressed', 'false');
    const { caja, materiales, conteo } = workTabs();
    // Difference of cash and purchase fund both open the Caja y fondo tab.
    fireEvent.click(cells[1]);
    expect(caja()).toHaveAttribute('aria-selected', 'true');
    expect(cells[1]).toHaveAttribute('aria-pressed', 'true');
    expect(cells[3]).toHaveAttribute('aria-pressed', 'true');
    expect(cells[0]).toHaveAttribute('aria-pressed', 'false');
    fireEvent.click(cells[0]);
    expect(conteo()).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(cells[3]);
    expect(caja()).toHaveAttribute('aria-selected', 'true');
    fireEvent.click(cells[2]);
    expect(materiales()).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('region', { name: /^Materiales rendidos/ })).toBeInTheDocument();
    expect(cells[2]).toHaveAttribute('aria-pressed', 'true');
    // Changing tabs writes nothing: the band is navigation over one document.
    expect(h.posts('/api/closings/1/cash')).toHaveLength(0);
    expect(h.posts('/api/closings/1/materials')).toHaveLength(0);
  });

  it('renders a four-tab ARIA tablist with badges and only the selected panel visible', async () => {
    const h = server({ status: 'closed', countSeed: { 2: 8 } });
    await renderWorkspace(h);
    const { tabs, conteo, caja, materiales, correcciones } = workTabs();
    expect(tabs).toHaveLength(4);
    expect(tabs.map(tab => tab.getAttribute('aria-controls'))).toEqual([
      'closing-panel-conteo', 'closing-panel-caja', 'closing-panel-materiales',
      'closing-panel-correcciones']);
    expect(conteo()).toHaveAttribute('aria-selected', 'true');
    expect(conteo()).toHaveAttribute('tabindex', '0');
    expect(conteo()).toHaveTextContent('1 diferencia');
    expect(caja()).toHaveTextContent(/−|Sin contar/);
    expect(materiales()).toHaveTextContent('2 cuentas con diferencia');
    expect(correcciones()).toBeInTheDocument();
    expect(caja()).toHaveAttribute('aria-selected', 'false');
    expect(caja()).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tabpanel', { name: /^Conteo de baterías/ }))
      .toHaveAttribute('id', 'closing-panel-conteo');
    expect(screen.queryByRole('tabpanel', { name: /^Caja y fondo/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /^Materiales rendidos/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Números de la caja' })).not.toBeInTheDocument();
    // Caja y fondo brings the cash rail and the purchase-fund envelope side by side in one panel.
    fireEvent.click(caja());
    expect(caja()).toHaveAttribute('aria-selected', 'true');
    expect(caja()).toHaveAttribute('tabindex', '0');
    expect(conteo()).toHaveAttribute('tabindex', '-1');
    expect(screen.getByRole('tabpanel', { name: /^Caja y fondo/ }))
      .toHaveAttribute('id', 'closing-panel-caja');
    expect(screen.getByRole('complementary', { name: 'Números de la caja' })).toBeInTheDocument();
    expect(screen.getByRole('complementary', { name: 'Números del fondo de compras' }))
      .toBeInTheDocument();
    expect(screen.queryByRole('tabpanel', { name: /^Conteo de baterías/ })).not.toBeInTheDocument();
    fireEvent.click(materiales());
    expect(screen.getByRole('tabpanel', { name: /^Materiales/ }))
      .toHaveAttribute('id', 'closing-panel-materiales');
    expect(screen.getByRole('region', { name: /^Materiales rendidos/ })).toBeInTheDocument();
    expect(screen.queryByRole('complementary', { name: 'Números de la caja' }))
      .not.toBeInTheDocument();
  });

  it('moves tab selection and focus with click, Left/Right/Home/End and wraps only offered tabs', async () => {
    const live = server();
    await renderWorkspace(live);
    const liveTabs = workTabs();
    expect(liveTabs.tabs).toHaveLength(3);
    expect(within(liveTabs.list).queryByRole('tab', { name: /^Correcciones/ }))
      .not.toBeInTheDocument();
    liveTabs.conteo().focus();
    fireEvent.keyDown(liveTabs.list, { key: 'ArrowRight' });
    expect(liveTabs.caja()).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(liveTabs.caja());
    fireEvent.keyDown(liveTabs.list, { key: 'ArrowRight' });
    expect(liveTabs.materiales()).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(liveTabs.list, { key: 'ArrowRight' });
    expect(liveTabs.conteo()).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(liveTabs.list, { key: 'ArrowLeft' });
    expect(liveTabs.materiales()).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(liveTabs.materiales());
    fireEvent.keyDown(liveTabs.list, { key: 'Home' });
    expect(liveTabs.conteo()).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(liveTabs.conteo());
    fireEvent.keyDown(liveTabs.list, { key: 'End' });
    expect(liveTabs.materiales()).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(liveTabs.materiales());
    fireEvent.keyDown(liveTabs.list, { key: 'Enter' });
    expect(liveTabs.materiales()).toHaveAttribute('aria-selected', 'true');
    // A closed settlement offers Correcciones as the fourth tab and the arrows walk it.
    cleanupT4();
    const closed = server({ status: 'closed' });
    await renderWorkspace(closed);
    const closedTabs = workTabs();
    expect(closedTabs.tabs).toHaveLength(4);
    closedTabs.conteo().focus();
    fireEvent.keyDown(closedTabs.list, { key: 'End' });
    expect(closedTabs.correcciones()).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(closedTabs.correcciones());
    fireEvent.keyDown(closedTabs.list, { key: 'ArrowRight' });
    expect(closedTabs.conteo()).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(closedTabs.list, { key: 'ArrowLeft' });
    expect(closedTabs.correcciones()).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(closedTabs.correcciones());
  });

  it('keeps non-editable settlements read-only with their open notice and offered tabs', async () => {
    const proposed = server({ status: 'proposed' });
    await renderWorkspace(proposed);
    const workspace = screen.getByRole('region', { name: 'Sopocachi · Propuesta a la sucursal' });
    expect(within(workspace).getByText('Sucursal congelada')).toBeInTheDocument();
    expect(within(workspace).queryByRole('tab', { name: /^Correcciones/ })).not.toBeInTheDocument();
    fireEvent.click(workTabs().caja());
    expect(screen.getByLabelText('Lo que contaste en la caja')).toBeDisabled();
    expect(screen.getByLabelText('Lo que contaste en el fondo')).toBeDisabled();
    expect(within(actionBar()).getByRole('button', { name: 'Guardar borrador' })).toBeDisabled();
    expect(within(actionBar()).getByRole('button', { name: 'Proponer rendición' })).toBeDisabled();
    cleanupT4();
    const closed = server({ status: 'closed' });
    await renderWorkspace(closed);
    const closedWorkspace = screen.getByRole('region', { name: 'Sopocachi · Cerrada' });
    expect(within(closedWorkspace)
      .getByText(/Mostrando la rendición #1 cerrada/)).toBeInTheDocument();
    expect(within(closedWorkspace).getByRole('button', { name: 'Abrir rendición de cuentas' }))
      .toBeInTheDocument();
    fireEvent.click(workTabs().correcciones());
    expect(await screen.findByRole('region', { name: 'Correcciones de la rendición' }))
      .toBeInTheDocument();
    expect(within(actionBar()).getByRole('button', { name: 'Proponer rendición' })).toBeDisabled();
  });

  it('keeps the sticky action bar with the renamed proposal and the same blocker logic', async () => {
    const h = server();
    await renderWorkspace(h);
    const bar = screen.getByRole('region', { name: 'Acciones de la rendición' });
    expect(within(bar).getByRole('button', { name: 'Guardar borrador' })).toBeInTheDocument();
    const propose = within(bar).getByRole('button', { name: 'Proponer rendición' });
    expect(propose).toBeDisabled();
    expect(propose).toHaveAccessibleDescription(/Falta la caja contada/);
    expect(within(bar).queryByRole('button', { name: 'Proponer a la sucursal' }))
      .not.toBeInTheDocument();
    fireEvent.click(workTabs().caja());
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '6.980,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'),
      { target: { value: '900,00' } });
    fireEvent.click(within(bar).getByRole('button', { name: 'Guardar borrador' }));
    await waitFor(() => expect(propose).toBeEnabled());
    expect(propose).toHaveAccessibleDescription(
      'La rendición se puede proponer: la caja está declarada.');
  });

  it('keeps band and tab badges honest with the live draft and the count differences', async () => {
    const h = server({ countSeed: { 3: 11 } });
    await renderWorkspace(h);
    const band = () => within(screen.getByRole('group',
      { name: 'Resumen de la rendición seleccionada' })).getAllByRole('button');
    expect(band()[0]).toHaveAccessibleName('Diferencias de conteo: 1');
    expect(workTabs().conteo()).toHaveTextContent('1 diferencia');
    fireEvent.click(workTabs().caja());
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '795,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'),
      { target: { value: '700,00' } });
    expect(band()[1]).toHaveTextContent('− Bs 5,00');
    expect(workTabs().caja()).toHaveTextContent('− Bs 5,00');
    // Counting the only differing line to match the system clears the count differences once saved.
    fireEvent.click(workTabs().conteo());
    fireEvent.change(screen.getByLabelText('Contado de Bosch Blue L · 60 Ah'),
      { target: { value: '14' } });
    fireEvent.click(within(actionBar()).getByRole('button', { name: 'Guardar borrador' }));
    await screen.findByText(/Borrador guardado/);
    await waitFor(() => expect(band()[0]).toHaveTextContent('0'));
    expect(band()[0]).toHaveAccessibleName('Diferencias de conteo: 0');
    expect(workTabs().conteo()).toHaveTextContent('0 diferencias');
    expect(within(screen.getByRole('region', { name: 'Sopocachi · Abierta' }))
      .getByText('Sin diferencias')).toBeInTheDocument();
  });
});

describe('T5 the count panel of the selected settlement (S7)', () => {
  const countSearch = (count: HTMLElement) => within(count).getByLabelText('Buscar en la planilla');
  const countBrand = (count: HTMLElement) => within(count).getByLabelText('Marca');
  const countDifferences = (count: HTMLElement) => within(count).getByLabelText('Sólo diferencias');
  const countPager = () => screen.getByRole('navigation', { name: 'Paginación del conteo' });
  const extraLine = (variant_id: number, brand: string, model: string, capacity_ah: string,
    polarity: string, expected_quantity = 5, counted_quantity: number | null = expected_quantity) => ({
    variant_id, catalog_entry_id: variant_id, brand, model, capacity_ah, polarity,
    expected_quantity, counted_quantity, held_in_case_quantity: 0,
  });

  it('orders difference rows first and shows the five columns, the states, the hint and the help',
    async () => {
      const h = server({ countSeed: { 3: 13 } });
      await ready(h);
      const count = await sheet();
      expect(within(count).getAllByRole('columnheader').map(header => header.textContent))
        .toEqual(['Batería', 'Sistema', 'Contado (escribí acá)', 'Diferencia', 'Estado']);
      const inputs = within(count).getAllByLabelText(/^Contado de /);
      expect(inputs.map(input => input.getAttribute('aria-label'))).toEqual([
        'Contado de Bosch Blue L · 60 Ah',
        'Contado de Bosch S4 L · 45 Ah',
        'Contado de Bosch Power R · 110 Ah',
      ]);
      const differenceRow = inputs[0].closest('tr')!;
      expect(differenceRow).toHaveAttribute('data-state', 'diff');
      expect(within(differenceRow).getByText('Diferencia')).toBeInTheDocument();
      expect(within(differenceRow).queryByText('Sin contar')).not.toBeInTheDocument();
      expect(within(count).getByText('Empezá acá: escribí la cantidad y Enter pasa a la siguiente'))
        .toBeInTheDocument();
      expect(within(count).getByText(
        'Escribí sólo las variantes que no coinciden con el sistema: la fila queda marcada como diferencia y al cerrar la existencia queda exactamente igual a lo contado.',
      )).toBeInTheDocument();
      expect(inputs[0]).toHaveAttribute('placeholder', '—');
      expect(inputs[0]).toHaveAttribute('inputmode', 'numeric');
      // No auto-focus steal: the first differing cell waits until the operator goes there.
      expect(inputs[0]).not.toHaveFocus();
      const countedRow = inputs[1].closest('tr')!;
      expect(countedRow).toHaveAttribute('data-state', 'ok');
      expect(within(countedRow).getByText('Coincide')).toBeInTheDocument();
      fireEvent.change(inputs[1], { target: { value: '11' } });
      expect(countedRow).toHaveAttribute('data-state', 'diff');
      expect(within(countedRow).getByText('Diferencia')).toBeInTheDocument();
      expect(within(countedRow).getByText('−1')).toBeInTheDocument();
    });

  it('hides the start hint when the sheet has no difference and shows it when one differs',
    async () => {
      const equal = server();
      await ready(equal);
      const count = await sheet();
      expect(within(count).queryByText(
        'Empezá acá: escribí la cantidad y Enter pasa a la siguiente')).not.toBeInTheDocument();
      expect(within(count).getByLabelText('Contado de Bosch Blue L · 60 Ah')
        .closest('tr')).toHaveAttribute('data-state', 'ok');
      expect(within(count).getAllByText('Coincide')).toHaveLength(3);
      cleanupT4();
      const differing = server({ countSeed: { 2: 8 } });
      await ready(differing);
      const second = await sheet();
      expect(within(second).getByText(
        'Empezá acá: escribí la cantidad y Enter pasa a la siguiente')).toBeInTheDocument();
      const differingRow = within(second).getByLabelText('Contado de Bosch Power R · 110 Ah')
        .closest('tr')!;
      expect(differingRow).toHaveAttribute('data-state', 'diff');
      expect(within(differingRow).getByText('Diferencia')).toBeInTheDocument();
    });

  it('filters by search ignoring case and accents, by brand and by differences', async () => {
    const h = server({ countSeed: { 2: 8 }, extraCountLines: [
      extraLine(101, 'Baterías Ávila', 'Acción 60', '60', 'L', 4, 4),
      extraLine(102, 'TOYO', 'Power 90', '90', 'R', 6, 6),
    ] });
    await ready(h);
    const count = await sheet();
    const search = countSearch(count);
    const brand = countBrand(count);
    expect(within(brand).getAllByRole('option').map(option => option.textContent))
      .toEqual(expect.arrayContaining(['Todas', 'Baterías Ávila', 'Bosch', 'TOYO']));
    expect(within(brand).getAllByRole('option')).toHaveLength(4);
    expect(brand).toHaveValue('');
    const labels = () => within(count).getAllByLabelText(/^Contado de /)
      .map(input => input.getAttribute('aria-label'));
    // Brand select narrows the sheet to the lines of that brand.
    fireEvent.change(brand, { target: { value: 'TOYO' } });
    expect(labels()).toEqual(['Contado de TOYO Power 90 R · 90 Ah']);
    fireEvent.change(brand, { target: { value: '' } });
    // Search matches the brand, model and capacity ignoring case and accents.
    fireEvent.change(search, { target: { value: 'AVILA' } });
    expect(labels()).toEqual(['Contado de Baterías Ávila Acción 60 L · 60 Ah']);
    fireEvent.change(search, { target: { value: 'accion' } });
    expect(labels()).toEqual(['Contado de Baterías Ávila Acción 60 L · 60 Ah']);
    fireEvent.change(search, { target: { value: '110' } });
    expect(labels()).toEqual(['Contado de Bosch Power R · 110 Ah']);
    fireEvent.change(search, { target: { value: '' } });
    // The differences checkbox keeps only the rows whose effective count differs from expected.
    fireEvent.click(countDifferences(count));
    expect(countDifferences(count)).toBeChecked();
    expect(labels()).toEqual(['Contado de Bosch Power R · 110 Ah']);
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });

  it('Ir a la primera diferencia activates the differences filter and focuses the first differing cell',
    async () => {
      const h = server({ countSeed: { 3: 13 } });
      await ready(h);
      const count = await sheet();
      expect(countDifferences(count)).not.toBeChecked();
      expect(within(count).getByLabelText('Contado de Bosch Blue L · 60 Ah')).not.toHaveFocus();
      fireEvent.click(within(count).getByRole('button', { name: 'Ir a la primera diferencia' }));
      expect(countDifferences(count)).toBeChecked();
      expect(within(count).getAllByLabelText(/^Contado de /)).toHaveLength(1);
      expect(within(count).getByLabelText('Contado de Bosch Blue L · 60 Ah')).toHaveFocus();
    });

  it('states honestly when the differences filter has no rows and keeps Limpiar filtros', async () => {
    const h = server();
    await ready(h);
    const count = await sheet();
    fireEvent.click(countDifferences(count));
    expect(within(count).getByText('No hay baterías con diferencia.')).toBeInTheDocument();
    expect(within(count).queryByLabelText(/^Contado de /)).not.toBeInTheDocument();
    fireEvent.click(within(count).getByRole('button', { name: 'Limpiar filtros' }));
    expect(countDifferences(count)).not.toBeChecked();
    expect(within(count).getAllByLabelText(/^Contado de /)).toHaveLength(3);
  });

  it('shows an honest empty state with Limpiar filtros when nothing matches', async () => {
    const h = server();
    await ready(h);
    const count = await sheet();
    fireEvent.change(countSearch(count), { target: { value: 'zzz' } });
    expect(within(count).getByText('Ninguna batería coincide con el filtro.')).toBeInTheDocument();
    expect(within(count).queryByLabelText(/^Contado de /)).not.toBeInTheDocument();
    fireEvent.click(within(count).getByRole('button', { name: 'Limpiar filtros' }));
    expect(countSearch(count)).toHaveValue('');
    expect(within(count).getAllByLabelText(/^Contado de /)).toHaveLength(3);
  });

  it('paginates 25/50/100 over the filtered rows, resets to page one and reports the range',
    async () => {
      const h = server({ extraCountLines: Array.from({ length: 197 }, (_, index) =>
        extraLine(100 + index, 'Willard', `M${100 + index}`, '45', index % 2 === 0 ? 'L' : 'R')) });
      await ready(h);
      const count = await sheet();
      const pager = countPager();
      const rows = () => within(count).getAllByLabelText(/^Contado de /);
      expect(within(pager).getByText('Mostrando 1–25 de 200 baterías')).toBeInTheDocument();
      const size = within(pager).getByLabelText('Baterías por página');
      expect(within(size).getAllByRole('option').map(option => option.getAttribute('value')))
        .toEqual(['25', '50', '100']);
      expect(rows()).toHaveLength(25);
      fireEvent.change(size, { target: { value: '50' } });
      expect(within(pager).getByText('Mostrando 1–50 de 200 baterías')).toBeInTheDocument();
      expect(rows()).toHaveLength(50);
      fireEvent.click(within(pager).getByRole('button', { name: 'Siguiente página' }));
      expect(within(pager).getByText('Mostrando 51–100 de 200 baterías')).toBeInTheDocument();
      expect(within(pager).getByText('2', { selector: '.current-page' })).toBeInTheDocument();
      fireEvent.change(size, { target: { value: '100' } });
      expect(within(pager).getByText('Mostrando 1–100 de 200 baterías')).toBeInTheDocument();
      expect(rows()).toHaveLength(100);
      fireEvent.click(within(pager).getByRole('button', { name: 'Siguiente página' }));
      expect(within(pager).getByText('Mostrando 101–200 de 200 baterías')).toBeInTheDocument();
      fireEvent.change(countSearch(count), { target: { value: 'Willard' } });
      expect(within(pager).getByText('Mostrando 1–100 de 197 baterías')).toBeInTheDocument();
      fireEvent.click(within(pager).getByRole('button', { name: 'Siguiente página' }));
      expect(within(pager).getByText('Mostrando 101–197 de 197 baterías')).toBeInTheDocument();
      fireEvent.change(countBrand(count), { target: { value: 'Willard' } });
      expect(within(pager).getByText('Mostrando 1–100 de 197 baterías')).toBeInTheDocument();
      fireEvent.click(within(pager).getByRole('button', { name: 'Siguiente página' }));
      expect(within(pager).getByText('Mostrando 101–197 de 197 baterías')).toBeInTheDocument();
      fireEvent.click(countDifferences(count));
      expect(within(count).getByText('No hay baterías con diferencia.')).toBeInTheDocument();
      expect(within(pager).getByText('Mostrando 0–0 de 0 baterías')).toBeInTheDocument();
      fireEvent.click(within(count).getByRole('button', { name: 'Limpiar filtros' }));
      expect(countSearch(count)).toHaveValue('');
      expect(countBrand(count)).toHaveValue('');
      expect(countDifferences(count)).not.toBeChecked();
      expect(within(pager).getByText('Mostrando 1–100 de 200 baterías')).toBeInTheDocument();
    });

  it('Enter moves to the next row and Tab is left to the browser', async () => {
    const h = server({ uncounted: 3 });
    await ready(h);
    const count = await sheet();
    const inputs = within(count).getAllByLabelText(/^Contado de /);
    inputs[0].focus();
    expect(fireEvent.keyDown(inputs[0], { key: 'Tab' })).toBe(true);
    expect(inputs[0]).toHaveFocus();
    expect(fireEvent.keyDown(inputs[0], { key: 'Enter' })).toBe(false);
    expect(inputs[1]).toHaveFocus();
    fireEvent.keyDown(inputs[1], { key: 'ArrowDown' });
    expect(inputs[2]).toHaveFocus();
    expect(h.posts('/api/closings/1/count')).toHaveLength(0);
  });

  it('saves a sheet larger than one request in batches of 190 lines per POST /count', async () => {
    const extra = Array.from({ length: 192 }, (_, index) =>
      extraLine(100 + index, 'Willard', `M${100 + index}`, '45', index % 2 === 0 ? 'L' : 'R'));
    const h = server({ extraCountLines: extra });
    await ready(h);
    const count = await sheet();
    const pager = countPager();
    fireEvent.change(within(pager).getByLabelText('Baterías por página'), { target: { value: '100' } });
    const editPage = () => {
      for (const input of within(count).getAllByLabelText(/^Contado de Willard /)) {
        fireEvent.change(input, { target: { value: '7' } });
      }
    };
    editPage();
    expect(within(count).getAllByLabelText(/^Contado de Willard /)).toHaveLength(97);
    fireEvent.click(within(pager).getByRole('button', { name: 'Siguiente página' }));
    expect(within(count).getAllByLabelText(/^Contado de Willard /)).toHaveLength(95);
    editPage();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await waitFor(() => expect(h.posts('/api/closings/1/count')).toHaveLength(2));
    const bodies = h.posts('/api/closings/1/count').map(call =>
      JSON.parse(String(call.init.body)) as { lines: { variant_id: number; counted_quantity: number }[] });
    expect(bodies.map(body => body.lines.length)).toEqual([190, 2]);
    expect(bodies.flatMap(body => body.lines).map(line => line.variant_id))
      .toEqual(extra.map(line => line.variant_id));
    expect(bodies.flatMap(body => body.lines).every(line => line.counted_quantity === 7)).toBe(true);
  }, 15000);
});

// T6 · S8: the Caja y fondo panel adopts the artboard's two side-by-side panels, the visible
// money inputs with their Bs prefix, the calculated tags and the live difference, bound and
// amount the warehouse takes.
describe('T6 the cash and purchase-fund panels (S8)', () => {
  const openCash = () => fireEvent.click(cashTab());
  const cajaPanel = () => screen.getByRole('region', { name: 'Caja del período' });
  const fondoPanel = () => screen.getByRole('region', { name: 'Fondo de compras' });
  const expense = (id: number, amount: string, description: string) => ({
    id, branch_location_id: 2, kind: 'gasto', amount, description,
    occurred_at: '2026-09-12T10:00:00Z', created_by_account_id: 2, corrects_id: null,
    category_id: 1, category_label: 'Limpieza', evidence: null,
  });

  it('shows the two panels, their notes, ledger lines, editable fields and calculated marks',
    async () => {
      const h = server({ expenses: [expense(7, '100.00', 'Detergente'), expense(8, '20.00', 'Trapos')] });
      await ready(h);
      openCash();
      const caja = cajaPanel();
      const fondo = fondoPanel();
      expect(within(caja).getByRole('heading', { name: 'Caja del período' })).toBeInTheDocument();
      expect(within(caja).getByText('Caja operativa de Sopocachi')).toBeInTheDocument();
      expect(within(fondo).getByRole('heading', { name: 'Fondo de compras' })).toBeInTheDocument();
      expect(within(fondo).getByText('Segundo sobre de la sucursal')).toBeInTheDocument();
      expect(within(caja).getByText(/Las líneas con/)).toHaveTextContent(
        'Las líneas con calculado salen del sistema; los campos con borde los escribís vos.');
      expect(within(fondo).getByText(/lo calcula el sistema/)).toHaveTextContent(
        'El Fondo esperado lo calcula el sistema; lo contado y lo que dejás los escribís vos.');
      // Ledger lines of the drawer and its expenses count.
      expect(within(caja).getByText('Fondo heredado (apertura)').parentElement).toHaveTextContent('Bs 800,00');
      expect(within(caja).getByText('Ventas en efectivo').parentElement).toHaveTextContent('Bs 0,00');
      const expenseRow = within(caja).getAllByText('Gastos del período')
        .find(element => element.tagName === 'DT')!;
      expect(expenseRow).toHaveTextContent('(2)');
      expect(expenseRow.parentElement).toHaveTextContent('Bs 0,00');
      expect(within(caja).getByText('Caja esperada').closest('dt')).toHaveTextContent('calculado');
      expect(within(caja).getByText('Caja esperada').parentElement).toHaveTextContent('Bs 800,00');
      // Editable money inputs, labels connected, observation and Bs prefix outside the control.
      const counted = screen.getByLabelText('Lo que contaste en la caja');
      expect(counted).toHaveAttribute('placeholder', '—');
      expect(counted.closest('.closing-money-input')).toHaveTextContent('Bs');
      expect(screen.getByLabelText('Monto que dejás en la caja (Bs)')).toBeInTheDocument();
      expect(screen.getByLabelText('Aporte del Almacén (Bs)')).toBeInTheDocument();
      expect(screen.getByLabelText('Observación del cierre')).toBeInTheDocument();
      expect(screen.getByLabelText('Lo que contaste en el fondo')).toBeInTheDocument();
      expect(screen.getByLabelText('Lo que dejás en el fondo')).toBeInTheDocument();
      expect(within(caja).getByText(/Ese monto abre la caja del período siguiente\./))
        .toBeInTheDocument();
      expect(within(caja).getByText(/Plata que ponés en la caja/)).toHaveTextContent(
        /suma a la caja y no es venta ni comisión/);
      // Every derived figure carries its accessible calculated mark.
      expect(within(caja).getByText('Diferencia').closest('small')).toHaveTextContent('calculado');
      expect(within(caja).getByText('Te llevás al Almacén').closest('dt'))
        .toHaveTextContent('calculado');
      expect(within(caja).getByText('Comisión del período').closest('dt, h2, h4'))
        .toHaveTextContent('calculado');
      expect(within(caja).getByText('Electrónico fuera de caja').closest('h4'))
        .toHaveTextContent('calculado');
      expect(within(fondo).getByText('Saldo heredado').parentElement).toHaveTextContent('Bs 2.000,00');
      expect(within(fondo).getByText('Compras del período').parentElement)
        .toHaveTextContent('Bs 1.621,00');
      const expected = within(fondo).getAllByText('Fondo esperado')
        .find(element => element.tagName === 'DT')!;
      expect(expected).toHaveTextContent('calculado');
    });

  it('updates the difference, the amount the warehouse takes and the bound live as values change',
    async () => {
      const h = server();
      await ready(h);
      openCash();
      const caja = cajaPanel();
      const counted = screen.getByLabelText('Lo que contaste en la caja');
      const contribution = screen.getByLabelText('Aporte del Almacén (Bs)');
      const leave = screen.getByLabelText('Monto que dejás en la caja (Bs)');
      fireEvent.change(counted, { target: { value: '795,00' } });
      expect(within(caja).getByText('− Bs 5,00')).toBeInTheDocument();
      expect(within(caja).getByText('Faltante')).toBeInTheDocument();
      expect(within(caja).getByText(/Hasta Bs/)).toHaveTextContent(
        'Hasta Bs 795,00 (lo contaste en la caja)');
      fireEvent.change(counted, { target: { value: '6.980,00' } });
      fireEvent.change(contribution, { target: { value: '500,00' } });
      expect(within(caja).getByText(/Hasta Bs/)).toHaveTextContent(
        'Hasta Bs 7.480,00 (lo contaste en la caja + aporte del Almacén)');
      expect(within(caja).getByText('+ Bs 6.180,00')).toBeInTheDocument();
      expect(within(caja).getByText('Sobrante')).toBeInTheDocument();
      fireEvent.change(leave, { target: { value: '1.000,00' } });
      expect(within(caja).getByText('Te llevás al Almacén').closest('dt')!.parentElement)
        .toHaveTextContent('Bs 6.480,00');
      // It is only a live reading: nothing left the screen yet.
      expect(h.posts('/api/closings/1/cash')).toHaveLength(0);
    });

  it('shows the exceed error inside the panel and keeps the proposal blocked', async () => {
    const h = server({ bootstrap: true });
    await ready(h);
    openCash();
    const caja = cajaPanel();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '0,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'),
      { target: { value: '500,00' } });
    expect(within(caja).getByRole('alert')).toHaveTextContent(
      'El fondo supera la caja contada más el aporte en Bs 500,00.');
    expect(within(caja).getByText(/Hasta Bs/)).toHaveTextContent(
      'Hasta Bs 0,00 (lo contaste en la caja)');
    expect(proposeButton()).toBeDisabled();
    expect(proposeButton()).toHaveAccessibleDescription(
      /El fondo supera la caja contada más el aporte en Bs 500,00/);
  });

  it('updates the purchase-fund difference with its two editable money fields', async () => {
    const h = server();
    await ready(h);
    openCash();
    const fondo = fondoPanel();
    const counted = screen.getByLabelText('Lo que contaste en el fondo');
    const cash = screen.getByLabelText('Lo que dejás en el fondo');
    fireEvent.change(counted, { target: { value: '375,00' } });
    expect(within(fondo).getByText('− Bs 4,00')).toBeInTheDocument();
    expect(within(fondo).getByText('Faltante')).toBeInTheDocument();
    fireEvent.change(counted, { target: { value: '400,00' } });
    expect(within(fondo).getByText('+ Bs 21,00')).toBeInTheDocument();
    expect(within(fondo).getByText('Sobrante')).toBeInTheDocument();
    fireEvent.change(cash, { target: { value: '1.500,00' } });
    expect(cash).toHaveValue('1.500,00');
  });

  it('sends the exact cash payload keys from the visible fields', async () => {
    const h = server();
    await ready(h);
    openCash();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'),
      { target: { value: '6.980,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'),
      { target: { value: '900,00' } });
    fireEvent.change(screen.getByLabelText('Observación del cierre'),
      { target: { value: 'cierre sin novedad' } });
    fireEvent.change(screen.getByLabelText('Lo que contaste en el fondo'),
      { target: { value: '375,00' } });
    fireEvent.change(screen.getByLabelText('Lo que dejás en el fondo'),
      { target: { value: '1.500,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await screen.findByText(/Borrador guardado/);
    expect(JSON.parse(String(h.posts('/api/closings/1/cash')[0].init.body))).toEqual({
      counted_cash: '6980.00', contributed_cash: '0.00', closing_cash: '900.00',
      observation: 'cierre sin novedad', purchase_fund_counted: '375.00',
      purchase_fund_cash: '1500.00' });
  });

  it('renders the read-only states with the money fields disabled', async () => {
    const h = server({ status: 'proposed' });
    await ready(h);
    openCash();
    for (const [label, value] of [
      ['Lo que contaste en la caja', '6.980,00'],
      ['Monto que dejás en la caja (Bs)', '900,00'],
      ['Aporte del Almacén (Bs)', '0,00'],
      ['Observación del cierre', ''],
      ['Lo que contaste en el fondo', '375,00'],
      ['Lo que dejás en el fondo', '1.500,00'],
    ] as const) {
      const field = screen.getByLabelText(label);
      expect(field).toBeDisabled();
      expect(field).toHaveValue(value);
    }
    expect(proposeButton()).toBeDisabled();
    expect(proposeButton()).toHaveAccessibleDescription(/decisión de la sucursal/);
  });
});

// T10 · S10(c)(d), S6: the two confirmation modals (propose and discard unsaved work) and the
// read-only summary notice of the proposed and closed views. All assertions go through the screen.
describe('T10 confirmation modals and read-only states (S10, S6)', () => {
  const secondOpenRow = () => boardRowFixture({
    id: 2, branch_location_id: 3, branch_name: 'Miraflores', status: 'open',
    period_start: '2026-07-12T18:00:00Z', cut_at: '2026-08-12T18:30:00Z',
  });
  const secondOpenDocument = () => closingDocument({
    id: 2, branch_location_id: 3, branch_name: 'Miraflores', status: 'open',
    period_start: '2026-07-12T18:00:00Z', cut_at: '2026-08-12T18:30:00Z',
  });
  const openBoardRows = () => [
    boardRowFixture({ id: 1, branch_location_id: 2, branch_name: 'Sopocachi', status: 'open' }),
    secondOpenRow(),
  ];

  it('opens the proposal modal with the honest summary of what will be proposed', async () => {
    const h = server({ purchaseCounted: '375.00', purchaseCash: '1500.00' });
    await ready(h);
    fireEvent.change(screen.getByLabelText('Contado de Bosch S4 L · 45 Ah'),
      { target: { value: '11' } });
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '795,00' } });
    fireEvent.change(screen.getByLabelText('Monto que dejás en la caja (Bs)'),
      { target: { value: '700,00' } });
    fireEvent.change(screen.getByLabelText('Lo que contaste en el fondo'),
      { target: { value: '375,00' } });
    fireEvent.change(screen.getByLabelText('Lo que dejás en el fondo'),
      { target: { value: '1.500,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar borrador' }));
    await waitFor(() => expect(proposeButton()).toBeEnabled());
    const dialog = await openProposeDialog();
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(within(dialog).getByText('Sucursal').parentElement).toHaveTextContent('Sopocachi');
    expect(within(dialog).getByText('Período').parentElement)
      .toHaveTextContent('12 ago 2026 → 12 sept 2026');
    expect(within(dialog).getByText('Contada').parentElement).toHaveTextContent('Bs 795,00');
    expect(within(dialog).getByText('Diferencia').parentElement)
      .toHaveTextContent(/Faltante/);
    expect(within(dialog).getByText('Diferencia').parentElement)
      .toHaveTextContent('− Bs 5,00');
    expect(within(dialog).getByText('Lo que dejás en la caja').parentElement)
      .toHaveTextContent('Bs 700,00');
    expect(within(dialog).getByText('Aporte del Almacén').parentElement)
      .toHaveTextContent('Bs 0,00');
    expect(within(dialog).getByText('Te llevás al Almacén').parentElement)
      .toHaveTextContent('Bs 95,00');
    expect(within(dialog).getByText('Diferencias de conteo').parentElement)
      .toHaveTextContent('1 diferencia');
    expect(within(dialog).queryByText('Pendientes')).not.toBeInTheDocument();
    // The two secondary accounts only appear when they carry a difference to report.
    expect(within(dialog).getByRole('heading', { name: 'Fondo de compras' })).toBeInTheDocument();
    expect(within(dialog).getByText(/− Bs 4,00/)).toBeInTheDocument();
    expect(within(dialog).getByRole('heading', { name: 'Materiales' })).toBeInTheDocument();
    expect(within(dialog).getByText(/2 cuentas con diferencia/)).toBeInTheDocument();
    expect(within(dialog).getByText(/26 usadas y 104,450 kg/)).toBeInTheDocument();
    expect(within(dialog).getByText(/no se editan desde el Almacén mientras la sucursal decide/))
      .toBeInTheDocument();
    expect(h.posts('/api/closings/1/propose')).toHaveLength(0);
  });

  it('omits fund and material sections from the proposal modal when they have no difference', async () => {
    const h = server({ materials: 'empty' });
    await ready(h);
    await completeTheSheet();
    const dialog = await openProposeDialog();
    expect(within(dialog).queryByRole('heading', { name: 'Fondo de compras' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('heading', { name: 'Materiales' })).not.toBeInTheDocument();
    expect(within(dialog).getByText('Diferencias de conteo').parentElement)
      .toHaveTextContent('0 diferencias');
    expect(within(dialog).queryByText('Pendientes')).not.toBeInTheDocument();
  });

  it('closes the proposal modal with Cancelar or Esc without calling and returns focus', async () => {
    const h = server();
    await ready(h);
    await completeTheSheet();
    const trigger = proposeButton();
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'Proponer rendición' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancelar' }));
    expect(screen.queryByRole('dialog', { name: 'Proponer rendición' })).not.toBeInTheDocument();
    expect(h.posts('/api/closings/1/propose')).toHaveLength(0);
    expect(document.activeElement).toBe(trigger);
    await openProposeDialog();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Proponer rendición' })).not.toBeInTheDocument();
    expect(h.posts('/api/closings/1/propose')).toHaveLength(0);
    expect(document.activeElement).toBe(trigger);
  });

  it('sends exactly one propose request with an empty body on confirm and closes the modal', async () => {
    const h = server();
    await ready(h);
    await completeTheSheet();
    await openProposeDialog();
    expect(h.posts('/api/closings/1/propose')).toHaveLength(0);
    fireEvent.click(within(proposeDialog()).getByRole('button', { name: 'Proponer rendición' }));
    await waitFor(() => expect(h.posts('/api/closings/1/propose')).toHaveLength(1));
    expect(h.posts('/api/closings/1/propose')[0].init.body).toBeUndefined();
    expect(screen.queryByRole('dialog', { name: 'Proponer rendición' })).not.toBeInTheDocument();
    expect(await screen.findByText(/espera su aceptación o su rechazo/)).toBeInTheDocument();
    expect(h.posts('/api/closings/1/propose')).toHaveLength(1);
  });

  it('never opens the proposal modal when the button is blocked by the existing gate', async () => {
    const h = server();
    await ready(h);
    const trigger = proposeButton();
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAccessibleDescription(/Falta la caja contada/);
    fireEvent.click(trigger);
    expect(screen.queryByRole('dialog', { name: 'Proponer rendición' })).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '795,00' } });
    expect(trigger).toBeDisabled();
    expect(trigger).toHaveAccessibleDescription(/cambios sin guardar/);
    fireEvent.click(trigger);
    expect(screen.queryByRole('dialog', { name: 'Proponer rendición' })).not.toBeInTheDocument();
    expect(h.posts('/api/closings/1/propose')).toHaveLength(0);
  });

  it('asks before switching rows with unsaved count work; Seguir editando and Esc keep the draft', async () => {
    const h = server({ boardRows: openBoardRows(), documents: { 2: secondOpenDocument() } });
    await ready(h);
    const blue = within(await sheet()).getByLabelText('Contado de Bosch Blue L · 60 Ah');
    fireEvent.change(blue, { target: { value: '13' } });
    const miraflores = screen.getByRole('button', { name: 'Abrir rendición de Miraflores' });
    miraflores.focus();
    fireEvent.click(miraflores);
    const dialog = await screen.findByRole('dialog', { name: 'Descartar cambios' });
    expect(dialog).toHaveTextContent(/cambios sin guardar/i);
    expect(dialog).toHaveTextContent(/Sopocachi/);
    expect(h.calls.filter(call => call.url === '/api/closings/2')).toHaveLength(0);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));
    expect(screen.queryByRole('dialog', { name: 'Descartar cambios' })).not.toBeInTheDocument();
    expect(document.activeElement).toBe(miraflores);
    expect(screen.getByRole('heading', { name: 'Sopocachi · Abierta' })).toBeInTheDocument();
    expect(within(await sheet()).getByLabelText('Contado de Bosch Blue L · 60 Ah')).toHaveValue('13');
    expect(h.calls.filter(call => call.url === '/api/closings/2')).toHaveLength(0);
    // Escape closes the prompt the same way and never discards the typed count.
    fireEvent.click(miraflores);
    await screen.findByRole('dialog', { name: 'Descartar cambios' });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Descartar cambios' })).not.toBeInTheDocument();
    expect(within(await sheet()).getByLabelText('Contado de Bosch Blue L · 60 Ah')).toHaveValue('13');
    expect(h.calls.filter(call => call.url === '/api/closings/2')).toHaveLength(0);
    // Discarding drops the dirty draft and continues to the chosen row.
    fireEvent.click(miraflores);
    const confirming = await screen.findByRole('dialog', { name: 'Descartar cambios' });
    fireEvent.click(within(confirming).getByRole('button', { name: 'Descartar cambios' }));
    await screen.findByRole('heading', { name: 'Miraflores · Abierta' });
    expect(h.calls.filter(call => call.url === '/api/closings/2')).toHaveLength(1);
    expect(screen.queryByRole('dialog', { name: 'Descartar cambios' })).not.toBeInTheDocument();
    expect(proposeButton()).toHaveAccessibleDescription(/Falta la caja contada/);
    expect(proposeButton()).not.toHaveAccessibleDescription(/cambios sin guardar/);
  });

  it('asks before switching when the cash draft is dirty, and switches clean without a prompt', async () => {
    const h = server({ boardRows: openBoardRows(), documents: { 2: secondOpenDocument() } });
    await ready(h);
    const miraflores = screen.getByRole('button', { name: 'Abrir rendición de Miraflores' });
    // A clean settlement switches immediately, as it always did.
    fireEvent.click(miraflores);
    await screen.findByRole('heading', { name: 'Miraflores · Abierta' });
    expect(screen.queryByRole('dialog', { name: 'Descartar cambios' })).not.toBeInTheDocument();
    // Return to Sopocachi and dirty its cash draft: now the switch waits for confirmation.
    fireEvent.click(screen.getByRole('button', { name: 'Abrir rendición de Sopocachi' }));
    await screen.findByRole('heading', { name: 'Sopocachi · Abierta' });
    fireEvent.change(screen.getByLabelText('Lo que contaste en la caja'), { target: { value: '795,00' } });
    fireEvent.click(miraflores);
    const dialog = await screen.findByRole('dialog', { name: 'Descartar cambios' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));
    expect(screen.getByLabelText('Lo que contaste en la caja')).toHaveValue('795,00');
    expect(screen.getByRole('heading', { name: 'Sopocachi · Abierta' })).toBeInTheDocument();
    fireEvent.click(miraflores);
    const confirming = await screen.findByRole('dialog', { name: 'Descartar cambios' });
    fireEvent.click(within(confirming).getByRole('button', { name: 'Descartar cambios' }));
    await screen.findByRole('heading', { name: 'Miraflores · Abierta' });
  });

  it('asks before switching when only the purchase-fund draft is dirty', async () => {
    const h = server({ boardRows: openBoardRows(), documents: { 2: secondOpenDocument() } });
    await ready(h);
    openCashTab();
    fireEvent.change(screen.getByLabelText('Lo que dejás en el fondo'),
      { target: { value: '100,00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Abrir rendición de Miraflores' }));
    const dialog = await screen.findByRole('dialog', { name: 'Descartar cambios' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));
    expect(screen.getByLabelText('Lo que dejás en el fondo')).toHaveValue('100,00');
    expect(screen.getByRole('heading', { name: 'Sopocachi · Abierta' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Abrir rendición de Miraflores' }));
    const confirming = await screen.findByRole('dialog', { name: 'Descartar cambios' });
    fireEvent.click(within(confirming).getByRole('button', { name: 'Descartar cambios' }));
    await screen.findByRole('heading', { name: 'Miraflores · Abierta' });
  });

  it('asks before switching when only the material draft is dirty', async () => {
    const h = server({ boardRows: openBoardRows(), documents: { 2: secondOpenDocument() } });
    await ready(h);
    openScrapTab();
    const used = screen.getByLabelText('Contadas de 31-100');
    fireEvent.change(used, { target: { value: '7' } });
    fireEvent.click(screen.getByRole('button', { name: 'Abrir rendición de Miraflores' }));
    const dialog = await screen.findByRole('dialog', { name: 'Descartar cambios' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));
    expect(screen.getByLabelText('Contadas de 31-100')).toHaveValue('7');
    fireEvent.click(screen.getByRole('button', { name: 'Abrir rendición de Miraflores' }));
    const confirming = await screen.findByRole('dialog', { name: 'Descartar cambios' });
    fireEvent.click(within(confirming).getByRole('button', { name: 'Descartar cambios' }));
    await screen.findByRole('heading', { name: 'Miraflores · Abierta' });
  });

  it('asks before switching when only the closed correction draft is dirty, then closes its drawer', async () => {
    const rows = [
      boardRowFixture({ id: 1, branch_location_id: 2, branch_name: 'Sopocachi', status: 'closed',
        closed_at: '2026-09-12T18:31:00Z' }),
      boardRowFixture({ id: 2, branch_location_id: 3, branch_name: 'Miraflores', status: 'closed',
        cut_at: '2026-09-11T18:30:00Z', closed_at: '2026-09-11T18:31:00Z' }),
    ];
    const h = server({ status: 'closed', boardRows: rows,
      documents: { 2: documentForBoardRow(rows[1]) } });
    await ready(h);
    await openCorrectionsTab();
    fireEvent.click(screen.getByRole('button', { name: 'Proponer corrección' }));
    fireEvent.change(await screen.findByLabelText('Motivo de la corrección'),
      { target: { value: 'ajuste de prueba' } });
    const miraflores = screen.getByRole('button', { name: 'Abrir rendición de Miraflores' });
    fireEvent.click(miraflores);
    const dialog = await screen.findByRole('dialog', { name: 'Descartar cambios' });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));
    expect(screen.getByLabelText('Motivo de la corrección')).toHaveValue('ajuste de prueba');
    expect(screen.getByRole('heading', { name: 'Sopocachi · Cerrada' })).toBeInTheDocument();
    expect(h.calls.filter(call => call.url === '/api/closings/2')).toHaveLength(0);
    fireEvent.click(miraflores);
    const confirming = await screen.findByRole('dialog', { name: 'Descartar cambios' });
    fireEvent.click(within(confirming).getByRole('button', { name: 'Descartar cambios' }));
    await screen.findByRole('heading', { name: 'Miraflores · Cerrada' });
    expect(screen.queryByRole('dialog', { name: 'Proponer una corrección' })).not.toBeInTheDocument();
    expect(h.calls.filter(call => call.url === '/api/closings/2')).toHaveLength(1);
  });

  it('asks before opening another rendition from the branch control', async () => {
    const h = server();
    await ready(h);
    fireEvent.change(within(await sheet()).getByLabelText('Contado de Bosch Blue L · 60 Ah'),
      { target: { value: '13' } });
    const historyCalls = () => h.calls.filter(call => call.url.startsWith('/api/closings?'));
    const before = historyCalls().length;
    fireEvent.change(screen.getByLabelText('Nueva rendición por sucursal'), { target: { value: '3' } });
    fireEvent.click(screen.getByRole('button', { name: 'Abrir rendición' }));
    const dialog = await screen.findByRole('dialog', { name: 'Descartar cambios' });
    expect(historyCalls()).toHaveLength(before);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Seguir editando' }));
    expect(within(await sheet()).getByLabelText('Contado de Bosch Blue L · 60 Ah')).toHaveValue('13');
    expect(historyCalls()).toHaveLength(before);
    fireEvent.click(screen.getByRole('button', { name: 'Abrir rendición' }));
    const confirming = await screen.findByRole('dialog', { name: 'Descartar cambios' });
    fireEvent.click(within(confirming).getByRole('button', { name: 'Descartar cambios' }));
    await waitFor(() => expect(historyCalls().length).toBeGreaterThan(before));
  });

  it('keeps proposed and closed views read-only with a clear notice, their offered tabs and no dead end', async () => {
    const proposed = server({ status: 'proposed' });
    await ready(proposed);
    const proposedWorkspace = screen.getByRole('region', { name: 'Sopocachi · Propuesta a la sucursal' });
    expect(within(proposedWorkspace).getByText(/no admite edición desde el Almacén/i))
      .toBeInTheDocument();
    expect(within(proposedWorkspace).getByText(/La sucursal decide si la acepta o la rechaza con motivo/))
      .toBeInTheDocument();
    expect(within(tabList()).queryByRole('tab', { name: /^Correcciones/ })).not.toBeInTheDocument();
    expect(within(proposedWorkspace).getByRole('group',
      { name: 'Resumen de la rendición seleccionada' })).toBeInTheDocument();
    fireEvent.click(within(tabList()).getByRole('tab', { name: /^Caja y fondo/ }));
    expect(screen.getByLabelText('Lo que contaste en la caja')).toBeDisabled();
    expect(within(actionBar()).getByRole('button', { name: 'Guardar borrador' })).toBeDisabled();
    expect(within(actionBar()).getByRole('button', { name: 'Proponer rendición' })).toBeDisabled();
    cleanupT4();

    const closed = server({ status: 'closed' });
    await ready(closed);
    const closedWorkspace = screen.getByRole('region', { name: 'Sopocachi · Cerrada' });
    expect(within(closedWorkspace).getByText(/Mostrando la rendición #1 cerrada/))
      .toBeInTheDocument();
    expect(within(closedWorkspace).getByText(/no se reabre, se corrige con aprobación/))
      .toBeInTheDocument();
    expect(within(closedWorkspace).getByRole('button', { name: 'Abrir rendición de cuentas' }))
      .toBeInTheDocument();
    expect(within(tabList()).getByRole('tab', { name: /^Correcciones/ })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Ver el acta/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Ver el acta/i })).not.toBeInTheDocument();
    fireEvent.click(within(tabList()).getByRole('tab', { name: /^Correcciones/ }));
    expect(await screen.findByRole('region', { name: 'Correcciones de la rendición' }))
      .toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Proponer corrección' })).toBeInTheDocument();
    expect(within(actionBar()).getByRole('button', { name: 'Guardar borrador' })).toBeDisabled();
    expect(within(actionBar()).getByRole('button', { name: 'Proponer rendición' })).toBeDisabled();
  });
});

// T11 · S11: the narrow screen and the accessibility audit: one coherent heading outline across
// every tab, derived marks, the tablist's roving tabindex and the table semantics the narrow
// card layout keeps. jsdom cannot run the media query; T12 proves the 390px geometry in a browser.
describe('T11 narrow layout and accessibility (S11)', () => {
  const headingSequence = () => {
    const headings = screen.getAllByRole('heading');
    return headings.map(heading => ({ heading, level: Number(heading.tagName.slice(1)) }));
  };

  const expectCoherentOutline = () => {
    const headings = headingSequence();
    expect(headings[0].level).toBe(1);
    expect(headings.filter(entry => entry.level === 1)).toHaveLength(1);
    // Only the page itself and the two top-level sections sit at h2; panels and subsections use
    // h3/h4 so an h3 panel can never wrap an h2 group heading.
    expect(headings.filter(entry => entry.level === 2)
      .map(entry => entry.heading.textContent?.trim()))
      .toEqual(['Rendiciones por sucursal', 'Sopocachi · Cerrada']);
    expect(headings.every(entry => entry.level >= 3 || entry.heading.tagName === 'H1'
      || entry.heading.tagName === 'H2')).toBe(true);
    for (let index = 1; index < headings.length; index++) {
      expect(headings[index].level, headings[index].heading.textContent ?? '')
        .toBeLessThanOrEqual(headings[index - 1].level + 1);
    }
    return headings.map(entry => entry.level);
  };

  it('keeps one coherent heading outline with no skipped level across every offered tab', async () => {
    const h = server({ status: 'closed' });
    await ready(h);
    const tabOrder = [
      { name: 'Conteo de baterías', tab: () => within(tabList()).getByRole('tab', { name: /^Conteo de baterías/ }) },
      { name: 'Caja y fondo', tab: cashTab },
      { name: 'Materiales', tab: materialsTab },
      { name: 'Correcciones', tab: correctionsTab },
    ];
    for (const entry of tabOrder) {
      fireEvent.click(entry.tab());
      const levels = expectCoherentOutline();
      // Every offered panel has a heading of its own at h3 and no heading skips from h1.
      expect(levels, entry.name).toContain(3);
      expect(Math.max(...levels), entry.name).toBeLessThanOrEqual(4);
    }
  });

  it('offers a skip link that moves the focus to the selected rendition', async () => {
    const h = server();
    await ready(h);
    const skip = screen.getByRole('link', { name: 'Ir al contenido' });
    expect(skip).toHaveAttribute('href', '#closing-selected-title');
    expect(skip).toHaveClass('closing-skip');
    fireEvent.click(skip);
    const target = document.getElementById('closing-selected-title');
    expect(target).toHaveAttribute('tabindex', '-1');
    expect(document.activeElement).toBe(target);
  });

  it('marks the purchase-fund difference as calculated', async () => {
    const h = server();
    await ready(h);
    openCashTab();
    const fondo = screen.getByRole('complementary', { name: 'Números del fondo de compras' });
    const difference = within(fondo).getByText('Diferencia').closest('small') as HTMLElement;
    expect(difference).toHaveTextContent('calculado');
    expect(within(difference).getByText('calculado')).toHaveClass('closing-calc');
  });

  it('preserves the tablist roving tabindex, aria-controls and arrow focus', async () => {
    const h = server({ status: 'closed' });
    await ready(h);
    const list = screen.getByRole('tablist', { name: 'Rendición' });
    const tabs = within(list).getAllByRole('tab');
    expect(tabs).toHaveLength(4);
    expect(tabs.filter(tab => tab.tabIndex === 0)).toHaveLength(1);
    expect(tabs.filter(tab => tab.tabIndex === -1)).toHaveLength(3);
    for (const tab of tabs) {
      const controls = tab.getAttribute('aria-controls');
      expect(controls).not.toBeNull();
      expect(document.getElementById(controls!)).not.toBeNull();
    }
    tabs[0].focus();
    expect(document.activeElement).toBe(tabs[0]);
    fireEvent.keyDown(list, { key: 'ArrowRight' });
    expect(tabs[1]).toHaveAttribute('aria-selected', 'true');
    expect(tabs[0]).toHaveAttribute('aria-selected', 'false');
    expect(tabs[0]).toHaveAttribute('tabindex', '-1');
    expect(tabs[1]).toHaveAttribute('tabindex', '0');
    expect(document.activeElement).toBe(tabs[1]);
    fireEvent.keyDown(list, { key: 'End' });
    expect(tabs[3]).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(tabs[3]);
  });

  it('keeps the table roles and labels that the narrow card layout depends on', async () => {
    const h = server();
    await ready(h);
    const count = await sheet();
    const countTable = within(count).getByRole('table',
      { name: 'Conteo de baterías de Sopocachi' });
    expect(within(countTable).getAllByRole('columnheader').map(header => header.textContent))
      .toEqual(['Batería', 'Sistema', 'Contado (escribí acá)', 'Diferencia', 'Estado']);
    expect(within(countTable).getAllByRole('row')).toHaveLength(4);
    expect(within(countTable).getAllByRole('cell')).toHaveLength(15);
    fireEvent.click(materialsTab());
    const panel = await materials();
    const used = within(panel).getByRole('table', { name: 'Baterías usadas rendidas' });
    expect(within(used).getAllByRole('columnheader').map(header => header.textContent))
      .toEqual(['Variante', 'Compradas', 'Contadas (escribí acá)', 'Diferencia', 'Estado']);
    expect(within(used).getAllByRole('cell')).toHaveLength(20);
    const scrap = within(panel).getByRole('table', { name: 'Chatarra rendida' });
    expect(within(scrap).getAllByRole('columnheader').map(header => header.textContent))
      .toEqual(['Material', 'Compradas (kg)', 'Contadas (escribí acá)', 'Diferencia', 'Estado']);
    expect(within(scrap).getAllByRole('cell').length).toBeGreaterThanOrEqual(20);
  });
});

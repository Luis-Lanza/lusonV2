import { createHttp, csrfTokenIsValid } from '../../shared/http';
import {
  canonicalBuyerDraft, canonicalCorrectionInput, canonicalSaleInput,
  chatarraBalancesPath, chatarraBuyerPath, chatarraBuyersPath, chatarraCorrectionPath,
  chatarraIngresosPath, chatarraPaperPath, chatarraSalePath, chatarraSalesPath,
  parseBalancesPage, parseBuyerRecord, parseBuyersPage, parseChatarraError, parseIngresosPage,
  parseSaleDocument, parseSalesPage, validChatarraID, validChatarraListQuery, validChatarraSalesQuery,
  type BalancesPage, type Buyer, type BuyerDraft, type BuyersPage, type ChatarraBuyersQuery,
  type ChatarraErrorCode, type ChatarraListQuery, type ChatarraSalesQuery, type CorrectionInput,
  type IngresosPage, type SaleDocument, type SaleInput, type SalesPage,
} from './chatarraModel';

export class ChatarraAPIError extends Error {
  constructor(public readonly code: ChatarraErrorCode, public readonly status: number | null = null,
    public readonly materialId: number | null = null, public readonly model: string | null = null) {
    super(code);
    this.name = 'ChatarraAPIError';
  }
}

export function createChatarraAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  const http = createHttp(fetch);

  async function read<T>(path: string, decode: (raw: string) => T, signal?: AbortSignal): Promise<T> {
    const outcome = await http.send({ path, signal });
    if (outcome.kind === 'refused') throw new ChatarraAPIError('invalid_request', null);
    if (outcome.kind === 'transport') throw new ChatarraAPIError(outcome.failure, null);
    const malformed = () => new ChatarraAPIError('invalid_response', outcome.status);
    if (!outcome.json) throw malformed();
    if (outcome.status !== 200) {
      let code: ChatarraErrorCode; let materialId: number | null; let model: string | null;
      try {
        const refusal = parseChatarraError(outcome.raw, outcome.status);
        code = refusal.code; materialId = refusal.materialId; model = refusal.model;
      } catch { throw malformed(); }
      throw new ChatarraAPIError(code, outcome.status, materialId, model);
    }
    try { return decode(outcome.raw); } catch { throw malformed(); }
  }

  async function write<T>(method: 'POST' | 'PUT', path: string, body: string, csrf: string,
    statuses: readonly number[], decode: (raw: string) => T, signal?: AbortSignal): Promise<T> {
    if (!csrfTokenIsValid(csrf)) throw new ChatarraAPIError('invalid_request', null);
    const outcome = await http.send({ path, method, body, csrf, signal });
    if (outcome.kind === 'refused') throw new ChatarraAPIError('invalid_request', null);
    if (outcome.kind === 'transport') throw new ChatarraAPIError(outcome.failure, null);
    const malformed = () => new ChatarraAPIError('invalid_response', outcome.status);
    if (!outcome.json) throw malformed();
    if (!statuses.includes(outcome.status)) {
      let code: ChatarraErrorCode; let materialId: number | null; let model: string | null;
      try {
        const refusal = parseChatarraError(outcome.raw, outcome.status);
        code = refusal.code; materialId = refusal.materialId; model = refusal.model;
      } catch { throw malformed(); }
      throw new ChatarraAPIError(code, outcome.status, materialId, model);
    }
    try { return decode(outcome.raw); } catch { throw malformed(); }
  }

  async function balances(query: ChatarraListQuery, signal?: AbortSignal): Promise<BalancesPage> {
    let path: string;
    try {
      if (!validChatarraListQuery(query)) throw new Error('invalid query');
      path = chatarraBalancesPath(query);
    } catch { throw new ChatarraAPIError('invalid_request', null); }
    const page = await read(path, parseBalancesPage, signal);
    if (page.page !== query.page || page.page_size !== query.page_size) {
      throw new ChatarraAPIError('invalid_response', null);
    }
    return page;
  }

  async function ingresos(query: ChatarraListQuery, signal?: AbortSignal): Promise<IngresosPage> {
    let path: string;
    try {
      if (!validChatarraListQuery(query)) throw new Error('invalid query');
      path = chatarraIngresosPath(query);
    } catch { throw new ChatarraAPIError('invalid_request', null); }
    const page = await read(path, parseIngresosPage, signal);
    if (page.page !== query.page || page.page_size !== query.page_size) {
      throw new ChatarraAPIError('invalid_response', null);
    }
    return page;
  }

  async function sales(query: ChatarraSalesQuery, signal?: AbortSignal): Promise<SalesPage> {
    let path: string;
    try {
      if (!validChatarraSalesQuery(query)) throw new Error('invalid query');
      path = chatarraSalesPath(query);
    } catch { throw new ChatarraAPIError('invalid_request', null); }
    const page = await read(path, parseSalesPage, signal);
    if (page.page !== query.page || page.page_size !== query.page_size) {
      throw new ChatarraAPIError('invalid_response', null);
    }
    return page;
  }

  async function sale(id: number, signal?: AbortSignal): Promise<SaleDocument> {
    let path: string;
    try { path = chatarraSalePath(id); } catch { throw new ChatarraAPIError('invalid_request', null); }
    const document = await read(path, parseSaleDocument, signal);
    if (document.id !== id) throw new ChatarraAPIError('invalid_response', null);
    return document;
  }

  async function salePaper(id: number, signal?: AbortSignal): Promise<Uint8Array> {
    let path: string;
    try { path = chatarraPaperPath(id); } catch { throw new ChatarraAPIError('invalid_request', null); }
    const outcome = await http.send({ path, answer: 'bytes', signal });
    if (outcome.kind === 'refused') throw new ChatarraAPIError('invalid_request', null);
    if (outcome.kind === 'transport') throw new ChatarraAPIError(outcome.failure, null);
    if (outcome.status !== 200) {
      const code: ChatarraErrorCode = outcome.status === 400 ? 'invalid_request'
        : outcome.status === 401 ? 'unauthenticated' : outcome.status === 403 ? 'forbidden'
          : outcome.status === 404 ? 'not_found' : outcome.status === 405 ? 'method_not_allowed'
            : outcome.status === 409 ? 'conflict'
              : outcome.status === 503 ? 'service_unavailable' : 'invalid_response';
      throw new ChatarraAPIError(code, outcome.status);
    }
    const bytes = outcome.bytes;
    if (!bytes || bytes.length < 5 || bytes[0] !== 0x25 || bytes[1] !== 0x50
      || bytes[2] !== 0x44 || bytes[3] !== 0x46 || bytes[4] !== 0x2d) {
      throw new ChatarraAPIError('invalid_response', outcome.status);
    }
    return bytes;
  }

  async function createSale(input: SaleInput, csrf: string, signal?: AbortSignal): Promise<SaleDocument> {
    let body: string; let sent: SaleInput;
    try {
      sent = canonicalSaleInput(input);
      body = JSON.stringify(sent);
    } catch { throw new ChatarraAPIError('invalid_request', null); }
    const document = await write('POST', '/api/chatarra/sales', body, csrf, [200, 201],
      parseSaleDocument, signal);
    if (document.buyer_id !== sent.buyer_id) throw new ChatarraAPIError('invalid_response', 201);
    return document;
  }

  async function correctSale(id: number, input: CorrectionInput, csrf: string,
    signal?: AbortSignal): Promise<SaleDocument> {
    let path: string; let body: string; let sent: CorrectionInput;
    try {
      if (!validChatarraID(id)) throw new Error('invalid id');
      path = chatarraCorrectionPath(id);
      sent = canonicalCorrectionInput(input);
      body = JSON.stringify(sent);
    } catch { throw new ChatarraAPIError('invalid_request', null); }
    const document = await write('POST', path, body, csrf, [200, 201], parseSaleDocument, signal);
    if (document.reverses_sale_id !== id || document.corrected_by !== null
      || document.motive !== sent.motive) {
      throw new ChatarraAPIError('invalid_response', 201);
    }
    return document;
  }

  async function buyers(query: ChatarraBuyersQuery, signal?: AbortSignal): Promise<BuyersPage> {
    let path: string;
    try {
      if (!validChatarraListQuery(query as ChatarraListQuery)) throw new Error('invalid query');
      path = chatarraBuyersPath(query);
    } catch { throw new ChatarraAPIError('invalid_request', null); }
    const page = await read(path, parseBuyersPage, signal);
    if (page.page !== query.page || page.page_size !== query.page_size) {
      throw new ChatarraAPIError('invalid_response', null);
    }
    return page;
  }

  async function createBuyer(input: BuyerDraft, csrf: string, signal?: AbortSignal): Promise<Buyer> {
    let body: string; let sent: { name: string; contact: string };
    try {
      sent = canonicalBuyerDraft(input);
      body = JSON.stringify(sent);
    } catch { throw new ChatarraAPIError('invalid_request', null); }
    const buyer = await write('POST', '/api/chatarra/buyers', body, csrf, [201], parseBuyerRecord, signal);
    if (buyer.name !== sent.name || buyer.contact !== sent.contact) {
      throw new ChatarraAPIError('invalid_response', 201);
    }
    return buyer;
  }

  async function updateBuyer(id: number, input: BuyerDraft, csrf: string,
    signal?: AbortSignal): Promise<Buyer> {
    let path: string; let body: string; let sent: { name: string; contact: string };
    try {
      if (!validChatarraID(id)) throw new Error('invalid id');
      path = chatarraBuyerPath(id);
      sent = canonicalBuyerDraft(input);
      body = JSON.stringify(sent);
    } catch { throw new ChatarraAPIError('invalid_request', null); }
    const buyer = await write('PUT', path, body, csrf, [200], parseBuyerRecord, signal);
    if (buyer.id !== id || buyer.name !== sent.name || buyer.contact !== sent.contact) {
      throw new ChatarraAPIError('invalid_response', 200);
    }
    return buyer;
  }

  return { balances, ingresos, sales, sale, salePaper, createSale, correctSale, buyers, createBuyer, updateBuyer };
}

import {
  canonicalCatalogThresholds, catalogThresholdsPath, matchesCatalogThresholds,
  parseCatalogThresholds, parseCatalogThresholdsError,
  type CatalogThresholds, type CatalogThresholdsErrorCode,
} from './catalogThresholdsModel';
import { createHttp, csrfTokenIsValid } from '../../shared/http';

/** One refused thresholds operation: the code, and the status the server answered. */
export class CatalogThresholdsAPIError extends Error {
  constructor(public readonly code: CatalogThresholdsErrorCode, public readonly status: number | null = null) {
    super(code); this.name = 'CatalogThresholdsAPIError';
  }
}

export function createCatalogThresholdsAPI(fetch: typeof globalThis.fetch = globalThis.fetch) {
  const http = createHttp(fetch);

  /**
   * Reads the pair. Any authenticated session reads it, because the inventory read of
   * every screen already applies the same numbers (S2).
   */
  async function read(signal?: AbortSignal): Promise<CatalogThresholds> {
    const outcome = await http.send({ path: catalogThresholdsPath, signal });
    if (outcome.kind === 'refused') throw new CatalogThresholdsAPIError('invalid_request', null);
    if (outcome.kind === 'transport') throw new CatalogThresholdsAPIError(outcome.failure, null);
    const malformed = () => new CatalogThresholdsAPIError('invalid_response', outcome.status);
    // A proxy page or a non-JSON body is never evidence about the thresholds.
    if (!outcome.json) throw malformed();
    if (outcome.status !== 200) {
      let code: CatalogThresholdsErrorCode;
      try { code = parseCatalogThresholdsError(outcome.raw, outcome.status); } catch { throw malformed(); }
      throw new CatalogThresholdsAPIError(code, outcome.status);
    }
    try { return parseCatalogThresholds(outcome.raw); } catch { throw malformed(); }
  }

  /**
   * Replaces the pair. The body carries exactly the two counters, captured and validated
   * before any await so a caller cannot reclassify an in-flight write, and the reply is
   * admitted only when it repeats that pair: the server answers what it stored.
   */
  async function save(pair: CatalogThresholds, csrf: string, signal?: AbortSignal): Promise<CatalogThresholds> {
    let body: string;
    let sent: CatalogThresholds;
    try {
      if (!csrfTokenIsValid(csrf)) throw new Error('Missing CSRF token');
      sent = canonicalCatalogThresholds(pair);
      body = JSON.stringify({ battery_threshold: sent.battery, other_threshold: sent.other });
    } catch { throw new CatalogThresholdsAPIError('invalid_request', null); }
    const outcome = await http.send({ path: catalogThresholdsPath, method: 'PUT', body, csrf, signal });
    if (outcome.kind === 'refused') throw new CatalogThresholdsAPIError('invalid_request', null);
    if (outcome.kind === 'transport') throw new CatalogThresholdsAPIError(outcome.failure, null);
    const malformed = () => new CatalogThresholdsAPIError('invalid_response', outcome.status);
    if (!outcome.json) throw malformed();
    if (outcome.status !== 200) {
      let code: CatalogThresholdsErrorCode;
      try { code = parseCatalogThresholdsError(outcome.raw, outcome.status); } catch { throw malformed(); }
      throw new CatalogThresholdsAPIError(code, outcome.status);
    }
    let stored: CatalogThresholds;
    try { stored = parseCatalogThresholds(outcome.raw); } catch { throw malformed(); }
    if (!matchesCatalogThresholds(sent, stored)) throw malformed();
    return stored;
  }

  return { read, save };
}

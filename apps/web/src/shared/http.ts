/**
 * The one transport of this application: how a request is built, how a request that never reached an
 * answer is classified, and how the answer is read.
 *
 * Every screen used to hand-roll the same trio -- the JSON content-type check, the CSRF token shape
 * and the header it guards, the abort/network classifier, the body text read -- in its own `*API.ts`.
 * This module owns that mechanical part once. What it does NOT own is any failure vocabulary: it
 * never throws, and it maps no status to any module's code. It hands back the status and the raw text
 * of the answer, plus whether the body is JSON at all, and the caller decides what that means -- the
 * `*APIError` class, the admitted-status map and the Spanish messages stay in the module that
 * publishes them, so two screens never share a vocabulary by accident.
 *
 * No module outside this one calls `fetch(`: every read and every write is described here.
 */

/** The one content type every answer of this API is published with, on success and refusal alike. */
export const jsonContentType = /^application\/json(?:\s*;\s*charset=utf-8)?$/i;

/** The shape of the session's CSRF token: the alphabet the server mints it in, and nothing else. */
export const csrfTokenShape = /^[A-Za-z0-9_-]+$/;

/** Whether a value is a token this API can send at all: a string of the server's own alphabet. */
export function csrfTokenIsValid(csrf: unknown): csrf is string {
  return typeof csrf === 'string' && csrfTokenShape.test(csrf);
}

/**
 * The two ways a request can fail before it has an answer: the read was interrupted by its own signal,
 * or it never reached the server. Both are the transport's own words and neither is a code the caller's
 * error class has to publish.
 */
export type HttpTransportFailure = 'aborted' | 'network';

/**
 * Classifies a failed request as the interruption it was or as the network it never reached. An aborted
 * signal wins over the error's own name, because a browser reports the same interruption as an
 * `AbortError` in one runtime and as a `TypeError` in another.
 */
export function httpTransportFailure(error: unknown, signal?: AbortSignal): HttpTransportFailure {
  const aborted = signal?.aborted === true
    || (typeof error === 'object' && error !== null && 'name' in error && error.name === 'AbortError');
  return aborted ? 'aborted' : 'network';
}

/** The methods this API answers. */
export type HttpMethod = 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/**
 * The body of a request: the serialised JSON the calling module composed, or the multipart form it framed
 * for the one write that carries a file. The form is sent as it is, because the boundary it travels with
 * is the browser's and stating a content type over it would break the write.
 */
export type HttpBody = string | FormData;

/**
 * One request, exactly as the calling module intends it. Every per-module difference is an option here
 * and never a copy: `body` absent means a request that carries no body and therefore no content type,
 * and `csrf` absent means a request that carries no token -- a read.
 */
export interface HttpRequest {
  /** The path the module composed, sent as it is. */
  readonly path: string;
  /** The method; `GET` when the request is a read. */
  readonly method?: HttpMethod;
  /** The body, already serialised by the module that owns its shape. */
  readonly body?: HttpBody;
  /** The session's CSRF token, carried as `X-CSRF-Token` when the request has one. */
  readonly csrf?: string;
  /**
   * The headers this request carries of its own -- the passive badge of a background read, or a token a
   * caller composed itself. They are additive: the two rules above stay authoritative, so an extra that
   * spells the content type of a body or the token of a write is not that header and never replaces it.
   * Names are compared case-insensitively, the way the wire compares them.
   */
  readonly headers?: Readonly<Record<string, string>>;
  /**
   * The session the request travels against and the cache it bypasses. They are the transport's own pair
   * -- every module of this app sends `same-origin` and `no-store` -- and a caller that forwards the
   * request init it was handed states them itself instead of having them rewritten.
   */
  readonly credentials?: RequestCredentials;
  readonly cache?: RequestCache;
  readonly signal?: AbortSignal;
}

/** What this client refuses before it ever leaves the screen. */
export type HttpRefusal = 'invalid_csrf';

/**
 * What one request produced. It is a value and not an exception, so the caller keeps its own error
 * class: `refused` becomes the module's `invalid_request`, `transport` its `aborted`/`network`, and
 * `answer` its status-to-code mapping.
 */
export type HttpOutcome =
  /** The request carried a token this API can never send, so it was not sent at all. */
  | { readonly kind: 'refused'; readonly refusal: HttpRefusal }
  /** The request never reached an answer: the transport was interrupted or unreachable. */
  | { readonly kind: 'transport'; readonly failure: HttpTransportFailure }
  /** One answer: its status, its body text, and whether that body is this API's JSON at all. */
  | {
    readonly kind: 'answer';
    readonly status: number;
    readonly raw: string;
    readonly json: boolean;
  };

/** The transport, bound to one `fetch` so a test can inject its own. */
export interface Http {
  send(request: HttpRequest): Promise<HttpOutcome>;
}

export function createHttp(fetch: typeof globalThis.fetch = globalThis.fetch): Http {
  /**
   * Builds one request, sends it and reads the answer. The headers are built here and only for what the
   * request really carries: a read travels with none, a serialised body brings the JSON content type (a
   * multipart one states its own boundary), and a token brings `X-CSRF-Token` -- never empty, and never a
   * token this API could not send. The headers a caller states itself are added, never substituted: an
   * extra of the same name spells neither the content type nor the token and does not travel.
   */
  async function send(request: HttpRequest): Promise<HttpOutcome> {
    const { path, method = 'GET', body, csrf, signal, credentials = 'same-origin', cache = 'no-store' } = request;
    if (csrf !== undefined && !csrfTokenIsValid(csrf)) {
      return { kind: 'refused', refusal: 'invalid_csrf' };
    }
    // The header set is a plain record: it is what every module of this app sent before the transport was
    // one implementation, and the shape a caller's own headers merge into without a conversion step.
    const headers: Record<string, string> = {};
    if (typeof body === 'string') headers['Content-Type'] = 'application/json';
    if (csrf !== undefined) headers['X-CSRF-Token'] = csrf;
    for (const [name, value] of Object.entries(request.headers ?? {})) {
      const stated = Object.keys(headers).some(set => set.toLowerCase() === name.toLowerCase());
      if (!stated) headers[name] = value;
    }
    const carriesHeaders = Object.keys(headers).length > 0;
    let reply: Response;
    let raw: string;
    try {
      reply = await fetch(path, { method, credentials, cache, signal,
        ...(carriesHeaders ? { headers } : {}), ...(body === undefined ? {} : { body }) });
      raw = await reply.text();
    } catch (error) {
      // A reply whose text could not be read is not evidence about anything: there is nothing to judge.
      return { kind: 'transport', failure: httpTransportFailure(error, signal) };
    }
    return { kind: 'answer', status: reply.status, raw,
      // A reply that states no headers states no content type: its body is not this API's JSON.
      json: jsonContentType.test(reply.headers?.get('Content-Type') ?? '') };
  }

  return { send };
}

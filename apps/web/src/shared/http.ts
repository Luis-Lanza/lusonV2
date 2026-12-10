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
  readonly body?: string;
  /** The session's CSRF token, carried as `X-CSRF-Token` when the request has one. */
  readonly csrf?: string;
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
   * request really carries: a read travels with none, a body brings the JSON content type, and a token
   * brings `X-CSRF-Token` -- never empty, and never a token this API could not send.
   */
  async function send(request: HttpRequest): Promise<HttpOutcome> {
    const { path, method = 'GET', body, csrf, signal } = request;
    if (csrf !== undefined && !csrfTokenIsValid(csrf)) {
      return { kind: 'refused', refusal: 'invalid_csrf' };
    }
    const headers = new Headers();
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    if (csrf !== undefined) headers.set('X-CSRF-Token', csrf);
    const carriesHeaders = body !== undefined || csrf !== undefined;
    let reply: Response;
    let raw: string;
    try {
      reply = await fetch(path, { method, credentials: 'same-origin', cache: 'no-store', signal,
        ...(carriesHeaders ? { headers } : {}), ...(body === undefined ? {} : { body }) });
      raw = await reply.text();
    } catch (error) {
      // A reply whose text could not be read is not evidence about anything: there is nothing to judge.
      return { kind: 'transport', failure: httpTransportFailure(error, signal) };
    }
    return { kind: 'answer', status: reply.status, raw,
      json: jsonContentType.test(reply.headers.get('Content-Type') ?? '') };
  }

  return { send };
}

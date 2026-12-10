import { describe, expect, it, vi } from 'vitest';
import {
  createHttp, csrfTokenIsValid, httpTransportFailure, jsonContentType,
} from './http';

/**
 * The one transport of this application: the content type every answer is published with, the token a
 * write has to carry, the classification of a request that never reached an answer, and the reading of
 * the answer itself. Every read and every write of the app is described by these pieces and nothing
 * outside this module calls `fetch(`.
 */

const json = (body: string, status = 200, type = 'application/json') =>
  new Response(body, { status, headers: { 'Content-Type': type } });

describe('the content type every answer carries', () => {
  it.each([
    'application/json',
    'application/json; charset=utf-8',
    'application/json;charset=UTF-8',
    'Application/JSON',
    'application/json ; charset=utf-8',
  ])('admits %s', type => {
    expect(jsonContentType.test(type)).toBe(true);
  });

  it.each([
    ['an absent type', ''],
    ['a proxy page', 'text/html'],
    ['a plain text body', 'text/plain; charset=utf-8'],
    ['a lookalike type', 'application/jsonp'],
    ['a charset without the dash', 'application/json; charset=utf8'],
    ['another charset', 'application/json; charset=utf-16'],
    ['a trailing space', 'application/json; charset=utf-8 '],
  ])('refuses %s', (_reason, type) => {
    expect(jsonContentType.test(type)).toBe(false);
  });
});

describe('the token a write has to carry', () => {
  // The alphabet is the server's own: the hyphen and the underscore are the two punctuation marks it
  // mints, and they stay admitted on their own and not only inside a longer token.
  it.each(['a', '-', '_', 'A1_-', 'tok3n_abc-XYZ', 'T'.repeat(64)])('admits %s', token => {
    expect(csrfTokenIsValid(token)).toBe(true);
  });

  it.each([
    ['an empty token', ''],
    ['a single space', ' '],
    ['a single tab', '\t'],
    ['a CRLF header injection', 'tok\r\nX-Evil: 1'],
    ['cyrillic letters', 'тoken'],
    ['an accented letter', 'tokenñ'],
    ['an inner space', 'tok en'],
    ['a dot', 'a.b'],
    ['a slash', 'a/b'],
    ['a plus', 'a+b'],
    ['an equals sign', 'tok=en'],
    ['a semicolon', 'tok;x'],
    ['a quote', 'tok"'],
    ['a backslash', 'tok\\'],
    ['a colon', 'a:b'],
    ['a newline', 'token\n'],
    ['a trailing space', 'token '],
  ])('refuses %s', (_reason, token) => {
    expect(csrfTokenIsValid(token)).toBe(false);
  });

  it.each([
    ['a number', 6], ['null', null], ['undefined', undefined], ['an object', {}],
    ['an array', []], ['a boolean', true], ['a function', () => 'x'],
  ])('refuses %s, which is not a token at all', (_reason, token) => {
    expect(csrfTokenIsValid(token)).toBe(false);
  });
});

describe('the classification of a request that never reached an answer', () => {
  it('names an aborted signal and an abort error as the interruption they are', () => {
    const controller = new AbortController();
    controller.abort();
    expect(httpTransportFailure(new TypeError('fetch failed'), controller.signal)).toBe('aborted');
    expect(httpTransportFailure(new DOMException('aborted', 'AbortError'))).toBe('aborted');
    expect(httpTransportFailure(Object.assign(new Error('x'), { name: 'AbortError' }))).toBe('aborted');
  });

  it('names every other failure as the network it never reached', () => {
    expect(httpTransportFailure(new TypeError('fetch failed'))).toBe('network');
    expect(httpTransportFailure(new DOMException('boom', 'AbortError'), new AbortController().signal))
      .toBe('aborted');
    expect(httpTransportFailure(new Error('boom'))).toBe('network');
    expect(httpTransportFailure('boom')).toBe('network');
    expect(httpTransportFailure(null)).toBe('network');
    expect(httpTransportFailure({ name: 'TypeError' })).toBe('network');
  });
});

describe('the request this transport sends', () => {
  function harness(reply: (url: string, init: RequestInit) => Response | Promise<Response>) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
      calls.push({ url: String(input), init });
      return reply(String(input), init);
    });
    return { fetcher, calls, http: createHttp(fetcher) };
  }

  it('sends a read with no headers and no body, against the session and past every cache', async () => {
    const h = harness(() => json('{"ok":true}'));
    const controller = new AbortController();
    await h.http.send({ path: '/api/ledger?page=1', signal: controller.signal });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].url).toBe('/api/ledger?page=1');
    expect(h.calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin',
      cache: 'no-store', signal: controller.signal });
    // A read carries no header at all: the shared builder never sends an empty set of them.
    expect(h.calls[0].init).not.toHaveProperty('headers');
    expect(h.calls[0].init).not.toHaveProperty('body');
  });

  it('sends a body as JSON with its content type', async () => {
    const h = harness(() => json('{"ok":true}', 201));
    const outcome = await h.http.send({ path: '/api/closings', method: 'POST',
      body: '{"branch_location_id":2}' });
    expect(outcome).toEqual({ kind: 'answer', status: 201, json: true, raw: '{"ok":true}' });
    expect(h.calls[0].init).toMatchObject({ method: 'POST' });
    expect(h.calls[0].init.body).toBe('{"branch_location_id":2}');
    expect(Object.fromEntries(new Headers(h.calls[0].init.headers)))
      .toEqual({ 'content-type': 'application/json' });
  });

  it('sends an empty body as the body it is, with its content type', async () => {
    // An empty string is a body and not the absence of one: the content type travels with it, because
    // the server reads a bodyless write and an empty JSON write as two different requests.
    const h = harness(() => json('{}', 200));
    await h.http.send({ path: '/api/closings/4/decision', method: 'POST', body: '' });
    expect(h.calls[0].init.body).toBe('');
    expect(Object.fromEntries(new Headers(h.calls[0].init.headers)))
      .toEqual({ 'content-type': 'application/json' });
  });

  it('sends the session token beside the body, exactly as it was handed in', async () => {
    const h = harness(() => json('{"ok":true}', 201));
    await h.http.send({ path: '/api/closings', method: 'POST', body: '{}', csrf: 'tok3n_-ABC' });
    expect(Object.fromEntries(new Headers(h.calls[0].init.headers))).toEqual({
      'content-type': 'application/json', 'x-csrf-token': 'tok3n_-ABC',
    });
  });

  it('sends a bodyless write with the token, byte for byte, and no content type', async () => {
    // The whole valid alphabet travels as it was handed in, header name lower-cased by the browser and
    // the value untouched, on the one shape that carries a token and no body at all.
    const h = harness(() => new Response(null, { status: 204 }));
    const outcome = await h.http.send({ path: '/api/suppliers/2', method: 'DELETE', csrf: 'A-_9' });
    expect(outcome).toEqual({ kind: 'answer', status: 204, json: false, raw: '' });
    expect(Object.fromEntries(new Headers(h.calls[0].init.headers)))
      .toEqual({ 'x-csrf-token': 'A-_9' });
    expect(h.calls[0].init).not.toHaveProperty('body');
  });

  it.each([
    ['an empty token', ''], ['a single space', ' '], ['a single tab', '\t'],
    ['a CRLF header injection', 'tok\r\nX-Evil: 1'], ['cyrillic letters', 'тoken'],
    ['an accented letter', 'tokenñ'], ['an inner space', 'tok en'], ['a dot', 'tok.en'],
    ['an equals sign', 'tok=en'], ['a semicolon', 'tok;x'], ['a quote', 'tok"'],
    ['a backslash', 'tok\\'],
  ])('refuses %s instead of sending it, and never reaches the server', async (_reason, csrf) => {
    const h = harness(() => json('{}'));
    const outcome = await h.http.send({ path: '/api/closings', method: 'POST', body: '{}', csrf });
    expect(outcome).toEqual({ kind: 'refused', refusal: 'invalid_csrf' });
    expect(h.calls).toHaveLength(0);
  });

  // A token that is not a token at all is refused the same way: the shape check runs before the request
  // is built, so no caller can smuggle a number, an array or a function into the header.
  it.each([
    ['a number', 6], ['null', null], ['an object', {}], ['an array', []], ['a boolean', true],
    ['a function', () => 'x'],
  ])('refuses %s handed in as a token, and never reaches the server', async (_reason, csrf) => {
    const h = harness(() => json('{}'));
    const outcome = await h.http.send({ path: '/api/closings', method: 'POST', body: '{}',
      csrf: csrf as string });
    expect(outcome).toEqual({ kind: 'refused', refusal: 'invalid_csrf' });
    expect(h.calls).toHaveLength(0);
  });
});

describe('the answer this transport reads', () => {
  function harness(reply: (url: string, init: RequestInit) => Response | Promise<Response>) {
    const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => reply(String(input), init));
    return createHttp(fetcher);
  }

  it('reads the status, the raw text and whether the body is JSON at all', async () => {
    const proxy = harness(() => new Response('<html>no</html>', { status: 502,
      headers: { 'Content-Type': 'text/html' } }));
    expect(await proxy.send({ path: '/api/metrics?period=all' })).toEqual({ kind: 'answer',
      status: 502, json: false, raw: '<html>no</html>' });
    const refusal = harness(() => new Response('{"error":"forbidden"}', { status: 403,
      headers: { 'Content-Type': 'application/json; charset=utf-8' } }));
    expect(await refusal.send({ path: '/api/metrics?period=all' })).toEqual({ kind: 'answer',
      status: 403, json: true, raw: '{"error":"forbidden"}' });
  });

  it('leaves the refusal envelope to the module that owns its vocabulary', async () => {
    // The transport hands back the status and the raw text and no code at all: mapping a status to this
    // module's own words stays with the module, so two screens never share a vocabulary by accident.
    const refusal = harness(() => new Response('{"error":"conflict"}', { status: 409 }));
    const outcome = await refusal.send({ path: '/api/ledger' });
    expect(outcome.kind).toBe('answer');
    expect(Object.keys(outcome).sort()).toEqual(['json', 'kind', 'raw', 'status']);
  });

  it('never throws, whatever the fetcher threw', async () => {
    // A fetcher that rejects with something that is not an Error is still a request without an answer,
    // and the caller has to be able to map it like any other network failure.
    const thrownString = harness(() => { throw 'boom'; });
    expect(await thrownString.send({ path: '/api/ledger' })).toEqual({ kind: 'transport',
      failure: 'network' });
    const thrownObject = harness(() => { throw { code: 1, message: 'boom' }; });
    expect(await thrownObject.send({ path: '/api/ledger' })).toEqual({ kind: 'transport',
      failure: 'network' });
  });

  it('classifies a request that never reached an answer', async () => {
    const down = harness(() => { throw new TypeError('fetch failed'); });
    expect(await down.send({ path: '/api/ledger' })).toEqual({ kind: 'transport',
      failure: 'network' });
    const aborted = harness(() => { throw new DOMException('aborted', 'AbortError'); });
    expect(await aborted.send({ path: '/api/ledger' })).toEqual({ kind: 'transport',
      failure: 'aborted' });
    const controller = new AbortController();
    controller.abort();
    const interrupted = harness(() => { throw new TypeError('fetch failed'); });
    expect(await interrupted.send({ path: '/api/ledger', signal: controller.signal }))
      .toEqual({ kind: 'transport', failure: 'aborted' });
  });

  it('classifies a body it could not read as a transport failure, not as an answer', async () => {
    // A reply whose text cannot be read is not evidence about anything: there is no raw text to judge.
    const unreadable = harness(() => ({
      status: 200, headers: new Headers({ 'Content-Type': 'application/json' }),
      text: async () => { throw new TypeError('terminated'); },
    } as unknown as Response));
    expect(await unreadable.send({ path: '/api/ledger' })).toEqual({ kind: 'transport',
      failure: 'network' });
    const torn = harness(() => ({
      status: 200, headers: new Headers(),
      text: async () => { throw new DOMException('aborted', 'AbortError'); },
    } as unknown as Response));
    expect(await torn.send({ path: '/api/ledger' })).toEqual({ kind: 'transport',
      failure: 'aborted' });
  });
});

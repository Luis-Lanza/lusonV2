import { describe, expect, it, vi } from 'vitest';
import { createHttp } from './http';

/**
 * The two request shapes the transport has to describe beyond a plain JSON read or write: a read that
 * carries a badge of its own (`X-Luson-Passive`, the background read that never slides the session) and
 * a write whose body is the multipart form the browser framed. Both are the request's own, and neither
 * may weaken the transport's two rules: a serialised body still brings the JSON content type and a token
 * still brings `X-CSRF-Token`.
 */

const token = 'tok3n_-ABC';

const json = (body: string, status = 200) =>
  new Response(body, { status, headers: { 'Content-Type': 'application/json' } });

function harness(reply: () => Response = () => json('{"ok":true}')) {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetcher = vi.fn<typeof fetch>(async (input, init = {}) => {
    calls.push({ url: String(input), init });
    return reply();
  });
  return { calls, http: createHttp(fetcher) };
}

describe('the extra headers a request carries of its own', () => {
  it('sends a read with its badge and with no header the transport did not add', async () => {
    const h = harness();
    await h.http.send({ path: '/api/warranty-cases/pending', headers: { 'X-Luson-Passive': '1' } });
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].url).toBe('/api/warranty-cases/pending');
    expect(h.calls[0].init).toMatchObject({ method: 'GET', credentials: 'same-origin',
      cache: 'no-store' });
    // The badge is the value that travels, as it was handed in, and it is the only one.
    expect(h.calls[0].init.headers).toEqual({ 'X-Luson-Passive': '1' });
    expect(h.calls[0].init).not.toHaveProperty('body');
  });

  it('sends the badge beside the content type and the token of a write', async () => {
    const h = harness(() => json('{"ok":true}', 201));
    await h.http.send({ path: '/api/admin/accounts', method: 'POST', body: '{}', csrf: token,
      headers: { 'X-Luson-Passive': '1' } });
    expect(h.calls[0].init.headers).toEqual({
      'Content-Type': 'application/json', 'X-CSRF-Token': token, 'X-Luson-Passive': '1',
    });
    expect(h.calls[0].init.body).toBe('{}');
  });

  it('keeps the transport rules authoritative over an extra of the same header name', async () => {
    // A request never states the content type of its own body nor the token it travels with: an extra
    // spelled in any case is not that header, so it neither replaces it nor travels beside it twice.
    const h = harness();
    await h.http.send({ path: '/api/admin/accounts', method: 'POST', body: '{}', csrf: token,
      headers: { 'content-type': 'text/plain', 'x-csrf-token': 'other', 'X-Extra': 'kept' } });
    expect(h.calls[0].init.headers).toEqual({
      'Content-Type': 'application/json', 'X-CSRF-Token': token, 'X-Extra': 'kept',
    });
    expect(Object.fromEntries(new Headers(h.calls[0].init.headers))).toEqual({
      'content-type': 'application/json', 'x-csrf-token': token, 'x-extra': 'kept',
    });
  });

  it('sends no headers at all when the request states none', async () => {
    // The absence of a header set is not an empty one: a read with nothing of its own travels bare.
    const h = harness();
    await h.http.send({ path: '/api/ledger' });
    expect(h.calls[0].init).not.toHaveProperty('headers');
  });

  it('refuses a malformed token instead of sending the request with its extras', async () => {
    const h = harness();
    const outcome = await h.http.send({ path: '/api/admin/accounts', method: 'POST',
      body: '{}', csrf: 'tok en', headers: { 'X-Luson-Passive': '1' } });
    expect(outcome).toEqual({ kind: 'refused', refusal: 'invalid_csrf' });
    expect(h.calls).toHaveLength(0);
  });

  it('sends a multipart body as it is, with no content type of its own', async () => {
    // The browser states the boundary of a multipart body, so the transport states no content type for
    // it: the form is the body, unchanged, and the token travels beside it.
    const h = harness(() => json('{"ok":true}', 201));
    const form = new FormData();
    form.set('movement', '{"kind":"gasto"}');
    await h.http.send({ path: '/api/closings/cash-movements', method: 'POST', body: form,
      csrf: token });
    expect(h.calls[0].init.body).toBe(form);
    expect(h.calls[0].init.headers).toEqual({ 'X-CSRF-Token': token });
  });

  it('sends the session and the cache the request states, and its own pair when it states none', async () => {
    // The pair is the transport's `same-origin`/`no-store` by default; a caller that forwards the request
    // init it was handed states it instead of having it rewritten under it.
    const stated = harness();
    await stated.http.send({ path: '/api/inventory', credentials: 'include', cache: 'reload' });
    expect(stated.calls[0].init).toMatchObject({ credentials: 'include', cache: 'reload' });
    const own = harness();
    await own.http.send({ path: '/api/inventory' });
    expect(own.calls[0].init).toMatchObject({ credentials: 'same-origin', cache: 'no-store' });
  });

  it('keeps the transport pair canonical under every spelling of an extra, and sends neither twice', async () => {
    // A header name has no case on the wire, so every spelling of the two headers the transport states
    // itself is that same header: an extra in any case replaces nothing and travels beside nothing, and two
    // spellings of one extra header are one header -- the first one stated.
    const h = harness();
    await h.http.send({ path: '/api/wholesale/sales', method: 'POST', body: '{}', csrf: token,
      headers: { 'content-type': 'text/plain', 'CONTENT-TYPE': 'text/html', 'X-CSRF-TOKEN': 'other',
        'x-csrf-token': 'another', 'X-Extra': 'kept', 'x-extra': 'dropped' } });
    expect(h.calls[0].init.headers).toEqual({
      'Content-Type': 'application/json', 'X-CSRF-Token': token, 'X-Extra': 'kept',
    });
    expect(Object.fromEntries(new Headers(h.calls[0].init.headers))).toEqual({
      'content-type': 'application/json', 'x-csrf-token': token, 'x-extra': 'kept',
    });
  });

  it('refuses a header value that smuggles a second header, without delivering a request', async () => {
    // A header value is a value and not a line: the CRLF of a smuggling attempt is refused where a real
    // `fetch` states the headers of the request, before anything is sent. The transport does not claim to
    // judge a value itself -- it hands the request to the platform, whose statement is the guard -- and it
    // turns that refusal into a request that never reached an answer, never into an answer or an exception.
    const delivered: RequestInit[] = [];
    const fetcher = vi.fn<typeof fetch>(async (_input, init = {}) => {
      new Headers(init.headers);
      delivered.push(init);
      return json('{"ok":true}');
    });
    const outcome = await createHttp(fetcher).send({ path: '/api/ledger',
      headers: { 'X-Extra': 'a\r\nX-CSRF-Token: bad' } });
    expect(outcome).toEqual({ kind: 'transport', failure: 'network' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(delivered).toHaveLength(0);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, apiRequest, configureApi } from './client.js';

/** @param {number} status @param {unknown} [body] */
const respond = (status, body) =>
  new Response(body === undefined ? null : JSON.stringify(body), {
    status,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
  });

let fetchMock;
let onUnauthorized;

beforeEach(() => {
  fetchMock = vi.fn(async () => respond(200, { ok: true }));
  vi.stubGlobal('fetch', fetchMock);
  onUnauthorized = vi.fn();
  configureApi({
    getAccessToken: async () => 'token-abc',
    getBusinessId: () => 'biz-1',
    onUnauthorized,
  });
});
afterEach(() => vi.unstubAllGlobals());

const sentHeaders = () => fetchMock.mock.calls[0][1].headers;

describe('apiRequest()', () => {
  it('sends no credentials unless asked to', async () => {
    await apiRequest('/health');
    expect(sentHeaders().Authorization).toBeUndefined();
    expect(sentHeaders()['X-Business-Id']).toBeUndefined();
  });

  it('adds the bearer token for auth requests', async () => {
    await apiRequest('/v1/me', { auth: true });
    expect(sentHeaders().Authorization).toBe('Bearer token-abc');
    expect(sentHeaders()['X-Business-Id']).toBeUndefined();
  });

  it('adds token and active business for business requests', async () => {
    await apiRequest('/v1/branches', { business: true });
    expect(sentHeaders().Authorization).toBe('Bearer token-abc');
    expect(sentHeaders()['X-Business-Id']).toBe('biz-1');
  });

  it('serialises json bodies', async () => {
    await apiRequest('/v1/branches', { method: 'POST', business: true, json: { name: 'Main' } });
    const [, init] = fetchMock.mock.calls[0];
    expect(init.body).toBe('{"name":"Main"}');
    expect(init.headers['Content-Type']).toBe('application/json');
    expect(init.method).toBe('POST');
  });

  it('returns parsed JSON, and undefined for empty responses', async () => {
    expect(await apiRequest('/x')).toEqual({ ok: true });
    fetchMock.mockResolvedValueOnce(respond(204));
    expect(await apiRequest('/x')).toBeUndefined();
  });

  it('throws ApiError carrying status, code, message and field details', async () => {
    fetchMock.mockResolvedValueOnce(
      respond(400, {
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: { fieldErrors: { name: ['Too short'] } },
        },
      }),
    );
    const error = await apiRequest('/v1/businesses', { method: 'POST', auth: true }).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      details: { fieldErrors: { name: ['Too short'] } },
    });
  });

  it('signs the user out on a 401 for authenticated calls only', async () => {
    fetchMock.mockResolvedValueOnce(
      respond(401, { error: { code: 'UNAUTHORIZED', message: 'x' } }),
    );
    await expect(apiRequest('/v1/me', { auth: true })).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).toHaveBeenCalledOnce();

    fetchMock.mockResolvedValueOnce(
      respond(401, { error: { code: 'UNAUTHORIZED', message: 'x' } }),
    );
    await expect(apiRequest('/public')).rejects.toBeInstanceOf(ApiError);
    expect(onUnauthorized).toHaveBeenCalledOnce();
  });

  it('does not sign out on a 403 (wrong permission is not an expired session)', async () => {
    fetchMock.mockResolvedValueOnce(respond(403, { error: { code: 'FORBIDDEN', message: 'no' } }));
    await expect(apiRequest('/v1/branches', { business: true })).rejects.toMatchObject({
      status: 403,
    });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('does not sign out when the server is temporarily unavailable (503)', async () => {
    fetchMock.mockResolvedValueOnce(
      respond(503, { error: { code: 'SERVICE_UNAVAILABLE', message: 'try again' } }),
    );
    await expect(apiRequest('/v1/me', { auth: true })).rejects.toMatchObject({ status: 503 });
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('falls back to a generic message for non-JSON failures', async () => {
    fetchMock.mockResolvedValueOnce(new Response('Bad gateway', { status: 502 }));
    await expect(apiRequest('/x')).rejects.toMatchObject({
      status: 502,
      message: 'Request to /x failed with 502',
    });
  });
});

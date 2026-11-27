import { describe, expect, it } from 'vitest';
import { rejectCrossOrigin } from '@/lib/api/origin';

function request(headers: HeadersInit = {}, url = 'http://vault.local:3000/api/ingest/upload'): Request {
  return new Request(url, { method: 'POST', headers });
}

function expectForbidden(value: Response | null): void {
  expect(value).not.toBeNull();
  expect(value!.status).toBe(403);
  expect(value!.headers.get('cache-control')).toBe('no-store');
}

describe('rejectCrossOrigin', () => {
  it('allows originless automation requests', () => {
    expect(rejectCrossOrigin(request())).toBeNull();
    expect(rejectCrossOrigin(request({ 'sec-fetch-site': 'unexpected' }))).toBeNull();
  });

  it.each([
    ['same-origin', 'null'],
    ['none', 'null'],
    ['same-origin', 'https://unrelated.example'],
  ])('allows Sec-Fetch-Site: %s before evaluating Origin', (site, origin) => {
    expect(rejectCrossOrigin(request({ 'sec-fetch-site': site, origin }))).toBeNull();
  });

  it.each(['cross-site', 'same-site'])('rejects Sec-Fetch-Site: %s', async (site) => {
    const response = rejectCrossOrigin(request({ 'sec-fetch-site': site }));
    expectForbidden(response);
    await expect(response!.json()).resolves.toEqual({ error: 'cross_origin_forbidden' });
  });

  it('uses Host instead of Next request.url when comparing a browser Origin', () => {
    const response = rejectCrossOrigin(
      request({ host: 'lan-papertrail.local:3000', origin: 'http://lan-papertrail.local:3000' }, 'http://localhost:3000/api/ingest/upload'),
    );
    expect(response).toBeNull();
  });

  it('normalizes a Host default port and falls back to request.url in tests without Host', () => {
    expect(rejectCrossOrigin(request({ host: 'vault.local:80', origin: 'http://vault.local' }))).toBeNull();
    expect(rejectCrossOrigin(request({ origin: 'http://vault.local:3000' }))).toBeNull();
  });

  it.each([
    ['null Origin', { origin: 'null' }],
    ['non-HTTP Origin', { origin: 'file:///tmp/receipt.pdf' }],
    ['malformed Origin', { origin: 'not a URL' }],
    ['mismatching Origin', { origin: 'https://attacker.example' }],
    ['invalid Host header', { host: 'vault.local/path', origin: 'http://vault.local:3000' }],
  ])('rejects %s', (_name, headers) => {
    expectForbidden(rejectCrossOrigin(request(headers)));
  });
});

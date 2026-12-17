import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import { kvSet, keys, __resetMemory } from '../src/oauth/kv.js';
import { getPersonName, setPersonName } from '../src/person-name.js';

/**
 * The settings page lets a person set the name they are shown by, person-wide,
 * and change it later — the same answer the sign-up step takes.
 */
let server, base;

beforeAll(async () => {
  process.env.TEAMCTX_BASE_URL = 'https://x.test';
  const { app } = await import('./oauth-server.js');
  server = http.createServer(app).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server?.close());

// Signed in as a GitHub user with an address, with api.github.com stubbed so the
// page does not reach the network for a repository list.
async function withSession(fn) {
  __resetMemory();
  await kvSet(keys.session('s'), { id: '77', login: 'ada', name: 'Ada', email: 'ada@example.com', token: 't' });
  const real = globalThis.fetch;
  globalThis.fetch = async (u, o) => (String(u).includes('api.github.com')
    ? { ok: true, status: 200, json: async () => ([]) }
    : real(u, o));
  try { return await fn(real); } finally { globalThis.fetch = real; }
}

const cookie = { cookie: 'teamctx_sid=s' };

describe('setting your name from settings', () => {
  it('shows a "Your name" section, pre-filled with the chosen name', async () => {
    await withSession(async (real) => {
      await setPersonName({ email: 'ada@example.com', githubId: '77', name: 'Ada Lovelace' });
      const body = await (await real(`${base}/settings`, { headers: cookie })).text();
      expect(body).toContain('>Your name<');
      expect(body).toContain('value="Ada Lovelace"');
    });
  });

  it('saves a name posted to /settings/name, person-wide', async () => {
    await withSession(async (real) => {
      const res = await real(`${base}/settings/name`, {
        method: 'POST', redirect: 'manual',
        headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: 'name=%20Ada%20Lovelace%20',
      });
      expect(res.status).toBe(303);
      // Trimmed, and found by either identifier.
      expect(await getPersonName({ email: 'ada@example.com' })).toBe('Ada Lovelace');
      expect(await getPersonName({ githubId: '77' })).toBe('Ada Lovelace');
    });
  });

  it('clears the name when the field is submitted empty', async () => {
    await withSession(async (real) => {
      await setPersonName({ email: 'ada@example.com', githubId: '77', name: 'Ada' });
      await real(`${base}/settings/name`, {
        method: 'POST', redirect: 'manual',
        headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: 'name=',
      });
      expect(await getPersonName({ email: 'ada@example.com' })).toBe(null);
    });
  });
});

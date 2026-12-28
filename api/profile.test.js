import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'http';
import { kvSet, keys, __resetMemory } from '../src/oauth/kv.js';
import { getPersonName, setPersonName } from '../src/person-name.js';

/**
 * The name you are shown by lives on its own small profile page off the nav,
 * not in the dense settings page — and a first-run banner on the home page
 * points there until it is set.
 */
let server, base;

beforeAll(async () => {
  process.env.TEAMCTX_BASE_URL = 'https://x.test';
  const { app } = await import('./oauth-server.js');
  server = http.createServer(app).listen(0);
  base = `http://127.0.0.1:${server.address().port}`;
});
afterAll(() => server?.close());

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

describe('the profile page', () => {
  it('shows a name field, pre-filled with the chosen name', async () => {
    await withSession(async (real) => {
      await setPersonName({ email: 'ada@example.com', githubId: '77', name: 'Ada Lovelace' });
      const body = await (await real(`${base}/me`, { headers: cookie })).text();
      expect(body).toContain('Your profile');
      expect(body).toContain('value="Ada Lovelace"');
    });
  });

  it('saves a name posted to /me, person-wide, trimmed', async () => {
    await withSession(async (real) => {
      const res = await real(`${base}/me`, {
        method: 'POST', redirect: 'manual',
        headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: 'name=%20Ada%20Lovelace%20',
      });
      expect(res.status).toBe(303);
      expect(await getPersonName({ email: 'ada@example.com' })).toBe('Ada Lovelace');
      expect(await getPersonName({ githubId: '77' })).toBe('Ada Lovelace');
    });
  });

  it('clears the name when submitted empty', async () => {
    await withSession(async (real) => {
      await setPersonName({ email: 'ada@example.com', githubId: '77', name: 'Ada' });
      await real(`${base}/me`, {
        method: 'POST', redirect: 'manual',
        headers: { ...cookie, 'content-type': 'application/x-www-form-urlencoded' },
        body: 'name=',
      });
      expect(await getPersonName({ email: 'ada@example.com' })).toBe(null);
    });
  });

  it('the nav links to the profile page', async () => {
    await withSession(async (real) => {
      const body = await (await real(`${base}/me`, { headers: cookie })).text();
      expect(body).toMatch(/href="\/me"/);
    });
  });
});

describe('the home page nudges a nameless person', () => {
  it('shows a "set your name" banner only until a name is chosen', async () => {
    await withSession(async (real) => {
      const before = await (await real(`${base}/`, { headers: cookie })).text();
      expect(before).toContain('Set your name');

      await setPersonName({ email: 'ada@example.com', githubId: '77', name: 'Ada' });
      const after = await (await real(`${base}/`, { headers: cookie })).text();
      expect(after).not.toContain('Set your name');
    });
  });
});

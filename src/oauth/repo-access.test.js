/**
 * Resolving a project's lent credential (#110): a GitHub App installation is
 * preferred, a legacy lent OAuth token is the fallback, and a failed mint does
 * not quietly drop to the broader legacy token.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const kvStore = new Map();
const kvGet = vi.fn(async (key) => (kvStore.has(key) ? kvStore.get(key) : null));
const kvSet = vi.fn(async (key, value) => { if (value === null) kvStore.delete(key); else kvStore.set(key, value); });
vi.mock('./kv.js', () => ({
  kvGet,
  kvSet,
  keys: {
    projectInstallation: (o, r) => `install:${o}/${r}`,
    projectGhCred: (o, r) => `cred:${o}/${r}`,
    projectLentBroken: (o, r) => `lentbroken:${o}/${r}`,
  },
}));
const installationTokenFor = vi.fn(async (id) => (id === 'bad' ? null : `ghs_${id}`));
vi.mock('./github-app.js', () => ({ installationTokenFor }));

const { projectRepoCredential, projectRepoToken, projectLendsAccess, flagLentAccessBroken, lentAccessBroken, clearLentAccessBroken } = await import('./repo-access.js');

beforeEach(() => {
  kvStore.clear();
  vi.clearAllMocks();
});

describe('projectRepoCredential', () => {
  it('prefers a GitHub App installation, minting a fresh token', async () => {
    kvStore.set('install:acme/ledger', { installationId: 77, installedByEmail: 'm@x' });
    kvStore.set('cred:acme/ledger', { token: 'legacy' }); // present, but not used
    const cred = await projectRepoCredential('acme', 'ledger');
    expect(cred).toMatchObject({ token: 'ghs_77', via: 'installation' });
    // Scoped to this repo, so an "all repositories" install still mints a token
    // that reaches only this one.
    expect(installationTokenFor).toHaveBeenCalledWith(77, expect.anything(), ['ledger']);
  });

  it('falls back to the legacy lent token when there is no installation', async () => {
    kvStore.set('cred:acme/ledger', { token: 'legacy' });
    const cred = await projectRepoCredential('acme', 'ledger');
    expect(cred).toMatchObject({ token: 'legacy', via: 'lent' });
    expect(installationTokenFor).not.toHaveBeenCalled();
  });

  it('does not fall back to the broader legacy token when the install mint returns nothing', async () => {
    kvStore.set('install:acme/ledger', { installationId: 'bad' });
    kvStore.set('cred:acme/ledger', { token: 'legacy' });
    // A removed install must read as no access, not silently widen to the lent token.
    expect(await projectRepoCredential('acme', 'ledger')).toBeNull();
  });

  it('fails closed when minting throws — an uninstalled app cuts access', async () => {
    installationTokenFor.mockRejectedValueOnce(Object.assign(new Error('Not Found'), { status: 404 }));
    kvStore.set('install:acme/ledger', { installationId: 55 });
    kvStore.set('cred:acme/ledger', { token: 'legacy' });
    expect(await projectRepoCredential('acme', 'ledger')).toBeNull();
  });

  it('is null when a project lends nothing', async () => {
    expect(await projectRepoCredential('acme', 'ledger')).toBeNull();
    expect(await projectRepoToken('acme', 'ledger')).toBeNull();
  });
});

describe('projectLendsAccess', () => {
  it('is true for an installation or a legacy token, without minting', async () => {
    kvStore.set('install:a/b', { installationId: 9 });
    expect(await projectLendsAccess('a', 'b')).toBe(true);
    expect(installationTokenFor).not.toHaveBeenCalled();
    kvStore.clear();
    kvStore.set('cred:a/b', { token: 't' });
    expect(await projectLendsAccess('a', 'b')).toBe(true);
    kvStore.clear();
    expect(await projectLendsAccess('a', 'b')).toBe(false);
  });
});

describe('the lapsed-lending marker (#364)', () => {
  it('records a refusal with its status, and reads back', async () => {
    await flagLentAccessBroken('a', 'b', 401);
    const marker = await lentAccessBroken('a', 'b');
    expect(marker.status).toBe(401);
    expect(marker.at).toMatch(/^\d{4}-\d\d-\d\d/);
  });

  it('is null when nothing is recorded', async () => {
    expect(await lentAccessBroken('a', 'b')).toBe(null);
  });

  it('clears a recorded marker', async () => {
    await flagLentAccessBroken('a', 'b', 404);
    await clearLentAccessBroken('a', 'b');
    expect(await lentAccessBroken('a', 'b')).toBe(null);
  });

  it('does not write when clearing a marker that is not set', async () => {
    kvSet.mockClear();
    await clearLentAccessBroken('a', 'b');
    expect(kvSet).not.toHaveBeenCalled();
  });

  it('is ignored once the project is on a GitHub App installation', async () => {
    // The App mints its own tokens and owns its own failures, so a marker left
    // from the lending days is stale — do not warn about access no longer used.
    await flagLentAccessBroken('a', 'b', 401);
    expect(await lentAccessBroken('a', 'b')).toBeTruthy();
    kvStore.set('install:a/b', { installationId: 42 });
    expect(await lentAccessBroken('a', 'b')).toBe(null);
  });
});

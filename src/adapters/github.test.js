import { describe, it, expect, vi, afterEach } from 'vitest';
import { slugifyProjectName, listUserOrgs, createRepo, suggestAvailableName, listPushableRepos, GithubSession } from './github.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('slugifyProjectName', () => {
  it('lowercases and hyphenates spaces', () => {
    expect(slugifyProjectName('Q3 GTM Strategy')).toBe('q3-gtm-strategy');
  });

  it('collapses repeated separators', () => {
    expect(slugifyProjectName('  Multiple   Spaces  ')).toBe('multiple-spaces');
  });

  it('strips punctuation instead of keeping it', () => {
    expect(slugifyProjectName('Special!!Chars??')).toBe('special-chars');
  });

  it('falls back to "project" for empty or all-punctuation input', () => {
    expect(slugifyProjectName('')).toBe('project');
    expect(slugifyProjectName('!!!')).toBe('project');
    expect(slugifyProjectName(undefined)).toBe('project');
  });

  it('leaves an already-valid slug alone', () => {
    expect(slugifyProjectName('already-slugged')).toBe('already-slugged');
  });
});

describe('listUserOrgs', () => {
  it('returns the logins of orgs the token can see', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      expect(url).toBe('https://api.github.com/user/orgs');
      return { ok: true, status: 200, json: async () => ([{ login: 'acme-corp', id: 1 }, { login: 'side-project', id: 2 }]) };
    }));
    const orgs = await listUserOrgs('gh-token');
    expect(orgs).toEqual([{ login: 'acme-corp' }, { login: 'side-project' }]);
  });

  it('throws when GitHub returns a non-OK status', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
    await expect(listUserOrgs('gh-token')).rejects.toThrow(/500/);
  });
});

describe('createRepo', () => {
  it('creates under the personal account when no org is given', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url, opts) => {
      expect(url).toBe('https://api.github.com/user/repos');
      const body = JSON.parse(opts.body);
      expect(body).toEqual({ name: 'q3-gtm-strategy', description: 'Q3 GTM Strategy', private: true, auto_init: true });
      return { ok: true, status: 201, json: async () => ({ owner: { login: 'alice' }, name: 'q3-gtm-strategy' }) };
    }));
    const result = await createRepo('gh-token', { name: 'q3-gtm-strategy', org: null, description: 'Q3 GTM Strategy' });
    expect(result).toEqual({ owner: 'alice', repo: 'q3-gtm-strategy' });
  });

  it('creates under an org when one is given', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      expect(url).toBe('https://api.github.com/orgs/acme-corp/repos');
      return { ok: true, status: 201, json: async () => ({ owner: { login: 'acme-corp' }, name: 'q3-gtm-strategy' }) };
    }));
    const result = await createRepo('gh-token', { name: 'q3-gtm-strategy', org: 'acme-corp' });
    expect(result).toEqual({ owner: 'acme-corp', repo: 'q3-gtm-strategy' });
  });

  it('throws REPO_EXISTS on a 422 name collision', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 422, json: async () => ({ message: 'name already exists on this account' }) })));
    const err = await createRepo('gh-token', { name: 'taken', org: null }).catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('REPO_EXISTS');
  });

  it('throws REPO_FORBIDDEN on a 403, using GitHub\'s message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403, json: async () => ({ message: 'Must have admin rights to Repository.' }) })));
    const err = await createRepo('gh-token', { name: 'blocked', org: 'locked-org' }).catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('REPO_FORBIDDEN');
    expect(err.message).toBe('Must have admin rights to Repository.');
  });

  it('throws a plain error for anything else non-OK', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 500, json: async () => ({}) })));
    const err = await createRepo('gh-token', { name: 'x', org: null }).catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBeUndefined();
    expect(err.message).toMatch(/500/);
  });
});

describe('suggesting a project name that is free', () => {
  // A name collision is the most reachable failure in new-project onboarding —
  // retrying the same name after any error is what people do — and GitHub's
  // wording leaves a non-technical manager with nothing to click.
  const ok = (statuses) => {
    let i = 0;
    globalThis.fetch = vi.fn(async () => ({ status: statuses[i++], json: async () => ({}) }));
  };

  afterEach(() => { vi.restoreAllMocks(); });

  it('offers the first name nobody has taken', async () => {
    ok([200, 404]);                       // -2 taken, -3 free
    expect(await suggestAvailableName('t', { name: 'gtm', owner: 'acme' })).toBe('gtm-3');
  });

  it('starts at -2, since -1 reads as a mistake', async () => {
    ok([404]);
    expect(await suggestAvailableName('t', { name: 'gtm', owner: 'acme' })).toBe('gtm-2');
  });

  it('gives up rather than hunting forever', async () => {
    ok([200, 200, 200, 200, 200]);
    expect(await suggestAvailableName('t', { name: 'gtm', owner: 'acme' })).toBe(null);
  });

  it('returns nothing when GitHub answers something it cannot read', async () => {
    // A rate limit is not "this name is free". Suggesting one on a 403 would
    // send the manager into the same failure again.
    ok([403]);
    expect(await suggestAvailableName('t', { name: 'gtm', owner: 'acme' })).toBe(null);
    // And stops there. Retrying four more times against a rate limit makes the
    // thing that caused it worse.
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });

  it('survives a network error, because it runs while handling one', async () => {
    globalThis.fetch = vi.fn(async () => { throw new Error('offline'); });
    expect(await suggestAvailableName('t', { name: 'gtm', owner: 'acme' })).toBe(null);
  });

  it('does nothing without a name or an owner', async () => {
    expect(await suggestAvailableName('t', { name: '', owner: 'acme' })).toBe(null);
    expect(await suggestAvailableName('t', { name: 'gtm', owner: '' })).toBe(null);
  });
});

describe('listing projects to pick from', () => {
  // The forms asked for owner/repo as free text, which means remembering the
  // exact spelling of something already chosen once — and a typo stores a
  // setting against a project that does not exist, failing silently later.
  const repos = (list) => vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => list })));

  it('offers what the token can push to', async () => {
    repos([
      { full_name: 'acme/ledger', private: true, permissions: { push: true } },
      { full_name: 'acme/docs', private: false, permissions: { push: true } },
    ]);
    expect(await listPushableRepos('t')).toEqual([
      { fullName: 'acme/ledger', private: true },
      { fullName: 'acme/docs', private: false },
    ]);
  });

  it('leaves out anything read-only', async () => {
    // Offering a repo they cannot write to is a choice that gets refused a
    // click later, which reads as a bug rather than a permission.
    repos([
      { full_name: 'acme/ledger', private: true, permissions: { push: true } },
      { full_name: 'someone/else', private: false, permissions: { push: false } },
    ]);
    expect((await listPushableRepos('t')).map(r => r.fullName)).toEqual(['acme/ledger']);
  });

  it('returns nothing rather than throwing when GitHub refuses', async () => {
    // This only fills a dropdown; a failed listing must leave the field usable.
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403, json: async () => ({}) })));
    expect(await listPushableRepos('t')).toEqual([]);
  });

  it('survives a network error the same way', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('offline'); }));
    expect(await listPushableRepos('t')).toEqual([]);
  });
});

describe('a 404 on the repo is marked for the web layer', () => {
  it('carries a code and status, and keeps its technical message for the CLI and logs', async () => {
    // A private repo the token cannot see reads as 404 (GitHub never confirms it
    // exists). The adapter keeps its developer wording but marks the error so the
    // hosted view can show plain copy without matching the prose. See #342.
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, text: async () => '', json: async () => ({}) })));
    const session = new GithubSession({ owner: 'acme', repo: 'ledger', ghToken: 't' });
    const err = await session.prefetch().catch(e => e);
    expect(err).toBeInstanceOf(Error);
    expect(err.code).toBe('GITHUB_REPO_404');
    expect(err.status).toBe(404);
    expect(err.message).toContain('acme/ledger not found');
    expect(err.message).toContain('PAT'); // the technical detail stays for the CLI
  });
});

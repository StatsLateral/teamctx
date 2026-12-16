import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { __resetMemory, kvSet, kvGet, keys } from './kv.js';
import { resolveGoogleMember, MemberAccessError } from './member-access.js';
import { lentAccessBroken } from './repo-access.js';

// A project on a GitHub App installation mints its own token; stub the mint so
// the one App-backed test below never reaches the network. No other test here
// sets an installation, so this does not affect the lent-path cases.
vi.mock('./github-app.js', () => ({ installationTokenFor: vi.fn(async () => 'ghs-install-token') }));

const OWNER = 'acme';
const REPO = 'ledger';

const CONFIG = {
  project: 'Ledger',
  managerKey: 'github:1001',
  members: [
    { key: 'git:mia@example.com', name: 'Mia', login: null, email: 'Mia@Example.com' },
    { key: 'github:alex', name: 'Alex', login: 'alex', email: null },
  ],
};

const lend = (token = 'ghp-project') =>
  kvSet(keys.projectGhCred(OWNER, REPO), { token, lentById: '1001', lentByLogin: 'manager' });

/** GitHub's contents API shape: base64 in a `content` field. */
function mockConfigFetch(config = CONFIG, { ok = true, status = 200 } = {}) {
  const fetchMock = vi.fn(async () => ({
    ok, status,
    json: async () => ({ content: Buffer.from(JSON.stringify(config)).toString('base64') }),
  }));
  globalThis.fetch = fetchMock;
  return fetchMock;
}

const google = (email, name = 'Mia') => ({ email, name, sub: 'g-1' });

beforeEach(() => __resetMemory());
afterEach(() => { vi.restoreAllMocks(); });

describe('a member who signed in with Google', () => {
  it('acts on the credential the project lent', async () => {
    await lend();
    mockConfigFetch();
    const r = await resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: REPO });
    expect(r.ghToken).toBe('ghp-project');
    expect(r.actor.name).toBe('Mia');
    // Their identity is the roster entry, so contributing from a clone and
    // contributing through an assistant come out as the same author.
    expect(r.actor.key).toBe('git:mia@example.com');
  });

  it('matches the roster regardless of how the address was capitalised', async () => {
    // The manager types the invite by hand; Google lowercases what it returns.
    await lend();
    mockConfigFetch();
    const r = await resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: REPO });
    expect(r.member.name).toBe('Mia');
  });

  it('reads the roster from the default branch, whatever ref the caller names', async () => {
    // A removed member must not be able to name an old branch where they are
    // still listed.
    await lend();
    const fetchMock = mockConfigFetch();
    await resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: REPO, ref: 'old-branch' });
    const asked = new URL(String(fetchMock.mock.calls[0][0]));
    expect(asked.searchParams.has('ref')).toBe(false);
  });

  it('is refused when the address is not on the roster', async () => {
    // Without this, any Google account anywhere is a member of every project
    // that lends a credential.
    await lend();
    mockConfigFetch();
    await expect(resolveGoogleMember({ googleUser: google('stranger@example.com'), owner: OWNER, repo: REPO }))
      .rejects.toThrow(MemberAccessError);
  });

  it('names the address it checked, since the usual mistake is the wrong Google account', async () => {
    await lend();
    mockConfigFetch();
    await expect(resolveGoogleMember({ googleUser: google('other@example.com'), owner: OWNER, repo: REPO }))
      .rejects.toThrow(/other@example\.com/);
  });

  it('is refused when the project has lent nothing', async () => {
    mockConfigFetch();
    await expect(resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: REPO }))
      .rejects.toThrow(/has not turned on GitHub access/);
  });

  it('cannot reach a project other than the one the credential was lent to', async () => {
    // The pinning: the credential is looked up by the owner/repo in the URL,
    // which is otherwise unchecked. Reaching a second repo with it is the
    // failure this prevents.
    await lend();
    const fetchMock = mockConfigFetch();
    await expect(resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: 'secrets' }))
      .rejects.toThrow(/has not turned on GitHub access/);
    expect(fetchMock, 'no repo should be read at all').not.toHaveBeenCalled();
  });

  it('does not match a member who has a login but no email', async () => {
    // Alex is on the roster as a GitHub user. A Google account claiming an
    // empty email field must not resolve to them.
    await lend();
    mockConfigFetch();
    await expect(resolveGoogleMember({ googleUser: google(''), owner: OWNER, repo: REPO }))
      .rejects.toThrow(MemberAccessError);
  });

  it('says plainly that the project, not their own sign-in, is at fault when the lent credential has stopped working', async () => {
    await lend();
    mockConfigFetch(CONFIG, { ok: false, status: 401 });
    await expect(resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: REPO }))
      .rejects.toThrow(/access to GitHub has lapsed/);
  });

  it("points at the manager, and never leaks the lender's address, even when the lent record holds one", async () => {
    // Thrown before the roster check, so any Google account trying to join a
    // lapsed project would see this — the lender's email must not be in it, and
    // the lender is not necessarily the manager anyway.
    await kvSet(keys.projectGhCred(OWNER, REPO), { token: 'ghp-project', lentById: '1001', lentByLogin: 'manager', lentByEmail: 'ada@example.com' });
    mockConfigFetch(CONFIG, { ok: false, status: 401 });
    await expect(resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: REPO }))
      .rejects.toThrow(/ask the project's manager/i);
    await expect(resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: REPO }))
      .rejects.not.toThrow(/ada@example\.com/);
  });

  it('does not treat a bare 404 on the config file as a lapse (the repo may simply have no config yet)', async () => {
    await lend();
    // A 404 from the contents endpoint is ambiguous — repo gone, or file absent —
    // so it falls through to the generic message and sets no "lapsed" marker.
    mockConfigFetch(CONFIG, { ok: false, status: 404 });
    await expect(resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: REPO }))
      .rejects.not.toThrow(/access to GitHub has lapsed/);
    expect(await lentAccessBroken(OWNER, REPO)).toBe(null);
  });

  it('records the lapse so the manager can be told, and clears it once a read goes through', async () => {
    await lend();
    // A refusal records the lapse.
    mockConfigFetch(CONFIG, { ok: false, status: 401 });
    await expect(resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: REPO })).rejects.toThrow();
    expect(await lentAccessBroken(OWNER, REPO)).toBeTruthy();
    // A later read that succeeds clears it — the lapse is over.
    mockConfigFetch();
    await resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: REPO });
    expect(await lentAccessBroken(OWNER, REPO)).toBe(null);
  });

  it('never records a lapse for a project on the GitHub App (it does not use the lent path)', async () => {
    // The App mints its own tokens and owns its own failures, so a refusal on an
    // App-backed read must not be written as a lapsed *lending*. Assert the raw
    // marker key directly, since the read helper also suppresses it when an
    // installation exists.
    await kvSet(keys.projectInstallation(OWNER, REPO), { installationId: 55 });
    mockConfigFetch(CONFIG, { ok: false, status: 401 });
    await expect(resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: REPO })).rejects.toThrow();
    expect(await kvGet(keys.projectLentBroken(OWNER, REPO))).toBeFalsy();
  });
});

describe('the manager signing in with Google', () => {
  // The manager is not on their own roster and has no reason to be. Without
  // this they are turned away from their own project for signing in the way
  // they tell everyone else to.
  const MANAGED = { ...CONFIG, managerKey: 'git:ada@example.com' };

  it('is let in on the identity the gate already holds', async () => {
    // An email is the one identity every surface agrees on: a clone reads it
    // from git config, Google hands it over verified. So the gate pinned from
    // a laptop recognises the same person arriving through Google.
    await lend();
    mockConfigFetch(MANAGED);
    const r = await resolveGoogleMember({ googleUser: google('ada@example.com', 'Ada'), owner: OWNER, repo: REPO });
    expect(r.isManager).toBe(true);
    expect(r.actor.key).toBe('git:ada@example.com');
  });

  it('does not need a roster entry to get in', async () => {
    await lend();
    mockConfigFetch(MANAGED);
    const r = await resolveGoogleMember({ googleUser: google('ada@example.com'), owner: OWNER, repo: REPO });
    expect(r.member).toBe(null);
  });

  it('still refuses a Google account that is neither manager nor member', async () => {
    await lend();
    mockConfigFetch(MANAGED);
    await expect(resolveGoogleMember({ googleUser: google('stranger@example.com'), owner: OWNER, repo: REPO }))
      .rejects.toThrow(MemberAccessError);
  });

  it('resolves an ordinary member to the same email namespace', async () => {
    // Mia is on the roster as git:mia@example.com, so contributing from a
    // clone and through an assistant come out as one author.
    await lend();
    mockConfigFetch(MANAGED);
    const r = await resolveGoogleMember({ googleUser: google('mia@example.com'), owner: OWNER, repo: REPO });
    expect(r.isManager).toBeUndefined();
    expect(r.actor.key).toBe('git:mia@example.com');
  });
});

describe('each refusal carries a fixed reason code, safe to log', () => {
  const reasonOf = async (who = 'mia@example.com') => {
    try { await resolveGoogleMember({ googleUser: google(who), owner: OWNER, repo: REPO }); }
    catch (e) { return e.reason; }
    return null;
  };

  it('names a project that lends nothing', async () => {
    expect(await reasonOf()).toBe('not_lent');
  });

  it('names a lent credential GitHub will not read the repo with, with GitHub\'s status', async () => {
    await lend();
    mockConfigFetch(CONFIG, { ok: false, status: 401 });
    expect(await reasonOf()).toBe('config_unreadable_401');
  });

  it('names an address that is not on the roster, without carrying the address', async () => {
    await lend();
    mockConfigFetch();
    const reason = await reasonOf('stranger@example.com');
    expect(reason).toBe('not_on_roster');
    expect(reason).not.toContain('stranger');
  });
});

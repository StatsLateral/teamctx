import { describe, it, expect, vi, beforeEach } from 'vitest';

const kvStore = new Map();
vi.mock('./oauth/kv.js', () => ({
  kvGet: vi.fn(async (k) => (kvStore.has(k) ? kvStore.get(k) : null)),
  kvSet: vi.fn(async (k, v) => { kvStore.set(k, v); }),
  kvDelete: vi.fn(async (k) => { kvStore.delete(k); }),
  keys: {
    personName: email => `teamctx:person:name:${String(email).toLowerCase()}`,
    personNameById: id => `teamctx:person:name:id:${id}`,
  },
}));

import { getPersonName, setPersonName, needsNameAsk, markNameAsked, clearPersonName } from './person-name.js';

beforeEach(() => { vi.clearAllMocks(); kvStore.clear(); });

describe('person-level chosen name', () => {
  it('returns null and needs an ask when nothing is stored', async () => {
    expect(await getPersonName({ email: 'a@b.com' })).toBe(null);
    expect(await needsNameAsk({ email: 'a@b.com' })).toBe(true);
  });

  it('saves by address and reads it back, case-insensitively', async () => {
    const stored = await setPersonName({ email: 'Priya@Example.com', name: ' Priya ' });
    expect(stored).toBe('Priya');
    expect(await getPersonName({ email: 'priya@example.com' })).toBe('Priya');
    expect(await needsNameAsk({ email: 'priya@example.com' })).toBe(false);
  });

  it('is found by numeric id when the sign-in exposed no address', async () => {
    await setPersonName({ githubId: '12345', name: 'Sam' });
    expect(await getPersonName({ githubId: '12345' })).toBe('Sam');
    // ...and the address lookup for a different person stays empty.
    expect(await getPersonName({ email: 'nobody@example.com' })).toBe(null);
  });

  it('writes under both identifiers so either arrival finds the name', async () => {
    await setPersonName({ email: 'sam@example.com', githubId: '7', name: 'Sam' });
    expect(await getPersonName({ email: 'sam@example.com' })).toBe('Sam');
    expect(await getPersonName({ githubId: '7' })).toBe('Sam');
  });

  it('refuses a blank name and stores nothing', async () => {
    expect(await setPersonName({ email: 'a@b.com', name: '   ' })).toBe('');
    expect(await getPersonName({ email: 'a@b.com' })).toBe(null);
  });

  it('caps an over-long name', async () => {
    const long = 'x'.repeat(200);
    const stored = await setPersonName({ email: 'a@b.com', name: long });
    expect(stored).toHaveLength(80);
  });

  it('remembers a skip so the person is not asked again', async () => {
    await markNameAsked({ email: 'a@b.com', githubId: '5' });
    expect(await needsNameAsk({ email: 'a@b.com' })).toBe(false);
    expect(await needsNameAsk({ githubId: '5' })).toBe(false);
    // ...but no name was invented from it.
    expect(await getPersonName({ email: 'a@b.com' })).toBe(null);
  });

  it('a skip marker never clobbers a name already chosen', async () => {
    await setPersonName({ email: 'a@b.com', name: 'Ada' });
    await markNameAsked({ email: 'a@b.com' });
    expect(await getPersonName({ email: 'a@b.com' })).toBe('Ada');
  });

  it('clears a chosen name back to nothing', async () => {
    await setPersonName({ email: 'a@b.com', githubId: '9', name: 'Ada' });
    await clearPersonName({ email: 'a@b.com', githubId: '9' });
    expect(await getPersonName({ email: 'a@b.com' })).toBe(null);
    expect(await getPersonName({ githubId: '9' })).toBe(null);
  });

  it('clearing with only the address still removes the id-keyed copy', async () => {
    // Set with both identifiers (a GitHub sign-in), then clear from a session
    // that knows only the address (a Google /me): the id copy must not survive
    // to resurrect the old name on the next id-only read.
    await setPersonName({ email: 'a@b.com', githubId: '9', name: 'Ada' });
    await clearPersonName({ email: 'a@b.com' });
    expect(await getPersonName({ email: 'a@b.com' })).toBe(null);
    expect(await getPersonName({ githubId: '9' })).toBe(null);
  });
});

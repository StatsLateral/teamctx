import { describe, it, expect, beforeEach } from 'vitest';
import { __resetMemory } from './kv.js';
import { takeDailyUrlFetch, DAILY_URL_FETCH_LIMIT } from './fetch-quota.js';

beforeEach(() => __resetMemory());

describe('takeDailyUrlFetch — a per-person daily cap on by-URL fetches', () => {
  const at = new Date('2026-09-15T12:00:00Z');

  it('allows up to the limit, then refuses', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await takeDailyUrlFetch({ key: 'u1', limit: 3, now: at })).ok, `fetch ${i + 1}`).toBe(true);
    }
    const refused = await takeDailyUrlFetch({ key: 'u1', limit: 3, now: at });
    expect(refused.ok).toBe(false);
    expect(refused.used).toBe(3);
    expect(refused.limit).toBe(3);
  });

  it('resets at the next UTC midnight', async () => {
    await takeDailyUrlFetch({ key: 'u1', limit: 1, now: at });
    expect((await takeDailyUrlFetch({ key: 'u1', limit: 1, now: at })).ok).toBe(false);
    const nextDay = new Date('2026-09-16T00:01:00Z');
    expect((await takeDailyUrlFetch({ key: 'u1', limit: 1, now: nextDay })).ok).toBe(true);
    expect((await takeDailyUrlFetch({ key: 'u1', limit: 1, now: at })).resetsAt).toBe('2026-09-16T00:00:00.000Z');
  });

  it('counts each person separately', async () => {
    await takeDailyUrlFetch({ key: 'u1', limit: 1, now: at });
    expect((await takeDailyUrlFetch({ key: 'u2', limit: 1, now: at })).ok).toBe(true);
  });

  it('counts a run of concurrent attempts atomically, so only the budget gets through', async () => {
    const results = await Promise.all(
      Array.from({ length: 5 }, () => takeDailyUrlFetch({ key: 'u1', limit: 3, now: at })));
    expect(results.filter(r => r.ok)).toHaveLength(3);
  });

  it('defaults to a generous standing limit', () => {
    expect(DAILY_URL_FETCH_LIMIT).toBeGreaterThanOrEqual(20);
  });
});

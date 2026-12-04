/**
 * A browser session slides: each request pushes its expiry forward so a tab in
 * use stays signed in (the reported bug was a fixed 1-hour session), bounded by
 * an absolute cap from first sign-in so it cannot live forever (#351).
 */
import { describe, it, expect } from 'vitest';
import { sessionSlideTtl } from './oauth-server.js';
import { TTL } from '../src/oauth/kv.js';

const DAY = 24 * 60 * 60 * 1000;

describe('sessionSlideTtl', () => {
  it('slides a fresh session the full idle window', () => {
    const now = 1_000_000_000_000;
    expect(sessionSlideTtl(now, now)).toBe(TTL.session);
  });

  it('keeps sliding the full window while well inside the absolute cap', () => {
    const now = 1_000_000_000_000;
    // Three days into a seven-day cap: more than a day of cap remains, so a
    // request still slides by the whole idle window.
    expect(sessionSlideTtl(now - 3 * DAY, now)).toBe(TTL.session);
  });

  it('shortens the slide to what the cap leaves, near the end', () => {
    const now = 1_000_000_000_000;
    const ttl = sessionSlideTtl(now - (TTL.sessionAbsolute * 1000 - 1000), now); // ~1s of cap left
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThan(TTL.session);
  });

  it('returns null past the absolute cap, so the person is signed out', () => {
    const now = 1_000_000_000_000;
    expect(sessionSlideTtl(now - TTL.sessionAbsolute * 1000, now)).toBeNull();
    expect(sessionSlideTtl(now - TTL.sessionAbsolute * 1000 - 5000, now)).toBeNull();
  });

  it('slides a session stored before the stamp existed, rather than signing it out', () => {
    expect(sessionSlideTtl(undefined)).toBe(TTL.session);
    expect(sessionSlideTtl(null)).toBe(TTL.session);
  });
});

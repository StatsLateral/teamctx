/**
 * The prefilled GitHub feature-request link behind the send_feedback tool (#378).
 * teamctx files nothing itself, so all this has to get right is the URL.
 */
import { describe, it, expect } from 'vitest';
import {
  featureRequestUrl, FEEDBACK_REPO, FEEDBACK_TEMPLATE, FEEDBACK_TITLE_MAX, FEEDBACK_BODY_MAX, FEEDBACK_MAX_URL,
} from './feedback-url.js';

const parse = (url) => new URL(url);

describe('featureRequestUrl', () => {
  it('points at a new issue on the public repo, from the feature-request template', () => {
    const u = parse(featureRequestUrl({ title: 'x', description: 'y' }));
    expect(u.origin + u.pathname).toBe(`https://github.com/${FEEDBACK_REPO}/issues/new`);
    expect(u.searchParams.get('template')).toBe(FEEDBACK_TEMPLATE);
  });

  it('prefills the title and the form\'s problem field, not a body param', () => {
    const u = parse(featureRequestUrl({ title: 'Add dark mode', description: 'I wish the pages had a dark theme.' }));
    expect(u.searchParams.get('title')).toBe('Add dark mode');
    // feature_request.yml is a GitHub issue *form*: its fields prefill by id.
    expect(u.searchParams.get('problem')).toBe('I wish the pages had a dark theme.');
    expect(u.searchParams.has('body')).toBe(false);
  });

  it('url-encodes special characters and newlines so the link survives', () => {
    const u = featureRequestUrl({ title: 'a & b?', description: 'line one\nline two=x' });
    // No raw delimiters leaked into the query.
    expect(u).not.toMatch(/problem=.*\n/);
    const parsed = parse(u);
    expect(parsed.searchParams.get('title')).toBe('a & b?');
    expect(parsed.searchParams.get('problem')).toBe('line one\nline two=x');
  });

  it('clips a long title and body, marking where they were cut', () => {
    const u = parse(featureRequestUrl({ title: 'T'.repeat(500), description: 'D'.repeat(5000) }));
    const title = u.searchParams.get('title');
    const problem = u.searchParams.get('problem');
    expect(title.length).toBe(FEEDBACK_TITLE_MAX);
    expect(problem.length).toBe(FEEDBACK_BODY_MAX);
    expect(title.endsWith('…')).toBe(true);
    expect(problem.endsWith('…')).toBe(true);
  });

  it('keeps the whole URL under the ceiling even when multi-byte text would blow it up', () => {
    // Each CJK character percent-encodes to nine characters, so a char-count cap
    // alone is not enough: the link must still be trimmed to length.
    const u = featureRequestUrl({ title: 'あ'.repeat(500), description: '東'.repeat(5000) });
    expect(u.length).toBeLessThanOrEqual(FEEDBACK_MAX_URL);
    expect(new URL(u).searchParams.get('template')).toBe(FEEDBACK_TEMPLATE);
  });

  it('leaves an empty title or description off rather than sending a blank param', () => {
    const u = parse(featureRequestUrl({ title: '   ', description: '' }));
    expect(u.searchParams.has('title')).toBe(false);
    expect(u.searchParams.has('problem')).toBe(false);
    expect(u.searchParams.get('template')).toBe(FEEDBACK_TEMPLATE);
  });

  it('does not throw when called with nothing', () => {
    expect(() => featureRequestUrl()).not.toThrow();
  });
});

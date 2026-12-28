import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { choosePage, signInPage, connectorAddressPage } from './connect.js';
import { SAFETY_NOTE, SAFETY_URL } from '../connect-steps.js';

/**
 * The safety warning at the connect step, and the four places the safety page
 * is linked from (#349). A manager and a member both pass through a connect
 * screen before anyone is invited in, so the warning has to be on each connect
 * surface — but not on the plain sign-in page, which the issue does not scope
 * it to (that is ordinary web sign-in, not connecting an assistant).
 */

describe('the safety warning at the connect step (#349)', () => {
  it('points at the safety page in plain words', () => {
    expect(SAFETY_NOTE).toMatch(/review what you approve/i);
    expect(SAFETY_NOTE).toMatch(/connect only in assistants you trust/i);
    expect(SAFETY_URL).toContain('docs/mcp-safety.md');
  });

  it('is on the connect page a manager or member first lands on', () => {
    const html = choosePage({ state: 's', project: 'Ledger' });
    expect(html).toContain(SAFETY_URL);
    expect(html).toContain('Using teamctx safely');
  });

  it('is NOT on the plain sign-in page — the issue scopes it to the connect step', () => {
    const html = signInPage({});
    expect(html).not.toContain(SAFETY_URL);
  });

  it('is on the page a member sees when pasting the connector address', () => {
    const html = connectorAddressPage({ address: 'https://x/api/mcp/a/b', projectUrl: 'https://x/project/a/b', project: 'Ledger' });
    expect(html).toContain(SAFETY_URL);
  });
});

describe('the safety page is linked from the four required places (#349)', () => {
  it.each([
    'README.md',
    'SECURITY.md',
    'docs/mcp-join.md',
    'docs/mcp-manager-guide.md',
  ])('%s links the safety page', (file) => {
    expect(readFileSync(file, 'utf8')).toContain('mcp-safety.md');
  });

  it('the safety page itself exists and credits the sources without copying them', () => {
    const page = readFileSync('docs/mcp-safety.md', 'utf8');
    expect(page).toMatch(/prompt injection/i);
    expect(page).toContain('developers.openai.com');
    expect(page).toContain('modelcontextprotocol.io');
  });
});

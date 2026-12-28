/**
 * The send_feedback MCP tool (#378): the user's idea becomes a prefilled GitHub
 * feature-request link that the user reviews and submits. teamctx files nothing,
 * so the handler needs no project context and has no side effect.
 */
import { describe, it, expect } from 'vitest';
import { TOOLS, toolsFor, annotationsFor, makeHandlers, callTool } from './server.js';
import { FEEDBACK_TEMPLATE } from '../src/feedback-url.js';

const ROOT = { owner: 'o', repo: 'r' };
const result = async (args) => JSON.parse((await callTool(makeHandlers(ROOT), ROOT, 'send_feedback', args)).content[0].text);

describe('the send_feedback tool surface', () => {
  it('is offered to a normal connection, with both fields required', () => {
    const def = TOOLS.find(t => t.name === 'send_feedback');
    expect(def).toBeDefined();
    expect(def.inputSchema.required).toEqual(['title', 'description']);
  });

  it('is read-only, since it only builds a link', () => {
    expect(annotationsFor('send_feedback')).toEqual({ readOnlyHint: true });
  });

  it('warns the assistant to keep team and project content out of a public issue', () => {
    const def = TOOLS.find(t => t.name === 'send_feedback');
    expect(def.description).toMatch(/public/i);
    expect(def.description).toMatch(/never the team|not for feedback about the user's own project|no team or project/i);
  });

  it('is offered to a normal connection but not to a headless agent one', () => {
    expect(toolsFor({}).some(t => t.name === 'send_feedback')).toBe(true);
    expect(toolsFor({ agent: { id: 'agent-1' } }).some(t => t.name === 'send_feedback')).toBe(false);
  });
});

describe('calling send_feedback', () => {
  it('returns a prefilled feature-request link, and tells the assistant nothing is posted until the user submits', async () => {
    const r = await result({ title: 'Add dark mode', description: 'I wish the pages had a dark theme.' });
    const u = new URL(r.url);
    expect(u.pathname).toBe('/StatsLateral/teamctx/issues/new');
    expect(u.searchParams.get('template')).toBe(FEEDBACK_TEMPLATE);
    expect(u.searchParams.get('title')).toBe('Add dark mode');
    expect(u.searchParams.get('problem')).toBe('I wish the pages had a dark theme.');
    expect(r.reportBack).toMatch(/nothing is posted until/i);
    expect(r.reportBack).toMatch(/public/i);
    expect(r.reportBack).toContain(r.url);
  });

  it('is refused for a headless agent', async () => {
    const agentRoot = { ...ROOT, agent: { id: 'agent-1' } };
    await expect(callTool(makeHandlers(agentRoot), agentRoot, 'send_feedback', { title: 't', description: 'd' }))
      .rejects.toThrow(/Unknown tool/);
  });
});

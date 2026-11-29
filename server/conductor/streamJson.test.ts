import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ClaudeStream, describeInput, toolLabel } from './streamJson';

const fixture = fs.readFileSync(path.join(import.meta.dirname, 'fixtures/claude-stream.jsonl'), 'utf8');

describe('Claude Code stream parsing', () => {
  it('turns a real run into a tool step with its result, plus the final answer', () => {
    const s = new ClaudeStream();
    // Arrives in arbitrary chunks, not whole lines.
    for (let i = 0; i < fixture.length; i += 97) s.push(fixture.slice(i, i + 97));
    s.end();
    expect(s.final).toMatchObject({ isError: false, text: expect.stringContaining('391') });
    const steps = s.all();
    expect(steps).toHaveLength(1); // the closing text is the answer itself
    expect(steps[0]).toMatchObject({ kind: 'tool', title: 'Bash', result: '391', done: true });
    expect(steps[0].text).toMatch(/command: echo \$\(\(17\*23\)\)/);
  });

  it('streams thinking and text token by token without duplicating them', () => {
    const s = new ClaudeStream();
    const ev = (event: object) => JSON.stringify({ type: 'stream_event', event }) + '\n';
    const updates = s.push(
      ev({ type: 'message_start', message: { id: 'm1' } }) +
        ev({ type: 'content_block_start', index: 0, content_block: { type: 'thinking' } }) +
        ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'The user wants ' } }) +
        ev({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'an EA.' } }) +
        JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'thinking', thinking: 'The user wants an EA.' }] } }) + '\n',
    );
    expect(updates.filter((u) => u.append).map((u) => u.step.text).join('')).toBe('The user wants an EA.');
    expect(s.all()).toEqual([expect.objectContaining({ kind: 'thinking', text: 'The user wants an EA.' })]);
  });

  it('labels Guildhall and connection tools readably', () => {
    expect(toolLabel('mcp__guildhall__hire_employee')).toBe('hire_employee');
    expect(toolLabel('mcp__guildhall__personal-gmail__search')).toBe('personal-gmail: search');
    expect(toolLabel('Bash')).toBe('Bash');
    expect(describeInput({ name: 'Ava', goals: ['inbox'], empty: '' })).toBe('name: Ava\ngoals: ["inbox"]');
  });

  it('hides Claude Code’s own tool-loading step', () => {
    const s = new ClaudeStream();
    s.push(JSON.stringify({ type: 'assistant', message: { id: 'm1', content: [{ type: 'tool_use', id: 't1', name: 'ToolSearch', input: { query: 'x' } }, { type: 'tool_use', id: 't2', name: 'mcp__guildhall__overview', input: {} }] } }) + '\n');
    s.push(JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'loaded' }] } }) + '\n');
    expect(s.all().map((x) => x.title)).toEqual(['overview']);
  });
});

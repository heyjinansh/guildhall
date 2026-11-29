/**
 * Turns Claude Code's `--output-format stream-json --include-partial-messages`
 * output into the steps you see in the chat while an agent works: its
 * thinking, what it says along the way, each tool it calls (with inputs and
 * results), and finally its answer. Same information the CLI shows.
 */
import type { Step, StepUpdate } from '../../src/runtime/types';
export type { Step, StepUpdate };

const MAX_RESULT = 1500;
/** Claude Code's own bookkeeping tools: not part of the agent's work, so not shown. */
const HIDDEN_TOOLS = new Set(['ToolSearch']);
const MAX_INPUT = 600;

/** "mcp__guildhall__hire_employee" → "hire_employee"; "mcp__personal-gmail__search" → "personal-gmail: search". */
export function toolLabel(name: string): string {
  const m = name.match(/^mcp__([^_]+(?:_[^_]+)*?)__(.+)$/);
  if (!m) return name;
  // Connection tools come through Guildhall as "<connection>__<tool>".
  return m[1] === 'guildhall' ? m[2].replace('__', ': ') : `${m[1]}: ${m[2]}`;
}

/** Tool inputs as short "key: value" lines. */
export function describeInput(input: unknown): string {
  if (input === null || typeof input !== 'object') return input === undefined ? '' : String(input);
  return Object.entries(input as Record<string, unknown>)
    .filter(([, v]) => v !== undefined && v !== '')
    .map(([k, v]) => {
      const s = typeof v === 'string' ? v : JSON.stringify(v);
      return `${k}: ${s.length > MAX_INPUT ? `${s.slice(0, MAX_INPUT)}…` : s}`;
    })
    .join('\n');
}

function resultText(content: unknown): string {
  const s = Array.isArray(content)
    ? content.map((c) => (c && typeof c === 'object' && 'text' in c ? String((c as { text: unknown }).text) : '')).join('\n')
    : typeof content === 'string'
      ? content
      : JSON.stringify(content ?? '');
  return s.length > MAX_RESULT ? `${s.slice(0, MAX_RESULT)}…` : s;
}

interface Block {
  type: string;
  text?: string;
  thinking?: string;
  name?: string;
  id?: string;
  input?: unknown;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
}

export class ClaudeStream {
  private steps = new Map<string, Step>();
  private order: string[] = [];
  private msgId = '';
  /** Message ids whose text/thinking already arrived token by token. */
  private streamed = new Set<string>();
  private toolStep = new Map<string, string>();
  private buffer = '';
  final?: { text: string; isError: boolean };
  /** Text streamed so far (for the plain-output fallback). */
  textSoFar = '';

  /** Feed raw stdout; returns the step changes it caused. */
  push(chunk: string): StepUpdate[] {
    this.buffer += chunk;
    const lines = this.buffer.split('\n');
    this.buffer = lines.pop() ?? '';
    return lines.flatMap((l) => this.line(l));
  }

  /** Call when the process ends, to handle a last line without a newline. */
  end(): StepUpdate[] {
    const rest = this.buffer;
    this.buffer = '';
    return rest.trim() ? this.line(rest) : [];
  }

  /** Every step so far, in order, with the final answer's own text step removed. */
  all(): Step[] {
    const list = this.order.map((id) => this.steps.get(id)!).filter((s) => s.kind !== 'text' || s.text.trim());
    const last = list[list.length - 1];
    if (last?.kind === 'text' && this.final && last.text.trim() === this.final.text.trim()) list.pop();
    return list;
  }

  private upsert(u: StepUpdate): StepUpdate {
    const prev = this.steps.get(u.step.id);
    if (!prev) {
      this.order.push(u.step.id);
      this.steps.set(u.step.id, { kind: 'text', text: '', ...u.step } as Step);
    } else if (u.append) {
      prev.text += u.step.text ?? '';
    } else {
      Object.assign(prev, u.step);
    }
    return u;
  }

  private line(raw: string): StepUpdate[] {
    let e: Record<string, unknown>;
    try {
      e = JSON.parse(raw);
    } catch {
      return []; // not JSON (a warning line); ignore
    }
    const out: StepUpdate[] = [];
    if (e.type === 'stream_event') {
      const ev = e.event as Record<string, unknown>;
      if (ev.type === 'message_start') this.msgId = String((ev.message as { id?: string })?.id ?? `m${this.order.length}`);
      const id = `${this.msgId}:${ev.index}`;
      if (ev.type === 'content_block_start') {
        const b = ev.content_block as Block;
        if (b.type === 'thinking') out.push(this.upsert({ step: { id, kind: 'thinking', text: '' } }));
        else if (b.type === 'text') out.push(this.upsert({ step: { id, kind: 'text', text: '' } }));
        else if (b.type === 'tool_use' && !HIDDEN_TOOLS.has(b.name ?? '')) {
          this.toolStep.set(b.id ?? id, id);
          out.push(this.upsert({ step: { id, kind: 'tool', title: toolLabel(b.name ?? 'tool'), text: '' } }));
        }
      } else if (ev.type === 'content_block_delta') {
        const d = ev.delta as { type: string; text?: string; thinking?: string };
        if (d.type === 'text_delta' && d.text) {
          this.streamed.add(this.msgId);
          this.textSoFar += d.text;
          out.push(this.upsert({ step: { id, text: d.text }, append: true }));
        } else if (d.type === 'thinking_delta' && d.thinking) {
          this.streamed.add(this.msgId);
          out.push(this.upsert({ step: { id, text: d.thinking }, append: true }));
        }
      }
    } else if (e.type === 'assistant') {
      const m = e.message as { id: string; content: Block[] };
      m.content.forEach((b, i) => {
        const id = `${m.id}:${i}`;
        if (b.type === 'tool_use') {
          if (HIDDEN_TOOLS.has(b.name ?? '')) return;
          this.toolStep.set(b.id ?? id, id);
          out.push(this.upsert({ step: { id, kind: 'tool', title: toolLabel(b.name ?? 'tool'), text: describeInput(b.input) } }));
        } else if (!this.streamed.has(m.id)) {
          // No token stream for this message: take the whole block now.
          if (b.type === 'thinking' && b.thinking) out.push(this.upsert({ step: { id, kind: 'thinking', text: b.thinking } }));
          if (b.type === 'text' && b.text) {
            this.textSoFar += b.text;
            out.push(this.upsert({ step: { id, kind: 'text', text: b.text } }));
          }
        }
      });
    } else if (e.type === 'user') {
      const m = e.message as { content: Block[] | string };
      if (Array.isArray(m.content)) {
        for (const b of m.content) {
          if (b.type !== 'tool_result') continue;
          const id = this.toolStep.get(b.tool_use_id ?? '');
          if (id) out.push(this.upsert({ step: { id, result: resultText(b.content), error: !!b.is_error, done: true } }));
        }
      }
    } else if (e.type === 'result') {
      this.final = { text: String(e.result ?? this.textSoFar), isError: !!e.is_error || e.subtype !== 'success' };
    }
    return out;
  }
}

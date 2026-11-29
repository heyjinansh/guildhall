/**
 * A fake runtime that makes the world feel alive with zero setup.
 * Replace with a real adapter once agents are wired up — see docs/ARCHITECTURE.md.
 */
import type { ChannelKind } from '../core/schema';
import type { Workforce } from '../core/workforce';
import type { AgentRuntime, AgentStatus, Listener, RuntimeEvent } from './types';

const PHRASES: Record<ChannelKind, string[]> = {
  context: ['Shared latest site survey', 'Clarified scope constraints', 'Forwarded stakeholder notes'],
  tasks: ['Assigned: review load cases', 'Assigned: draft estimate', 'Assigned: check compliance'],
  reports: ['Draft complete — 2 open risks', 'Estimate within 5%', 'Review passed with notes'],
  budget: ['Allocated Q3 budget', 'Approved revised envelope', 'Held 10% contingency'],
  costs: ['Submitted cost breakdown', 'Requested additional spend', 'Reported actuals vs plan'],
  priorities: ['Focus on community launch', 'Safety review is top priority', 'Defer nice-to-haves'],
  updates: ['Milestone reached', 'Timeline updated', 'Public update drafted'],
};

const ACTIVITIES: Record<AgentStatus, string[]> = {
  idle: [''],
  thinking: ['Planning next step', 'Weighing options', 'Reading context'],
  working: ['Running analysis', 'Drafting document', 'Crunching numbers', 'Searching references'],
  talking: ['Coordinating'],
  blocked: ['Waiting on input'],
};

const LEARNINGS = [
  'Ask for unit conventions before starting calculations.',
  'Summaries land better when they lead with the decision needed.',
  'Flag cost risks early rather than at the final review.',
  'Cross-check supplier quotes against at least two sources.',
];

const VOICE_LEARNINGS = [
  'This audience prefers shorter sentences.',
  'Open with a personal touch before the ask.',
  'Avoid jargon; spell out acronyms.',
];

const pick = <T,>(xs: T[]): T => xs[Math.floor(Math.random() * xs.length)];

export class SimulatedRuntime implements AgentRuntime {
  readonly name = 'Simulated';
  private listeners = new Set<Listener>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private seq = 0;

  start(wf: Workforce) {
    this.stop();
    this.timer = setInterval(() => this.tick(wf), 700);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  subscribe(fn: Listener) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  instruct(projectId: string, agentId: string, text: string) {
    this.emit({ type: 'status', at: Date.now(), projectId, agentId, status: 'thinking', activity: `Instruction: ${text}` });
  }

  private emit(e: RuntimeEvent) {
    for (const l of this.listeners) l(e);
  }

  private tick(wf: Workforce) {
    const active = wf.projects.filter((p) => p.def.status === 'active');
    if (!active.length) return;
    const p = pick(active);
    const now = Date.now();
    const roll = Math.random();

    if (roll < 0.55 && p.channels.length) {
      const c = pick(p.channels);
      this.emit({ type: 'status', at: now, projectId: p.def.id, agentId: c.from, status: 'talking', activity: `→ ${c.to}` });
      this.emit({
        type: 'message',
        at: now,
        id: `m${this.seq++}`,
        projectId: p.def.id,
        channelId: c.id,
        from: c.from,
        to: c.to,
        kind: c.carries,
        text: pick(PHRASES[c.carries]),
      });
      this.emit({ type: 'status', at: now, projectId: p.def.id, agentId: c.to, status: 'thinking', activity: pick(ACTIVITIES.thinking) });
    } else if (roll < 0.97) {
      const a = pick(p.agents);
      const status = pick<AgentStatus>(['working', 'working', 'thinking', 'idle', 'blocked']);
      this.emit({ type: 'status', at: now, projectId: p.def.id, agentId: a.id, status, activity: pick(ACTIVITIES[status]) });
    } else {
      const a = pick(p.agents.filter((x) => x.templateId));
      if (a?.templateId) {
        // Variants sometimes learn about tone (kept on the variant); otherwise the
        // learning is about mechanics and goes to the shared base specialist.
        const voice = a.variantId && Math.random() < 0.5;
        this.emit({
          type: 'learning',
          at: now,
          templateId: a.templateId,
          variantId: voice ? a.variantId : null,
          projectId: p.def.id,
          agentId: a.id,
          text: voice ? pick(VOICE_LEARNINGS) : pick(LEARNINGS),
        });
      }
    }
  }
}

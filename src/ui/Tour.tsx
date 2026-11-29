/**
 * Guided tour of the demo. Each step can point at a region of the screen and
 * drive the app (open a project, select an agent) so the user sees the thing
 * being explained.
 */
export type Spot = 'guild' | 'stage' | 'inspector' | 'topbar';

export interface TourStep {
  title: string;
  body: string;
  spot?: Spot;
  /** Navigate before showing this step. null = World view. */
  project?: string | null;
  agent?: string | null;
}

export const DEMO_TOUR: TourStep[] = [
  {
    title: 'Welcome to Guildhall',
    body: 'This is the World. Every island is a project, and the little tokens are the agents working on it. Everything in this demo is simulated, so explore freely.',
    spot: 'stage',
    project: null,
  },
  {
    title: 'Specialists',
    body: 'Specialists are reusable, skill-based agents. One specialist can be cloned into many projects, and everything it learns is shared by every clone. Notice Drafter has two variants: work and personal.',
    spot: 'guild',
  },
  {
    title: 'Inside a project',
    body: 'The generalist sits in the middle and owns the project’s domain knowledge and spec. Specialists ring around it; sub-teams fan out from their lead (the engineer leads Safety, Design and Costing).',
    spot: 'stage',
    project: 'harbor-bridge',
    agent: 'generalist',
  },
  {
    title: 'Channels',
    body: 'Lines are channels, coloured by what they carry: context, budget, costs, priorities… The dots travelling along them are messages. Finance sends budget to Marketing; Marketing sends costs back.',
    spot: 'stage',
    project: 'harbor-bridge',
    agent: null,
  },
  {
    title: 'Inspect any agent',
    body: 'Click an agent to see its role, skills, links and live activity. This is the Lead Engineer, a clone of the structural-engineer specialist.',
    spot: 'inspector',
    project: 'harbor-bridge',
    agent: 'engineer',
  },
  {
    title: 'Variants: same skills, different voice',
    body: 'The Work Drafter is the drafter specialist’s “work” variant. Drafting mechanics, and what it learns about them, are shared; its voice, and what it learns about tone, belong to this variant only.',
    spot: 'inspector',
    project: 'harbor-bridge',
    agent: 'comms',
  },
  {
    title: 'The same specialist, elsewhere',
    body: 'In Personal Life the same drafter runs as its “personal” variant: warm and casual instead of formal.',
    spot: 'inspector',
    project: 'personal',
    agent: 'drafter',
  },
  {
    title: 'Your turn',
    body: 'Switch to “My workforce” to set up your own: connect your AI tools, create a project and its generalist, and add specialists. You can come back to the demo any time.',
    spot: 'topbar',
    project: null,
  },
];

interface Props {
  steps: TourStep[];
  index: number;
  onNext: () => void;
  onBack: () => void;
  onClose: () => void;
  onFinish: () => void;
}

export function TourCard({ steps, index, onNext, onBack, onClose, onFinish }: Props) {
  const step = steps[index];
  const last = index === steps.length - 1;
  return (
    <div className="tour-card" role="dialog" aria-label="Demo tour">
      <div className="tour-progress">
        Step {index + 1} of {steps.length}
        <button className="ghost" onClick={onClose} aria-label="Close tour">✕</button>
      </div>
      <h3 className="tour-title">{step.title}</h3>
      <p>{step.body}</p>
      <div className="tour-actions">
        <button className="ghost" onClick={onBack} disabled={index === 0}>Back</button>
        {last ? (
          <button className="primary-sm" onClick={onFinish}>Set up my workforce →</button>
        ) : (
          <button className="primary-sm" onClick={onNext}>Next</button>
        )}
      </div>
    </div>
  );
}

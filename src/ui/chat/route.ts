/**
 * The app's address, kept in the URL hash so the browser's back and forward
 * buttons move between screens inside Guildhall.
 *
 *   #/            your chat with the Chief of Staff
 *   #/team/ea     a team's group chat (an employee or a project)
 *   #/team/ea/drafter   your direct chat with one agent
 *   #/demo        the simulated demo
 */
import { useEffect, useState } from 'react';

export type Route = { view: 'demo' } | { view: 'hall' } | { view: 'team'; projectId: string; agentId?: string };

export function parseRoute(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  if (parts[0] === 'demo') return { view: 'demo' };
  if (parts[0] === 'team' && parts[1]) return { view: 'team', projectId: parts[1], ...(parts[2] ? { agentId: parts[2] } : {}) };
  return { view: 'hall' };
}

export function routeHash(r: Route): string {
  if (r.view === 'demo') return '#/demo';
  if (r.view === 'team') return `#/team/${encodeURIComponent(r.projectId)}${r.agentId ? `/${encodeURIComponent(r.agentId)}` : ''}`;
  return '#/';
}

/** The conversation a route shows. */
export function routeThread(r: Route): string {
  if (r.view === 'team') return r.agentId ? `dm:${r.projectId}/${r.agentId}` : `group:${r.projectId}`;
  return 'hall';
}

export function useRoute(): [Route, (r: Route) => void] {
  const [route, setRoute] = useState(() => parseRoute(window.location.hash));
  useEffect(() => {
    const on = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  const navigate = (r: Route) => {
    const h = routeHash(r);
    if (h !== window.location.hash) window.location.hash = h; // adds a history entry
  };
  return [route, navigate];
}

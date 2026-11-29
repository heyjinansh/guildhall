/**
 * Only this machine's own pages may use Guildhall's API.
 *
 * Without this, any website open in your browser could send requests to
 * http://localhost:5173/api/... (or reach it by DNS rebinding) and, for
 * example, approve an agent's email. Requests must name a local host, and
 * browser requests must come from Guildhall's own page.
 *
 * To open Guildhall from another device (e.g. your Mac mini by its LAN name),
 * add that host to GUILDHALL_ALLOWED_HOSTS (comma-separated).
 */
import type { Plugin } from 'vite';

const LOCAL = ['localhost', '127.0.0.1', '::1'];

export function allowedHost(hostHeader: string | undefined, extra = process.env.GUILDHALL_ALLOWED_HOSTS ?? ''): boolean {
  if (!hostHeader) return false;
  const host = hostHeader.replace(/:\d+$/, '').replace(/^\[(.*)\]$/, '$1').toLowerCase();
  const ok = [...LOCAL, ...extra.split(',').map((h) => h.trim().toLowerCase()).filter(Boolean)];
  return ok.includes(host) || host.endsWith('.localhost');
}

export function sameOrigin(origin: string | undefined, hostHeader: string | undefined): boolean {
  if (!origin) return true; // not a cross-site browser request (curl, the MCP server, top-level navigation)
  try {
    return new URL(origin).host === hostHeader;
  } catch {
    return false;
  }
}

export function apiGuard(): Plugin {
  return {
    name: 'guildhall-api-guard',
    configureServer(server) {
      server.middlewares.use('/api', (req, res, next) => {
        if (!allowedHost(req.headers.host) || !sameOrigin(req.headers.origin, req.headers.host) || req.headers['sec-fetch-site'] === 'cross-site') {
          res.statusCode = 403;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify({ error: 'Guildhall only accepts requests from its own page on this machine. See GUILDHALL_ALLOWED_HOSTS.' }));
          return;
        }
        next();
      });
    },
  };
}

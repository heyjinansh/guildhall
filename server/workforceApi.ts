/**
 * Dev-server API that lets the IDE create workforce files on disk.
 * Everything still ends up as plain YAML in /workforce, so a fork's workforce
 * is versioned, diffable and shareable like code.
 *
 *   POST /api/workforce/specialists                 body: Specialist
 *   POST /api/workforce/specialists/:id/variants    body: Variant
 *   POST /api/workforce/projects                    body: ProjectDef
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';
import { parseDocument, stringify } from 'yaml';
import { ZodError, ZodTypeAny } from 'zod';
import { ProjectSchema, SpecialistSchema, VariantSchema } from '../src/core/schema';

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 1_000_000) throw new HttpError(413, 'body too large');
  }
  try {
    return JSON.parse(body);
  } catch {
    throw new HttpError(400, 'invalid JSON');
  }
}

function validate<T extends ZodTypeAny>(schema: T, data: unknown) {
  try {
    return schema.parse(data);
  } catch (e) {
    if (e instanceof ZodError) {
      throw new HttpError(422, e.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '));
    }
    throw e;
  }
}

const exists = (p: string) => fs.access(p).then(() => true, () => false);

/** Drop empty strings/arrays so generated YAML stays readable. */
function prune(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(prune);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      const p = prune(x);
      if (p === '' || p === undefined || (Array.isArray(p) && p.length === 0)) continue;
      if (p && typeof p === 'object' && !Array.isArray(p) && Object.keys(p).length === 0) continue;
      out[k] = p;
    }
    return out;
  }
  return v;
}

export function createHandlers(root: string) {
  const dir = (kind: 'specialists' | 'projects') => path.join(root, 'workforce', kind);

  async function writeNew(kind: 'specialists' | 'projects', id: string, data: unknown) {
    const file = path.join(dir(kind), `${id}.yaml`);
    if (await exists(file)) throw new HttpError(409, `${kind}/${id}.yaml already exists`);
    await fs.mkdir(dir(kind), { recursive: true });
    await fs.writeFile(file, stringify(prune(data), { lineWidth: 100 }));
    return { file: path.relative(root, file) };
  }

  return {
    async createSpecialist(body: unknown) {
      const s = validate(SpecialistSchema, body);
      return writeNew('specialists', s.id, s);
    },
    async createProject(body: unknown) {
      const p = validate(ProjectSchema, body);
      return writeNew('projects', p.id, p);
    },
    async addVariant(specialistId: string, body: unknown) {
      const v = validate(VariantSchema, body);
      const file = path.join(dir('specialists'), `${specialistId}.yaml`);
      if (!/^[a-z0-9-]+$/.test(specialistId) || !(await exists(file))) {
        throw new HttpError(404, `specialist "${specialistId}" not found`);
      }
      // Edit via a Document so hand-written comments in the file survive.
      const doc = parseDocument(await fs.readFile(file, 'utf8'));
      const existing = (doc.toJS()?.variants ?? []) as { id: string }[];
      if (existing.some((x) => x.id === v.id)) throw new HttpError(409, `variant "${v.id}" already exists`);
      if (!doc.has('variants')) doc.set('variants', doc.createNode([]));
      (doc.get('variants') as { add(n: unknown): void }).add(doc.createNode(prune(v)));
      await fs.writeFile(file, doc.toString({ lineWidth: 100 }));
      return { file: path.relative(root, file) };
    },
  };
}

export function workforceApi(): Plugin {
  return {
    name: 'guildhall-workforce-api',
    configureServer(server) {
      const h = createHandlers(server.config.root);
      server.middlewares.use('/api/workforce', async (req: IncomingMessage, res: ServerResponse, next) => {
        const send = (status: number, payload: unknown) => {
          res.statusCode = status;
          res.setHeader('content-type', 'application/json');
          res.end(JSON.stringify(payload));
        };
        try {
          if (req.method !== 'POST') return next();
          const url = req.url ?? '/';
          let m: RegExpMatchArray | null;
          if (url === '/specialists') return send(201, await h.createSpecialist(await readJson(req)));
          if (url === '/projects') return send(201, await h.createProject(await readJson(req)));
          if ((m = url.match(/^\/specialists\/([^/]+)\/variants$/)))
            return send(201, await h.addVariant(decodeURIComponent(m[1]), await readJson(req)));
          return send(404, { error: 'not found' });
        } catch (e) {
          send(e instanceof HttpError ? e.status : 500, { error: e instanceof Error ? e.message : String(e) });
        }
      });
    },
  };
}

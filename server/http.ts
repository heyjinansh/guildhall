/** Small helpers shared by the dev-server APIs. */
import type { IncomingMessage, ServerResponse } from 'node:http';
import { ZodError, ZodTypeAny } from 'zod';

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export async function readJson(req: IncomingMessage): Promise<unknown> {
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

export function validate<T extends ZodTypeAny>(schema: T, data: unknown) {
  try {
    return schema.parse(data);
  } catch (e) {
    if (e instanceof ZodError) {
      throw new HttpError(422, e.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '));
    }
    throw e;
  }
}

export function sendJson(res: ServerResponse, status: number, payload: unknown) {
  res.statusCode = status;
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(payload));
}

export function sendError(res: ServerResponse, e: unknown) {
  sendJson(res, e instanceof HttpError ? e.status : 500, { error: e instanceof Error ? e.message : String(e) });
}

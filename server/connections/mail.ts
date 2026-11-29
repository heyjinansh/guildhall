/**
 * Helpers shared by every email connection (Gmail, IMAP): making outgoing
 * headers safe and turning HTML mail into readable text.
 */
import { ConnError } from './types';

/** Header values must be one line, or an agent could add headers (e.g. a Bcc). */
export const clean = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

export const addresses = (s: string) =>
  clean(s)
    .split(/[,;]/)
    .map((a) => a.trim())
    .filter(Boolean);

const ADDRESS = /^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$|<[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>$/;

export interface OutgoingEmail {
  to: string;
  cc?: string;
  subject: string;
  body: string;
  inReplyTo?: string;
  references?: string;
}

export interface SafeHeaders {
  to: string[];
  cc: string[];
  subject: string;
  inReplyTo?: string;
  references?: string;
}

/** Check recipients and strip line breaks from every header value. */
export function safeHeaders(m: OutgoingEmail): SafeHeaders {
  const to = addresses(m.to);
  const cc = addresses(m.cc ?? '');
  if (!to.length) throw new ConnError('to is required');
  for (const a of [...to, ...cc]) if (!ADDRESS.test(a)) throw new ConnError(`not an email address: ${a}`);
  return {
    to,
    cc,
    subject: clean(m.subject),
    ...(m.inReplyTo ? { inReplyTo: clean(m.inReplyTo), references: clean(m.references || m.inReplyTo) } : {}),
  };
}

export const stripHtml = (h: string) =>
  h
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/p>|<\/div>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

export const MAX_BODY = 20_000;
export const truncate = (text: string) => (text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}\n…(truncated)` : text);

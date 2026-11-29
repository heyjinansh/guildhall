/**
 * Renders markdown (specs, instructions, agent replies) as a formatted
 * document. Output is sanitised: agent-written text can come from emails or
 * web pages, so no scripts, event handlers or iframes get through.
 */
import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useMemo } from 'react';

marked.setOptions({ gfm: true, breaks: true });

// Links open in a new tab and never get access to this page.
DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (node.tagName === 'A') {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  }
});

export function Markdown({ text, className = '' }: { text: string; className?: string }) {
  const html = useMemo(
    () => DOMPurify.sanitize(marked.parse(text ?? '', { async: false }) as string, { FORBID_TAGS: ['style', 'form', 'input', 'img'] }),
    [text],
  );
  return <div className={`md ${className}`} dangerouslySetInnerHTML={{ __html: html }} />;
}

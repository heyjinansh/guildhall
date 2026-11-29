/**
 * Guildhall MCP server. Each provider CLI launches this for an agent's run;
 * it forwards tool calls to the local conductor, which knows (from the per-run
 * token) which project and agent is calling and applies the guardrails.
 */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { GUILDHALL_TOOLS } from './tools';

const url = process.env.GUILDHALL_URL ?? 'http://localhost:5173';
const token = process.env.GUILDHALL_TOKEN ?? '';

const server = new Server({ name: 'guildhall', version: '0.1.0' }, { capabilities: { tools: {} } });

// Each agent sees Guildhall's own tools plus the connected accounts it was given access to.
server.setRequestHandler(ListToolsRequestSchema, async () => {
  try {
    const res = await fetch(`${url}/api/agent/_tools`, { headers: { 'x-guildhall-token': token } });
    if (res.ok) return { tools: ((await res.json()) as { tools: typeof GUILDHALL_TOOLS }).tools };
  } catch {
    /* conductor unreachable: fall back to the built-in list */
  }
  return { tools: GUILDHALL_TOOLS };
});

server.setRequestHandler(CallToolRequestSchema, async (req) => {
  try {
    const res = await fetch(`${url}/api/agent/${encodeURIComponent(req.params.name)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-guildhall-token': token },
      body: JSON.stringify(req.params.arguments ?? {}),
    });
    const j = (await res.json()) as { ok?: boolean; message?: string; error?: string; data?: unknown; approvalId?: string };
    const text = [j.message ?? j.error ?? `HTTP ${res.status}`, j.data === undefined ? '' : JSON.stringify(j.data, null, 2)].filter(Boolean).join('\n\n');
    // Waiting for approval is not an error: the agent should carry on with other work.
    return { content: [{ type: 'text', text }], isError: !res.ok || (j.ok === false && !j.approvalId) };
  } catch (e) {
    return { content: [{ type: 'text', text: `Guildhall is not reachable: ${(e as Error).message}` }], isError: true };
  }
});

await server.connect(new StdioServerTransport());

/**
 * Any MCP server as a connection (Slack, Notion, WhatsApp bridges, your own
 * scripts…). Guildhall starts the server itself, with its secrets in the
 * environment, and relays the agent's tool calls. The agent's AI tool never
 * starts it and never sees its environment.
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { getDefaultEnvironment, StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Connection } from '../../src/core/connections';
import { CallResult, ConnError, ConnStatus, ConnTool, Driver, DriverContext } from './types';

type McpDef = Extract<Connection, { kind: 'mcp' }>;

export function mcpDriver(ctx: DriverContext<McpDef>): Driver {
  const { def } = ctx;
  let client: Promise<Client> | undefined;
  let cached: ConnTool[] | undefined;
  let lastError: string | undefined;

  async function env() {
    const out: Record<string, string> = { ...getDefaultEnvironment() };
    for (const [k, v] of Object.entries(def.env)) {
      if (v.startsWith('secret:')) {
        const s = await ctx.secret(v.slice('secret:'.length));
        if (s === undefined) throw new ConnError(`secret ${v.slice(7)} for ${k} is not saved`);
        out[k] = s;
      } else out[k] = v;
    }
    return out;
  }

  function connect(): Promise<Client> {
    client ??= (async () => {
      const c = new Client({ name: 'guildhall', version: '0.1.0' });
      const transport = new StdioClientTransport({ command: def.command, args: def.args, env: await env(), stderr: 'pipe' });
      transport.onclose = () => {
        client = undefined;
        cached = undefined;
      };
      await c.connect(transport);
      return c;
    })().catch((e) => {
      client = undefined;
      lastError = (e as Error).message;
      throw new ConnError(`Could not start ${def.name} (${def.command}): ${lastError}`);
    });
    return client;
  }

  return {
    async tools() {
      if (cached) return cached;
      const c = await connect();
      const { tools } = await c.listTools();
      cached = tools.map((t) => ({
        name: t.name,
        description: t.description ?? '',
        inputSchema: (t.inputSchema as ConnTool['inputSchema']) ?? { type: 'object', properties: {} },
        effect: def.readTools.includes(t.name) || t.annotations?.readOnlyHint === true ? 'read' : 'write',
        summarize: (a) => `${def.name}: ${t.name} ${JSON.stringify(a).slice(0, 120)}`,
        preview: (a) => JSON.stringify(a, null, 2),
      }));
      return cached;
    },
    async call(tool, args): Promise<CallResult> {
      const c = await connect();
      const r = (await c.callTool({ name: tool, arguments: args })) as { content?: { type: string; text?: string }[]; isError?: boolean };
      const text = (r.content ?? []).map((p) => (p.type === 'text' ? p.text : `[${p.type}]`)).join('\n');
      if (r.isError) throw new ConnError(text || `${tool} failed`);
      return { message: text || 'done' };
    },
    async status(): Promise<ConnStatus> {
      try {
        const t = await this.tools();
        return { ok: true, message: `${t.length} tool(s): ${t.map((x) => x.name).slice(0, 8).join(', ')}${t.length > 8 ? '…' : ''}` };
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      }
    },
    stop() {
      void client?.then((c) => c.close()).catch(() => {});
      client = undefined;
    },
  };
}

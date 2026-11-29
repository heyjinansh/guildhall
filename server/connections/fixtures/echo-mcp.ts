/** A tiny MCP server for tests: one read-only tool and one that "posts". */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';

const server = new Server({ name: 'echo', version: '1.0.0' }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [
    { name: 'lookup', description: 'Look something up', inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, annotations: { readOnlyHint: true } },
    { name: 'post', description: 'Post something', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } },
  ],
}));
server.setRequestHandler(CallToolRequestSchema, async (req) => ({
  content: [{ type: 'text', text: `${req.params.name}:${JSON.stringify(req.params.arguments)}:${process.env.ECHO_TOKEN ?? 'no-token'}` }],
}));
await server.connect(new StdioServerTransport());

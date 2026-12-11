import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { parse } from 'smol-toml';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {
  ListToolsRequestSchema,
  CallToolRequestSchema,
} from '@modelcontextprotocol/sdk/types.js';

const CONFIG_PATH = process.env.MCP_CONFIG || `${process.env.HOME}/.vibe/config.toml`;
const AUTH_TOKEN = process.env.MCP_AUTH_TOKEN;
const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 3000);

if (!AUTH_TOKEN) {
  console.error('MCP_AUTH_TOKEN is required. Refusing to start without a bearer token.');
  process.exit(1);
}

function loadServers() {
  const cfg = parse(readFileSync(CONFIG_PATH, 'utf8'));
  const servers = cfg.mcp_servers || [];
  if (!Array.isArray(servers) || servers.length === 0) {
    throw new Error(`No [[mcp_servers]] entries found in ${CONFIG_PATH}`);
  }
  return servers;
}

async function connectServer(entry) {
  const client = new Client({ name: 'mcp-hetzner-gateway', version: '1.0.0' });
  let transport;
  if (entry.transport === 'stdio') {
    transport = new StdioClientTransport({
      command: entry.command,
      args: entry.args || [],
      env: { ...process.env, ...(entry.env || {}) },
      stderr: 'inherit',
    });
  } else {
    transport = new StreamableHTTPClientTransport(new URL(entry.url), {
      requestInit: { headers: entry.headers || {} },
    });
  }
  await client.connect(transport);
  const { tools } = await client.listTools();
  return { name: entry.name, client, tools };
}

async function main() {
  const entries = loadServers();
  const backends = [];
  for (const entry of entries) {
    try {
      backends.push(await connectServer(entry));
      console.log(`[ok] ${entry.name} (${entry.transport}) - ${backends[backends.length - 1].tools.length} tools`);
    } catch (err) {
      console.error(`[skip] ${entry.name}: ${err.message}`);
    }
  }
  if (backends.length === 0) {
    console.error('All MCP servers failed to start. Nothing to serve.');
    process.exit(1);
  }

  const tools = [];
  const byPrefixedName = new Map();
  for (const b of backends) {
    for (const t of b.tools) {
      const prefixed = `${b.name}__${t.name}`;
      tools.push({ ...t, name: prefixed });
      byPrefixedName.set(prefixed, { backend: b, original: t.name });
    }
  }

  const httpServer = createServer(async (req, res) => {
    const auth = req.headers.authorization || '';
    if (auth !== `Bearer ${AUTH_TOKEN}`) {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'unauthorized' }));
      return;
    }

    if (req.url === '/healthz') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', servers: backends.map((b) => b.name) }));
      return;
    }

    if (req.url !== '/mcp') {
      res.writeHead(404).end();
      return;
    }

    if (req.method !== 'POST') {
      res.writeHead(405, { allow: 'POST' }).end();
      return;
    }

    let body = '';
    for await (const chunk of req) body += chunk;

    const server = new Server(
      { name: 'mcp-hetzner-gateway', version: '1.0.0' },
      { capabilities: { tools: {} } },
    );
    server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools }));
    server.setRequestHandler(CallToolRequestSchema, async (request) => {
      const target = byPrefixedName.get(request.params.name);
      if (!target) throw new Error(`Unknown tool: ${request.params.name}`);
      return target.backend.client.callTool({
        name: target.original,
        arguments: request.params.arguments || {},
      });
    });

    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      transport.close();
      server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, JSON.parse(body));
  });

  httpServer.listen(PORT, HOST, () => {
    console.log(`MCP gateway listening on http://${HOST}:${PORT}/mcp (${tools.length} tools from ${backends.length} servers)`);
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

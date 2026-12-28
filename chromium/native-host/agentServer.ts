import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { AgentPeer } from '../shared/agentTools';
import { agentPeer } from './agentPeer';

/**
 * The agent bridge's HTTP side, for the native messaging host, as the Electron version
 * ran it in its main process.
 */

export * from '../shared/agentTools';

export const DEFAULT_AGENT_PORT = 7390;

/** The largest request body read, so a runaway client can't fill the host's memory. */
const MAX_BODY = 4 * 1024 * 1024;

/**
 * An MCP server (Streamable HTTP) that lets coding agents see and drive Flecha's tabs.
 *
 * It only listens on 127.0.0.1, only answers requests whose Host is local, and every
 * request needs the bearer token shown in Settings. `register` adds the tools.
 */
export class McpBridge {
  private server?: http.Server;
  /** The names clients gave when they connected, by the session id they got for it. */
  private clients = new Map<string, string>();
  port?: number;

  constructor(
    private register: (mcp: McpServer, peer: AgentPeer) => void,
    private token: () => string,
    private identify = agentPeer,
  ) {}

  get running() {
    return !!this.server;
  }

  async start(preferredPort = DEFAULT_AGENT_PORT) {
    if (this.server) return;
    for (let port = preferredPort; port < preferredPort + 10; port++) {
      const server = http.createServer((req, res) => {
        // A rejection nobody catches would end the host, and importing with it.
        this.handle(req, res).catch((err) => {
          console.error('[flecha-host] agent request failed', err);
          if (res.headersSent) res.destroy();
          else if (err instanceof BadRequest) reply(res, err.status, err.message);
          else reply(res, 500, 'Internal error');
        });
      });
      const ok = await new Promise<boolean>((resolve) => {
        server.once('error', () => resolve(false));
        server.listen(port, '127.0.0.1', () => resolve(true));
      });
      if (ok) {
        this.server = server;
        this.port = port;
        return;
      }
    }
    throw new Error('No free port for the agent bridge');
  }

  async stop() {
    const server = this.server;
    this.server = undefined;
    this.port = undefined;
    if (!server) return;
    const closed = new Promise((resolve) => server.close(resolve));
    // An agent's event stream stays open for as long as the agent runs, and close() waits for it.
    server.closeAllConnections();
    await closed;
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse) {
    const hostname = (req.headers.host ?? '').replace(/:\d+$/, '');
    if (!['127.0.0.1', 'localhost'].includes(hostname)) return reply(res, 403, 'Forbidden host');
    const token = this.token();
    if (!token || !sameText(req.headers.authorization ?? '', `Bearer ${token}`)) return reply(res, 401, 'Missing or wrong token');
    if (!/^\/mcp\/?(\?|$)/.test(req.url ?? '')) return reply(res, 404, 'Not found');

    const body = req.method === 'POST' ? await readJson(req) : undefined;
    // Stateless: a fresh server and transport per request, as the SDK recommends.
    const mcp = new McpServer({ name: 'flecha', version: '0.1.0' });
    this.register(mcp, await this.identify(req.socket, this.client(req, res, body)));
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    res.on('close', () => {
      void transport.close();
      void mcp.close();
    });
    await mcp.connect(transport);
    await transport.handleRequest(req, res, body);
  }

  /**
   * The client a request is from. The transport keeps no sessions, so a session id only serves to
   * know a client again; one this server doesn't know (Flecha was reopened) is as good as any.
   */
  private client(req: http.IncomingMessage, res: http.ServerResponse, body: unknown) {
    const said = clientName(body);
    let session = [req.headers['mcp-session-id']].flat()[0]?.slice(0, 100);
    if (said !== undefined) {
      session = randomUUID();
      this.clients.set(session, said);
      if (this.clients.size > 500) this.clients.delete(this.clients.keys().next().value!);
      res.setHeader('mcp-session-id', session);
    }
    return { name: (session && this.clients.get(session)) ?? req.headers['user-agent'], session };
  }
}

/** What a client says of itself in its first message. */
function clientName(body: unknown): string | undefined {
  const { method, params } = (body ?? {}) as { method?: unknown; params?: { clientInfo?: { name?: unknown } } };
  return method === 'initialize' && typeof params?.clientInfo?.name === 'string' ? params.clientInfo.name.slice(0, 100) : undefined;
}

class BadRequest extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/** Compares without its time telling how much of the token was right. */
function sameText(a: string, b: string) {
  const digest = (s: string) => createHash('sha256').update(s).digest();
  return timingSafeEqual(digest(a), digest(b));
}

function reply(res: http.ServerResponse, status: number, message: string) {
  res.writeHead(status, { 'content-type': 'text/plain' }).end(message);
}

function readJson(req: http.IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      // What's past the limit is read and dropped, so the client gets its answer.
      if (size <= MAX_BODY) chunks.push(chunk);
      else {
        chunks.length = 0;
        reject(new BadRequest(413, 'Request too large'));
      }
    });
    req.on('end', () => {
      try {
        const body = Buffer.concat(chunks).toString('utf8');
        resolve(body ? JSON.parse(body) : undefined);
      } catch {
        reject(new BadRequest(400, 'The request is not valid JSON'));
      }
    });
    req.on('error', reject);
  });
}

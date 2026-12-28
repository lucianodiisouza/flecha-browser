import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import type { Socket } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { AgentPeer } from '../shared/agentTools';

/**
 * Who is behind an agent's request. Every agent has the same token, so what tells them apart is
 * the program at the other end of the connection: one session of a coding agent is one process.
 * Its process and executable are what the system says (lsof); its app's name is what it says of
 * itself, as is a Claude Code session's, whose file any program of yours can write. So this tells
 * honest agents apart; it doesn't hold back one that hides. macOS only; elsewhere there is the
 * name the client gives itself and nothing more.
 */

export interface Process {
  pid: number;
  parent: number;
  /** When it started, in milliseconds: a pid is used again, a pid with its start isn't. */
  started: number;
  /** Its program as ps has it, which is what the process calls itself, or its executable once `known`. */
  program: string;
  /** `program` is the file the system runs (parseFiles). */
  known?: boolean;
}

/** What a client says of itself: its MCP name when it connected, or its User-Agent. */
export interface Client {
  name?: string;
  /** The id this server gave its MCP session. */
  session?: string;
}

/** Programs that carry another computer's connection to this one. */
const TUNNELS = new Set(['sshd', 'sshd-session', 'ssh', 'autossh', 'socat', 'cloudflared', 'ngrok', 'tailscaled', 'frpc']);

const APPS: Record<string, string> = {
  'claude-code': 'Claude Code',
  'claude-ai': 'Claude',
  cursor: 'Cursor',
  'cursor-vscode': 'Cursor',
  'codex-mcp-client': 'Codex',
  'codex-cli': 'Codex',
  'gemini-cli-mcp-client': 'Gemini CLI',
  'visual studio code': 'VS Code',
  'visual-studio-code': 'VS Code',
  windsurf: 'Windsurf',
  'windsurf-client': 'Windsurf',
};

const short = (text: string, max = 80) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** A client's name as people know it: "claude-code/2.1 (cli)" is Claude Code. */
export function appName(client: string | undefined): string | undefined {
  const name = client?.split(/[/(]/)[0].trim();
  // Node's own fetch, which says nothing of who uses it.
  if (!name || /^(node|undici|axios|python|curl|mozilla)\b/i.test(name)) return undefined;
  return APPS[name.toLowerCase()] ?? short(name, 40);
}

/** `ps -axo pid=,ppid=,lstart=,comm=`, with its dates in the C locale. */
export function parseProcesses(output: string): Map<number, Process> {
  const processes = new Map<number, Process>();
  for (const line of output.split('\n')) {
    const [, pid, parent, started, program] = /^\s*(\d+)\s+(\d+)\s+(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})\s+(.+)$/.exec(line) ?? [];
    if (pid) processes.set(Number(pid), { pid: Number(pid), parent: Number(parent), started: Date.parse(started) || 0, program: program.trim() });
  }
  return processes;
}

/** `lsof -Fpn` for one local port: the process whose end of the connection that port is. */
export function parseOwner(output: string, port: number): number | undefined {
  let pid: number | undefined;
  for (const line of output.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1));
    else if (line[0] === 'n' && new RegExp(`^n\\S*:${port}->`).test(line)) return pid;
  }
  return undefined;
}

/** A process and what started it, up to the system's first one. */
export function withParents(process: Process, processes: Map<number, Process>): Process[] {
  const line: Process[] = [];
  for (let p: Process | undefined = process; p && !line.includes(p); p = processes.get(p.parent)) line.push(p);
  return line;
}

/** `lsof -d cwd,txt -Fpfn`: each process's folder and its executable, which is the first file it runs from. */
export function parseFiles(output: string): Map<number, { folder?: string; program?: string }> {
  const files = new Map<number, { folder?: string; program?: string }>();
  let of: { folder?: string; program?: string } = {};
  let kind = '';
  for (const line of output.split('\n')) {
    if (line[0] === 'p') files.set(Number(line.slice(1)), (of = {}));
    else if (line[0] === 'f') kind = line.slice(1);
    else if (line.startsWith('n/')) {
      if (kind === 'cwd') of.folder ??= line.slice(1);
      else if (kind === 'txt') of.program ??= line.slice(1);
    }
  }
  return files;
}

/** The app a program is part of: the outermost bundle of the last of its parents to be in one. */
export const appOf = (line: Process[]) => line.flatMap((p) => /\/([^/]+)\.app\//.exec(p.program)?.[1] ?? []).at(-1);

/** The far end of a tunnel's own connection, in `lsof -Fn`: the first address that isn't this computer's. */
export function farAddress(output: string): string | undefined {
  for (const line of output.split('\n')) {
    const address = /^n.*->\[?([^\]]+?)\]?:\d+$/.exec(line)?.[1];
    if (address && !/^(127\.|::1$|localhost$)/.test(address)) return address;
  }
  return undefined;
}

/** The session file a Claude Code process keeps while it runs: the session's id and the name people see. */
export function parseClaudeSession(json: string, process: Process): { id: string; name?: string } | undefined {
  try {
    const { pid, sessionId, name, startedAt } = JSON.parse(json) as Record<string, unknown>;
    // One left behind by an earlier process with the same pid is older than this one.
    if (pid !== process.pid || typeof sessionId !== 'string' || !/^[\w-]{8,64}$/.test(sessionId)) return undefined;
    if (typeof startedAt !== 'number' || startedAt < process.started - 5000) return undefined;
    return { id: sessionId, name: typeof name === 'string' && name.trim() ? short(name.trim()) : undefined };
  } catch {
    return undefined;
  }
}

const run = (program: string, args: string[]) =>
  new Promise<string>((resolve) => {
    // lsof fails when one of the things it was asked for isn't there, with the rest in its output.
    execFile(program, args, { env: { LC_ALL: 'C' }, timeout: 8000, maxBuffer: 8 * 1024 * 1024 }, (_err, stdout) => resolve(stdout));
  });
const lsof = (...args: string[]) => run('/usr/sbin/lsof', ['-nP', ...args]);

interface Found {
  process: Process;
  /** It and its parents. */
  line: Process[];
  inside?: string;
  folder?: string;
  tunnel?: string;
  address?: string;
}

/** A connection keeps its owner for as long as it is open. */
const found = new WeakMap<Socket, Promise<Found | undefined>>();

async function find(port: number): Promise<Found | undefined> {
  const [owner, list] = await Promise.all([lsof(`-iTCP@127.0.0.1:${port}`, '-sTCP:ESTABLISHED', '-Fpn'), run('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,comm='])]);
  const processes = parseProcesses(list);
  const process = processes.get(parseOwner(owner, port) ?? -1);
  if (!process) return undefined;
  const line = withParents(process, processes);
  // Another user's processes (login, say) keep the name ps has for them: lsof doesn't tell.
  const files = parseFiles(await lsof('-a', '-p', line.map((p) => p.pid).join(','), '-d', 'cwd,txt', '-Fpfn'));
  for (const p of line) {
    const executable = files.get(p.pid)?.program;
    if (executable) Object.assign(p, { program: executable, known: true });
  }
  const program = path.basename(process.program).replace(/:.*$/, '');
  if (TUNNELS.has(program)) {
    // sshd hands a connection to a child, which may not have the far end itself.
    const pids = [process.pid, process.parent].filter((pid) => pid > 1).join(',');
    return { process, line, tunnel: program, address: farAddress(await lsof('-a', '-p', pids, '-iTCP', '-sTCP:ESTABLISHED', '-Fn')) };
  }
  const folder = files.get(process.pid)?.folder;
  // An app's own helper works in "/", which says nothing.
  return { process, line, inside: appOf(line), folder: folder === '/' ? undefined : folder };
}

/**
 * The Claude Code session a request is from: the program's own, or that of the one that started
 * it, since a session also runs scripts, and blocking it is to stop those too. One that is let go
 * of (nohup, launchd) has no such parent any more, and counts as a program of its own.
 */
async function claudeSession(line: Process[]) {
  for (const p of line) {
    const file = await fs.readFile(path.join(os.homedir(), '.claude', 'sessions', `${p.pid}.json`), 'utf8').catch(() => undefined);
    const session = file && parseClaudeSession(file, p);
    if (session) return session;
  }
  return undefined;
}

/** Under your home folder as "~/…", as it is shown. */
const tidy = (folder: string) => (folder === os.homedir() || folder.startsWith(`${os.homedir()}/`) ? `~${folder.slice(os.homedir().length)}` : folder);

export async function agentPeer(socket: Socket, client: Client): Promise<AgentPeer> {
  const said = appName(client.name);
  const asks = process.platform === 'darwin';
  let at: Found | undefined;
  // Again, if it didn't say: on a busy computer it may take its time.
  for (let tries = 0; asks && socket.remotePort && !at && tries < 2; tries++) {
    const looked = found.get(socket) ?? find(socket.remotePort).catch(() => undefined);
    found.set(socket, looked);
    at = await looked;
    if (!at) found.delete(socket);
  }
  if (!at) {
    const app = said ?? 'Unknown program';
    return { id: `client:${app}:${client.session ?? ''}`, lock: `client:${app}`, app, said: !!said, unseen: true, unsure: asks || undefined };
  }
  const { process: p } = at;
  const own = `${p.pid}:${p.started}`;
  if (at.tunnel) {
    const device = at.address ?? 'another computer';
    // Without an address, a block lasts as long as this tunnel; with one, until the device gets another.
    return { id: `device:${device}:${own}`, lock: at.address ? `device:${at.address}` : `device:${own}`, app: said ?? 'Unknown program', said: !!said, device, tunnel: at.tunnel };
  }
  // Read each time: the session's name may change, and one process may start another session.
  const session = await claudeSession(at.line);
  const app = session ? 'Claude Code' : (said ?? at.inside ?? short(path.basename(p.program), 40));
  const folder = at.folder && tidy(at.folder);
  return {
    id: session ? `claude:${session.id}` : `process:${own}`,
    // Started again, it is another process: the same program in the same folder is taken for the same one.
    lock: session ? `claude:${session.id}` : `program:${p.program}:${folder ?? ''}`,
    app,
    said: !!(session || said),
    program: p.known ? tidy(p.program) : undefined,
    inside: at.inside === app ? undefined : at.inside,
    name: session?.name,
    folder,
  };
}

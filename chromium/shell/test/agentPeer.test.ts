/** Who an agent's request is from, out of what the system says. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { appName, appOf, farAddress, parseClaudeSession, parseFiles, parseOwner, parseProcesses, withParents } from '../../native-host/agentPeer.ts';

const PS = `
    1     0 Mon Dec  1 08:00:00 2026     /sbin/launchd
  600     1 Thu Dec 24 09:00:00 2026     /Applications/Claude.app/Contents/MacOS/Claude
  670   600 Thu Dec 24 15:53:09 2026     /Applications/Claude.app/Contents/Helpers/disclaimer
  671   670 Thu Dec 24 15:53:09 2026     /Users/me/Library/Application Support/Claude/claude.app/Contents/MacOS/claude
  900     1 Thu Dec 24 09:00:00 2026     /System/Applications/Utilities/Terminal.app/Contents/MacOS/Terminal
  901   900 Thu Dec 24 09:00:01 2026     login
  902   901 Thu Dec 24 09:00:02 2026     -zsh
  903   902 Thu Dec 24 09:00:03 2026     /opt/homebrew/bin/codex
`;
const processes = parseProcesses(PS);

test('the program that has the other end of a connection', () => {
  const output = 'p17522\nf23\nn127.0.0.1:7390->127.0.0.1:63388\np671\nf41\nn127.0.0.1:63388->127.0.0.1:7390\n';
  assert.equal(parseOwner(output, 63388), 671);
  // A longer port that ends the same is another connection.
  assert.equal(parseOwner(output, 3388), undefined);
  assert.equal(parseOwner('', 63388), undefined);
});

test('the app a program runs in', () => {
  assert.equal(processes.size, 8);
  assert.equal(processes.get(671)!.program, '/Users/me/Library/Application Support/Claude/claude.app/Contents/MacOS/claude');
  assert.equal(processes.get(671)!.started, new Date(2026, 11, 24, 15, 53, 9).getTime());
  assert.equal(appOf(withParents(processes.get(671)!, processes)), 'Claude');
  assert.equal(appOf(withParents(processes.get(903)!, processes)), 'Terminal');
  assert.equal(appOf(withParents(processes.get(1)!, processes)), undefined);
});

test('a client’s name for itself', () => {
  assert.equal(appName('claude-code/2.1.354 (cli)'), 'Claude Code');
  assert.equal(appName('cursor-vscode'), 'Cursor');
  assert.equal(appName('my-agent'), 'my-agent');
  for (const nobody of ['node', 'undici', 'curl/8.7', 'Mozilla/5.0', '', undefined]) assert.equal(appName(nobody), undefined);
  assert.ok(appName('x'.repeat(500))!.length <= 40);
});

test('the name of a Claude Code session', () => {
  const p = processes.get(671)!;
  const file = { pid: 671, sessionId: '777a8b47-2991-43cb-8e75-2c49ea404d25', name: 'Fix the sidebar', startedAt: p.started + 851 };
  assert.deepEqual(parseClaudeSession(JSON.stringify(file), p), { id: file.sessionId, name: 'Fix the sidebar' });
  assert.deepEqual(parseClaudeSession(JSON.stringify({ ...file, name: ' ' }), p), { id: file.sessionId, name: undefined });
  // Left behind by an earlier process that had the same pid.
  assert.equal(parseClaudeSession(JSON.stringify({ ...file, startedAt: p.started - 60_000 }), p), undefined);
  for (const other of [{ ...file, pid: 672 }, { ...file, sessionId: '../../x' }, { ...file, sessionId: 5 }, null, []]) assert.equal(parseClaudeSession(JSON.stringify(other), p), undefined);
  assert.equal(parseClaudeSession('{', p), undefined);
});

test('the far end of a tunnel', () => {
  assert.equal(farAddress('p42\nn127.0.0.1:50000->127.0.0.1:7390\nn192.168.1.4:22->192.168.1.20:51514\n'), '192.168.1.20');
  assert.equal(farAddress('p42\nn[2001:db8::1]:22->[2001:db8::2]:51514\n'), '2001:db8::2');
  assert.equal(farAddress('p42\nn127.0.0.1:50000->127.0.0.1:7390\n'), undefined);
});

test('a process’s folder and executable, whatever it calls itself', () => {
  const files = parseFiles('p671\nfcwd\nn/Users/me/flecha\nftxt\nn/opt/homebrew/bin/node\nftxt\nn/usr/lib/dyld\np900\nfcwd\nn/\n');
  assert.deepEqual(files.get(671), { folder: '/Users/me/flecha', program: '/opt/homebrew/bin/node' });
  assert.deepEqual(files.get(900), { folder: '/' });
  assert.equal(parseFiles('').size, 0);
});

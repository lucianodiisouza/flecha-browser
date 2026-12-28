/** What agents did, session by session: the history, the folders and their limits. Run with `npm test`. */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { AgentPeer } from '../../shared/agentTools.ts';
import type { AgentSession } from '../../shared/types';
import { FOLDER_LASTS, MAX_SESSIONS, MAX_STEPS, MAX_TABS, addStep, agentFolders, meet, sessionPlace, sessionTitle, stepDetail, stepText, tooMany } from '../lib/agentSessions.ts';

const peer = (id: string, more: Partial<AgentPeer> = {}): AgentPeer => ({ id, lock: id, app: 'Claude Code', ...more });
const said = (tool: Parameters<typeof stepDetail>[0], args: Record<string, unknown> = {}) => stepText({ tool, detail: stepDetail(tool, args) });

test('steps in words, without what was typed', () => {
  assert.equal(said('type', { selector: '#password', text: 'hunter2' }), 'Typed 7 characters in #password');
  assert.equal(said('type', { text: 'a' }), 'Typed 1 character');
  assert.ok(!stepDetail('type', { selector: '#password', text: 'hunter2' })!.includes('hunter2'));
  assert.equal(said('navigate', { url: 'https://example.com/' }), 'Went to https://example.com/');
  assert.equal(said('navigate', { action: 'back' }), 'Went back');
  assert.equal(said('read_page', { format: 'links' }), 'Read the page’s links');
  assert.equal(said('read_page'), 'Read the page');
  assert.equal(said('click', { selector: 'button\n  .buy' }), 'Clicked button .buy');
  assert.equal(said('wait_for'), 'Waited for the page');
  assert.ok(stepDetail('evaluate', { expression: 'x'.repeat(5000) })!.length <= 200);
});

test('who a session is', () => {
  assert.equal(sessionTitle(peer('a', { name: 'Fix the sidebar', folder: '~/flecha' })), 'Fix the sidebar');
  assert.equal(sessionTitle(peer('a', { folder: '~/dev/flecha' })), 'Claude Code · flecha');
  assert.equal(sessionTitle(peer('a', { folder: '~' })), 'Claude Code');
  assert.equal(sessionPlace(peer('a', { inside: 'Terminal', folder: '~/dev' })), 'Claude Code, in Terminal · ~/dev · this computer');
  assert.equal(sessionPlace(peer('a', { said: true, program: '/opt/homebrew/bin/node' })), 'calls itself Claude Code · /opt/homebrew/bin/node · this computer');
  assert.equal(sessionPlace(peer('a', { device: '192.168.1.20' })), 'Claude Code · another device (192.168.1.20)');
  assert.equal(sessionPlace(peer('a', { unseen: true })), 'Claude Code · program not identified');
});

test('a session is met again under its new name, and keeps what it did', () => {
  const sessions = new Map<string, AgentSession>();
  addStep(meet(sessions, peer('a', { name: 'One' }), 1), { at: 1, tool: 'open_tab', tabId: 't1', url: 'https://a.test/', title: 'A' }, true);
  const again = meet(sessions, { ...peer('a', { name: 'Two' }), steps: [], first: 99 } as AgentPeer, 5);
  assert.deepEqual([again.name, again.first, again.last, again.steps.length, sessions.size], ['Two', 1, 5, 1, 1]);
  // Its app says no name for a moment: the last one stays.
  assert.equal(meet(sessions, peer('a'), 6).name, 'Two');
});

test('the history has an end', () => {
  const sessions = new Map<string, AgentSession>();
  const s = meet(sessions, peer('a'), 0);
  for (let i = 0; i < MAX_STEPS + 50; i++) addStep(s, { at: i, tool: 'click', tabId: `t${i}` });
  assert.deepEqual([s.steps.length, s.tabs.length, s.steps.at(-1)!.at], [MAX_STEPS, MAX_TABS, MAX_STEPS + 49]);
  for (let i = 0; i < MAX_SESSIONS + 3; i++) meet(sessions, peer(`s${i}`), 1000 + i);
  assert.deepEqual(tooMany(sessions.values()).sort(), ['a', 's0', 's1', 's2']);
});

test('a session’s folder: the tabs it opened, then yours it used', () => {
  const sessions = new Map<string, AgentSession>();
  const a = meet(sessions, peer('a', { lock: 'la' }), 1);
  addStep(a, { at: 1, tool: 'open_tab', tabId: 'its' }, true);
  addStep(a, { at: 2, tool: 'open_tab', tabId: 'pinned-since' }, true);
  addStep(a, { at: 3, tool: 'read_page', tabId: 'yours' });
  addStep(a, { at: 4, tool: 'read_page', tabId: 'elsewhere' });
  const b = meet(sessions, peer('b', { lock: 'lb' }), 5);
  addStep(b, { at: 5, tool: 'read_page', tabId: 'yours' });
  addStep(b, { at: 5, tool: 'read_page', tabId: 'its' });
  const space = { today: new Set(['its', 'yours']), all: new Set(['its', 'yours', 'pinned-since']) };
  const folders = (now: number, busy = '') => agentFolders(sessions.values(), space, { now, busy: (id) => id === busy, blocked: (lock) => lock === 'lb' });
  const [first, second] = folders(10);
  assert.deepEqual([first.own, first.used, first.blocked], [['its'], ['pinned-since', 'yours'], false]);
  assert.deepEqual([second.own, second.used, second.blocked], [[], ['yours', 'its'], true]);
  // Quiet for a while: only the one with tabs of its own keeps a folder, unless it is at work.
  assert.deepEqual(folders(10 + FOLDER_LASTS).map((f) => f.id), ['a']);
  assert.deepEqual(folders(10 + FOLDER_LASTS, 'b').map((f) => f.id), ['a', 'b']);
});

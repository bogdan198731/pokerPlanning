import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import WebSocket from 'ws';
import { applyAction, createTeam, viewFor } from '../lib/team.js';
import { startServer } from '../server.js';

let app;
let dataDir;
const clients = [];

before(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'poker-'));
  app = await startServer({ port: 0, dataDir });
});
after(async () => {
  await app.close();
  rmSync(dataDir, { recursive: true, force: true });
});

const url = (path) => `http://localhost:${app.port}${path}`;

async function newTeam(body = { name: 'Alpha', deck: 'fibonacci' }) {
  const res = await fetch(url('/api/teams'), { method: 'POST', body: JSON.stringify(body) });
  return { status: res.status, ...(await res.json()) };
}

class Player {
  constructor(teamId, name, { spectator = false, token = `token-for-${name}-padded`, port = app.port } = {}) {
    this.raw = [];
    this.error = null;
    this.ws = new WebSocket(`ws://localhost:${port}/ws`);
    this.ws.on('open', () => this.ws.send(JSON.stringify({ type: 'join', teamId, name, spectator, token })));
    this.ws.on('message', (data) => {
      this.raw.push(String(data));
      const msg = JSON.parse(data);
      if (msg.type === 'state') this.team = msg.team; else this.error = msg.message;
    });
    this.ws.on('close', (code) => { this.closed = code; });
    clients.push(this);
  }
  send(type, payload) { this.ws.send(JSON.stringify({ type, payload })); }
  async until(check, what) {
    for (let i = 0; i < 200; i++) {
      if (check(this)) return this;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error(`Timed out waiting for ${what}`);
  }
  get current() { return this.team.stories.find((s) => s.id === this.team.currentId); }
}

async function table(...names) {
  const { id } = await newTeam();
  const players = names.map((n) => new Player(id, n));
  for (const p of players) await p.until(() => p.team?.members.length === names.length, 'everyone to join');
  players[0].send('addStories', { titles: ['Login', 'Search'] });
  for (const p of players) await p.until(() => p.team.stories.length === 2, 'stories');
  return { id, players };
}

test('votes stay hidden until everyone has voted, then reveal and save', async () => {
  const { players: [ana, bo] } = await table('Ana', 'Bo');
  const storyId = ana.current.id;
  ana.send('vote', { storyId, value: '13' });
  await bo.until(() => bo.current.votes.length === 1, 'vote to register');
  assert.equal(bo.current.votes[0].value, null);
  assert.equal(bo.current.myVote, null);
  assert.equal(ana.current.myVote, '13');
  // The value must not be anywhere in the bytes Bo received, nor Ana's secret token.
  assert.doesNotMatch(bo.raw.at(-1).replace(/"deck":\[[^\]]*\]/, ''), /"13"/);
  assert.doesNotMatch(bo.raw.at(-1), /token-for/);

  bo.send('vote', { storyId, value: '5' });
  await ana.until(() => ana.current.revealed, 'auto reveal');
  assert.deepEqual(ana.current.votes.map((v) => v.value).sort(), ['13', '5']);

  bo.send('vote', { storyId, value: '13' });
  await bo.until(() => bo.error, 'late vote to be refused');

  ana.send('accept', { storyId, value: '8' });
  bo.send('accept', { storyId, value: '8' }); // simultaneous second click
  await bo.until(() => bo.current.title === 'Search', 'next story');
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(bo.team.stories[0].estimate, '8');
  assert.equal(bo.team.stories[1].estimate, null);
});

test('observers cannot vote and do not hold up the reveal', async () => {
  const { id, players: [ana, bo] } = await table('Ana', 'Bo');
  const watcher = new Player(id, 'Wes', { spectator: true });
  await watcher.until(() => watcher.team, 'join');
  const storyId = watcher.current.id;
  watcher.send('vote', { storyId, value: '5' });
  await watcher.until(() => watcher.error, 'refusal');
  ana.send('vote', { storyId, value: '3' });
  bo.send('vote', { storyId, value: '3' });
  await watcher.until(() => watcher.current.revealed, 'reveal');
});

test('a saved round is marked as settled until the team votes again', async () => {
  const { players: [ana] } = await table('Ana');
  const storyId = ana.current.id;
  const story = () => ana.team.stories.find((s) => s.id === storyId);
  ana.send('vote', { storyId, value: '3' });
  ana.send('reveal', { storyId });
  await ana.until(() => story().revealed, 'reveal');
  assert.equal(story().saved, false);
  ana.send('accept', { storyId, value: '3' });
  await ana.until(() => story().saved, 'saved');
  ana.send('revote', { storyId });
  await ana.until(() => !story().saved && !story().revealed, 'new round');
  assert.equal(story().estimate, '3');
});

test('when two people save different estimates, the first one stays and the second person is told', async () => {
  const { players: [ana, bo] } = await table('Ana', 'Bo');
  const [first, second] = ana.team.stories.map((s) => s.id);
  const estimate = (id) => ana.team.stories.find((s) => s.id === id).estimate;
  for (const storyId of [first, second]) {
    ana.send('vote', { storyId, value: '3' });
    bo.send('vote', { storyId, value: '8' });
    await bo.until(() => bo.team.stories.find((s) => s.id === storyId).revealed, 'reveal');
    ana.send('accept', { storyId, value: '3', was: null });
    await bo.until(() => bo.team.stories.find((s) => s.id === storyId).saved, 'the first estimate');
    bo.error = undefined;
    bo.send('accept', { storyId, value: '8', was: null }); // clicked before seeing Ana's
    await bo.until(() => bo.error, 'the refusal');
    assert.match(JSON.stringify(bo.error), /already saved as 3/);
    assert.equal(estimate(storyId), '3');
  }
  // Changing it on purpose, having seen the 3, still works.
  bo.send('accept', { storyId: second, value: '8', was: '3' });
  await ana.until(() => estimate(second) === '8', 'the change');
});

test('a story can be put next in line', async () => {
  const { players: [ana, bo] } = await table('Ana', 'Bo');
  ana.send('addStories', { titles: ['Export', 'Urgent'] });
  await ana.until(() => ana.team.stories.length === 4, 'stories');
  const [login, , , urgent] = ana.team.stories.map((s) => s.id);
  bo.send('doNext', { storyId: login }); // the current story stays where it is
  bo.send('doNext', { storyId: urgent });
  await ana.until(() => ana.team.stories[1].id === urgent, 'the new order');
  assert.deepEqual(ana.team.stories.map((s) => s.title), ['Login', 'Urgent', 'Search', 'Export']);
  assert.equal(ana.team.currentId, login);
  ana.send('vote', { storyId: login, value: '3' });
  ana.send('reveal', { storyId: login });
  ana.send('accept', { storyId: login, value: '3', was: null });
  await bo.until(() => bo.current.title === 'Urgent', 'the urgent story');
});

test('an invite link shows only the name of its team before joining', async () => {
  const { id } = await newTeam({ name: 'Rockets', deck: 'fibonacci' });
  const res = await fetch(url(`/api/teams/${id}`));
  assert.deepEqual(await res.json(), { name: 'Rockets' });
  assert.equal((await fetch(url('/api/teams/AAAAAAAAAAAAAAAA'))).status, 404);
  assert.equal((await fetch(url('/api/teams/..%2F..%2Fpackage'))).status, 404);
  // Asking while people are there must not lose what they are doing.
  const ana = new Player(id, 'Ana');
  await ana.until(() => ana.team, 'join');
  ana.send('addStories', { titles: ['Login'] });
  await ana.until(() => ana.current, 'story');
  await fetch(url(`/api/teams/${id}`));
  ana.send('addStories', { titles: ['Search'] });
  await ana.until(() => ana.team.stories.length === 2, 'both stories');
});

test('a deleted story can be brought back, with its votes and place in the list', async () => {
  const { players: [ana, bo] } = await table('Ana', 'Bo');
  const [login, search] = ana.team.stories.map((s) => s.id);
  ana.send('editStory', { storyId: login, notes: 'Ask Legal' });
  ana.send('vote', { storyId: login, value: '5' });
  await bo.until(() => bo.current.votes.length === 1, 'vote');
  bo.send('deleteStory', { storyId: login });
  await ana.until(() => ana.team.removed, 'delete');
  assert.deepEqual([ana.team.removed.by.name, ana.team.removed.titles], ['Bo', ['Login']]);
  assert.equal(ana.team.currentId, search);
  const removalId = ana.team.removed.id;
  ana.send('undoRemove', { removalId });
  await bo.until(() => bo.team.stories.length === 2, 'undo');
  assert.deepEqual(bo.team.stories.map((s) => s.title), ['Login', 'Search']);
  assert.equal(bo.current.title, 'Login');
  assert.equal(bo.current.notes, 'Ask Legal');
  assert.equal(bo.current.votes.length, 1);
  assert.equal(bo.team.removed, null);
  ana.send('undoRemove', { removalId }); // a second click, or a second person
  await ana.until(() => ana.error, 'refusal');
  assert.equal(ana.team.stories.length, 2);

  // The team is not pulled out of a vote it has started since.
  bo.send('deleteStory', { storyId: login });
  bo.send('vote', { storyId: search, value: '3' });
  await ana.until(() => ana.current.votes.length === 1 && ana.team.removed, 'a new vote');
  ana.send('undoRemove', { removalId: ana.team.removed.id });
  await bo.until(() => bo.team.stories.length === 2, 'second undo');
  assert.equal(bo.team.currentId, search);
});

test('cleared stories can be brought back in their old places', async () => {
  const { players: [ana] } = await table('Ana');
  ana.send('addStories', { titles: ['Export', 'Import'] });
  await ana.until(() => ana.team.stories.length === 4, 'stories');
  const ids = ana.team.stories.map((s) => s.id);
  for (const storyId of [ids[1], ids[3]]) ana.send('editStory', { storyId, estimate: '5' });
  ana.send('clearEstimated', { storyIds: ids });
  await ana.until(() => ana.team.stories.length === 2, 'clearing');
  ana.send('undoRemove', { removalId: ana.team.removed.id });
  await ana.until(() => ana.team.stories.length === 4, 'undo');
  assert.deepEqual(ana.team.stories.map((s) => s.id), ids);
});

test('a deleted story can be brought back for ten minutes, then it is gone', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const team = createTeam({ name: 'Team', deck: 'fibonacci' });
  const ctx = { member: { id: 'ana', name: 'Ana' }, voterIds: ['ana'] };
  applyAction(team, 'addStories', { titles: ['Login', 'Search'] }, ctx);
  const removalId = () => viewFor(team, [ctx.member], 'ana').removed?.id;
  applyAction(team, 'deleteStory', { storyId: team.stories[0].id }, ctx);
  const id = removalId();
  t.mock.timers.tick(9 * 60_000);
  assert.equal(removalId(), id);
  t.mock.timers.tick(61_000);
  assert.equal(removalId(), undefined);
  assert.throws(() => applyAction(team, 'undoRemove', { removalId: id }, ctx), /no longer be undone/);
  assert.equal(team.removed, null);
  assert.equal(team.stories.length, 1);
});

test('the reveal does not wait for someone marked as away, until they vote', async () => {
  const { players: [ana, bo, cy] } = await table('Ana', 'Bo', 'Cy');
  const [first, second] = ana.team.stories.map((s) => s.id);
  const isAway = () => ana.team.members.find((m) => m.name === 'Cy').away;
  ana.send('vote', { storyId: first, value: '3' });
  bo.send('vote', { storyId: first, value: '3' });
  await ana.until(() => ana.current.votes.length === 2, 'two votes');
  assert.equal(ana.current.revealed, false);
  ana.send('waitFor', { memberId: cy.team.me, wait: false });
  await ana.until(() => ana.current.revealed, 'the reveal');
  assert.equal(isAway(), true);

  ana.send('accept', { storyId: first, value: '3', was: null });
  await cy.until(() => cy.team.currentId === second, 'the next story');
  cy.send('vote', { storyId: second, value: '8' });
  await ana.until(() => !isAway(), 'Cy to be back');
  assert.equal(ana.current.revealed, false);
});

test('the last round shows next to the new cards, but not before they are revealed', async () => {
  const { players: [ana, bo] } = await table('Ana', 'Bo');
  const storyId = ana.current.id;
  ana.send('vote', { storyId, value: '3' });
  bo.send('vote', { storyId, value: '13' });
  await ana.until(() => ana.current.revealed, 'first reveal');
  assert.deepEqual(ana.current.before, {});
  ana.send('revote', { storyId });
  await ana.until(() => !ana.current.revealed, 'second round');
  assert.deepEqual(ana.current.before, {});
  ana.send('vote', { storyId, value: '5' });
  bo.send('vote', { storyId, value: '5' });
  await ana.until(() => ana.current.revealed, 'second reveal');
  assert.deepEqual(ana.current.before, { [ana.team.me]: '3', [bo.team.me]: '13' });
});

test('the discussion timer is shared, can be extended, and clears when the team moves on', async () => {
  const { players: [ana, bo] } = await table('Ana', 'Bo');
  const [first, second] = ana.team.stories;
  ana.send('startTimer', { storyId: first.id, seconds: 60 });
  await bo.until(() => bo.team.timer, 'timer to reach Bo');
  assert.ok(bo.team.timer.remaining > 55_000 && bo.team.timer.remaining <= 60_000);
  bo.send('extendTimer', { seconds: 60 });
  await ana.until(() => ana.team.timer?.remaining > 110_000, 'extra minute');
  bo.send('vote', { storyId: first.id, value: '3' });
  await ana.until(() => ana.current.votes.length === 1, 'vote');
  assert.ok(ana.team.timer, 'voting keeps the timer');

  bo.send('select', { storyId: second.id });
  await ana.until(() => ana.team.currentId === second.id, 'next story');
  assert.equal(ana.team.timer, null);
  ana.send('startTimer', { storyId: first.id, seconds: 60 }); // late click about the old story
  await ana.until(() => ana.error, 'refusal');
  for (const seconds of [0, -5, 1e9, '60', null]) {
    ana.error = null;
    ana.send('startTimer', { storyId: second.id, seconds });
    await ana.until(() => ana.error, `${seconds} to be refused`);
  }
  ana.send('startTimer', { storyId: second.id, seconds: 60 });
  await bo.until(() => bo.team.timer, 'second timer');
  bo.send('stopTimer');
  await ana.until(() => !ana.team.timer, 'stop');
});

test('adding stories does not pull the team out of a new vote on an estimated story', async () => {
  const { players: [ana] } = await table('Ana');
  const [first, second] = ana.team.stories.map((s) => s.id);
  for (const storyId of [first, second]) {
    ana.send('vote', { storyId, value: '3' });
    ana.send('reveal', { storyId });
    ana.send('accept', { storyId, value: '3' });
  }
  await ana.until(() => ana.team.stories.every((s) => s.saved), 'both saved');
  ana.send('revote', { storyId: second });
  ana.send('startTimer', { storyId: second, seconds: 60 });
  ana.send('addStories', { titles: ['Third'] });
  await ana.until(() => ana.team.stories.length === 3, 'third story');
  assert.equal(ana.team.currentId, second);
  assert.ok(ana.team.timer);

  ana.send('vote', { storyId: second, value: '5' });
  ana.send('reveal', { storyId: second });
  ana.send('accept', { storyId: second, value: '5' });
  await ana.until(() => ana.current.title === 'Third', 'move to the third story');
  ana.send('deleteStory', { storyId: ana.team.currentId });
  await ana.until(() => ana.team.stories.length === 2, 'delete');
  ana.send('startTimer', { storyId: ana.team.currentId, seconds: 60 });
  ana.send('addStories', { titles: ['Fourth'] });
  await ana.until(() => ana.current.title === 'Fourth', 'a finished team moves on');
  assert.equal(ana.team.timer, null);
});

test('turning on automatic reveal shows the cards if everyone has already voted', async () => {
  const { players: [ana, bo] } = await table('Ana', 'Bo');
  ana.send('settings', { autoReveal: false });
  await bo.until(() => bo.team.autoReveal === false, 'setting');
  const storyId = ana.current.id;
  ana.send('vote', { storyId, value: '3' });
  bo.send('vote', { storyId, value: '5' });
  await ana.until(() => ana.current.votes.length === 2, 'both votes');
  assert.equal(ana.current.revealed, false);
  ana.send('settings', { autoReveal: true });
  await bo.until(() => bo.current.revealed, 'reveal');
});

test('a second click on "Vote again" does not erase new votes', async () => {
  const { players: [ana, bo] } = await table('Ana', 'Bo');
  const storyId = ana.current.id;
  ana.send('vote', { storyId, value: '3' });
  bo.send('vote', { storyId, value: '5' });
  await ana.until(() => ana.current.revealed, 'reveal');
  ana.send('revote', { storyId });
  ana.send('vote', { storyId, value: '8' });
  await bo.until(() => bo.current.votes.length === 1, 'new vote');
  bo.send('revote', { storyId });
  bo.send('vote', { storyId, value: '8' });
  await ana.until(() => ana.current.revealed, 'both votes to count');
});

test('adding stories moves on from an estimate entered by hand, or saved by an older version', async () => {
  const { players: [ana] } = await table('Ana');
  const [first, second] = ana.team.stories.map((s) => s.id);
  ana.send('editStory', { storyId: second, estimate: '2' });
  ana.send('vote', { storyId: first, value: '3' });
  ana.send('reveal', { storyId: first });
  ana.send('editStory', { storyId: first, estimate: '3' });
  ana.send('addStories', { titles: ['Third'] });
  await ana.until(() => ana.current.title === 'Third', 'the new story');

  const id = 'saved-by-version';
  writeFileSync(join(dataDir, `${id}.json`), JSON.stringify({
    id, name: 'Old', deck: ['1', '2', '3'], autoReveal: true, currentId: 'a',
    stories: [{ id: 'a', title: 'Login', link: '', notes: '', estimate: '2', round: { revealed: true, votes: { x: { name: 'X', value: '2' } } } }],
  }));
  const bo = new Player(id, 'Bo');
  await bo.until(() => bo.team, 'join');
  bo.send('addStories', { titles: ['Search'] });
  await bo.until(() => bo.current.title === 'Search', 'the new story');
});

test('clearing removes only the estimated stories it names, and not one being voted on again', async () => {
  const { players: [ana, bo] } = await table('Ana', 'Bo');
  ana.send('addStories', { titles: ['Export', 'Import'] });
  await ana.until(() => ana.team.stories.length === 4, 'stories');
  const [login, search, exporting, importing] = ana.team.stories.map((s) => s.id);
  const titles = () => bo.team.stories.map((s) => s.title);
  for (const storyId of [login, search, exporting]) ana.send('editStory', { storyId, estimate: '5' });
  ana.send('startTimer', { storyId: login, seconds: 60 });
  ana.send('clearEstimated', { storyIds: [login, exporting, importing] });
  await bo.until(() => bo.team.stories.length === 2, 'clearing');
  assert.deepEqual(titles(), ['Search', 'Import']);
  assert.equal(bo.current.title, 'Import');
  assert.equal(bo.team.timer, null);

  ana.send('select', { storyId: search });
  ana.send('vote', { storyId: search, value: '8' });
  ana.send('clearEstimated', { storyIds: [search] });
  ana.send('clearEstimated', {});
  await ana.until(() => ana.error, 'refusal of an empty request');
  assert.deepEqual(titles(), ['Search', 'Import']);
});

test('a link pasted with a story goes into its link field', async () => {
  const { players: [ana] } = await table('Ana');
  ana.send('addStories', { titles: ['PAY-1 Refund https://tracker.example.com/PAY-1'] });
  await ana.until(() => ana.team.stories.length === 3, 'story');
  const { title, link } = ana.team.stories[2];
  assert.deepEqual([title, link], ['PAY-1 Refund', 'https://tracker.example.com/PAY-1']);
});

test('people with the same name can be told apart, also after a restart brings everyone back', async () => {
  const { id } = await newTeam();
  const join = (n, name = 'Ana') => new Player(id, name, { token: `token-number-${n}-padded` });
  const first = join(1);
  await first.until(() => first.team, 'first');
  const second = join(2, 'ana');
  const names = (p) => p.team.members.map((m) => m.name).sort();
  const mine = (p) => p.team.members.find((m) => m.id === p.team.me).name;
  await first.until(() => first.team.members.length === 2, 'second');
  assert.deepEqual(names(first), ['Ana', 'ana (2)']);
  first.send('addStories', { titles: ['Login'] });
  await second.until(() => second.current, 'story');
  second.send('vote', { storyId: second.current.id, value: '3' });
  await first.until(() => first.current.votes.length === 1, 'vote');
  assert.equal(first.current.votes[0].name, 'ana (2)');

  first.ws.close();
  second.ws.close();
  await second.until(() => first.closed && second.closed, 'both to leave');
  const secondBack = join(2, 'ana');
  await secondBack.until(() => secondBack.team, 'second to return first');
  const firstBack = join(1);
  await firstBack.until(() => firstBack.team, 'first to return');
  assert.deepEqual([mine(firstBack), mine(secondBack)], ['Ana', 'ana (2)']);

  secondBack.ws.send(JSON.stringify({ type: 'join', teamId: id, name: 'Ana Pop', token: 'token-number-2-padded' }));
  await firstBack.until(() => names(firstBack).includes('Ana Pop'), 'a new name without a number');
});

test('a vote on a finished story does not put a number after a name', async () => {
  const { id } = await newTeam();
  const join_ = (n) => new Player(id, 'Ana', { token: `token-number-${n}-padded` });
  const first = join_(1);
  await first.until(() => first.team, 'first');
  first.send('addStories', { titles: ['Login'] });
  await first.until(() => first.current, 'story');
  const storyId = first.current.id;
  first.send('vote', { storyId, value: '3' });
  first.send('reveal', { storyId });
  first.send('accept', { storyId, value: '3' });
  await first.until(() => first.current.saved, 'estimate');
  first.ws.close();
  await first.until(() => first.closed, 'first to leave');
  const second = join_(2);
  await second.until(() => second.team, 'second');
  assert.equal(second.team.members[0].name, 'Ana');
});

test('a story that is already waiting is not added again', async () => {
  const { players: [ana, bo] } = await table('Ana', 'Bo');
  bo.send('addStories', { titles: ['login', 'Export'] });
  await ana.until(() => ana.team.stories.length === 3, 'only the new story');
  assert.deepEqual(ana.team.stories.map((s) => s.title), ['Login', 'Search', 'Export']);
});

test('a number after a name goes away once nobody else has that name', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'poker-'));
  const calm = await startServer({ port: 0, dataDir: dir, returnMs: 0 }); // long after a restart
  const res = await fetch(`http://localhost:${calm.port}/api/teams`, { method: 'POST', body: '{"name":"T","deck":"powers"}' });
  const { id } = await res.json();
  const join_ = (n) => new Player(id, 'Ana', { token: `token-number-${n}-padded`, port: calm.port });
  const names = (p) => p.team.members.map((m) => m.name).join();
  try {
    const first = join_(1);
    await first.until(() => first.team, 'first');
    let second = join_(2);
    await first.until(() => names(first) === 'Ana,Ana (2)', 'the number');
    second.ws.close();
    await first.until(() => names(first) === 'Ana', 'second to leave');
    second = join_(2);
    await first.until(() => names(first) === 'Ana,Ana (2)', 'the same number while the first is here');
    first.ws.close();
    second.ws.close();
    await second.until(() => first.closed && second.closed, 'both to leave');
    const alone = join_(2);
    await alone.until(() => alone.team, 'second to return alone');
    assert.equal(names(alone), 'Ana');
    alone.ws.close();
  } finally {
    await calm.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an edit changes only the fields it names', async () => {
  const { players: [ana] } = await table('Ana');
  const storyId = ana.current.id;
  const story = () => ana.team.stories.find((s) => s.id === storyId);
  ana.send('editStory', { storyId, estimate: '5' });
  await ana.until(() => story().estimate === '5', 'estimate');
  ana.send('editStory', { storyId, notes: 'Typed slowly' });
  await ana.until(() => story().notes, 'notes');
  assert.deepEqual([story().title, story().estimate], ['Login', '5']);
  ana.send('editStory', { storyId, estimate: null });
  await ana.until(() => story().estimate === null, 'cleared estimate');
});

test('a full backlog can be pasted at once, and no more than that', async () => {
  const { id } = await newTeam();
  const ana = new Player(id, 'Ana');
  await ana.until(() => ana.team, 'join');
  ana.send('addStories', { titles: Array.from({ length: 500 }, (_, i) => String(i).padEnd(200, 'ă')) });
  await ana.until(() => ana.team.stories.length === 500, '500 stories');
  ana.send('addStories', { titles: ['one more'] });
  await ana.until(() => ana.error, 'refusal');
  assert.equal(ana.closed, undefined);
});

test('players keep their seats when someone reconnects', async () => {
  const { id, players: [cleo, ana] } = await table('Cleo', 'Ana');
  const names = () => cleo.team.members.map((m) => m.name);
  assert.deepEqual(names(), ['Ana', 'Cleo']);
  ana.ws.close();
  await cleo.until(() => names().length === 1, 'Ana to leave');
  const back = new Player(id, 'Ana');
  await cleo.until(() => names().length === 2, 'Ana to return');
  assert.deepEqual(names(), ['Ana', 'Cleo']);
  back.ws.close();
});

test('cards are revealed when the last person still choosing switches to observing', async () => {
  const { id, players: [ana, bo, cy] } = await table('Ana', 'Bo', 'Cy');
  const storyId = ana.current.id;
  ana.send('vote', { storyId, value: '3' });
  bo.send('vote', { storyId, value: '5' });
  await ana.until(() => ana.current.votes.length === 2, 'two votes');
  assert.equal(ana.current.revealed, false);
  cy.ws.send(JSON.stringify({ type: 'join', teamId: id, name: 'Cy', spectator: true, token: 'token-for-Cy-padded' }));
  await ana.until(() => ana.current.revealed, 'reveal');
});

test('a lone voter does not trigger the automatic reveal', async () => {
  const { players: [ana] } = await table('Ana');
  ana.send('vote', { storyId: ana.current.id, value: '3' });
  await ana.until(() => ana.current.myVote === '3', 'vote');
  assert.equal(ana.current.revealed, false);
});

test('teams are isolated from each other', async () => {
  const { players: [ana] } = await table('Ana');
  const other = await newTeam({ name: 'Beta', deck: 'tshirt' });
  const zoe = new Player(other.id, 'Zoe');
  await zoe.until(() => zoe.team, 'join');
  assert.deepEqual(zoe.team.stories, []);
  zoe.send('deleteStory', { storyId: ana.current.id });
  await zoe.until(() => zoe.error, 'refusal');
  assert.equal(ana.team.stories.length, 2);
  assert.equal(ana.team.members.length, 1);
});

test('a team saved by the version with sprints still opens, and its sprint data is kept', async () => {
  const id = 'saved-by-sprints';
  const file = join(dataDir, `${id}.json`);
  const sprints = [{ id: 's1', name: 'Sprint 1', goal: '', capacity: 20 }];
  writeFileSync(file, JSON.stringify({
    id, name: 'Old', deck: ['1', '2', '3'], autoReveal: true, currentId: 'a', sprints,
    stories: [{ id: 'a', title: 'Login', link: '', notes: '', estimate: '2', sprintId: 's1', round: { revealed: false, votes: {} } }],
  }));
  const ana = new Player(id, 'Ana');
  await ana.until(() => ana.team, 'join');
  assert.equal(ana.current.title, 'Login');
  assert.equal(ana.team.sprints, undefined);
  ana.send('addStories', { titles: ['Search'] });
  await ana.until(() => ana.team.stories.length === 2, 'story');
  ana.ws.close();
  await ana.until(() => ana.closed, 'close');
  let saved;
  for (let i = 0; i < 100 && saved?.stories.length !== 2; i++) {
    await new Promise((r) => setTimeout(r, 10));
    saved = JSON.parse(readFileSync(file, 'utf8'));
  }
  assert.equal(saved.stories.length, 2);
  assert.deepEqual(saved.sprints, sprints);
  assert.equal(saved.stories[0].sprintId, 's1');
});

test('work survives everyone leaving, and a returning voter keeps their vote', async () => {
  const { id, players: [ana] } = await table('Ana');
  ana.send('vote', { storyId: ana.current.id, value: '8' });
  await ana.until(() => ana.current.myVote === '8', 'vote');
  ana.ws.close();
  await ana.until(() => ana.closed, 'close');
  const again = new Player(id, 'Ana B', { token: 'token-for-Ana-padded' });
  await again.until(() => again.team, 'rejoin');
  assert.equal(again.team.stories.length, 2);
  assert.equal(again.current.myVote, '8');
  assert.equal(again.current.votes[0].name, 'Ana B');
});

test('rejects bad input', async () => {
  assert.equal((await newTeam({ name: '', deck: 'fibonacci' })).status, 400);
  assert.equal((await newTeam({ name: 'X', deck: ['1'] })).status, 400);
  assert.equal((await newTeam({ name: 'X', deck: ['1', '1.0'] })).status, 400);
  assert.equal((await newTeam({ name: 'X', deck: 'constructor' })).status, 400);
  assert.equal((await newTeam(null)).status, 400);

  const { players: [ana] } = await table('Ana');
  const story = ana.current;
  for (const [type, payload] of [
    ['editStory', { storyId: story.id, title: 'X', link: 'javascript:alert(1)', notes: '', estimate: null }],
    ['vote', { storyId: story.id, value: '999' }],
    ['accept', { storyId: story.id, value: '5' }],
    ['constructor', {}],
    ['addStories', { titles: [{}] }],
  ]) {
    ana.error = null;
    ana.send(type, payload);
    await ana.until(() => ana.error, `${type} to be refused`);
    assert.doesNotMatch(ana.error, /went wrong/, type);
  }
  assert.equal(ana.current.title, 'Login');

  const lost = new Player('AAAAAAAAAAAAAAAA', 'Lost');
  await lost.until(() => lost.closed, 'close');
  assert.equal(lost.closed, 4004);
});

test('the limit on new teams counts each visitor, and cannot be dodged with a fake address', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'poker-'));
  const proxied = await startServer({ port: 0, dataDir: dir, clientIpHeader: 'X-Forwarded-For' });
  const create = async (address) => (await fetch(`http://localhost:${proxied.port}/api/teams`, {
    method: 'POST', headers: { 'x-forwarded-for': address }, body: '{"name":"T","deck":"powers"}',
  })).status;
  try {
    for (let i = 0; i < 30; i++) assert.equal(await create(`fake-${i}, 1.1.1.1`), 201);
    assert.equal(await create('another-fake, 1.1.1.1'), 429);
    assert.equal(await create('2.2.2.2'), 201);
  } finally {
    await proxied.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('serves only public files', async () => {
  assert.equal((await fetch(url('/t/whatever'))).status, 200);
  for (const path of ['/%2e%2e/server.js', '/..%2fserver.js', '/..%5cserver.js', '/package.json', '/data/x.json']) {
    assert.equal((await fetch(url(path))).status, 404, path);
  }
  assert.equal((await fetch(url('/%zz.js'))).status, 400);
});

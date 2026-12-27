import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { connect as dial, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { startServer } from '../server.js';

/** Forwards to the app until frozen, then goes silent without closing, like a phone losing its network. */
async function freezableProxy(target) {
  const links = new Set();
  const server = createServer((client) => {
    const upstream = dial(target, 'localhost');
    client.pipe(upstream).pipe(client);
    for (const s of [client, upstream]) s.on('error', () => {});
    links.add([client, upstream]);
  });
  await new Promise((r) => server.listen(0, r));
  return {
    port: server.address().port,
    freeze() { for (const [a, b] of links) { a.unpipe(b); b.unpipe(a); a.resume(); b.resume(); } },
    close() { for (const pair of links) for (const s of pair) s.destroy(); server.close(); },
  };
}

test('notices a connection that died silently and joins again', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'poker-'));
  const app = await startServer({ port: 0, dataDir });
  const proxy = await freezableProxy(app.port);
  const stored = new Map();
  globalThis.localStorage = { getItem: (k) => stored.get(k) ?? null, setItem: (k, v) => stored.set(k, v) };
  globalThis.location = { protocol: 'http:', host: `localhost:${proxy.port}` };
  globalThis.addEventListener ??= () => {}; // window events do not exist in Node
  globalThis.removeEventListener ??= () => {};
  globalThis.document = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const { connect } = await import('../public/connection.js');

  const res = await fetch(`http://localhost:${app.port}/api/teams`, { method: 'POST', body: '{"name":"T","deck":"powers"}' });
  const { id } = await res.json();
  let states = 0;
  const statuses = [];
  const connection = connect(id, () => ({ name: 'Ana', spectator: false }), {
    onTeam: () => { states += 1; }, onStatus: (s) => statuses.push(s), onError: () => {}, onMissing: () => {},
  }, { checkEvery: 200, patience: 200 });
  const until = async (check, what) => {
    for (let i = 0; i < 400; i++) { if (check()) return; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error(`Timed out waiting for ${what}`);
  };
  try {
    await until(() => states === 1, 'first join');
    await new Promise((r) => setTimeout(r, 700));
    assert.deepEqual(statuses, [true], 'a healthy connection is left alone');
    proxy.freeze();
    await until(() => statuses.includes(false), 'the drop to be noticed');
    await until(() => statuses.at(-1) === true && states > 1, 'joining again');
  } finally {
    connection.stop();
    proxy.close();
    await app.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { Store } from '../lib/store.js';

const dir = mkdtempSync(join(tmpdir(), 'poker-store-'));
after(() => rmSync(dir, { recursive: true, force: true }));
const team = (id) => ({ id, name: 'T', stories: [] });

test('only opened teams stay in memory, and releasing one saves it first', () => {
  const store = new Store(dir);
  store.add(team('AAAAAAAAAAAAAAAA'));
  assert.equal(store.size, 0);
  const opened = store.get('AAAAAAAAAAAAAAAA');
  opened.name = 'Renamed';
  store.save(opened.id);
  store.release(opened.id);
  assert.equal(store.size, 0);
  assert.equal(new Store(dir).get('AAAAAAAAAAAAAAAA').name, 'Renamed');
});

test('ids that are not team ids never reach the disk', () => {
  const store = new Store(dir);
  writeFileSync(join(dir, 'secret.json'), '{"id":"secret"}');
  for (const id of ['secret', '../server.js', '', null, 42, 'A'.repeat(17)]) assert.equal(store.get(id), null);
});

test('one team that cannot be saved does not stop the others from being saved', () => {
  const folder = mkdtempSync(join(tmpdir(), 'poker-store-'));
  const store = new Store(folder, { delay: 60_000 });
  const ids = ['a', 'b'].map((c) => c.repeat(16));
  const complain = console.error;
  try {
    for (const id of ids) {
      store.add({ id, name: 'before' });
      store.get(id).name = 'after';
      store.save(id);
    }
    mkdirSync(join(folder, `${ids[0]}.json.tmp`)); // a folder in the way makes writing fail
    console.error = () => {};
    store.flushAll();
    assert.equal(JSON.parse(readFileSync(join(folder, `${ids[1]}.json`), 'utf8')).name, 'after');
  } finally {
    console.error = complain;
    rmSync(join(folder, `${ids[0]}.json.tmp`), { recursive: true, force: true });
    store.flushAll();
    rmSync(folder, { recursive: true, force: true });
  }
});

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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

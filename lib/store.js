import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const VALID_ID = /^[A-Za-z0-9_-]{16}$/;

/** One JSON file per team, cached in memory while in use. Assumes a single server process. */
export class Store {
  #cache = new Map();
  #timers = new Map();

  constructor(dir, { delay = 250 } = {}) {
    this.dir = dir;
    this.delay = delay;
    mkdirSync(dir, { recursive: true });
  }

  #path(id) { return join(this.dir, `${id}.json`); }

  get(id) {
    if (typeof id !== 'string' || !VALID_ID.test(id)) return null;
    if (this.#cache.has(id)) return this.#cache.get(id);
    let team;
    try {
      team = JSON.parse(readFileSync(this.#path(id), 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      throw err;
    }
    // Windows and macOS ignore case in file names; ids do not.
    if (team.id !== id) return null;
    this.#cache.set(id, team);
    return team;
  }

  /** Written straight to disk; it is loaded into memory when someone opens it. */
  add(team) {
    this.#write(team);
  }

  /** Save soon, folding a burst of changes into one write. */
  save(id) {
    if (this.#timers.has(id)) return;
    this.#timers.set(id, setTimeout(() => {
      this.#timers.delete(id);
      try {
        this.#write(this.#cache.get(id));
      } catch (err) {
        console.error(`Could not save team, will retry: ${err.message}`);
        this.save(id);
      }
    }, this.delay));
  }

  /** How many teams are in memory. */
  get size() { return this.#cache.size; }

  /** Write anything pending and drop the team from memory. */
  release(id) {
    this.#flush(id);
    this.#cache.delete(id);
  }

  flushAll() {
    for (const id of [...this.#timers.keys()]) {
      // One failure must not cost the other teams their latest changes.
      try { this.#flush(id); } catch (err) { console.error(`Could not save team: ${err.message}`); }
    }
  }

  #flush(id) {
    if (!this.#timers.has(id)) return;
    this.#write(this.#cache.get(id));
    clearTimeout(this.#timers.get(id));
    this.#timers.delete(id);
  }

  #write(team) {
    // Write then rename, so a crash never leaves a half-written file.
    const path = this.#path(team.id);
    writeFileSync(`${path}.tmp`, JSON.stringify(team));
    renameSync(`${path}.tmp`, path);
  }
}

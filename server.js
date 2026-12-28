import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { Store } from './lib/store.js';
import { UserError, applyAction, createTeam, isSettled, nameAtTable, revealIfComplete, text, viewFor } from './lib/team.js';

const ROOT = fileURLToPath(new URL('.', import.meta.url));
const PUBLIC = join(ROOT, 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
};
const HEADERS = {
  'Content-Security-Policy':
    "default-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer', // team links are secret, so never leak them to linked trackers
  'X-Robots-Tag': 'noindex',
};
const MAX_CONNECTIONS_PER_TEAM = 100;
const TEAMS_PER_HOUR = 30;

export function startServer({ port = 3000, dataDir = join(ROOT, 'data'), clientIpHeader = '', heartbeatMs = 30000, returnMs = 60000,
  version = process.env.RENDER_GIT_COMMIT?.slice(0, 7) } = {}) {
  const store = new Store(dataDir);
  const startedAt = Date.now();
  const rooms = new Map(); // team id -> Set of joined sockets
  let creations = new Map(); // ip -> teams created in the current hour

  const send = (res, status, body, type = 'application/json; charset=utf-8', extra = {}) => {
    res.writeHead(status, { ...HEADERS, 'Content-Type': type, ...extra });
    res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
  };

  // In a list such as X-Forwarded-For only the last entry comes from our own proxy;
  // visitors can put anything they like before it.
  const clientIp = (req) =>
    (clientIpHeader && req.headers[clientIpHeader.toLowerCase()]?.split(',').at(-1).trim()) || req.socket.remoteAddress;

  async function readJson(req) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 10_000) throw new UserError('Request is too large.');
      chunks.push(chunk);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString()) ?? {}; } catch { throw new UserError('Invalid request.'); }
  }

  async function handle(req, res) {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/healthz') return send(res, 200, { ok: true, version });

    if (path === '/api/teams' && req.method === 'POST') {
      const ip = clientIp(req);
      const used = creations.get(ip) ?? 0;
      if (used >= TEAMS_PER_HOUR) return send(res, 429, { error: 'Too many teams created from here. Try again in an hour.' });
      const team = createTeam(await readJson(req));
      creations.set(ip, used + 1);
      store.add(team);
      return send(res, 201, { id: team.id });
    }

    // Lets someone with an invite link see which team it is for before joining.
    const [, teamId] = path.match(/^\/api\/teams\/([^/]+)$/) ?? [];
    if (teamId && req.method === 'GET') {
      const team = store.get(teamId);
      if (team && !rooms.has(teamId)) store.release(teamId); // nobody is there, so do not keep it in memory
      if (!team) return send(res, 404, { error: 'Team not found.' });
      return send(res, 200, { name: team.name }, undefined, { 'Cache-Control': 'no-store' });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'Method not allowed.' });

    const isPage = path === '/' || /^\/t\/[^/]+\/?$/.test(path);
    const file = join(PUBLIC, isPage ? 'index.html' : decodeURIComponent(path));
    const type = TYPES[extname(file)];
    if (!file.startsWith(PUBLIC + sep) || !type) return send(res, 404, 'Not found', 'text/plain');
    let body;
    try {
      body = await readFile(file);
    } catch {
      return send(res, 404, 'Not found', 'text/plain');
    }
    const cache = extname(file) === '.woff2' ? 'public, max-age=31536000, immutable' : 'no-cache';
    send(res, 200, body, type, { 'Cache-Control': cache });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) return res.destroy();
      if (err instanceof UserError) return send(res, 400, { error: err.message });
      if (err instanceof URIError || err.code === 'ERR_INVALID_URL') return send(res, 400, { error: 'Invalid request.' });
      console.error(err);
      send(res, 500, { error: 'Something went wrong on the server.' });
    });
  });

  // ---- Live connections ----

  // Large enough for a full backlog pasted at once.
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1024 * 1024 });

  /** Connected people by name, one entry each even with several tabs open. */
  const membersOf = (teamId) => {
    const byId = new Map();
    for (const { member } of rooms.get(teamId) ?? []) byId.set(member.id, member);
    return [...byId.values()].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { numeric: true }) || (a.id < b.id ? -1 : 1));
  };
  const voterIdsOf = (teamId) => membersOf(teamId).filter((m) => !m.spectator).map((m) => m.id);

  const broadcast = (team) => {
    const members = membersOf(team.id);
    const byMember = new Map();
    for (const ws of rooms.get(team.id) ?? []) {
      const { id } = ws.member;
      if (!byMember.has(id)) byMember.set(id, JSON.stringify({ type: 'state', version, team: viewFor(team, members, id) }));
      ws.send(byMember.get(id));
    }
  };

  function join_(ws, { teamId, token, name, spectator }) {
    if (typeof token !== 'string' || token.length < 16 || token.length > 100) throw new UserError('Invalid session. Reload the page.');
    // Others see only this hash, so nobody can vote as someone else.
    const id = createHash('sha256').update(`${teamId}:${token}`).digest('base64url').slice(0, 16);
    const member = { id, name: text(name, 40, 'Your name'), spectator: Boolean(spectator) };
    // Only now, so that a refused request never leaves a team loaded.
    const team = store.get(teamId);
    if (!team) return ws.close(4004, 'Team not found');
    const room = rooms.get(teamId) ?? new Set();
    if (!room.has(ws) && room.size >= MAX_CONNECTIONS_PER_TEAM) throw new UserError('This team is full right now.');

    const current = team.stories.find((s) => s.id === team.currentId);
    const votes = current && !isSettled(current) ? current.round.votes : {}; // a finished round no longer needs telling apart
    const taken = [
      ...[...room].map((other) => other.member),
      ...Object.entries(votes).map(([voter, vote]) => ({ id: voter, name: vote.name })),
    ].filter((other) => other.id !== id).map((other) => other.name);
    member.name = nameAtTable(team, id, member.name, taken, Date.now() - startedAt < returnMs); // everyone returns at once after a restart

    const wasVoting = ws.member?.spectator === false;
    rooms.set(teamId, room);
    room.add(ws);
    ws.teamId = teamId;
    // Joining again renames or switches role, in every tab this person has open.
    for (const other of room) if (other === ws || other.member.id === id) other.member = member;
    for (const { round } of team.stories) {
      if (round.revealed || !Object.hasOwn(round.votes, id)) continue;
      if (member.spectator) delete round.votes[id];
      else round.votes[id].name = member.name;
    }
    // Switching to observing may leave nobody to wait for. Disconnecting does not count:
    // that is often just a page reload.
    if (member.spectator && wasVoting && current) revealIfComplete(team, current, voterIdsOf(teamId));
    store.save(teamId);
    broadcast(team);
  }

  wss.on('connection', (ws) => {
    ws.alive = true;
    let budget = 60;
    let refilled = Date.now();

    ws.on('pong', () => { ws.alive = true; });
    ws.on('error', () => ws.terminate());

    ws.on('message', (raw) => {
      const now = Date.now();
      budget = Math.min(60, budget + (now - refilled) / 50); // 20 a second, bursts of 60
      refilled = now;
      if (budget < 1) return ws.close(4008, 'Too many messages');
      budget -= 1;

      try {
        let msg;
        try { msg = JSON.parse(raw); } catch { throw new UserError('Invalid message.'); }
        if (msg?.type === 'ping') return ws.send('{"type":"pong"}');
        if (msg?.type === 'join') {
          if (ws.teamId && ws.teamId !== msg.teamId) throw new UserError('Already in another team.');
          return join_(ws, msg);
        }
        if (!ws.teamId) throw new UserError('Join a team first.');
        const team = store.get(ws.teamId);
        const voterIds = voterIdsOf(ws.teamId);
        applyAction(team, msg?.type, msg?.payload, { member: ws.member, voterIds });
        store.save(team.id);
        broadcast(team);
      } catch (err) {
        if (!(err instanceof UserError)) console.error(err);
        ws.send(JSON.stringify({
          type: 'error',
          message: err instanceof UserError ? err.message : 'Something went wrong on the server.',
        }));
      }
    });

    ws.on('close', () => {
      const room = rooms.get(ws.teamId);
      if (!room?.delete(ws)) return;
      if (room.size) return broadcast(store.get(ws.teamId));
      rooms.delete(ws.teamId);
      try { store.release(ws.teamId); } catch (err) { console.error(`Could not save team: ${err.message}`); }
    });
  });

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      if (!ws.alive) { ws.terminate(); continue; }
      ws.alive = false;
      ws.ping();
    }
  }, heartbeatMs);
  const hourly = setInterval(() => { creations = new Map(); }, 3600_000);

  const close = () => new Promise((resolve) => {
    clearInterval(heartbeat);
    clearInterval(hourly);
    store.flushAll();
    for (const ws of wss.clients) ws.close(1012, 'Server restarting');
    setTimeout(() => { for (const ws of wss.clients) ws.terminate(); }, 500).unref();
    wss.close();
    server.close(resolve);
    server.closeIdleConnections();
  });

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, () => resolve({ port: server.address().port, close }));
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const app = await startServer({
    port: Number(process.env.PORT) || 3000,
    dataDir: process.env.DATA_DIR || undefined,
    clientIpHeader: process.env.CLIENT_IP_HEADER,
  });
  console.log(`Planning poker is running on http://localhost:${app.port}`);
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => app.close().then(() => process.exit(0)));
}

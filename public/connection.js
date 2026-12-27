// Browser storage and the live connection to the server.

function read(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function write(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* private mode: works until reload */ }
}

let token = read('poker.token', null);
if (!token) {
  // Not crypto.randomUUID(): that is missing when served over plain http on a local network.
  token = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  write('poker.token', token);
}

export const profile = {
  // Without a usable name the server refuses to let anyone in, so ask again.
  get() {
    const saved = read('poker.profile', null);
    return typeof saved?.name === 'string' && saved.name.trim() ? saved : null;
  },
  set: (value) => write('poker.profile', value),
};

export const recentTeams = {
  get: () => read('poker.recent', []),
  remember({ id, name }) {
    write('poker.recent', [{ id, name }, ...recentTeams.get().filter((t) => t.id !== id)].slice(0, 8));
  },
  forget: (id) => write('poker.recent', recentTeams.get().filter((t) => t.id !== id)),
};

/** Keeps one team connected, rejoining automatically after a drop. */
export function connect(teamId, getProfile, { onTeam, onStatus, onError, onMissing }) {
  let ws;
  let timer;
  let attempts = 0;
  let stopped = false;

  const join = () => ws.send(JSON.stringify({ type: 'join', teamId, token, ...getProfile() }));

  function open() {
    clearTimeout(timer);
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = join;
    ws.onmessage = (event) => {
      const msg = JSON.parse(event.data);
      if (msg.type === 'error') return onError(msg.message);
      attempts = 0;
      onStatus(true);
      const countdown = msg.team.timer;
      onTeam({ ...msg.team, timer: countdown && { endsAt: Date.now() + countdown.remaining } });
    };
    ws.onclose = (event) => {
      if (stopped) return;
      if (event.code === 4004) return onMissing();
      onStatus(false);
      attempts += 1;
      timer = setTimeout(open, Math.min(10000, 400 * 2 ** attempts) * (0.7 + Math.random() * 0.6));
    };
  }
  open();

  return {
    rejoin() { if (ws.readyState === WebSocket.OPEN) join(); },
    send(type, payload) {
      if (ws.readyState !== WebSocket.OPEN) {
        onError('You are offline. Try again once you are reconnected.');
        return false;
      }
      ws.send(JSON.stringify({ type, payload }));
      return true;
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      ws.close();
    },
  };
}

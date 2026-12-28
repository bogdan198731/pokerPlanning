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
  /** Runs when another tab changes the profile. Returns a function that stops listening. */
  onChange(callback) {
    const changed = (event) => {
      const saved = event.key === 'poker.profile' && profile.get();
      if (saved) callback(saved);
    };
    addEventListener('storage', changed);
    return () => removeEventListener('storage', changed);
  },
};

export const recentTeams = {
  get: () => read('poker.recent', []),
  remember({ id, name }) {
    write('poker.recent', [{ id, name }, ...recentTeams.get().filter((t) => t.id !== id)].slice(0, 8));
  },
  forget: (id) => write('poker.recent', recentTeams.get().filter((t) => t.id !== id)),
};

/**
 * Keeps one team connected, rejoining automatically after a drop.
 * A phone that slept or lost its network can hold a dead connection that still looks open,
 * so the page asks the server for a sign of life and starts afresh when none comes.
 */
export function connect(teamId, getProfile, { onTeam, onStatus, onError, onMissing, onUpdate },
  { checkEvery = 20000, patience = 5000 } = {}) {
  let ws;
  let retry;
  let deadline;
  let attempts = 0;
  let version; // of the server this page first joined
  let stopped = false;

  const join = () => ws.send(JSON.stringify({ type: 'join', teamId, token, ...getProfile() }));

  function dropped(code) {
    clearTimeout(deadline);
    deadline = undefined;
    if (stopped) return;
    if (code === 4004) {
      stop();
      onMissing();
      return;
    }
    onStatus(false);
    attempts += 1;
    clearTimeout(retry);
    retry = setTimeout(open, Math.min(10000, 400 * 2 ** attempts) * (0.7 + Math.random() * 0.6));
  }

  function open() {
    clearTimeout(retry);
    const socket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws = socket;
    socket.onopen = join;
    socket.onmessage = (event) => {
      if (socket !== ws) return;
      clearTimeout(deadline);
      deadline = undefined;
      const msg = JSON.parse(event.data);
      if (msg.type === 'pong') return;
      if (msg.type === 'error') {
        onError(msg.message);
        return;
      }
      attempts = 0;
      version ??= msg.version;
      if (msg.version !== version) onUpdate();
      onStatus(true);
      const countdown = msg.team.timer;
      onTeam({ ...msg.team, timer: countdown && { endsAt: Date.now() + countdown.remaining } });
    };
    socket.onclose = (event) => { if (socket === ws) dropped(event.code); };
  }

  function check() {
    if (stopped || document.visibilityState === 'hidden' || deadline !== undefined) return;
    if (ws.readyState === WebSocket.CONNECTING) return;
    if (ws.readyState !== WebSocket.OPEN) {
      open(); // back on screen or online: no need to sit out the retry delay
      return;
    }
    ws.send('{"type":"ping"}');
    deadline = setTimeout(() => {
      const dead = ws;
      ws = null; // its close event can take minutes, so stop listening to it
      dead.close();
      dropped();
    }, patience);
  }

  function stop() {
    stopped = true;
    clearTimeout(retry);
    clearTimeout(deadline);
    clearInterval(checking);
    document.removeEventListener('visibilitychange', wake);
    removeEventListener('online', wake);
    ws?.close();
  }

  open();
  // The interval leaves reconnecting to the retry delay; it only tests open connections.
  const checking = setInterval(() => { if (ws?.readyState === WebSocket.OPEN) check(); }, checkEvery);
  function wake() {
    if (stopped || document.visibilityState === 'hidden') return;
    if (ws) check(); else open();
  }
  document.addEventListener('visibilitychange', wake);
  addEventListener('online', wake);

  return {
    rejoin() { if (ws?.readyState === WebSocket.OPEN) join(); },
    send(type, payload) {
      if (ws?.readyState !== WebSocket.OPEN) {
        onError('You are offline. Try again once you are reconnected.');
        return false;
      }
      ws.send(JSON.stringify({ type, payload }));
      return true;
    },
    stop,
  };
}

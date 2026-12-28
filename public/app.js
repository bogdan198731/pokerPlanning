import { html, render, useEffect, useRef, useState } from './vendor/htm-preact.js';
import { connect, profile, recentTeams } from './connection.js';
import { EstimateView } from './estimate.js';
import { DECKS, SPECIAL_CARDS, describeRemoval, justSaved, orderDeck, parseCards, shorten } from './shared.js';
import { useTimeUp } from './timer.js';
import { Dialog, Field, blankField, cardClass, changedFields } from './ui.js';

function Home() {
  const [name, setName] = useState('');
  const [deck, setDeck] = useState('fibonacci');
  const [custom, setCustom] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const recent = recentTeams.get();
  useEffect(() => {
    // Going back can restore this page as it was left, with the button still disabled.
    const onShow = (event) => { if (event.persisted) setBusy(false); };
    addEventListener('pageshow', onShow);
    return () => removeEventListener('pageshow', onShow);
  }, []);
  const customCards = parseCards(custom);
  const preview = deck === 'custom'
    ? orderDeck([...new Set(customCards)].filter((c) => !SPECIAL_CARDS.includes(c)))
    : DECKS[deck].cards;

  async function create(event) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await fetch('/api/teams', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, deck: deck === 'custom' ? customCards : deck }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error);
      location.href = `/t/${body.id}`;
    } catch (err) {
      setError(err instanceof TypeError ? 'Could not reach the server. Check your connection and try again.' : err.message);
      setBusy(false);
    }
  }

  return html`
    <main class="home">
      <div class="home-intro">
        <h1>Planning poker</h1>
        <p>Estimate stories together. Create a team, share its link, and everyone sees the same board live.</p>
        <div class="fan" aria-hidden="true">
          ${preview.slice(0, 9).map((c, i, all) => html`<span class=${cardClass(c)} style=${{ '--turn': i - (all.length - 1) / 2 }}>${c}</span>`)}
        </div>
      </div>
      <div class="home-side">
        <form class="panel stack" onSubmit=${create}>
          <h2>Create a team</h2>
          <${Field} label="Team name">
            <input value=${name} onInput=${(e) => setName(e.target.value)} required maxlength="60" autocomplete="off" />
          <//>
          <${Field} label="Cards" hint="The deck can't be changed later.">
            <select value=${deck} onChange=${(e) => setDeck(e.target.value)}>
              ${Object.entries(DECKS).map(([key, d]) => html`<option value=${key}>${d.label}: ${d.cards.join(', ')}</option>`)}
              <option value="custom">Custom</option>
            </select>
          <//>
          ${deck === 'custom' && html`
            <${Field} label="Your cards, lowest to highest" hint="Separate them with commas or spaces. Write half a point as 0.5.">
              <input value=${custom} onInput=${(e) => setCustom(e.target.value)} required placeholder="1, 2, 4, 6, 10" autocomplete="off" />
            <//>`}
          ${error && html`<p class="error" role="alert">${error}</p>`}
          <button class="primary" disabled=${busy}>Create team</button>
        </form>
        ${recent.length > 0 && html`
          <nav class="panel" aria-label="Your recent teams">
            <h2>Your recent teams</h2>
            <ul class="recent">${recent.map((t) => html`<li><a href=${`/t/${t.id}`}>${t.name}</a></li>`)}</ul>
          </nav>`}
      </div>
    </main>`;
}

function ProfileFields({ name, setName, spectator, setSpectator }) {
  return html`
    <${Field} label="Your name">
      <input value=${name} onInput=${(e) => setName(e.target.value)} required maxlength="40" autocomplete="name" autofocus />
    <//>
    <label class="check">
      <input type="checkbox" checked=${spectator} onChange=${(e) => setSpectator(e.target.checked)} />
      <span>I'm observing, not voting</span>
    </label>`;
}

function JoinForm({ teamId, onJoin, onMissing }) {
  const [teamName, setTeamName] = useState('');
  const [name, setName] = useState('');
  const [spectator, setSpectator] = useState(false);
  const [problem, setProblem] = useState('');
  useEffect(() => {
    fetch(`/api/teams/${teamId}`).then(async (res) => {
      if (res.status === 404) return onMissing();
      if (!res.ok) return;
      const team = await res.json();
      setTeamName(team.name);
      document.title = `Join ${team.name} · Planning poker`;
    }).catch(() => {}); // joining still works without the name
  }, []);
  function join(event) {
    event.preventDefault();
    const blank = blankField(event.target);
    setProblem(blank);
    if (!blank) onJoin({ name: name.trim(), spectator });
  }
  return html`
    <main class="center">
      <form class="panel stack" onSubmit=${join}>
        <div>
          <h1>Join ${teamName || 'your team'}</h1>
          <p class="muted">Planning poker: estimate stories together, live.</p>
        </div>
        <${ProfileFields} ...${{ name, setName, spectator, setSpectator }} />
        ${problem && html`<p class="error" role="alert">${problem}</p>`}
        <button class="primary">Join</button>
      </form>
    </main>`;
}

function SettingsDialog({ team, me, send, onProfile, onClose }) {
  const [name, setName] = useState(me.name);
  const [spectator, setSpectator] = useState(me.spectator);
  const [teamName, setTeamName] = useState(team.name);
  const [autoReveal, setAutoReveal] = useState(team.autoReveal);
  const [opened] = useState({ name: team.name, autoReveal: team.autoReveal });
  function save() {
    if (name.trim() !== me.name || spectator !== me.spectator) onProfile({ name: name.trim(), spectator });
    const changes = changedFields(opened, { name: teamName.trim(), autoReveal });
    return Object.keys(changes).length ? send('settings', changes) : true;
  }
  return html`
    <${Dialog} title="Settings" submit="Save" onSubmit=${save} onClose=${onClose}>
      <h3>You</h3>
      <${ProfileFields} ...${{ name, setName, spectator, setSpectator }} />
      <h3>Everyone in the team</h3>
      <${Field} label="Team name">
        <input value=${teamName} onInput=${(e) => setTeamName(e.target.value)} required maxlength="60" />
      <//>
      <label class="check">
        <input type="checkbox" checked=${autoReveal} onChange=${(e) => setAutoReveal(e.target.checked)} />
        <span>Reveal cards as soon as everyone has voted</span>
      </label>
    <//>`;
}

function InviteDialog({ onClose }) {
  const input = useRef();
  const [copied, setCopied] = useState(false);
  const link = location.origin + location.pathname;
  async function copy() {
    input.current.select();
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
    } catch {
      setCopied(document.execCommand('copy')); // plain http has no clipboard API
    }
  }
  return html`
    <${Dialog} title="Invite your team" onClose=${onClose}>
      <p>Anyone with this link can join, vote and edit the board. Share it only with your team.</p>
      <div class="row">
        <input ref=${input} class="grow" readonly value=${link} aria-label="Team link" onFocus=${(e) => e.target.select()} />
        <button type="button" class="primary" onClick=${copy}>${copied ? 'Copied' : 'Copy link'}</button>
      </div>
    <//>`;
}

function Team({ teamId }) {
  const [me, setMe] = useState(profile.get);
  const [team, setTeam] = useState(null);
  const [online, setOnline] = useState(true);
  const [updated, setUpdated] = useState(false); // the server now runs a newer version than this page
  const [missing, setMissing] = useState(false);
  const [refusal, setRefusal] = useState(null); // why the server would not let us in
  const [toast, setToast] = useState(null);
  const [dialog, setDialog] = useState(null);
  const connection = useRef();
  const latestTeam = useRef(null);
  const latestProfile = useRef(me);
  latestProfile.current = me;
  const joined = Boolean(me);
  const notFound = () => { recentTeams.forget(teamId); setMissing(true); };

  useEffect(() => {
    if (!joined) return undefined;
    connection.current = connect(teamId, () => latestProfile.current, {
      onTeam: (next) => {
        setRefusal(null);
        // Saving moves everyone on to the next story, so say what was saved.
        const story = latestTeam.current && justSaved(latestTeam.current.stories, next.stories);
        if (story) setToast({ message: `"${shorten(story.title)}" saved as ${story.estimate}` });
        const before = latestTeam.current;
        if (before && next.removed && next.removed.id !== before.removed?.id) {
          setToast({ message: describeRemoval(next.removed, next.me), undo: next.removed.id });
        } else {
          // Already undone, perhaps by someone else.
          setToast((shown) => (shown?.undo && shown.undo !== next.removed?.id ? null : shown));
        }
        latestTeam.current = next;
        setTeam(next);
      },
      onStatus: setOnline,
      onError: (message) => { setRefusal(message); setToast({ message }); },
      onMissing: notFound,
      onUpdate: () => setUpdated(true),
    });
    return () => connection.current.stop();
  }, [teamId, joined]);

  const timeUp = useTimeUp(team?.timer?.endsAt ?? null);
  useEffect(() => {
    // The tab's title is all that people in another tab can see.
    if (team) document.title = timeUp ? `Time's up · ${team.name}` : `${team.name} · Planning poker`;
  }, [team?.name, timeUp]);
  useEffect(() => { if (team) recentTeams.remember(team); }, [team?.name]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), toast.undo ? 12000 : 5000);
    return () => clearTimeout(timer);
  }, [toast]);

  // Otherwise this tab would bring the old name and role back the next time it reconnects.
  useEffect(() => profile.onChange(applyProfile), []);

  function updateProfile(next) {
    profile.set(next);
    applyProfile(next);
  }
  function applyProfile(next) {
    latestProfile.current = next;
    setMe(next);
    connection.current?.rejoin();
  }

  if (missing) {
    return html`<main class="center"><div class="panel stack">
      <h1>Team not found</h1>
      <p>This link doesn't match any team. Check that you copied all of it, or create a new team.</p>
      <a class="button primary" href="/">Create a team</a>
    </div></main>`;
  }
  if (!me) return html`<${JoinForm} teamId=${teamId} onJoin=${updateProfile} onMissing=${notFound} />`;
  if (!team && refusal) {
    return html`<main class="center"><div class="panel stack">
      <h1>Can't join this team</h1>
      <p role="alert">${refusal}</p>
      <button class="primary" onClick=${() => location.reload()}>Try again</button>
    </div></main>`;
  }
  if (!team) {
    return html`<main class="center"><p role="status">${online ? 'Joining…' : "Can't reach the server. Retrying…"}</p></main>`;
  }

  const send = (type, payload) => connection.current.send(type, payload);
  const props = { team, send };

  return html`
    <header class="top">
      <a class="logo" href="/" aria-label="All teams"><img src="/icon.svg" alt="" width="28" height="28" /></a>
      <h1>${team.name}</h1>
      <div class="top-actions">
        <button class="me" title="Your name and settings" onClick=${() => setDialog('settings')}>${me.name}${me.spectator ? ' (observing)' : ''}</button>
        <button class="primary" onClick=${() => setDialog('invite')}>Invite</button>
      </div>
    </header>
    ${!online && html`<p class="offline" role="status">Connection lost. Reconnecting…</p>`}
    ${online && updated && html`<p class="updated row" role="status">Planning poker was updated. <button onClick=${() => location.reload()}>Reload the page</button></p>`}
    <${EstimateView} ...${props} />
    ${dialog === 'settings' && html`<${SettingsDialog} ...${props} me=${me} onProfile=${updateProfile} onClose=${() => setDialog(null)} />`}
    ${dialog === 'invite' && html`<${InviteDialog} onClose=${() => setDialog(null)} />`}
    <div class="toast-area" role="alert">${toast && html`
      <p class="toast">${toast.message}${toast.undo && html`
        <button onClick=${() => { if (send('undoRemove', { removalId: toast.undo })) setToast(null); }}>Undo</button>`}</p>`}</div>`;
}

const match = location.pathname.match(/^\/t\/([^/]+)/);
render(match ? html`<${Team} teamId=${match[1]} />` : html`<${Home} />`, document.getElementById('app'));

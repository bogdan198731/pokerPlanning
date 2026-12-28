import { html, useEffect, useRef, useState } from './vendor/htm-preact.js';

const MINUTES = [1, 2, 3, 5, 10];
let lastChoice = 2; // kept while moving from story to story

const clock = (ms) => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

/** Two short, quiet notes. Browsers keep a page silent until its visitor has clicked or typed something. */
function chime() {
  if (navigator.userActivation?.hasBeenActive === false) return;
  try {
    const audio = new AudioContext();
    [660, 880].forEach((pitch, i) => {
      const at = audio.currentTime + 0.05 + i * 0.2;
      const note = audio.createOscillator();
      const volume = audio.createGain();
      note.frequency.value = pitch;
      volume.gain.setValueAtTime(0.15, at);
      volume.gain.exponentialRampToValueAtTime(0.001, at + 0.3);
      note.connect(volume).connect(audio.destination);
      note.start(at);
      note.stop(at + 0.3);
    });
    setTimeout(() => audio.close(), 1500);
  } catch { /* no sound on this device */ }
}

/** Whether the time has run out. Also sounds once when it does, for people looking elsewhere. */
export function useTimeUp(endsAt) {
  const [up, setUp] = useState(false);
  const armed = useRef(false); // someone who arrives after the end hears nothing
  useEffect(() => {
    const left = endsAt === null ? null : endsAt - Date.now();
    setUp(left !== null && left <= 0);
    if (left === null) armed.current = false;
    if (left === null || left <= 0) return undefined;
    // The end is worked out again with every update and can shift slightly. Do not sound twice for that.
    if (left > 1000) armed.current = true;
    const timer = setTimeout(() => {
      setUp(true);
      if (armed.current) chime();
      armed.current = false;
    }, left);
    return () => clearTimeout(timer);
  }, [endsAt]);
  return up;
}

/** One countdown shared by the whole team. */
export function Timer({ team, story, send }) {
  const [minutes, setMinutes] = useState(lastChoice);
  const [, tick] = useState(0);
  const endsAt = team.timer?.endsAt ?? null;
  const left = endsAt === null ? null : endsAt - Date.now();
  const running = left !== null && left > 0;

  useEffect(() => {
    if (!running) return undefined;
    const interval = setInterval(() => tick((n) => n + 1), 200);
    return () => clearInterval(interval);
  }, [running]);

  // Starting and stopping swap the buttons, so take a keyboard user along to the new ones.
  const area = useRef();
  const focused = document.activeElement; // before this update reaches the page
  useEffect(() => {
    if (focused && !focused.isConnected) area.current.querySelector('button:last-of-type').focus({ preventScroll: true });
  }, [left === null]);

  if (left === null) {
    return html`
      <form ref=${area} class="timer" onSubmit=${(e) => { e.preventDefault(); send('startTimer', { storyId: story.id, seconds: minutes * 60 }); }}>
        <select value=${minutes} aria-label="Discussion time" onChange=${(e) => { lastChoice = Number(e.target.value); setMinutes(lastChoice); }}>
          ${MINUTES.map((m) => html`<option value=${m}>${m} min</option>`)}
        </select>
        <button>Start timer</button>
      </form>`;
  }
  return html`
    <div ref=${area} class=${`timer active ${running ? '' : 'up'}`}>
      ${running
        ? html`<b class="clock" role="timer" aria-label="Discussion time left">${clock(left)}</b>`
        : html`<b class="clock" role="alert">Time's up</b>`}
      <button onClick=${() => send('extendTimer', { seconds: 60 })}>+1 min</button>
      ${running
        ? html`<button onClick=${() => send('stopTimer')}>Stop</button>`
        : html`<button aria-label="Dismiss" title="Dismiss" onClick=${() => send('stopTimer')}>×</button>`}
    </div>`;
}

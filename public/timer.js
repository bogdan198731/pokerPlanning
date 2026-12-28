import { html, useEffect, useState } from './vendor/htm-preact.js';

const MINUTES = [1, 2, 3, 5, 10];
let lastChoice = 2; // kept while moving from story to story

const clock = (ms) => {
  const s = Math.ceil(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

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

  if (left === null) {
    return html`
      <form class="timer" onSubmit=${(e) => { e.preventDefault(); send('startTimer', { storyId: story.id, seconds: minutes * 60 }); }}>
        <select value=${minutes} aria-label="Discussion time" onChange=${(e) => { lastChoice = Number(e.target.value); setMinutes(lastChoice); }}>
          ${MINUTES.map((m) => html`<option value=${m}>${m} min</option>`)}
        </select>
        <button>Start timer</button>
      </form>`;
  }
  return html`
    <div class=${`timer active ${running ? '' : 'up'}`}>
      ${running
        ? html`<b class="clock" role="timer" aria-label="Discussion time left">${clock(left)}</b>`
        : html`<b class="clock" role="alert">Time's up</b>`}
      <button onClick=${() => send('extendTimer', { seconds: 60 })}>+1 min</button>
      ${running
        ? html`<button onClick=${() => send('stopTimer')}>Stop</button>`
        : html`<button aria-label="Dismiss" title="Dismiss" onClick=${() => send('stopTimer')}>×</button>`}
    </div>`;
}

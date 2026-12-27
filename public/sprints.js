import { html, useState } from './vendor/htm-preact.js';
import { deckIsNumeric, groupBySprint, sumPoints } from './shared.js';
import { AddStories, DeleteButton, Dialog, Field, StoryDialog, changedFields } from './ui.js';

const count = (n, word, plural = `${word}s`) => `${n} ${n === 1 ? word : plural}`;

function SprintDialog({ sprint, numeric, send, onClose }) {
  const [name, setName] = useState(sprint?.name ?? '');
  const [goal, setGoal] = useState(sprint?.goal ?? '');
  const [capacity, setCapacity] = useState(sprint?.capacity ?? '');
  const [opened] = useState(sprint);
  const values = { name, goal, capacity: capacity === '' ? null : Number(capacity) };
  function save() {
    if (!sprint) return send('addSprint', values);
    const changes = changedFields(opened, values);
    return Object.keys(changes).length > 0 && send('editSprint', { sprintId: sprint.id, ...changes });
  }
  return html`
    <${Dialog} title=${sprint ? 'Edit sprint' : 'New sprint'} submit=${sprint ? 'Save' : 'Create sprint'} onClose=${onClose}
      onSubmit=${save}
      danger=${sprint && html`<${DeleteButton} label="Delete sprint" onDelete=${() => { send('deleteSprint', { sprintId: sprint.id }); onClose(); }} />`}>
      <${Field} label="Name">
        <input value=${name} onInput=${(e) => setName(e.target.value)} required maxlength="60" autofocus />
      <//>
      <${Field} label="Goal (optional)">
        <textarea rows="2" value=${goal} onInput=${(e) => setGoal(e.target.value)} maxlength="300"></textarea>
      <//>
      ${numeric && html`
        <${Field} label="Capacity in points (optional)" hint="Often the average of your last few sprints.">
          <input type="number" min="0" max="100000" step="any" value=${capacity} onInput=${(e) => setCapacity(e.target.value)} />
        <//>`}
      ${sprint && html`<p class="muted">If you delete this sprint, its stories go back to the backlog.</p>`}
    <//>`;
}

function Load({ sprint, stories, numeric }) {
  const missing = stories.filter((s) => s.estimate === null).length;
  const extra = missing > 0 ? `, ${missing} not estimated` : '';
  if (!numeric) return html`<p class="load">${count(stories.length, 'story', 'stories')}${extra}</p>`;
  const points = sumPoints(stories);
  if (!sprint || sprint.capacity === null) return html`<p class="load">${count(points, 'point')}${extra}</p>`;
  const over = Math.round((points - sprint.capacity) * 100) / 100;
  return html`
    <div class=${`load ${over > 0 ? 'over' : ''}`}>
      <div class="meter"><i style=${{ width: `${Math.min(100, sprint.capacity ? (points / sprint.capacity) * 100 : points ? 100 : 0)}%` }}></i></div>
      <p>${points} of ${count(sprint.capacity, 'point')}${over > 0 ? html`, <b>${over} over capacity</b>` : ''}${extra}</p>
    </div>`;
}

function exportCsv(team) {
  const cell = (value) => {
    let s = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheets running it as a formula
    return `"${s.replaceAll('"', '""')}"`;
  };
  const rows = [['Sprint', 'Story', 'Estimate', 'Link', 'Notes'],
    ...groupBySprint(team.stories, team.sprints).map(({ sprint, story: s }) => [sprint, s.title, s.estimate, s.link, s.notes])];
  const csv = `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}`;
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }));
  a.download = `${team.name.replace(/[^\p{L}\p{N}]+/gu, '-')}-stories.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function SprintView({ team, send }) {
  const [dialog, setDialog] = useState(null); // { story } or { sprint }
  const [dragging, setDragging] = useState(null);
  const [over, setOver] = useState(null); // { column, before }
  const numeric = deckIsNumeric(team.deck);
  const columns = [null, ...team.sprints];

  const hover = (event, column, before) => {
    if (!dragging) return;
    event.preventDefault();
    event.stopPropagation();
    if (over?.column !== column || over?.before !== before) setOver({ column, before });
  };
  const drop = (event) => {
    if (!dragging || !over) return;
    event.preventDefault();
    send('moveStory', { storyId: dragging, sprintId: over.column, beforeId: over.before });
    setDragging(null);
    setOver(null);
  };

  function storyCard(story, siblings) {
    const move = (value) => {
      if (value === 'top') send('moveStory', { storyId: story.id, sprintId: story.sprintId, beforeId: siblings[0].id });
      else send('moveStory', { storyId: story.id, sprintId: value.slice(3) || null });
    };
    const isTarget = over && over.before === story.id && dragging !== story.id;
    return html`
      <li key=${story.id} draggable="true" class=${`ticket ${dragging === story.id ? 'dragging' : ''} ${isTarget ? 'target' : ''}`}
        onDragStart=${(e) => { e.dataTransfer.setData('text/plain', story.title); e.dataTransfer.effectAllowed = 'move'; setDragging(story.id); }}
        onDragEnd=${() => { setDragging(null); setOver(null); }}
        onDragOver=${(e) => hover(e, story.sprintId, story.id)}>
        <button class="ticket-title" onClick=${() => setDialog({ story })}>${story.title}</button>
        <div class="row">
          ${story.estimate !== null
            ? html`<b class="chip">${story.estimate}</b>`
            : html`<button class="quiet" onClick=${() => { send('select', { storyId: story.id }); location.hash = 'estimate'; }}>Estimate</button>`}
          <select class="move push" value="" aria-label=${`Move ${story.title}`} onChange=${(e) => { move(e.target.value); e.target.value = ''; }}>
            <option value="" disabled hidden>Move</option>
            ${siblings[0].id !== story.id && html`<option value="top">To top</option>`}
            ${columns.filter((c) => (c?.id ?? null) !== story.sprintId).map((c) => html`<option value=${`to:${c?.id ?? ''}`}>${c?.name ?? 'Backlog'}</option>`)}
          </select>
        </div>
      </li>`;
  }

  const open = dialog?.story && team.stories.find((s) => s.id === dialog.story.id);
  return html`
    <main class="sprints">
      <div class="row toolbar">
        <button class="primary" onClick=${() => setDialog({ sprint: null })}>New sprint</button>
        <button disabled=${!team.stories.length} onClick=${() => exportCsv(team)}>Export CSV</button>
      </div>
      <div class="columns">
        ${columns.map((sprint) => {
          const id = sprint?.id ?? null;
          const stories = team.stories.filter((s) => s.sprintId === id);
          return html`
            <section key=${id ?? 'backlog'} aria-label=${sprint?.name ?? 'Backlog'}
              class=${`column ${over && over.column === id ? 'over' : ''}`} onDragOver=${(e) => hover(e, id, null)} onDrop=${drop}>
              <header>
                <div class="row"><h2>${sprint?.name ?? 'Backlog'}</h2>
                  ${sprint && html`<button class="quiet push" aria-label=${`Edit ${sprint.name}`} onClick=${() => setDialog({ sprint })}>Edit</button>`}
                </div>
                ${sprint?.goal && html`<p class="goal">${sprint.goal}</p>`}
                <${Load} ...${{ sprint, stories, numeric }} />
              </header>
              ${stories.length
                ? html`<ul>${stories.map((s) => storyCard(s, stories))}</ul>`
                : html`<p class="muted empty">${sprint ? 'Drag stories here, or use Move on a story.' : 'No stories waiting.'}</p>`}
              ${!sprint && html`<${AddStories} team=${team} send=${send} />`}
            </section>`;
        })}
      </div>
      ${open && html`<${StoryDialog} key=${open.id} story=${open} ...${{ team, send }} onClose=${() => setDialog(null)} />`}
      ${dialog && 'sprint' in dialog && html`<${SprintDialog} sprint=${dialog.sprint} ...${{ numeric, send }} onClose=${() => setDialog(null)} />`}
    </main>`;
}

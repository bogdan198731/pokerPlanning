import { html, useEffect, useRef, useState } from './vendor/htm-preact.js';
import { BREAK, SPECIAL_CARDS, UNSURE, describeRemoval, nextUnestimated, storiesCsv, summarise } from './shared.js';
import { Timer } from './timer.js';
import { AddStories, Dialog, StoryDialog, cardClass } from './ui.js';

const CARD_NAMES = { [UNSURE]: 'Not sure', [BREAK]: 'Need a break' };
const listNames = new Intl.ListFormat('en', { type: 'conjunction' });

function exportCsv(team) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([storiesCsv(team.stories)], { type: 'text/csv' }));
  a.download = `${team.name.replace(/[^\p{L}\p{N}]+/gu, '-')}-stories.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function ClearDialog({ team, send, onClose }) {
  const [ids] = useState(() => team.stories.filter((s) => s.estimate !== null).map((s) => s.id));
  const what = ids.length === 1 ? '1 story' : `${ids.length} stories`;
  return html`
    <${Dialog} title="Clear estimated stories" submit=${`Clear ${what}`} onClose=${onClose}
      onSubmit=${() => send('clearEstimated', { storyIds: ids })}>
      <p>This removes ${what} with their estimates and notes, for the whole team. You can undo it for 10 minutes.</p>
      <p>To keep a copy, export first. <button type="button" class="quiet" onClick=${() => exportCsv(team)}>Export CSV</button></p>
    <//>`;
}

function StoryList({ team, send, lookingAt, onLook }) {
  const [clearing, setClearing] = useState(false);
  const open = team.stories.filter((s) => s.estimate === null);
  const done = team.stories.filter((s) => s.estimate !== null);
  // On the current story, count like the table does: only people who are here.
  const here = new Set(team.members.filter((m) => !m.spectator).map((m) => m.id));
  const votesOn = (s) => (s.id === team.currentId ? s.votes.filter((v) => here.has(v.id)) : s.votes).length;
  const item = (s) => html`
    <li key=${s.id}>
      <button class=${`story-link ${s.id === lookingAt ? 'looking' : ''}`} aria-current=${s.id === team.currentId ? 'true' : null} onClick=${() => onLook(s.id)}>
        <span>${s.title}</span>
        ${s.estimate !== null
          ? html`<b class="chip">${s.estimate}</b>`
          : votesOn(s) > 0 && html`<small>${votesOn(s)} voted</small>`}
      </button>
    </li>`;
  return html`
    <aside class="stories" aria-label="Stories">
      <${AddStories} team=${team} send=${send} />
      ${team.removed && html`
        <p class="removed">${describeRemoval(team.removed, team.me)}. <button class="quiet" onClick=${() => send('undoRemove', { removalId: team.removed.id })}>Undo</button></p>`}
      ${open.length > 0 && html`<h2>To estimate <small>${open.length}</small></h2><ul>${open.map(item)}</ul>`}
      ${done.length > 0 && html`<h2>Estimated <small>${done.length}</small></h2><ul>${done.map(item)}</ul>`}
      ${done.length > 0 && html`
        <div class="row list-actions">
          <button onClick=${() => exportCsv(team)}>Export CSV</button>
          <button class="quiet" onClick=${() => setClearing(true)}>Clear estimated</button>
        </div>`}
    </aside>
    ${clearing && html`<${ClearDialog} ...${{ team, send }} onClose=${() => setClearing(false)} />`}`;
}

/** For someone who walked away, or who also joined from a second device. */
function WaitDialog({ person, send, onClose }) {
  const { id, name, away } = person;
  return html`
    <${Dialog} title=${away ? `Wait for ${name} again?` : `Don't wait for ${name}?`} submit=${away ? 'Wait' : "Don't wait"} onClose=${onClose}
      onSubmit=${() => send('waitFor', { memberId: id, wait: away })}>
      <p>${away
        ? `The cards will then be revealed only once ${name} has voted too.`
        : `The cards will be revealed without ${name}, in later rounds too. Voting brings ${name} back in.`}</p>
    <//>`;
}

/** With past, only the people who voted, as a record of a finished round. */
function Players({ team, story, summary, send, past = false }) {
  const [asking, setAsking] = useState(null);
  const votes = new Map(story.votes.map((v) => [v.id, v]));
  const voters = team.members.filter((m) => (past ? votes.has(m.id) : !m.spectator));
  // Someone who voted and then left still has a card on the table.
  const gone = story.votes.filter((v) => !voters.some((m) => m.id === v.id));
  const observers = past ? [] : team.members.filter((m) => m.spectator);
  const player = ({ id, name, away: skipped }, away) => {
    const vote = votes.get(id);
    const outlier = Boolean(vote) && summary?.outliers.includes(vote.value);
    const state = !vote ? 'empty' : story.revealed ? 'face' : 'back';
    const label = !vote ? (story.revealed ? 'did not vote' : 'choosing') : story.revealed ? `voted ${CARD_NAMES[vote.value] ?? vote.value}` : 'has voted';
    const card = html`<span class=${`${state === 'face' ? cardClass(vote.value) : 'card'} ${state} ${outlier ? 'outlier' : ''}`} role="img" aria-label=${label}>${state === 'face' ? vote.value : ''}</span>`;
    const absent = skipped && !vote;
    const hint = absent ? `Wait for ${name} again` : `Don't wait for ${name}`;
    const canSkip = !vote && !story.revealed && !past && id !== team.me;
    return html`
      <li key=${id} class=${away || absent ? 'away' : ''}>
        ${canSkip ? html`<button class="seat" title=${hint} aria-label=${`${name}, ${label}. ${hint}`} onClick=${() => setAsking({ id, name, away: skipped })}>${card}</button>` : card}
        <span class="player-name">${name}${id === team.me ? ' (you)' : ''}${absent ? ' (away)' : ''}</span>
        ${story.before[id] && html`<small class="before">was ${story.before[id]}</small>`}
      </li>`;
  };
  return html`
    <ul class="players">${voters.map((m) => player(m, false))}${gone.map((v) => player(v, !past))}</ul>
    ${voters.length + gone.length === 0 && html`<p>Everyone here is observing. Someone needs to vote.</p>`}
    ${observers.length > 0 && html`<p class="observers">Observing: ${observers.map((m) => m.name).join(', ')}</p>`}
    ${asking && html`<${WaitDialog} person=${asking} send=${send} onClose=${() => setAsking(null)} />`}`;
}

/** The last story is saved, so there is nothing left to move on to. */
const isAllDone = (team, story) => story.saved && team.stories.every((s) => s.estimate !== null);

function Results({ team, story, summary, send }) {
  const [picked, setPicked] = useState(null);
  // Votes far apart need another round, so saving then takes a deliberate choice.
  const preset = summary.wide ? null : summary.suggestion;
  const choice = picked ?? preset ?? '';
  // Only people who are still here can explain their card.
  const isHere = (v) => team.members.some((m) => m.id === v.id);
  const withCard = (list) => listNames.format(list.map((v) => `${v.name} (${v.value})`));
  const outliers = summary.outliers.flatMap((value) => story.votes.filter((v) => v.value === value));
  const toExplain = outliers.filter(isHere);
  const unsure = story.votes.filter((v) => v.value === UNSURE);
  const toAsk = unsure.filter(isHere);
  const left = [...outliers, ...unsure].filter((v) => !isHere(v));
  const tired = story.votes.filter((v) => v.value === BREAK).map((v) => v.name);
  const allDone = isAllDone(team, story);
  const voteAgain = summary.wide || !summary.counted; // the sensible next step, rather than saving
  const breakTime = story.votes.length > 0 && tired.length === story.votes.length;
  const most = Math.max(...summary.distribution.map((d) => d.count));
  let headline = unsure.length ? 'Close, but not everyone is sure' : 'Close enough to settle';
  if (breakTime) headline = 'Time for a break';
  else if (!summary.counted) headline = 'No estimates in this round';
  else if (summary.counted === 1) headline = 'Only one estimate';
  else if (summary.consensus && tired.length && !unsure.length) headline = `Agreed on ${summary.suggestion}`;
  else if (summary.consensus) headline = unsure.length ? `Agreed on ${summary.suggestion}, but not everyone is sure` : `Everyone agrees on ${summary.suggestion}`;
  else if (summary.wide) headline = `From ${summary.low} to ${summary.high}: talk it through`;
  return html`
    <section class="results" aria-label="Results" tabindex="-1">
      <div class="results-text">
        <h3 role="status">${headline}</h3>
        ${toAsk.length > 0 && html`<p>First ask ${listNames.format(toAsk.map((v) => v.name))} what is unclear.</p>`}
        ${summary.wide && html`<p>${toExplain.length ? `Ask ${withCard(toExplain)} to explain, then vote again.` : 'Talk about it, then vote again.'}</p>`}
        ${left.length > 0 && html`<p>${withCard(left)} ${left.length === 1 ? 'has' : 'have'} left.</p>`}
        ${breakTime ? html`<p>Everyone who voted asked for one. Vote again when you are back.</p>`
          : tired.length > 0 && html`<p>${listNames.format(tired)} asked for a break.</p>`}
        ${summary.average !== null && !summary.consensus && html`<p>Average ${summary.average}</p>`}
      </div>
      ${summary.distribution.length > 1 && html`
        <ul class="bars">${summary.distribution.map((d) => html`
          <li><b>${d.value}</b><i style=${{ width: `${(d.count / most) * 100}%` }}></i><span>${d.count}</span></li>`)}
        </ul>`}
      ${allDone ? html`
      <div class="row">
        <b role="status">All stories are estimated</b>
        <button type="button" class="primary" onClick=${() => exportCsv(team)}>Export CSV</button>
        <button type="button" onClick=${() => send('revote', { storyId: story.id })}>Vote again</button>
      </div>` : html`
      <form class="row" onSubmit=${(e) => { e.preventDefault(); if (choice) send('accept', { storyId: story.id, value: choice, was: story.estimate }); }}>
        <label class="inline">Estimate
          <select value=${choice} onChange=${(e) => setPicked(e.target.value)} required>
            ${!preset && html`<option value="">Choose</option>`}
            ${team.deck.map((c) => html`<option value=${c}>${c}</option>`)}
          </select>
        </label>
        <button class=${voteAgain ? '' : 'primary'}>Save estimate</button>
        <button type="button" class=${voteAgain ? 'primary' : ''} onClick=${() => send('revote', { storyId: story.id })}>Vote again</button>
      </form>`}
    </section>`;
}

function Hand({ team, story, send }) {
  // On a phone the cards stay at the bottom of the screen, and the count and
  // "Reveal cards" sit right above them, so those need to know how tall this is.
  const hand = useRef();
  useEffect(() => {
    const { parentElement } = hand.current;
    const observer = new ResizeObserver(() => {
      if (hand.current) parentElement.style.setProperty('--hand', `${hand.current.offsetHeight}px`);
    });
    observer.observe(hand.current);
    return () => { observer.disconnect(); parentElement.style.removeProperty('--hand'); };
  }, []);
  return html`
    <div class="hand" ref=${hand} role="group" aria-label="Your cards">
      ${[...team.deck, ...SPECIAL_CARDS].map((value) => {
        const chosen = story.myVote === value;
        return html`<button class=${cardClass(value)} key=${value} aria-pressed=${chosen} aria-label=${CARD_NAMES[value] ?? value} title=${CARD_NAMES[value] ?? null}
          onClick=${() => send('vote', { storyId: story.id, value: chosen ? null : value })}>${value}</button>`;
      })}
    </div>`;
}

export function EstimateView({ team, send }) {
  const [editingId, setEditingId] = useState(null);
  // Opening a story from the list shows it to this person only; the team stays where it is.
  const [lookingId, setLookingId] = useState(null);
  const teamStory = team.stories.find((s) => s.id === team.currentId);
  const looking = lookingId !== team.currentId && team.stories.find((s) => s.id === lookingId);
  const story = looking || teamStory;
  useEffect(() => { if (lookingId === team.currentId) setLookingId(null); }, [lookingId, team.currentId]);
  // Stay on the story being edited even when the team moves on to another one.
  const editing = team.stories.find((s) => s.id === editingId);
  const voters = team.members.filter((m) => !m.spectator);
  const spectator = !voters.some((m) => m.id === team.me);
  const summary = story?.revealed ? summarise(story.votes, team.deck) : null;
  const isNext = looking && nextUnestimated(team, team.currentId)?.id === looking.id;
  // What the team needs from someone who is reading another story.
  let call = '';
  if (looking && teamStory.revealed) call = teamStory.saved ? '' : 'The cards are revealed.';
  else if (looking && !spectator && teamStory.myVote === null) {
    const others = voters.filter((m) => m.id !== team.me && !m.away);
    const waiting = others.length > 0 && others.every((m) => teamStory.votes.some((v) => v.id === m.id));
    call = waiting ? 'The team is waiting for your vote.' : "You haven't voted yet.";
  }
  // Someone the team does not wait for only counts once they vote, which also ends the skipping.
  const awaited = voters.filter((m) => !m.away);
  const voted = awaited.filter((m) => story?.votes.some((v) => v.id === m.id)).length;

  // Someone leaving does not reveal the cards, as that is often just a reload. So say what to do.
  const allVoted = voted === awaited.length && story?.votes.length > 1;

  // Revealing or moving on removes the button that was just used. Without this, someone on a
  // keyboard would have to start again from the top of the page.
  const area = useRef();
  const focused = document.activeElement; // before this update reaches the page
  useEffect(() => {
    if (!focused || focused.isConnected) return;
    const target = story?.revealed && !looking ? '.results' : '.story-head h2';
    area.current.querySelector(target)?.focus({ preventScroll: true });
  }, [story?.id, story?.revealed, Boolean(looking), Boolean(story) && isAllDone(team, story)]);
  useEffect(() => {
    // On a phone the list is below the story, so bring what was just opened into view.
    if (looking && area.current.getBoundingClientRect().top < 0) area.current.scrollIntoView();
    if (looking) area.current.firstElementChild.scrollTop = 0;
  }, [looking?.id]);

  return html`
    <main class="estimate" ref=${area}>
      <section class="table-area">
        ${!story ? html`
          <div class="blank"><h2>What are you estimating first?</h2>
          <p>Add your stories and the first one lands here, ready for votes.</p>
          <p class="muted">Here now: ${team.members.map((m) => m.name).join(', ')}</p></div>` : html`
          ${looking && html`
            <div class="looking-bar row" role="status">
              <span>Only you are looking at this story. The team is on <b>${teamStory.title}</b>.${call && html` <strong>${call}</strong>`}</span>
              <div class="row">
                <button class=${call ? '' : 'primary'} onClick=${() => send('select', { storyId: story.id })}>Move the team here</button>
                ${looking.estimate === null && html`
                  <button aria-disabled=${isNext} onClick=${() => !isNext && send('doNext', { storyId: story.id })}>${isNext ? 'Up next' : 'Do this next'}</button>`}
                <button class=${call ? 'primary' : ''} onClick=${() => setLookingId(null)}>Back to the team</button>
              </div>
            </div>`}
          <div class="story-head">
            <h2 tabindex="-1">${story.title}</h2>
            <div class="row">
              ${story.estimate !== null && html`<span>Estimate <b class="chip">${story.estimate}</b></span>`}
              ${story.link && html`<a href=${story.link} target="_blank" rel="noopener noreferrer">Open ticket</a>`}
              <button class="quiet" onClick=${() => setEditingId(story.id)}>Edit story</button>
              ${!looking && html`<${Timer} key=${story.id} ...${{ team, story, send }} />`}
            </div>
            ${story.notes && html`<p class="notes">${story.notes}</p>`}
          </div>
          ${looking && story.revealed && html`
            <section class="felt" aria-label="How the team voted"><${Players} past ...${{ team, story }} /></section>`}
          ${!looking && html`
          <div class="felt">
            <${Players} key=${story.id} ...${{ team, story, summary, send }} />
            ${!story.revealed && html`
              <div class="row reveal">
                <span role="status">${allVoted ? 'Everyone here has voted' : `${voted} of ${awaited.length} voted`}</span>
                <button class=${`on-felt ${allVoted ? '' : 'waiting'}`} disabled=${!story.votes.length} onClick=${() => send('reveal', { storyId: story.id })}>Reveal cards</button>
              </div>`}
          </div>
          ${story.revealed && html`<${Results} key=${story.id} ...${{ team, story, summary, send }} />`}
          ${!story.revealed && (spectator
            ? html`<p class="hand-note">You're observing. To vote, click your name at the top and turn observing off.</p>`
            : html`<${Hand} ...${{ team, story, send }} />`)}`}`}
      </section>
      <${StoryList} ...${{ team, send }} lookingAt=${looking ? looking.id : null} onLook=${setLookingId} />
      ${editing && html`<${StoryDialog} key=${editing.id} story=${editing} ...${{ team, send }} onClose=${() => setEditingId(null)} />`}
    </main>`;
}

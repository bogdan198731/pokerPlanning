import { randomBytes } from 'node:crypto';
import { DECKS, LIMITS, SPECIAL_CARDS, orderDeck } from '../public/shared.js';

const MAX_TIMER_MS = 60 * 60_000;
const TIMER_LINGERS_MS = 5 * 60_000; // how long "Time's up" stays for people who join late

/** An error whose message is safe and useful to show to the user. */
export class UserError extends Error {}

const newId = (bytes = 6) => randomBytes(bytes).toString('base64url');

export function text(value, max, label, { required = true } = {}) {
  if (value !== undefined && value !== null && typeof value !== 'string') throw new UserError(`${label} must be text.`);
  const s = (value ?? '').trim();
  if (required && !s) throw new UserError(`${label} is required.`);
  if (s.length > max) throw new UserError(`${label} can be at most ${max} characters.`);
  return s;
}

function parseLink(value) {
  const s = text(value, 1000, 'Link', { required: false });
  if (!s) return '';
  let url;
  try { url = new URL(s); } catch { throw new UserError('Link must be a full web address, starting with https://.'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new UserError('Link must start with http:// or https://.');
  return url.href;
}

function parseCapacity(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 100000) throw new UserError('Capacity must be a positive number.');
  return n;
}

export function parseDeck(input) {
  if (typeof input === 'string' && Object.hasOwn(DECKS, input)) return [...DECKS[input].cards];
  if (!Array.isArray(input)) throw new UserError('Choose a deck.');
  const cards = [...new Set(input.map((c) => text(c, 5, 'Each card')))].filter((c) => !SPECIAL_CARDS.includes(c));
  if (cards.length < 2) throw new UserError('A custom deck needs at least 2 different cards.');
  if (cards.length > LIMITS.deck) throw new UserError(`A custom deck can have at most ${LIMITS.deck} cards.`);
  return orderDeck(cards);
}

export function createTeam({ name, deck }) {
  return {
    id: newId(12), // 96 random bits: the link is what grants access
    name: text(name, 60, 'Team name'),
    deck: parseDeck(deck),
    autoReveal: true,
    currentId: null,
    stories: [],
    sprints: [],
    createdAt: new Date().toISOString(),
  };
}

const findStory = (team, id) => {
  const story = team.stories.find((s) => s.id === id);
  if (!story) throw new UserError('That story no longer exists.');
  return story;
};
const findSprint = (team, id) => {
  const sprint = team.sprints.find((s) => s.id === id);
  if (!sprint) throw new UserError('That sprint no longer exists.');
  return sprint;
};
const freshRound = () => ({ revealed: false, votes: {} });
/** Needs two voters, so the first person to arrive does not reveal alone. */
export function revealIfComplete(team, story, voterIds) {
  if (team.autoReveal && voterIds.length > 1 && voterIds.every((id) => Object.hasOwn(story.round.votes, id))) {
    story.round.revealed = true;
  }
}
const nextUnestimated = (team, afterId) => {
  const i = team.stories.findIndex((s) => s.id === afterId);
  const order = [...team.stories.slice(i + 1), ...team.stories.slice(0, i + 1)];
  return order.find((s) => s.estimate === null) ?? null;
};

/**
 * Every change a member can make. Each action names the story it is about, so a
 * click that arrives late cannot affect whatever story the team moved on to.
 * ctx: { member: {id, name, spectator}, voterIds: ids of connected voters }
 */
const actions = {
  vote(team, { storyId, value }, { member, voterIds }) {
    const story = findStory(team, storyId);
    if (member.spectator) throw new UserError('Observers cannot vote. Switch to voting first.');
    if (story.round.revealed) throw new UserError('Cards are already revealed. Start a new vote to change yours.');
    if (value === null) {
      delete story.round.votes[member.id];
      return;
    }
    if (!team.deck.includes(value) && !SPECIAL_CARDS.includes(value)) throw new UserError('That card is not in this deck.');
    story.round.votes[member.id] = { name: member.name, value };
    revealIfComplete(team, story, voterIds);
  },
  reveal(team, { storyId }) {
    const story = findStory(team, storyId);
    if (!Object.keys(story.round.votes).length) throw new UserError('Nobody has voted yet.');
    story.round.revealed = true;
  },
  revote(team, { storyId }) {
    findStory(team, storyId).round = freshRound();
    if (team.currentId === storyId) team.timer = null;
  },
  accept(team, { storyId, value }) {
    const story = findStory(team, storyId);
    if (!story.round.revealed) throw new UserError('Reveal the cards before saving an estimate.');
    if (!team.deck.includes(value)) throw new UserError('That card is not in this deck.');
    story.estimate = value;
    story.round.saved = true; // this round is settled; a new vote clears it
    if (team.currentId !== storyId) return;
    team.currentId = nextUnestimated(team, storyId)?.id ?? storyId;
    team.timer = null;
  },
  select(team, { storyId }) {
    const { id } = findStory(team, storyId);
    if (id !== team.currentId) team.timer = null;
    team.currentId = id;
  },

  // The timer belongs to the discussion of the current story, so moving on clears it.
  startTimer(team, { storyId, seconds }) {
    if (findStory(team, storyId).id !== team.currentId) throw new UserError('The team has moved on to another story.');
    if (!Number.isInteger(seconds) || seconds < 10 || seconds * 1000 > MAX_TIMER_MS) throw new UserError('Choose a time between 10 seconds and 60 minutes.');
    team.timer = { endsAt: Date.now() + seconds * 1000 };
  },
  extendTimer(team, { seconds }) {
    if (!team.timer) throw new UserError('The timer was already stopped.');
    if (!Number.isInteger(seconds) || seconds < 1) throw new UserError('Choose how much time to add.');
    const now = Date.now();
    team.timer = { endsAt: Math.min(now + MAX_TIMER_MS, Math.max(now, team.timer.endsAt) + seconds * 1000) };
  },
  stopTimer(team) {
    team.timer = null;
  },

  addStories(team, { titles, sprintId = null }) {
    if (!Array.isArray(titles) || !titles.length) throw new UserError('Add at least one story title.');
    if (team.stories.length + titles.length > LIMITS.stories) throw new UserError(`A team can have at most ${LIMITS.stories} stories.`);
    if (sprintId !== null) findSprint(team, sprintId);
    const added = titles.map((t) => ({
      id: newId(), title: text(t, LIMITS.title, 'Story title'), link: '', notes: '', estimate: null, sprintId, round: freshRound(),
    }));
    team.stories.push(...added);
    const current = team.stories.find((s) => s.id === team.currentId);
    if (!current || current.estimate !== null) team.currentId = added[0].id;
  },
  /** Fields left out stay as they are, so a form opened earlier cannot undo a newer change. */
  editStory(team, { storyId, ...changes }) {
    const story = findStory(team, storyId);
    const { title, link, notes, estimate } = { ...story, ...changes };
    if (estimate !== null && !team.deck.includes(estimate)) throw new UserError('That estimate is not in this deck.');
    const next = {
      title: text(title, LIMITS.title, 'Story title'),
      link: parseLink(link),
      notes: text(notes, 2000, 'Notes', { required: false }),
      estimate,
    };
    Object.assign(story, next);
  },
  deleteStory(team, { storyId }) {
    findStory(team, storyId);
    const next = nextUnestimated(team, storyId);
    team.stories = team.stories.filter((s) => s.id !== storyId);
    if (team.currentId === storyId) {
      team.timer = null;
      team.currentId = (next && next.id !== storyId ? next.id : team.stories[0]?.id) ?? null;
    }
  },
  /** Move to a sprint (null = backlog), placed before another story or at the end. */
  moveStory(team, { storyId, sprintId = null, beforeId = null }) {
    const story = findStory(team, storyId);
    if (sprintId !== null) findSprint(team, sprintId);
    if (beforeId === storyId) return;
    const rest = team.stories.filter((s) => s.id !== storyId);
    const at = beforeId === null ? -1 : rest.findIndex((s) => s.id === beforeId);
    story.sprintId = sprintId;
    rest.splice(at === -1 ? rest.length : at, 0, story);
    team.stories = rest;
  },

  addSprint(team, { name, goal, capacity }) {
    if (team.sprints.length >= LIMITS.sprints) throw new UserError(`A team can have at most ${LIMITS.sprints} sprints.`);
    team.sprints.push({
      id: newId(),
      name: text(name, 60, 'Sprint name'),
      goal: text(goal, 300, 'Sprint goal', { required: false }),
      capacity: parseCapacity(capacity),
    });
  },
  editSprint(team, { sprintId, ...changes }) {
    const sprint = findSprint(team, sprintId);
    const { name, goal, capacity } = { ...sprint, ...changes };
    const next = {
      name: text(name, 60, 'Sprint name'),
      goal: text(goal, 300, 'Sprint goal', { required: false }),
      capacity: parseCapacity(capacity),
    };
    Object.assign(sprint, next);
  },
  deleteSprint(team, { sprintId }) {
    findSprint(team, sprintId);
    team.sprints = team.sprints.filter((s) => s.id !== sprintId);
    for (const s of team.stories) if (s.sprintId === sprintId) s.sprintId = null;
  },

  settings(team, changes) {
    const { name, autoReveal } = { ...team, ...changes };
    const next = text(name, 60, 'Team name');
    team.name = next;
    team.autoReveal = Boolean(autoReveal);
  },
};

export function applyAction(team, type, payload, ctx) {
  if (!Object.hasOwn(actions, type)) throw new UserError('Unknown action.');
  actions[type](team, payload ?? {}, ctx);
}

/** What one member may see. Other people's cards stay on the server until reveal. */
export function viewFor(team, members, memberId) {
  // Time left, not a clock time: people's computer clocks disagree.
  const remaining = team.timer ? team.timer.endsAt - Date.now() : null;
  return {
    id: team.id,
    name: team.name,
    deck: team.deck,
    autoReveal: team.autoReveal,
    currentId: team.currentId,
    timer: remaining !== null && remaining > -TIMER_LINGERS_MS ? { remaining } : null,
    sprints: team.sprints,
    members,
    me: memberId,
    stories: team.stories.map(({ round, ...story }) => ({
      ...story,
      revealed: round.revealed,
      saved: Boolean(round.saved),
      myVote: Object.hasOwn(round.votes, memberId) ? round.votes[memberId].value : null,
      votes: Object.entries(round.votes).map(([id, v]) => ({
        id, name: v.name, value: round.revealed ? v.value : null,
      })),
    })),
  };
}

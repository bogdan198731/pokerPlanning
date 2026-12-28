import { randomBytes } from 'node:crypto';
import { DECKS, LIMITS, SPECIAL_CARDS, nextUnestimated, orderDeck, shorten, splitDuplicates, splitLink } from '../public/shared.js';

const MAX_TIMER_MS = 60 * 60_000;
const UNDO_MS = 10 * 60_000; // how long deleted stories can be brought back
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

export function parseDeck(input) {
  if (typeof input === 'string' && Object.hasOwn(DECKS, input)) return [...DECKS[input].cards];
  if (!Array.isArray(input)) throw new UserError('Choose a deck.');
  const cards = orderDeck([...new Set(input.map((c) => text(c, 5, 'Each card')))].filter((c) => !SPECIAL_CARDS.includes(c)));
  if (cards.length < 2) throw new UserError('A custom deck needs at least 2 different cards.');
  if (cards.length > LIMITS.deck) throw new UserError(`A custom deck can have at most ${LIMITS.deck} cards.`);
  return cards;
}

export function createTeam({ name, deck }) {
  return {
    id: newId(12), // 96 random bits: the link is what grants access
    name: text(name, 60, 'Team name'),
    deck: parseDeck(deck),
    autoReveal: true,
    currentId: null,
    stories: [],
    createdAt: new Date().toISOString(),
  };
}

const findStory = (team, id) => {
  const story = team.stories.find((s) => s.id === id);
  if (!story) throw new UserError('That story no longer exists.');
  return story;
};
const freshRound = () => ({ revealed: false, saved: false, votes: {} });
/** Takes stories off the list, keeping the last ones removed so that it can be undone. */
function removeStories(team, ids, member) {
  team.removed = {
    id: newId(),
    at: Date.now(),
    by: { id: member.id, name: member.name },
    currentId: team.currentId,
    items: team.stories.map((story, index) => ({ story, index })).filter(({ story }) => ids.has(story.id)),
  };
  team.stories = team.stories.filter((s) => !ids.has(s.id));
}
const undoable = ({ removed }) => (removed && Date.now() - removed.at < UNDO_MS ? removed : null);

/**
 * Needs two voters, so the first person to arrive does not reveal alone. People the team
 * chose not to wait for do not hold it up.
 */
export function revealIfComplete(team, story, voterIds) {
  const awaited = voterIds.filter((id) => !team.away?.includes(id));
  if (team.autoReveal && voterIds.length > 1 && awaited.length && awaited.every((id) => Object.hasOwn(story.round.votes, id))) {
    story.round.revealed = true;
  }
}
/** Estimated, and nobody is voting on it again. */
export const isSettled = ({ estimate, round }) => {
  if (estimate === null) return false;
  if (round.saved || (!round.again && !Object.keys(round.votes).length)) return true;
  // Rounds from older versions do not say whether their estimate was saved.
  return round.saved === undefined && !round.again && round.revealed;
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
    team.away = team.away?.filter((id) => id !== member.id); // voting shows they are back
    revealIfComplete(team, story, voterIds);
  },
  reveal(team, { storyId }) {
    const story = findStory(team, storyId);
    if (!Object.keys(story.round.votes).length) throw new UserError('Nobody has voted yet.');
    story.round.revealed = true;
  },
  revote(team, { storyId }) {
    const story = findStory(team, storyId);
    if (!story.round.revealed) return; // a second click, after someone else already started the new vote
    const previous = Object.fromEntries(Object.entries(story.round.votes).map(([id, vote]) => [id, vote.value]));
    story.round = { ...freshRound(), again: true, previous };
    if (team.currentId === storyId) team.timer = null;
  },
  /** was: the estimate on the sender's screen. If someone else saved another one since, theirs stays. */
  accept(team, { storyId, value, was }) {
    const story = findStory(team, storyId);
    if (!story.round.revealed) throw new UserError('Reveal the cards before saving an estimate.');
    if (!team.deck.includes(value)) throw new UserError('That card is not in this deck.');
    const outdated = was === undefined ? story.round.saved && team.currentId !== storyId : was !== story.estimate;
    if (outdated && story.estimate !== null && value !== story.estimate) {
      throw new UserError(`"${shorten(story.title)}" was already saved as ${story.estimate}. To change it, edit the story or vote on it again.`);
    }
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

  /** Whether the reveal waits for someone who has not voted. Lasts until they vote. */
  waitFor(team, { memberId, wait }, { voterIds }) {
    if (typeof memberId !== 'string') throw new UserError('Choose someone at the table.');
    const others = (team.away ?? []).filter((id) => id !== memberId);
    team.away = wait ? others : [...others, memberId].slice(-100);
    const current = team.stories.find((s) => s.id === team.currentId);
    if (current && !wait) revealIfComplete(team, current, voterIds);
  },

  /** Puts a story right after the current one, so the team gets to it as soon as this one is saved. */
  doNext(team, { storyId }) {
    const story = findStory(team, storyId);
    if (storyId === team.currentId) return;
    team.stories = team.stories.filter((s) => s !== story);
    team.stories.splice(team.stories.findIndex((s) => s.id === team.currentId) + 1, 0, story);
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

  addStories(team, { titles }) {
    if (!Array.isArray(titles) || !titles.length) throw new UserError('Add at least one story title.');
    titles = splitDuplicates(titles, team.stories).fresh;
    if (!titles.length) throw new UserError('Already on the list, so nothing was added.');
    if (team.stories.length + titles.length > LIMITS.stories) throw new UserError(`A team can have at most ${LIMITS.stories} stories.`);
    const added = titles.map((line) => {
      const { title, link } = typeof line === 'string' ? splitLink(line) : { title: line };
      return {
        id: newId(), title: text(title, LIMITS.title, 'Story title'), link: parseLink(link), notes: '', estimate: null, round: freshRound(),
      };
    });
    team.stories.push(...added);
    const current = team.stories.find((s) => s.id === team.currentId);
    if (current && !isSettled(current)) return;
    team.currentId = added[0].id;
    team.timer = null;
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
    // Entering an estimate by hand after a reveal settles the round, and removing it reopens it.
    if (estimate !== story.estimate) story.round.saved = estimate !== null && story.round.revealed;
    Object.assign(story, next);
  },
  deleteStory(team, { storyId }, { member }) {
    findStory(team, storyId);
    const next = nextUnestimated(team, storyId);
    removeStories(team, new Set([storyId]), member);
    if (team.currentId === storyId) {
      team.timer = null;
      team.currentId = (next && next.id !== storyId ? next.id : team.stories[0]?.id) ?? null;
    }
  },

  /** Names the stories, so one estimated after the person looked at the list is not removed. */
  clearEstimated(team, { storyIds }, { member }) {
    if (!Array.isArray(storyIds)) throw new UserError('Choose which stories to clear.');
    const cleared = new Set(team.stories.filter((s) => storyIds.includes(s.id) && s.estimate !== null
      && (s.id !== team.currentId || isSettled(s))).map((s) => s.id)); // not one being voted on again
    const next = nextUnestimated(team, team.currentId);
    if (!cleared.size) return;
    removeStories(team, cleared, member);
    if (!cleared.has(team.currentId)) return;
    team.currentId = next?.id ?? team.stories[0]?.id ?? null;
    team.timer = null;
  },

  /** Brings back what was last deleted or cleared. Names it, so a late click cannot undo something else. */
  undoRemove(team, { removalId }) {
    const removed = undoable(team);
    if (!removed || removed.id !== removalId) throw new UserError('That can no longer be undone.');
    if (team.stories.length + removed.items.length > LIMITS.stories) throw new UserError(`A team can have at most ${LIMITS.stories} stories.`);
    for (const { story, index } of removed.items) team.stories.splice(index, 0, story);
    team.removed = null;
    // Return to the story that was being voted on, unless the team has got going on another one.
    const was = removed.items.find(({ story }) => story.id === removed.currentId)?.story;
    const current = team.stories.find((s) => s.id === team.currentId);
    if (current && (!was || isSettled(was) || Object.keys(current.round.votes).length)) return;
    team.currentId = (was ?? team.stories[0]).id;
    team.timer = null;
  },

  settings(team, changes, { voterIds }) {
    const { name, autoReveal } = { ...team, ...changes };
    const next = text(name, 60, 'Team name');
    team.name = next;
    team.autoReveal = Boolean(autoReveal);
    const current = team.stories.find((s) => s.id === team.currentId);
    if (current) revealIfComplete(team, current, voterIds); // everyone may have voted already
  },
};

export function applyAction(team, type, payload, ctx) {
  if (!Object.hasOwn(actions, type)) throw new UserError('Unknown action.');
  if (team.removed && !undoable(team)) team.removed = null; // do not keep deleted stories for good
  actions[type](team, payload ?? {}, ctx);
}

/**
 * The name others see. A second Ana becomes "Ana (2)", and loses the number when she joins again
 * and nobody else is called Ana. taken: names of the other people at the table.
 * keep: hold on to the number for now, because the other Ana may just not be back yet.
 */
export function nameAtTable(team, id, name, taken, keep) {
  const used = new Set(taken.map((n) => n.toLowerCase()));
  const free = (candidate) => !used.has(candidate.toLowerCase());
  const labels = team.labels ?? {};
  const before = labels[id];
  if (before?.name === name && free(before.label) && (keep || !free(name))) return before.label;
  const { [id]: _, ...others } = labels;
  let label = name;
  for (let n = 2; !free(label); n += 1) label = `${name} (${n})`;
  team.labels = Object.fromEntries([...Object.entries(others), ...(label === name ? [] : [[id, { name, label }]])].slice(-100));
  return label;
}

/** What one member may see. Other people's cards stay on the server until reveal. */
export function viewFor(team, members, memberId) {
  // Time left, not a clock time: people's computer clocks disagree.
  const remaining = team.timer ? team.timer.endsAt - Date.now() : null;
  const removed = undoable(team);
  return {
    id: team.id,
    name: team.name,
    deck: team.deck,
    autoReveal: team.autoReveal,
    currentId: team.currentId,
    timer: remaining !== null && remaining > -TIMER_LINGERS_MS ? { remaining } : null,
    members: members.map((m) => ({ ...m, away: Boolean(team.away?.includes(m.id)) })),
    me: memberId,
    removed: removed && { id: removed.id, by: removed.by, titles: removed.items.map(({ story }) => story.title) },
    stories: team.stories.map(({ round, ...story }) => ({
      ...story,
      revealed: round.revealed,
      saved: Boolean(round.saved),
      // Only with the new cards, so that the last round does not sway this one.
      before: (round.revealed && round.previous) || {},
      myVote: Object.hasOwn(round.votes, memberId) ? round.votes[memberId].value : null,
      votes: Object.entries(round.votes).map(([id, v]) => ({
        id, name: v.name, value: round.revealed ? v.value : null,
      })),
    })),
  };
}

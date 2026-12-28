// Used by both the server and the browser.

export const DECKS = {
  fibonacci: { label: 'Fibonacci', cards: ['0', '1', '2', '3', '5', '8', '13', '21', '34'] },
  modified: { label: 'Modified Fibonacci', cards: ['0', '0.5', '1', '2', '3', '5', '8', '13', '20', '40', '100'] },
  powers: { label: 'Powers of 2', cards: ['0', '1', '2', '4', '8', '16', '32'] },
  tshirt: { label: 'T-shirt sizes', cards: ['XS', 'S', 'M', 'L', 'XL', 'XXL'] },
};

export const LIMITS = { stories: 500, deck: 20, title: 200 };

// Cards every deck gets. They never count towards an estimate.
export const UNSURE = '?';
export const BREAK = '☕';
export const SPECIAL_CARDS = [UNSURE, BREAK];

export const isNumeric = (v) => typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v));
export const deckIsNumeric = (deck) => deck.every(isNumeric);

/**
 * Suggestions rely on low-to-high order, so sort numbers, and keep one card for a number written
 * in two ways, such as 1 and 1.0. Other decks stay as given.
 */
export const orderDeck = (deck) => (deckIsNumeric(deck)
  ? [...new Map(deck.map((card) => [Number(card), card]).reverse()).values()].sort((a, b) => Number(a) - Number(b))
  : deck);

/**
 * Lists copied from a tracker often have the ticket's address at the start or end of the line.
 * Take it out of the title. An address in the middle of a sentence stays where it is.
 */
export function splitLink(line) {
  const text = line.trim();
  for (const pattern of [/^(?<title>.+?)[\s,;|–—-]*\s(?<url>\S+)$/, /^(?<url>\S+)\s[\s,;|–—-]*(?<title>.+)$/]) {
    const { title, url } = text.match(pattern)?.groups ?? {};
    const link = url?.replace(/^\((.+)\)$|^<(.+)>$/, '$1$2');
    if (link && link.length <= 1000 && /^https?:\/\//i.test(link) && URL.canParse(link)) return { title, link };
  }
  return { title: text, link: '' };
}

/** The stories and their estimates as a CSV file, in list order. */
export function storiesCsv(stories) {
  const cell = (value) => {
    let s = String(value ?? '');
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // stop spreadsheets running it as a formula
    return `"${s.replaceAll('"', '""')}"`;
  };
  const rows = [['Story', 'Estimate', 'Link', 'Notes'], ...stories.map((s) => [s.title, s.estimate, s.link, s.notes])];
  return `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}`;
}

/**
 * Summarise revealed votes.
 * votes: [{ id, name, value }], deck: ordered card values, low to high.
 * The suggestion is the median card, taking the higher of the two middle cards.
 */
export function summarise(votes, deck) {
  const counted = votes
    .filter((v) => deck.includes(v.value))
    .sort((a, b) => deck.indexOf(a.value) - deck.indexOf(b.value));
  if (!counted.length) {
    return { counted: 0, consensus: false, suggestion: null, average: null, distribution: [], low: null, high: null, wide: false, outliers: [] };
  }
  const distribution = deck
    .map((value) => ({ value, count: counted.filter((v) => v.value === value).length }))
    .filter((d) => d.count);
  const low = counted[0].value;
  const high = counted.at(-1).value;
  const average = deckIsNumeric(deck)
    ? Math.round((counted.reduce((n, v) => n + Number(v.value), 0) / counted.length) * 10) / 10
    : null;
  const suggestion = counted[Math.floor(counted.length / 2)].value;
  const lowerMiddle = counted[Math.floor((counted.length - 1) / 2)].value;
  // Someone is more than one card away from the middle: worth talking about before settling.
  const middle = deck.indexOf(suggestion);
  const wide = deck.indexOf(high) - middle > 1 || middle - deck.indexOf(low) > 1;
  return {
    counted: counted.length,
    consensus: low === high,
    suggestion,
    average,
    distribution,
    low,
    high,
    wide,
    // The extreme votes, unless that is where the middle of the group already is.
    // An even split has no such middle, so both sides count.
    outliers: wide ? [low, high].filter((v) => v !== suggestion || v !== lowerMiddle) : [],
  };
}

/**
 * Leaves out lines for stories that are already waiting to be estimated, or that appear twice.
 * Two stories with the same title but different ticket links are different stories.
 */
export function splitDuplicates(lines, stories) {
  const key = (title) => title.trim().replace(/\s+/g, ' ').toLowerCase();
  const known = stories.filter((s) => s.estimate === null).map((s) => ({ title: key(s.title), link: s.link }));
  const fresh = [];
  const repeated = [];
  for (const line of lines) {
    if (typeof line !== 'string') { fresh.push(line); continue; } // refused later, with a reason
    const { title, link } = splitLink(line);
    const same = known.some((k) => k.title === key(title) && (!k.link || !link || k.link === link));
    if (same) repeated.push(title.trim());
    else {
      known.push({ title: key(title), link });
      fresh.push(line);
    }
  }
  return { fresh, repeated };
}

/** Tells what was deleted or cleared, and by whom. removed: as the server sends it. */
export function describeRemoval({ by, titles }, me) {
  const who = by.id === me ? 'You' : by.name;
  return titles.length === 1 ? `${who} deleted "${shorten(titles[0])}"` : `${who} removed ${titles.length} stories`;
}

export const shorten = (title) => (title.length > 60 ? `${title.slice(0, 59).trimEnd()}…` : title);

/** The story whose estimate was saved between two updates, or null if that is not exactly one. */
export function justSaved(before, after) {
  const saved = after.filter((s) => {
    const old = before.find((o) => o.id === s.id);
    return old && s.saved && (!old.saved || old.estimate !== s.estimate);
  });
  return saved.length === 1 ? saved[0] : null;
}

/** The next story to estimate after this one, starting again from the top at the end of the list. */
export function nextUnestimated(team, afterId) {
  const i = team.stories.findIndex((s) => s.id === afterId);
  const order = [...team.stories.slice(i + 1), ...team.stories.slice(0, i + 1)];
  return order.find((s) => s.estimate === null) ?? null;
}

/**
 * Splits typed cards. In "0,5 1 2" the cards are separated by spaces, so that comma is a decimal
 * one. In "1,2,3" and "1, 2, 3" commas separate the cards.
 */
export function parseCards(text) {
  const parts = text.trim().split(/\s*;\s*|\s+/).filter(Boolean);
  const decimal = parts.length > 1 && parts.every((p) => !p.includes(',') || /^\d+,\d+$/.test(p));
  return decimal ? parts.map((p) => p.replace(',', '.')) : text.split(/[\s,;]+/).filter(Boolean);
}

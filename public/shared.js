// Used by both the server and the browser.

export const DECKS = {
  fibonacci: { label: 'Fibonacci', cards: ['0', '1', '2', '3', '5', '8', '13', '21', '34'] },
  modified: { label: 'Modified Fibonacci', cards: ['0', '0.5', '1', '2', '3', '5', '8', '13', '20', '40', '100'] },
  powers: { label: 'Powers of 2', cards: ['0', '1', '2', '4', '8', '16', '32'] },
  tshirt: { label: 'T-shirt sizes', cards: ['XS', 'S', 'M', 'L', 'XL', 'XXL'] },
};

export const LIMITS = { stories: 500, sprints: 50, deck: 20, title: 200 };

// Cards every deck gets. They never count towards an estimate.
export const UNSURE = '?';
export const BREAK = '☕';
export const SPECIAL_CARDS = [UNSURE, BREAK];

export const isNumeric = (v) => typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v));
export const deckIsNumeric = (deck) => deck.every(isNumeric);

/** Suggestions rely on low-to-high order, so sort numbers. Other decks keep the order given. */
export const orderDeck = (deck) => (deckIsNumeric(deck) ? [...deck].sort((a, b) => Number(a) - Number(b)) : deck);

/** Sum of numeric estimates, rounded to avoid floating point noise from half points. */
export function sumPoints(stories) {
  const total = stories.reduce((n, s) => n + (isNumeric(s.estimate) ? Number(s.estimate) : 0), 0);
  return Math.round(total * 100) / 100;
}

/** Stories in board order, sprint by sprint, with the backlog last. */
export function groupBySprint(stories, sprints) {
  return [...sprints, { id: null, name: 'Backlog' }].flatMap((sprint) =>
    stories.filter((s) => s.sprintId === sprint.id).map((story) => ({ sprint: sprint.name, story })));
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
  // More than one card apart: worth talking about before settling.
  const wide = deck.indexOf(high) - deck.indexOf(low) > 1;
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
    outliers: wide ? [low, high].filter((v) => v !== suggestion) : [],
  };
}

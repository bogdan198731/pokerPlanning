import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DECKS, groupBySprint, orderDeck, summarise, sumPoints } from '../public/shared.js';

const votes = (...values) => values.map((value, i) => ({ id: String(i), name: `P${i}`, value }));
const fib = DECKS.fibonacci.cards;

test('suggests the median card and flags a wide spread', () => {
  const s = summarise(votes('3', '13', '5', '?'), fib);
  assert.equal(s.suggestion, '5');
  assert.equal(s.average, 7);
  assert.equal(s.counted, 3);
  assert.equal(s.wide, true);
  assert.deepEqual(s.outliers, ['3', '13']);
  assert.deepEqual(summarise(votes('5', '5', '5', '13'), fib).outliers, ['13']);
});

test('neighbouring cards are not a wide spread, and ties take the higher card', () => {
  const s = summarise(votes('5', '8'), fib);
  assert.equal(s.wide, false);
  assert.equal(s.suggestion, '8');
});

test('T-shirt sizes follow deck order and have no average', () => {
  const s = summarise(votes('XL', 'S', 'M'), DECKS.tshirt.cards);
  assert.equal(s.suggestion, 'M');
  assert.equal(s.average, null);
});

test('handles a round with only special cards', () => {
  assert.equal(summarise(votes('?', '☕'), fib).suggestion, null);
});

test('sums only numeric estimates', () => {
  assert.equal(sumPoints([{ estimate: '0.5' }, { estimate: null }, { estimate: '3' }, { estimate: 'XL' }]), 3.5);
});

test('groups stories by sprint, with the backlog last', () => {
  const stories = [['a', 's2'], ['b', null], ['c', 's1'], ['d', 's2']].map(([id, sprintId]) => ({ id, sprintId }));
  const rows = groupBySprint(stories, [{ id: 's1', name: 'One' }, { id: 's2', name: 'Two' }]);
  assert.deepEqual(rows.map((r) => `${r.sprint}:${r.story.id}`), ['One:c', 'Two:a', 'Two:d', 'Backlog:b']);
});

test('numeric decks are sorted, other decks keep their order', () => {
  assert.deepEqual(orderDeck(['10', '1', '0.5', '2']), ['0.5', '1', '2', '10']);
  assert.deepEqual(orderDeck(['small', 'big']), ['small', 'big']);
});

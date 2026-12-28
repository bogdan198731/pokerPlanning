import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DECKS, orderDeck, storiesCsv, summarise } from '../public/shared.js';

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
  assert.deepEqual(summarise(votes('3', '13', '13'), fib).outliers, ['3']);
  assert.deepEqual(summarise(votes('3', '13'), fib).outliers, ['3', '13'], 'both sides of an even split');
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

test('exports stories as CSV, with quotes and formulas made safe', () => {
  const csv = storiesCsv([
    { title: 'Say "hi"', estimate: '5', link: 'https://example.com/1', notes: 'one\ntwo' },
    { title: '=1+1', estimate: null, link: '', notes: '' },
  ]);
  assert.equal(csv, '\uFEFF"Story","Estimate","Link","Notes"\r\n"Say ""hi""","5","https://example.com/1","one\ntwo"\r\n"\'=1+1","","",""');
});

test('numeric decks are sorted, other decks keep their order', () => {
  assert.deepEqual(orderDeck(['10', '1', '0.5', '2']), ['0.5', '1', '2', '10']);
  assert.deepEqual(orderDeck(['2', '1', '1.0', '01']), ['1', '2'], 'the first spelling of a number is kept');
  assert.deepEqual(orderDeck(['small', 'big']), ['small', 'big']);
});

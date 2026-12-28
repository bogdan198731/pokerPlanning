import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DECKS, justSaved, parseCards, orderDeck, splitLink, storiesCsv, summarise, splitDuplicates } from '../public/shared.js';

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

test('one card either side of the middle is close, two cards is not', () => {
  const close = summarise(votes('2', '3', '3', '3', '3', '3', '5'), fib);
  assert.deepEqual([close.wide, close.suggestion, close.outliers], [false, '3', []]);
  assert.equal(summarise(votes('3', '3', '3', '8'), fib).wide, true);
  assert.equal(summarise(votes('3', '13'), fib).wide, true);
});

test('a link at either end of a pasted line is taken out of the title', () => {
  const link = 'https://tracker.example.com/PAY-1';
  for (const line of [`PAY-1 Refund ${link}`, `PAY-1 Refund - ${link}`, `PAY-1 Refund (${link})`, `PAY-1 Refund\t<${link}>`, `${link} PAY-1 Refund`, `${link} | PAY-1 Refund`]) {
    assert.deepEqual(splitLink(line), { title: 'PAY-1 Refund', link }, line);
  }
  assert.equal(splitLink('See https://en.wikipedia.org/wiki/Poker_(game)').link, 'https://en.wikipedia.org/wiki/Poker_(game)');
  for (const line of ['PAY-1 Refund', link, `Block ${link} for guests`, 'Open javascript:alert(1)', 'Fix https://', 'Well-known bug -']) {
    assert.deepEqual(splitLink(line), { title: line, link: '' }, line);
  }
});

test('stories already waiting, or pasted twice, are left out', () => {
  const stories = [
    { title: 'Login', link: '', estimate: null },
    { title: 'Search', link: '', estimate: '3' },
    { title: 'Bug', link: 'https://t.example.com/1', estimate: null },
  ];
  const lines = [' login ', 'Search', 'Export', 'EXPORT', 'Bug https://t.example.com/2', 'Bug https://t.example.com/1'];
  assert.deepEqual(splitDuplicates(lines, stories), {
    fresh: ['Search', 'Export', 'Bug https://t.example.com/2'],
    repeated: ['login', 'EXPORT', 'Bug'],
  });
});

test('notices the one story that was just saved', () => {
  const story = (id, estimate, saved) => ({ id, estimate, saved });
  const before = [story('a', null, false), story('b', '3', true)];
  assert.equal(justSaved(before, before), null);
  assert.equal(justSaved(before, [story('a', '5', true), before[1]]).id, 'a');
  assert.equal(justSaved(before, [before[0], story('b', '8', true)]).id, 'b'); // changed later
  assert.equal(justSaved(before, [before[0], before[1], story('c', '8', true)]), null); // was not here before
  assert.equal(justSaved(before, [story('a', '5', true), story('b', '8', true)]), null); // back after a while
});

test('custom cards can be separated in several ways, and a decimal comma is understood', () => {
  assert.deepEqual(parseCards('1, 2,4  8'), ['1', '2', '4', '8']);
  assert.deepEqual(parseCards('1,2,3'), ['1', '2', '3']);
  assert.deepEqual(parseCards('0,5 1 2 epic'), ['0.5', '1', '2', 'epic']);
  assert.deepEqual(parseCards('0,5; 1; 2'), ['0.5', '1', '2']);
  assert.deepEqual(parseCards('0.5, 1, 2'), ['0.5', '1', '2']);
  assert.deepEqual(parseCards('S,M L,XL'), ['S', 'M', 'L', 'XL']);
  assert.deepEqual(parseCards(' 0,5 '), ['0', '5']);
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

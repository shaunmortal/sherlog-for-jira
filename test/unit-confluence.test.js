// Confluence spaces, one behaviour at a time: how a space is shaped for the picker, and exactly which words pick
// which space (or none: never a guess).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asSpaces, pickSpace } from '../src/confluence.js';

const SPACES = [
  { id: '2', key: 'ITO', name: 'IT Operations' },
  { id: '1', key: 'personal', name: 'Your personal space' },
];

test('no answer from Confluence is no spaces', () => {
  assert.deepEqual(asSpaces(undefined), []);
});

test("a person's own space loses its ~account key and its owner's name", () => {
  const [own] = asSpaces([{ id: 1, key: '~5f1', name: 'Meera Joshi', type: 'personal' }]);

  assert.deepEqual(own, { id: '1', key: 'personal', name: 'Your personal space' });
});

test('"my space" is the person\'s own space', () => {
  assert.equal(pickSpace(SPACES, 'my space').id, '1');
});

test('"my own space" is the person\'s own space', () => {
  assert.equal(pickSpace(SPACES, 'put it in my own space please').id, '1');
});

test('the word personal picks the own space, whatever its letter case', () => {
  assert.equal(pickSpace(SPACES, 'Personal').id, '1');
});

test('a space whose name only starts with "personal" is found by that name, not taken for the own space', () => {
  const spaces = [...SPACES, { id: '3', key: 'PSN', name: 'Personalisation' }];

  assert.equal(pickSpace(spaces, 'personalisation').id, '3');
});

test('a space whose name only ends with "personal" is found by that name, not taken for the own space', () => {
  const spaces = [...SPACES, { id: '4', key: 'IMP', name: 'Impersonal' }];

  assert.equal(pickSpace(spaces, 'impersonal').id, '4');
});

test('"my spaces" names no single space', () => {
  assert.equal(pickSpace(SPACES, 'my spaces'), null);
});

test('"my space" inside a longer word is not the own space', () => {
  assert.equal(pickSpace(SPACES, 'tommy space'), null);
});

test('asking for the own space when the person has none finds nothing', () => {
  assert.equal(pickSpace([SPACES[0]], 'my personal space'), null);
});

test('part of a name is not enough to pick a space', () => {
  assert.equal(pickSpace(SPACES, 'operations'), null);
});

test('nothing named picks nothing, even next to a space with no name', () => {
  assert.equal(pickSpace([{ id: '9', key: '', name: '' }], '   '), null);
});

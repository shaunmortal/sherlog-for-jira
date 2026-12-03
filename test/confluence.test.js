import { test } from 'node:test';
import assert from 'node:assert/strict';
import { asSpaces, pickSpace } from '../src/confluence.js';

const RAW = [
  { id: 1, key: '~5f1', name: 'Meera Joshi', type: 'personal' },
  { id: 2, key: 'ITO', name: 'IT Operations', type: 'global' },
  { id: 3, key: 'ENG', name: 'Engineering', type: 'global' },
];

test("a person's own space is named as theirs and listed last", () => {
  assert.deepEqual(asSpaces(RAW).map((s) => s.name), ['IT Operations', 'Engineering', 'Your personal space']);
  assert.deepEqual(asSpaces(RAW)[0], { id: '2', key: 'ITO', name: 'IT Operations' });
});

test('a space is found by its key or its name, in any case', () => {
  const spaces = asSpaces(RAW);
  assert.equal(pickSpace(spaces, 'ito').id, '2');
  assert.equal(pickSpace(spaces, 'it operations').id, '2');
  assert.equal(pickSpace(spaces, ' Engineering ').id, '3');
  assert.equal(pickSpace(spaces, 'my personal space').id, '1');
});

test('no guess when the words match no space, or nothing was named', () => {
  const spaces = asSpaces(RAW);
  assert.equal(pickSpace(spaces, 'marketing'), null);
  assert.equal(pickSpace(spaces, ''), null);
  assert.equal(pickSpace(spaces, undefined), null);
});

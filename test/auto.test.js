import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addedJsonAttachments, cloudIdOf } from '../src/auto.js';

test('only JSON files just attached start a run', () => {
  const event = { changelog: { items: [
    { field: 'Attachment', to: '10001', toString: 'outage.json' },
    { field: 'Attachment', to: '10002', toString: 'screenshot.png' },
    { field: 'Attachment', from: '10003', fromString: 'old.json', to: null },  // a removal
    { field: 'summary', to: null, toString: 'x.json' },
  ] } };
  assert.deepEqual(addedJsonAttachments(event), ['10001']);
  assert.deepEqual(addedJsonAttachments({}), []);
});

test('the cloud id comes from the context or the install context', () => {
  assert.equal(cloudIdOf({ cloudId: 'abc' }), 'abc');
  assert.equal(cloudIdOf({ installContext: 'ari:cloud:jira::site/xyz-1' }), 'xyz-1');
  assert.equal(cloudIdOf(undefined), 'unknown');
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { maybeTelemetry, cloudIdOf } from '../src/auto.js';

test('only a small JSON file on an issue is worth reading', () => {
  const a = { id: '10001', issueId: '10000', fileName: 'outage.json', size: 41000 };
  assert.equal(maybeTelemetry(a), true);
  assert.equal(maybeTelemetry({ ...a, fileName: 'screenshot.png' }), false);
  assert.equal(maybeTelemetry({ ...a, size: 3_000_000 }), false);
  assert.equal(maybeTelemetry({ ...a, issueId: undefined }), false);
  assert.equal(maybeTelemetry(undefined), false);
});

test('the cloud id comes from the context or the install context', () => {
  assert.equal(cloudIdOf({ cloudId: 'abc' }), 'abc');
  assert.equal(cloudIdOf({ installContext: 'ari:cloud:jira::site/xyz-1' }), 'xyz-1');
  assert.equal(cloudIdOf(undefined), 'unknown');
});

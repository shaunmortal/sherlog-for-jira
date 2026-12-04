// The attachment filter and the cloud id, one behaviour at a time: each thing that makes an attachment not worth
// reading, the size limit to the byte, and where the cloud id comes from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FORMAT, cloudIdOf, maybeTelemetry } from '../src/auto.js';
import { FORMAT as ENGINE_FORMAT } from '../src/engine/incident.js';

const attachment = (over = {}) => ({ id: '10001', issueId: '10000', fileName: 'outage.json', size: 41000, ...over });

test('the automatic path looks for the same document format the engine reads', () => {
  assert.equal(FORMAT, ENGINE_FORMAT);
});

test('an attachment with no id of its own is not read', () => {
  assert.equal(maybeTelemetry(attachment({ id: undefined })), false);
});

test('the .json ending counts in any letter case', () => {
  assert.equal(maybeTelemetry(attachment({ fileName: 'OUTAGE.JSON' })), true);
});

test('a file that only has .json in the middle of its name is not read', () => {
  assert.equal(maybeTelemetry(attachment({ fileName: 'outage.json.png' })), false);
});

test('a name ending in json without the dot is not read', () => {
  assert.equal(maybeTelemetry(attachment({ fileName: 'outagejson' })), false);
});

test('an attachment with no file name is not read', () => {
  assert.equal(maybeTelemetry(attachment({ fileName: undefined })), false);
});

test('a file of exactly two million bytes is still read', () => {
  assert.equal(maybeTelemetry(attachment({ size: 2_000_000 })), true);
});

test('one byte over two million is too large', () => {
  assert.equal(maybeTelemetry(attachment({ size: 2_000_001 })), false);
});

test('an attachment whose size Jira did not say is read: its content is checked afterwards', () => {
  assert.equal(maybeTelemetry(attachment({ size: undefined })), true);
});

test('a size sent as text is measured as a number', () => {
  assert.equal(maybeTelemetry(attachment({ size: '2000001' })), false);
});

test("a resolver's cloud id wins over the install context", () => {
  assert.equal(cloudIdOf({ cloudId: 'abc', installContext: 'ari:cloud:jira::site/xyz-1' }), 'abc');
});

test('an install context that names no site gives unknown', () => {
  assert.equal(cloudIdOf({ installContext: 'ari:cloud:jira::site/' }), 'unknown');
});

test('a context with neither a cloud id nor an install context gives unknown', () => {
  assert.equal(cloudIdOf({}), 'unknown');
});

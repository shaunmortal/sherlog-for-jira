// Accessibility basics that can be checked in UI Kit source, statically: every field has a Label tied to it, images
// have alt text, status lozenges carry words (never colour alone), and spinners, progress trackers and tabs are named.
// A static check: it reads the JSX as text, so a shape it does not know fails loudly rather than passing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const DIR = new URL('../src/frontend/', import.meta.url);
const PAGES = readdirSync(DIR).filter((f) => f.endsWith('.jsx')).map((f) => [f, readFileSync(new URL(f, DIR), 'utf8')]);
// the attribute a Label's labelFor must match: Select names its input with inputId, the others with id
const FIELDS = { Select: 'inputId', Textfield: 'id', TextArea: 'id', Toggle: 'id' };

/** Every `<Name …>` opening tag in `src` (its `>` found outside {braces}), with the source after it. */
function tags(src, name) {
  return [...src.matchAll(new RegExp(`<${name}\\b`, 'g'))].map((m) => {
    let depth = 0;
    let i = m.index;
    for (; i < src.length; i += 1) {
      if (src[i] === '{') depth += 1;
      else if (src[i] === '}') depth -= 1;
      else if (src[i] === '>' && depth === 0) break;
    }
    return { tag: src.slice(m.index, i + 1), after: src.slice(i + 1) };
  });
}

const attr = (tag, name) => new RegExp(`\\s${name}="([^"]+)"`).exec(tag)?.[1];

test('the tag reader finds a tag whose props hold arrow functions and nested JSX', () => {
  const [found] = tags('<Select inputId="a" onChange={(o) => set(o)} empty={<Text>x</Text>} />', 'Select');
  assert.equal(attr(found.tag, 'inputId'), 'a');
  assert.ok(found.tag.endsWith('/>'));
});

test('every Select, Textfield, TextArea and Toggle has a Label pointing at it', () => {
  let fields = 0;
  for (const [file, src] of PAGES) {
    const labelled = new Set([...src.matchAll(/labelFor="([^"]+)"/g)].map((m) => m[1]));
    for (const [field, idProp] of Object.entries(FIELDS)) {
      for (const { tag } of tags(src, field)) {
        fields += 1;
        const id = attr(tag, idProp);
        assert.ok(id, `${file}: a ${field} has no literal ${idProp}, so no Label can point at it: ${tag.slice(0, 80)}`);
        assert.ok(labelled.has(id), `${file}: no <Label labelFor="${id}"> for its ${field}`);
      }
    }
  }
  assert.ok(fields >= 5, `expected the fields of the panel and the settings page, found ${fields}`);
});

test('every image has alt text', () => {
  for (const [file, src] of PAGES) {
    for (const { tag } of tags(src, 'Image')) assert.match(tag, /\salt=(?:"[^"]+"|\{)/, `${file}: an Image has no alt text`);
  }
});

test('every lozenge carries words, so its colour is never the only signal', () => {
  let lozenges = 0;
  for (const [file, src] of PAGES) {
    for (const { tag, after } of tags(src, 'Lozenge')) {
      lozenges += 1;
      assert.ok(!tag.endsWith('/>'), `${file}: an empty Lozenge: ${tag}`);
      const inside = after.slice(0, after.indexOf('</Lozenge>')).trim();
      assert.ok(inside && !inside.startsWith('<'), `${file}: a Lozenge with no words in it: ${tag}`);
    }
  }
  assert.ok(lozenges > 0);
});

test('spinners, progress trackers and tabs have an accessible name', () => {
  for (const [file, src] of PAGES) {
    for (const name of ['Spinner', 'ProgressTracker']) {
      for (const { tag } of tags(src, name)) assert.match(tag, /\slabel=/, `${file}: a ${name} has no label`);
    }
    for (const { tag } of tags(src, 'Tabs')) assert.match(tag, /\sid=/, `${file}: Tabs need an id`);
  }
});

// UI Kit's charts: a chart alone says nothing to a screen reader, or to anyone who cannot tell its lines apart
const CHARTS = ['LineChart', 'BarChart', 'StackBarChart', 'HorizontalBarChart', 'HorizontalStackBarChart', 'PieChart', 'DonutChart'];

test('every chart has a title, and is followed at once by a sentence saying what it shows', () => {
  let charts = 0;
  for (const [file, src] of PAGES) {
    for (const name of CHARTS) {
      for (const { tag, after } of tags(src, name)) {
        charts += 1;
        assert.match(tag, /\stitle=/, `${file}: a ${name} has no title`);
        assert.match(after, /^\s*<Text>\{\w+\}<\/Text>/, `${file}: a ${name} is not followed by its text alternative`);
      }
    }
  }
  assert.ok(charts > 0, 'expected the chart in the Why tab');
});

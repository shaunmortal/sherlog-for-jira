// Atlassian's document format, as far as the app writes it, as HTML elements: its comments, descriptions and reviews.
/* global document */

/** An element: its tag, its properties, and what it holds (elements or text; null and false are left out). */
export function el(tag, props = {}, ...inside) {
  const { data = {}, ...rest } = props;
  const made = Object.assign(document.createElement(tag), rest);
  Object.assign(made.dataset, data);
  made.append(...inside.flat().filter((c) => c != null && c !== false));
  return made;
}

const MARKS = { strong: (inner) => el('strong', {}, inner), code: (inner) => el('code', {}, inner), link: (inner, { href }) => el('a', { href }, inner) };
const NODES = {
  doc: (kids) => el('div', { className: 'adf' }, kids),
  paragraph: (kids) => el('p', {}, kids),
  heading: (kids, { level }) => el(`h${Math.min(level + 1, 6)}`, {}, kids), // under the page's own headings
  bulletList: (kids) => el('ul', {}, kids),
  listItem: (kids) => el('li', {}, kids),
  panel: (kids, { panelType }) => el('div', { className: 'adf-panel', data: { type: panelType } }, kids),
};

export function draw(node) {
  if (node.type === 'text') return (node.marks ?? []).reduce((inner, m) => MARKS[m.type](inner, m.attrs), node.text);
  return NODES[node.type]((node.content ?? []).map(draw), node.attrs);
}

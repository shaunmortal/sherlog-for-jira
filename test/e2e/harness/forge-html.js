// The ForgeDoc @forge/react's reconciler sends (a tree of {type, props, children}) as the HTML and ARIA that Atlassian's
// own component renders for each UI Kit type Sherlog uses, drawn with React DOM. Each mapping names its source: the
// component's code as installed (@atlaskit/<name>@<version> in node_modules, read on 5 Dec 2026), and its page on
// atlassian.design. A type with no mapping here throws, so a component new to the app cannot pass unchecked.
// Colours, spacing and type come from Atlassian's design tokens (ui-kit.css), so contrast is measured on them.
// Runs in the browser, bundled with each page by test/e2e/harness.mjs.
import { Fragment, createElement as h, useState } from 'react';

const SPACE = (token) => (token ? `var(--ds-${token.replace('.', '-')})` : undefined); // 'space.100' -> --ds-space-100
/** An xcss value: a design token ('color.border', 'space.150', 'radius.small') as its CSS variable, else as written. */
const tokenValue = (v) => (/^(color|space|border|radius|font|elevation|opacity)\./.test(v)
  ? `var(--ds-${v.replace(/^color\./, '').replaceAll('.', '-')})` : v);
const xcss = (style = {}) => Object.fromEntries(Object.entries(style).map(([k, v]) => [k, tokenValue(String(v))]));
const ALIGN = { start: 'flex-start', end: 'flex-end', center: 'center', stretch: 'stretch', baseline: 'baseline' };

/** A React element handed over as a prop (a table's empty view), as a ForgeDoc node, so it is mapped like the rest. */
function asNode(el) {
  if (typeof el === 'string') return { type: 'String', props: { text: el }, children: [] };
  const inner = [el.props.children].flat().filter((c) => c != null && c !== false);
  return { type: el.type, props: el.props, children: inner.map(asNode) };
}

// keyed by the reconciler's own key for each node, so a component React mounts anew is drawn anew
const kids = (node) => node.children.map((c, i) => draw(c, c.key ?? i));

// Heading: the element is `as`; with no `size`, the size the element has by default ("xlarge ... render a <h1>, large
// renders a <h2>, medium renders a <h3>, and so on": developer.atlassian.com/platform/forge/ui-kit/components/heading).
const HEADING_SIZE = { h1: 'xlarge', h2: 'large', h3: 'medium', h4: 'small', h5: 'xsmall', h6: 'xxsmall' };

// Lozenge (@atlaskit/lozenge@17.0.12, new/lozenge-base.js): a span holding a span of text; the legacy appearances map to
// the semantic colours (default neutral, inprogress information, moved warning, removed danger, new discovery).
const LOZENGE = { default: 'neutral', inprogress: 'information', moved: 'warning', removed: 'danger', new: 'discovery' };

/** Tabs (@atlaskit/tabs@21.3.2, components/tab-list.js and tabs.js): role tablist; each tab role tab with id
    `<id>-<n>`, aria-selected, aria-controls and a roving tabindex; each panel role tabpanel, id `<id>-<n>-tab`,
    aria-labelledby its tab; a panel is drawn once visited and hidden when not selected. Uncontrolled, as Sherlog uses
    it. atlassian.design/components/tabs/usage. */
function Tabs({ node }) {
  const [selected, setSelected] = useState(0);
  const [visited, setVisited] = useState(() => new Set([0]));
  const id = node.props.id;
  const list = node.children.find((c) => c.type === 'TabList');
  const panels = node.children.filter((c) => c.type === 'TabPanel');
  if (!list || node.children.length !== panels.length + 1) throw new Error('Tabs must hold one TabList and its TabPanels');
  const choose = (i) => {
    setSelected(i);
    setVisited((was) => new Set(was).add(i));
  };
  return h('div', { className: 'tabs', id },
    h('div', { role: 'tablist', className: 'tablist' }, list.children.map((tab, i) => {
      if (tab.type !== 'Tab') throw new Error(`A TabList holds Tabs only, not ${tab.type}`);
      return h('div', { key: i, role: 'tab', id: `${id}-${i}`, 'aria-selected': i === selected, 'aria-controls': `${id}-${i}-tab`,
        'aria-posinset': i + 1, 'aria-setsize': list.children.length, tabIndex: i === selected ? 0 : -1, className: 'tab',
        onClick: () => choose(i) }, kids(tab));
    })),
    panels.map((panel, i) => (visited.has(i) ? h('div', { key: i, role: 'tabpanel', id: `${id}-${i}-tab`, 'aria-labelledby': `${id}-${i}`,
      hidden: i !== selected, tabIndex: i === selected ? 0 : -1, className: 'tabpanel' }, kids(panel)) : null)));
}

/** DynamicTable (@atlaskit/dynamic-table@19.3.10, components/stateless.js and styled/): a table named by aria-label from
    `label`, head cells th with their width in per cent, body cells td; with no rows, the empty view instead.
    "If you don't use a caption, then you'll need to use label to describe the table for assistive technologies":
    atlassian.design/components/dynamic-table/usage. */
function table(node, key) {
  const part = (name) => node.children.find((c) => c.type === 'ContentWrapper' && c.props.name === name);
  const head = part('head');
  const rows = part('rows')?.children ?? [];
  const cells = (row, tag) => row.children.map((cell, i) => {
    if (cell.type !== 'Cell') throw new Error(`A table row holds Cells only, not ${cell.type}`);
    return h(tag, { key: i, style: cell.props.width ? { width: `${cell.props.width}%` } : undefined }, kids(cell));
  });
  return h(Fragment, { key },
    h('table', { className: 'table', 'aria-label': node.props.label },
      head && h('thead', null, h('tr', null, cells(head, 'th'))),
      rows.length > 0 && h('tbody', null, rows.map((row, i) => h('tr', { key: i }, cells(row, 'td'))))),
    !rows.length && node.props.emptyView && h('div', { className: 'table-empty' }, draw(asNode(node.props.emptyView))));
}

const PLOT = { width: 600, height: 200, top: 8 }; // the plot's own units: the SVG stretches to the box it is in
/** A line chart's lines, one per value of its colour accessor, its highest and lowest value and its x range; a series
    of one point is a dot. */
function plot({ data = [], xAccessor, yAccessor, colorAccessor }) {
  const xs = [...new Set(data.map((d) => d[xAccessor]))];
  const top = Math.max(...data.map((d) => d[yAccessor]), 0);
  const point = (d) => [(xs.indexOf(d[xAccessor]) / Math.max(xs.length - 1, 1)) * PLOT.width, PLOT.height - (d[yAccessor] / (top || 1)) * (PLOT.height - PLOT.top)];
  const series = [...new Set(data.map((d) => d[colorAccessor]))].map((name, i) => ({ name, color: `var(--ds-chart-categorical-${i + 1})`,
    points: data.filter((d) => d[colorAccessor] === name).map(point) }));
  // a zero-length round-capped line draws a dot that the stretched SVG does not squash
  const path = (points) => `M${points.map((p) => p.map((v) => v.toFixed(1)).join(' ')).join('L')}${points.length === 1 ? 'h0' : ''}`;
  return [h('div', { key: 'top', className: 'chart-mark' }, String(top)),
    h('svg', { key: 'plot', viewBox: `0 0 ${PLOT.width} ${PLOT.height}`, preserveAspectRatio: 'none' }, series.map((s) => (
      h('path', { key: s.name, d: path(s.points), stroke: s.color, strokeWidth: s.points.length === 1 ? 10 : 2 })))),
    h('div', { key: 'x', className: 'chart-mark chart-ends' }, h('span', null, xs[0]), h('span', null, xs.at(-1))),
    h('div', { key: 'legend', className: 'chart-mark' }, series.map((s) => h('span', { key: s.name, className: 'chart-key', style: { '--key': s.color } }, s.name)))];
}

/** The element each UI Kit type is drawn as. Each takes the node and its React key. */
const MAP = {
  Root: (n, key) => h(Fragment, { key }, kids(n)),
  String: (n, key) => h(Fragment, { key }, n.props.text),
  // Box, Stack and Inline (@atlaskit/primitives@23.0.0): divs; Stack a flex column, Inline a flex row that wraps only
  // when told to (shouldWrap), each with its gap from a space token; Box takes its xcss
  Box: (n, key) => h('div', { key, style: xcss(n.props.xcss) }, kids(n)),
  Stack: (n, key) => h('div', { key, className: 'stack', style: { gap: SPACE(n.props.space), alignItems: ALIGN[n.props.alignInline] } }, kids(n)),
  Inline: (n, key) => h('div', { key, className: 'inline',
    style: { gap: SPACE(n.props.space), alignItems: ALIGN[n.props.alignBlock], flexWrap: n.props.shouldWrap ? 'wrap' : 'nowrap' } }, kids(n)),
  // Text (@atlaskit/primitives Text): text that wraps anywhere rather than overflow, small or bold when asked; drawn as
  // a paragraph. Strong: strong.
  Text: (n, key) => h('p', { key, className: ['text', n.props.size === 'small' && 'text-small', n.props.weight === 'bold' && 'text-bold'].filter(Boolean).join(' ') }, kids(n)),
  Strong: (n, key) => h('strong', { key }, kids(n)),
  Heading: (n, key) => {
    const level = n.props.as || 'h2';
    if (!HEADING_SIZE[level]) throw new Error(`Heading as "${level}" is not a heading element`);
    return h(level, { key, className: `heading heading-${n.props.size || HEADING_SIZE[level]}` }, kids(n));
  },
  // Button (@atlaskit/button@25.8.6, new-button/variants/shared/button-base.js): button type button, disabled when
  // isDisabled ("Disabled buttons ... aren't reachable in the tab order": atlassian.design/components/button/usage); its
  // label one line, cut with an ellipsis when it does not fit (shared/content.js: nowrap, overflow hidden)
  Button: (n, key) => h('button', { key, type: 'button', disabled: !!n.props.isDisabled, onClick: () => n.props.onClick?.(),
    className: `button button-${n.props.appearance || 'default'}${n.props.spacing === 'compact' ? ' button-compact' : ''}` },
  h('span', { className: 'button-label' }, kids(n))),
  Lozenge: (n, key) => h('span', { key, className: `lozenge lozenge-${LOZENGE[n.props.appearance] || n.props.appearance || 'neutral'}` },
    h('span', { className: 'lozenge-text', style: { maxWidth: `calc(${n.props.maxWidth ?? 200}px - var(--ds-space-100))` } }, kids(n))),
  // SectionMessage (@atlaskit/section-message@10.3.1, section-message.js): a section; its icon an image named by the
  // appearance; its title a Heading as h2 (UI Kit passes no headingLevel), then the content. "Don't rely on color
  // alone": atlassian.design/components/section-message/usage
  SectionMessage: (n, key) => {
    const appearance = n.props.appearance || 'information';
    return h('section', { key, className: `section-message section-message-${appearance}` },
      h('span', { role: 'img', 'aria-label': appearance, className: 'section-message-icon' }),
      h('div', { className: 'stack section-message-body' },
        n.props.title && h('h2', { className: 'heading heading-small' }, n.props.title),
        h('div', null, kids(n))));
  },
  // Link (@atlaskit/link@5.1.8, the anchor primitive): a; one that opens a new window says so to screen readers
  // ("link will automatically provide a visually hidden warning": atlassian.design/components/link/usage)
  Link: (n, key) => h('a', { key, href: n.props.href, className: 'link', ...(n.props.openNewTab ? { target: '_blank', rel: 'noopener noreferrer' } : {}) },
    kids(n), n.props.openNewTab && h('span', { className: 'visually-hidden' }, ' (opens new window)')),
  // Label (@atlaskit/form@18.3.5, label.js): a label for the field's id
  Label: (n, key) => h('label', { key, htmlFor: n.props.labelFor, className: 'label' }, kids(n)),
  // ErrorMessage (@atlaskit/form@18.3.5, messages.js): a div, aria-live polite, an error icon then the words
  ErrorMessage: (n, key) => h('div', { key, 'aria-live': 'polite', className: 'error-message' },
    h('span', { role: 'img', 'aria-label': 'error', className: 'error-icon' }), h('span', null, kids(n))),
  // Select (@atlaskit/select@23.3.5): a field its Label names through inputId. Drawn as the native select, the plainest
  // labelled control with the same name, options and value; its placeholder, or "Select...", while nothing is picked.
  // Controlled when the app passes a value (null for none), else left to the browser as the app leaves it to Select
  Select: (n, key) => {
    const { inputId, options = [], value, placeholder, isDisabled, isInvalid, onChange } = n.props;
    const picked = String(value ? options.findIndex((o) => o.value === value.value) : -1);
    return h('select', { key, id: inputId, className: 'field', disabled: !!isDisabled, 'aria-invalid': isInvalid || undefined,
      ...(value === undefined ? { defaultValue: '-1' } : { value: picked }),
      onChange: (e) => onChange?.(options[Number(e.target.value)] ?? null) },
    picked === '-1' && h('option', { value: '-1', disabled: true }, placeholder || 'Select...'),
    options.map((o, i) => h('option', { key: i, value: String(i) }, o.label)));
  },
  // Textfield and TextArea (@atlaskit/textfield@11.0.1, @atlaskit/textarea@11.0.1): input and textarea with the id the
  // Label points at, aria-invalid when isInvalid
  Textfield: (n, key) => h('input', { key, id: n.props.id, type: n.props.type || 'text', className: 'field', defaultValue: n.props.defaultValue,
    placeholder: n.props.placeholder, disabled: !!n.props.isDisabled, 'aria-invalid': n.props.isInvalid || undefined, onChange: (e) => n.props.onChange?.(e) }),
  TextArea: (n, key) => h('textarea', { key, id: n.props.id, className: `field textarea${n.props.isMonospaced ? ' monospaced' : ''}`, rows: 3,
    defaultValue: n.props.defaultValue, disabled: !!n.props.isDisabled, 'aria-invalid': n.props.isInvalid || undefined, onChange: (e) => n.props.onChange?.(e) }),
  // Toggle (@atlaskit/toggle@17.3.7, toggle.js): a checkbox input with the Label's id, inside a label drawn as the track
  Toggle: (n, key) => h('label', { key, className: 'toggle' }, h('input', { type: 'checkbox', id: n.props.id, className: 'toggle-input',
    checked: !!n.props.isChecked, disabled: !!n.props.isDisabled, onChange: (e) => n.props.onChange?.(e) })),
  // Checkbox (@atlaskit/checkbox, atlassian.design/components/checkbox/usage): a checkbox inside its own label
  Checkbox: (n, key) => h('label', { key, className: 'label-inline' }, h('input', { type: 'checkbox', checked: !!n.props.isChecked,
    disabled: !!n.props.isDisabled, onChange: (e) => n.props.onChange?.(e) }), ` ${n.props.label ?? ''}`),
  // Image ("can be used interchangeably with the native img element": atlassian.design/components/image/usage)
  Image: (n, key) => h('img', { key, src: n.props.src, alt: n.props.alt, width: n.props.width, height: n.props.height }),
  // Spinner (@atlaskit/spinner@20.4.4, spinner.js): an svg, role img named by its label ("Always use a label":
  // atlassian.design/components/spinner/usage)
  Spinner: (n, key) => h('svg', { key, role: 'img', 'aria-label': n.props.label, className: 'spinner', viewBox: '0 0 16 16', width: 16, height: 16 },
    h('circle', { cx: 8, cy: 8, r: 7 })),
  // ProgressTracker (@atlaskit/progress-tracker@11.4.5): an ol named by its label, each stage an li, aria-current "step"
  // on the current one
  ProgressTracker: (n, key) => h('ol', { key, 'aria-label': n.props.label, className: 'progress' }, n.props.items.map((item) => (
    h('li', { key: item.id, 'aria-current': item.status === 'current' ? 'step' : 'false', className: `progress-${item.status}` }, item.label)))),
  // EmptyState (UI Kit's EmptyStateProps: "headingLevel ... Defaults to 4"): its header a heading, then the description
  EmptyState: (n, key) => h('div', { key, className: 'empty-state' }, h(`h${n.props.headingLevel || 4}`, { className: 'heading heading-medium' }, n.props.header),
    n.props.description && h('p', { className: 'text' }, n.props.description)),
  // Code and CodeBlock (atlassian.design/components/code/usage; @atlaskit/code is not installed, so from its docs): code,
  // and a pre that scrolls sideways when a line is long, focusable so a keyboard can scroll it
  Code: (n, key) => h('code', { key, className: 'code' }, kids(n)),
  CodeBlock: (n, key) => h('pre', { key, className: 'code-block', tabIndex: 0, 'data-language': n.props.language }, h('code', null, n.props.text)),
  // LineChart (developer.atlassian.com/platform/forge/ui-kit/components/line-chart): no markup is documented, so drawn
  // as a figure named by its title, the subtitle under it, and the plot area at its height, hidden from screen readers
  // (the sentence under the chart in src/frontend/evidence.jsx is its text alternative)
  LineChart: (n, key) => h('figure', { key, className: 'chart', 'aria-label': n.props.title },
    h('figcaption', null, h('span', { className: 'text-bold' }, n.props.title), n.props.subtitle && h('span', { className: 'text-small' }, ` ${n.props.subtitle}`)),
    h('div', { className: 'chart-plot', style: { height: `${n.props.height ?? 400}px` }, 'aria-hidden': true }, plot(n.props))),
  Tabs: (n, key) => h(Tabs, { key, node: n }),
  DynamicTable: table,
};

/** The element for one node; a type with no mapping throws. */
export function draw(node, key) {
  const make = MAP[node.type];
  if (!make) throw new Error(`No HTML mapping for the UI Kit component "${node.type}": add it to test/e2e/harness/forge-html.js`);
  return make(node, key);
}

/** Every type in the tree that has no mapping, at any depth, including in a table's empty view. Tab, TabList,
    TabPanel, ContentWrapper, Row and Cell are drawn by Tabs and DynamicTable, and refused anywhere else. */
export function unmapped(node, parent = null, out = new Set()) {
  const inside = { Tab: 'TabList', TabList: 'Tabs', TabPanel: 'Tabs', ContentWrapper: 'DynamicTable', Row: 'ContentWrapper', Cell: 'Row' };
  const ok = inside[node.type] ? parent === inside[node.type] || (node.type === 'Cell' && parent === 'ContentWrapper') : node.type in MAP;
  if (!ok) out.add(inside[node.type] ? `${node.type} outside ${inside[node.type]}` : node.type);
  for (const child of node.children || []) unmapped(child, node.type, out);
  if (node.type === 'DynamicTable' && node.props.emptyView) unmapped(asNode(node.props.emptyView), node.type, out);
  return out;
}

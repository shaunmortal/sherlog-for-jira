// Renders the real UI Kit pages and components under plain Node, as @forge/react's own tests do: a fake bridge
// keeps the ForgeDoc each render sends, and answers each resolver call (`invoke` from @forge/bridge) from the
// test's table. The .jsx is compiled by esbuild as it is required, to CommonJS so that `import ForgeReconciler from
// '@forge/react'` gets its default export as Forge's bundler gives it. Below: the resolver answers the tests use,
// shaped as src/index.js returns them. Not a test file itself.
import { createRequire, registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('.jsx')) return nextLoad(url, context);
    const file = fileURLToPath(url);
    const { code } = transformSync(readFileSync(file, 'utf8'), {
      loader: 'jsx', jsx: 'automatic', format: 'cjs', sourcefile: file, sourcemap: 'inline',
    });
    return { format: 'commonjs', source: code, shortCircuit: true };
  },
});

let answers = {};
/** Every resolver call the UI made, in order: {key, payload}. */
export const calls = [];
/** Every other bridge command the UI sent, in order, such as Atlassian's egress dialog (`__permission__egressSet`). */
export const bridged = [];
/** What each of Atlassian's egress dialogs was asked to approve: the payload of every `__permission__egressSet`. */
export const egressSet = [];
/** The egress keys whose approval Atlassian's dialog is to refuse, as when the admin cancels it. */
export const egressRefused = new Set();
const roots = new Set();
const bridge = {
  async callBridge(cmd, data) {
    if (cmd === 'reconcile') roots.add(data.forgeDoc);
    else if (cmd !== 'invoke') bridged.push(cmd);
    if (cmd === '__permission__egressSet') {
      egressSet.push(data);
      if (data.egresses.some((e) => egressRefused.has(e.key))) throw new Error('The admin cancelled the dialog');
    }
    if (cmd !== 'invoke') return undefined;
    calls.push({ key: data.functionKey, payload: data.payload });
    if (!(data.functionKey in answers)) throw new Error(`the test gave no answer for ${data.functionKey}`);
    const answer = answers[data.functionKey];
    return typeof answer === 'function' ? answer(data.payload) : structuredClone(answer);
  },
};
globalThis.__bridge = bridge; // read by @forge/bridge when it loads
globalThis.self = { __bridge: bridge }; // read by the reconciler on each commit
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const require = createRequire(import.meta.url);
const React = require('react');
const ForgeReconciler = require('@forge/react').default;
export const h = React.createElement;

/** What each resolver answers from now on: a value, or a function of the payload (which may throw). */
export function answer(table) {
  answers = table;
  calls.length = 0;
  bridged.length = 0;
  egressSet.length = 0;
  egressRefused.clear();
}

/** Let every resolver answer arrive and React commit what it changed. */
export const settle = () => React.unstable_act(() => new Promise((resolve) => setImmediate(resolve)));

/** The exports of src/frontend/<name>.jsx. */
export const component = (name) => require(`../src/frontend/${name}.jsx`);

/** Render an element in a root of its own, as Forge does, and let it settle. */
export async function mount(element) {
  const before = new Set(roots);
  await React.unstable_act(async () => ForgeReconciler.render(element));
  await settle();
  const root = [...roots].find((r) => !before.has(r));
  if (!root) throw new Error('nothing was rendered');
  return screen(root);
}

const pages = new Map();
/** What a page's module renders when Forge loads it: the module is evaluated once and its render call kept, so each
    test opens the page afresh in a new root (its modules hold no state of their own). */
function pageElement(name) {
  if (!pages.has(name)) {
    const { render } = ForgeReconciler;
    ForgeReconciler.render = (element) => pages.set(name, element);
    try {
      require(`../src/frontend/${name}.jsx`);
    } finally {
      ForgeReconciler.render = render;
    }
  }
  return pages.get(name);
}

/** A page as Forge opens it. */
export const openPage = (name) => mount(pageElement(name));

// --- reading the ForgeDoc as a person reads the page -------------------------------------------------------------

const TEXT_BEARING = new Set(['Text', 'Heading', 'Button', 'Lozenge', 'Link', 'Tab', 'Label', 'Code']);
const walk = (node, out = []) => {
  out.push(node);
  for (const child of node.children || []) walk(child, out);
  return out;
};
/** The words inside a node, as they are shown. */
export const textOf = (node) => (node.type === 'String' ? node.props.text : (node.children || []).map(textOf).join(''));

/** The words of a React element handed over as a prop, such as a table's empty view. */
const elementText = (el) => (typeof el === 'string' ? el
  : Array.isArray(el) ? el.map(elementText).join('') : el?.props ? elementText(el.props.children) : '');

/** Words a component shows from its props rather than its children. */
function propWords(node) {
  const p = node.props;
  if (node.type === 'DynamicTable' && !walk(node).some((n) => n.type === 'Row')) return elementText(p.emptyView);
  if (node.type === 'SectionMessage') return p.title;
  if (node.type === 'EmptyState') return [p.header, p.description].filter(Boolean).join('\n');
  if (node.type === 'Spinner') return p.label;
  if (node.type === 'LineChart') return [p.title, p.subtitle].filter(Boolean).join('\n');
  if (node.type === 'ProgressTracker') return p.items.map((item) => item.label).join(' > ');
  return null;
}

function lines(node, out = []) {
  const words = node.type === 'String' ? node.props.text : propWords(node); // a bare string: a table cell's content
  if (words) out.push(words);
  if (TEXT_BEARING.has(node.type)) {
    out.push(textOf(node));
    return out;
  }
  for (const child of node.children || []) lines(child, out);
  return out;
}

/** Queries over one rendered tree, read live: the tree is updated in place as the app re-renders. */
function screen(root) {
  const all = (type) => walk(root).filter((n) => n.type === type);
  const button = (label) => {
    const found = all('Button').filter((b) => textOf(b) === label);
    if (found.length !== 1) throw new Error(`${found.length} buttons labelled "${label}"; there are: ${all('Button').map(textOf).join(' | ')}`);
    return found[0];
  };
  const select = (labelText) => {
    const label = all('Label').find((l) => textOf(l) === labelText);
    const found = all('Select').find((s) => s.props.inputId === label?.props.labelFor);
    if (!found) throw new Error(`no select labelled "${labelText}"`);
    return found;
  };
  const act = async (fn) => {
    await React.unstable_act(async () => fn());
    await settle();
  };
  return {
    root,
    all,
    /** Every line of words on the page, in order: one per text, heading, button, lozenge, link, tab, label or cell. */
    text: () => lines(root).join('\n'),
    texts: (type) => all(type).map(textOf),
    headings: () => all('Heading').map(textOf),
    buttons: () => all('Button').map(textOf),
    /** The words of the verdict's one line (DecisionLine in src/frontend/verdict.jsx): the row that opens with its h3. */
    decision: () => {
      const row = all('Inline').find((n) => n.children?.[0]?.type === 'Heading' && n.children[0].props.as === 'h3');
      return row ? lines(row) : null;
    },
    /** The labels of the primary buttons: the loop's one next step, when there is one. */
    primaries: () => all('Button').filter((b) => b.props.appearance === 'primary').map(textOf),
    /** The buttons side by side with the one labelled `label` (the innermost row holding it), as [label, appearance]. */
    rowOf: (label) => {
      const held = button(label);
      const row = all('Inline').findLast((n) => walk(n).includes(held));
      return row ? walk(row).filter((n) => n.type === 'Button').map((b) => [textOf(b), b.props.appearance]) : null;
    },
    /** Every line of words above the button labelled `label`, in order: what shows before a person scrolls to it. */
    above: (label) => {
      button(label); // there is exactly one, or this throws
      const words = lines(root);
      return words.slice(0, words.indexOf(label));
    },
    lozenges: () => all('Lozenge').map(textOf),
    messages: () => all('SectionMessage').map((m) => ({ title: m.props.title, appearance: m.props.appearance, text: textOf(m) })),
    within: (node) => screen(node),
    isDisabled: (label) => !!button(label).props.isDisabled,
    click: (label) => act(() => {
      if (button(label).props.isDisabled) throw new Error(`"${label}" is disabled: nobody can click it`);
      return button(label).props.onClick();
    }),
    /** The options of the Select whose label is `labelText`, as shown. */
    options: (labelText) => select(labelText).props.options.map((o) => o.label),
    /** Pick an option in the Select whose label is `labelText`. */
    choose: (labelText, value) => act(() => {
      const option = select(labelText).props.options.find((o) => o.value === value);
      if (!option) throw new Error(`no option ${value} in "${labelText}"`);
      return select(labelText).props.onChange(option);
    }),
    /** Flip the toggle whose label is `labelText`. */
    toggle: (labelText) => act(() => {
      const label = all('Label').find((l) => textOf(l) === labelText);
      const found = all('Toggle').find((t) => t.props.id === label?.props.labelFor);
      if (!found) throw new Error(`no toggle labelled "${labelText}"`);
      return found.props.onChange();
    }),
    /** Whether the toggle whose label is `labelText` is on. */
    isOn: (labelText) => !!all('Toggle').find((t) => t.props.id === all('Label').find((l) => textOf(l) === labelText)?.props.labelFor)?.props.isChecked,
    /** Type into the text area or text field whose label is `labelText`. */
    type: (labelText, value) => act(() => {
      const label = all('Label').find((l) => textOf(l) === labelText);
      const field = [...all('TextArea'), ...all('Textfield')].find((f) => f.props.id === label?.props.labelFor);
      if (!field) throw new Error(`no text area or field labelled "${labelText}"`);
      return field.props.onChange({ target: { value } });
    }),
  };
}

// --- resolver answers, shaped as src/index.js returns them --------------------------------------------------------

const NOW = Date.now();
const SAMPLE_READING = [2, 2.08, 2.06, 2, 2.06, 2, 2.02, 2.06, 2.04, 2.02, 2, 2.02, 1.96, 2.04, 1.88, 2.1, 2, 42.1, 402, 402, 402,
  402, 402, 402];

/** 'get' on a finished run of the sample outage, as the queue consumer saves it (src/run.js runLocal, then runJob):
    the no-AI first look, the verdict as summarizeVerdict keeps it, the trail as trailOf keeps it and the charted
    reading. The numbers, the blast radius and the reasons are what the engine gives on src/samples/checkout-outage.js. */
export const DONE = {
  kind: 'sample', phase: 'done', requestId: `${NOW - 70_000}-k3j9x2`, by: 'person', updatedAt: NOW - 5_000, commented: true,
  firstLook: { by: 'graph', suspects: [
    { service: 'cache', metric: 'latency_ms', normal: 2.03, now: 402 },
    { service: 'cart', metric: 'latency_ms', normal: 12.1, now: 414 },
    { service: 'checkout', metric: 'latency_ms', normal: 143, now: 553 },
  ] },
  verdict: {
    answer: 'cache',
    ticket_note: 'Cache latency rose from about 2 ms to 402 ms ten seconds before the alarm; cart, checkout and frontend slowed because they wait on it.',
    customer_update: 'Checkout was slow for some customers for about ten minutes while our cache service was slow.',
    update_flags: ['mentions cache, also an internal service name'],
    why_not: { cart: 'it calls cache, so its latency_ms can come from cache', checkout: 'it calls cache (through cart), so its latency_ms can come from cache' },
    route: ['claude-haiku-5-5'], model: 'claude-haiku-5-5',
    causes: [
      { service: 'cache', fault: 'latency', confidence: 0.9, reason: 'Its latency jumped from about 2 ms to 402 ms ten seconds before the alarm, and every slow service calls it.',
        verified: true, evidence: ['c1', 'c2'], verify_note: 'c1, c2 show cache abnormal' },
      { service: 'cart', fault: 'latency', confidence: 0.3, reason: 'Slow too, but only after cache.', verified: true, evidence: ['c3'], verify_note: 'c3 show cart abnormal' },
    ],
    blast: { abnormal: ['cart', 'cache', 'checkout', 'frontend'], explained: ['cart', 'cache', 'checkout', 'frontend'] },
  },
  handoffs: [],
  trail: [
    { id: 'c1', call: 'top_anomalies()', saw: 'cart       latency_ms  z=+200.0   normal 12.12 -> now 413.6' },
    { id: 'c2', call: 'get_metric(cache, latency_ms)', saw: 'normal 2.03 ± 2; now 402; z over the alarm window +200.0; abnormal since t-10s' },
    { id: 'c3', call: 'get_dependencies(cart)', saw: 'cart (latency_ms z=+200.0)' },
  ],
  reading: { service: 'cache', metric: 'latency_ms', normal: 2.03, now: 402, nowPoint: 19, before: SAMPLE_READING },
};

const omit = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** A hand-over: the engine answers nothing when the first suspect is under 80% sure (src/engine/tools.js), and then
    adds no blast radius and no reasons (src/engine/agent.js), and no reading is charted. */
export const HANDED = {
  ...omit(DONE, 'reading'),
  verdict: { ...omit(DONE.verdict, 'why_not', 'blast'), answer: null, escalation: 'confidence 70% is below 80%',
    causes: [{ ...DONE.verdict.causes[0], confidence: 0.7 }] },
};

/** While Claude works: the progress runLocal saves, with the first look and the trail so far. */
export const RUNNING = {
  kind: 'sample', phase: 'investigating', requestId: DONE.requestId, by: 'person', updatedAt: NOW - 2_000,
  firstLook: DONE.firstLook, handoffs: [], trail: DONE.trail.slice(0, 2),
};

/** A run that ended in an error, as runJob saves it. */
export const FAILED = {
  kind: 'upload', phase: 'failed', requestId: DONE.requestId, by: 'automation', updatedAt: NOW - 5_000,
  error: 'No alarm fired in this telemetry, so there is nothing to investigate.',
};

/** A finished run from the team's own monitoring (src/run.js runStore), checked twice: the loop's next steps, a
    rollback, its fix check and the review, are still to do. */
export const FROM_MONITORING = {
  kind: 'monitoring', phase: 'done', demo: false, end: Math.floor(NOW / 1000) - 600, requestId: `${NOW - 90_000}-m2q8w1`,
  by: 'automation', updatedAt: NOW - 30_000, commented: true,
  firstLook: { by: 'graph', suspects: [{ service: 'payment', metric: 'error_rate', normal: 0.002, now: 0.31 }] },
  verdict: {
    answer: 'payment', ticket_note: 'Payment errors rose from 0.2% to 31%; checkout and frontend failed with it.',
    customer_update: 'Some orders failed to complete. Please try again.', update_flags: [],
    why_not: { checkout: 'it calls payment, so its error_rate can come from payment' },
    route: ['claude-haiku-5-5', 'claude-opus-5-5'], model: 'claude-opus-5-5',
    causes: [{ service: 'payment', fault: 'errors', confidence: 0.9, reason: 'Its error rate went from 0.2% to 31% first.',
      verified: true, evidence: ['c2'], verify_note: 'c2 show payment abnormal' }],
    blast: { abnormal: ['payment', 'checkout', 'frontend'], explained: ['payment', 'checkout', 'frontend'] },
  },
  handoffs: [{ from: 'claude-haiku-5-5', to: 'claude-opus-5-5', reason: 'payment would explain more of the outage than checkout' }],
  trail: [
    { id: 'c1', call: 'top_anomalies()', saw: 'payment    error_rate  z=+41.0   normal 0.002 -> now 0.31' },
    { id: 'c2', call: 'get_metric(payment, error_rate)', saw: 'normal 0.002 ± 0.001; now 0.31; z over the alarm window +41.0; abnormal since t-20s' },
  ],
  reading: { service: 'payment', metric: 'error_rate', normal: 0.002, now: 0.31, nowPoint: 19,
    before: [...Array(19).fill(0.002), 0.31, 0.31, 0.31, 0.31, 0.31] },
};

/** The same, where the store also saw payment deployed 6 minutes before the outage began (src/deploys.js, deployOf). */
export const DEPLOYED = {
  ...FROM_MONITORING,
  deploy: { service: 'payment', began: FROM_MONITORING.end - 300, at: FROM_MONITORING.end - 300 - 6 * 60, replicaset: 'payment-7c9d8f6b5d', namespace: 'shop' },
};

/** A run from monitoring, with the site's "nothing stands out" setting on, that ended there (src/run.js runLocal): no
    verdict but why, and the no-AI first look kept. */
export const QUIET = {
  kind: 'monitoring', phase: 'done', demo: false, end: FROM_MONITORING.end, requestId: `${NOW - 40_000}-q7n2z5`, by: 'automation',
  updatedAt: NOW - 20_000, commented: true,
  firstLook: { by: 'graph', suspects: [{ service: 'cart', metric: 'cpu_pct', normal: 30, now: 39.3 }] },
  verdict: { causes: [], nothing: { why: 'weak', service: 'cart', metric: 'cpu_pct', z: 6.2 } },
};

/** What the issue panel asks for as it opens, answered as for an issue Sherlog has not investigated. */
export const PANEL_OPENS = {
  get: null, history: [], attachments: [], 'source:status': { connected: false, demo: false, auto: true }, realIncident: { real: false },
};

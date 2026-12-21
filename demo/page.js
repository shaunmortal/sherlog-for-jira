// The browser demo's page: a small stand-in for Jira around the app's own pages, each in a frame as Jira shows them.
/* global window, document */
import { answerWith, blaming, finish, invoke, pick, roots, site, tamper, whyNot } from './server.js';
import { draw, el } from './adf.js';

const HEALTHY = 'email'; // the service a wrong Claude blames; with email broken it blames cart
const $ = (id) => document.getElementById(id);
const mode = window.matchMedia('(prefers-color-scheme: dark)');
const applyMode = () => { document.documentElement.dataset.colorMode = mode.matches ? 'dark' : 'light'; };
mode.addEventListener('change', applyMode);
applyMode();

const at = () => window.location.hash.slice(1);
const NOTES = 'real'; // the page's own section on what is real: a link to it opens no work item
const open = (href) => { window.location.hash = href.split('/').at(-1).replace('#', ''); };
window.sherlog = { invoke, open }; // what the frames call (frame.js)

const incident = () => site.issues.at(0);
const change = () => site.issues.findLast((i) => i.fields.issuetype.name === 'Change'); // the latest request: a wrong rollback is followed by the next
let run = null; // the incident's run, as the panel last saw it

// --- the steps, each with what a person should see ---------------------------------------------------------------
const STEPS = [
  ['File the incident', () => 'Press File the incident, below.', () => !!incident()],
  ['Read the verdict', () => 'Sherlog is reading the monitoring. The cause comes with its evidence and how the outage spread.', () => run?.phase === 'done'],
  ['Request the rollback', () => 'Sherlog files a change request. It changes nothing itself. To see a wrong fix caught first, press Demo: replay a wrong rollback.', () => !!change()],
  ['Finish the rollback', () => `Open ${change()?.key ?? 'the change'} and complete it, as your team would.`, () => change()?.fields.status.name === 'Completed' || !!run?.fixCheck?.cleared],
  ['See the fix checked', () => 'Back on the incident, Sherlog has checked by itself, and the map is green.', () => !!run?.fixCheck?.cleared],
  ['Write the review', () => 'One click writes the post-incident review.', () => site.pages.length > 0],
];
const HANDED = ['A person decides', () => "Claude's evidence did not hold, so Sherlog names no cause and offers no rollback. That is the check working.", () => false];

function drawSteps() {
  const handed = run?.phase === 'done' && !run.verdict?.answer;
  const steps = handed ? [...STEPS.slice(0, 2), HANDED] : STEPS;
  const now = steps.findIndex(([, , done]) => !done());
  $('steps').replaceChildren(...steps.map(([name, see], i) => el('li', { data: { state: now < 0 || i < now ? 'done' : i === now ? 'now' : 'next' }, ariaCurrent: i === now ? 'step' : null },
    el('strong', {}, name), i === now && el('span', {}, see()))));
}

// --- the stand-in for Jira ---------------------------------------------------------------------------------------
const link = (key, words = key) => el('a', { href: `#${key}` }, words);
const frame = (name, issue) => el('iframe', { src: `${name}.html${issue ? `?issue=${issue}` : ''}`, title: `Sherlog's ${name}` });
const when = (ms) => new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

function issueView(issue) {
  const { summary, issuetype, status, labels, description } = issue.fields;
  const isChange = issuetype.name === 'Change';
  const live = el('div'); // drawn again as the work item changes; the app's frame above it stays
  const complete = el('button', { type: 'button', className: 'primary', onclick: () => finish(issue.key) }, 'Complete: the team rolled it back');
  const drawLive = () => {
    complete.disabled = issue.fields.status.name === 'Completed';
    state.textContent = issue.fields.status.name;
    live.replaceChildren(...[
      issue.links.length > 0 && el('section', {}, el('h3', {}, 'Linked work items'), el('ul', {}, issue.links.map((l) => el('li', {}, link(l.key), ` ${site.issues.find((i) => i.key === l.key).fields.summary}`)))),
      issue.pages.length > 0 && el('section', {}, el('h3', {}, 'Linked pages'), el('ul', {}, issue.pages.map((p) => el('li', {}, link(p.url.slice(1), p.title))))),
      issue.attachments.length > 0 && el('section', {}, el('h3', {}, 'Attachments'), el('ul', {}, issue.attachments.map((name) => el('li', {}, name)))),
      issue.comments.length > 0 && el('section', {}, el('h3', {}, 'Internal comments'), issue.comments.map((c) => el('article', {}, el('p', { className: 'by' }, `${c.by} · ${when(c.at)}`), draw(c.body)))),
    ].filter(Boolean));
  };
  const state = el('span', { className: 'status' }, status.name);
  drawLive();
  const view = el('div', {}, el('p', { className: 'crumbs' }, link('', 'Sherlog'), ` / ${issue.key} · ${issuetype.name} `, state, labels.length > 0 && ` · ${labels.join(', ')}`),
    el('h2', {}, summary), isChange && el('p', {}, complete), description && draw(description),
    !isChange && el('section', { className: 'app' }, el('h3', {}, 'Sherlog'), frame('panel', issue.key)), live);
  return { view, drawLive };
}
const pageView = ({ title, doc }) => ({ view: el('div', {}, el('p', { className: 'crumbs' }, 'Confluence / Operations'), el('h2', {}, title), draw(doc)) });
const homeView = () => ({ view: el('div', {}, el('p', { className: 'crumbs' }, 'Apps / Sherlog'), el('section', { className: 'app' }, frame('dashboard'))) });

/** The first screen: the alert, and one button that files the incident as the app's own button does, then opens it. */
function startView() {
  const said = el('p', { role: 'status' });
  const file = el('button', { type: 'button', className: 'primary big', onclick: async () => {
    file.disabled = true;
    const made = await invoke('demo:create', { project: 'OPS' });
    if (made?.key) return open(made.key);
    file.disabled = false;
    said.textContent = made?.error ?? 'The incident could not be filed. Try again.';
  } }, 'File the incident');
  return { view: el('div', { className: 'start' }, el('p', { className: 'alert' }, 'Alert from the practice shop'),
    el('h2', {}, 'Shoppers see slow pages and failed orders'),
    el('p', {}, 'Several services look broken. Only one of them is: roll back the wrong one, and the outage goes on.'),
    el('p', {}, 'File it in Jira, and Sherlog investigates by itself.'), file, said) };
}

let shown = {};
function show() {
  const issue = site.issues.find((i) => i.key === at());
  const page = site.pages.find((p) => `page-${p.id}` === at());
  shown = issue ? issueView(issue) : page ? pageView(page) : incident() ? homeView() : startView();
  $('site').replaceChildren(shown.view);
  window.scrollTo({ top: 0 });
}

// --- try to break it ---------------------------------------------------------------------------------------------
const wrongClaude = () => ($('claude').value === 'wrong' ? [] : [el('h3', {}, 'Make Claude wrong'),
  el('p', {}, 'Start over with a Claude that blames a healthy service, 99% sure.'),
  el('button', { type: 'button', onclick: () => {
    $('claude').value = 'wrong';
    restart();
  } }, 'Start over with a wrong Claude')]);
function drawTools() {
  const key = incident()?.key;
  if (run?.phase !== 'done') {
    $('tools').replaceChildren(el('h2', {}, 'Try to break it'), el('p', {}, 'When the verdict is in, change its record behind its back, or ask why a service was ruled out.'), ...wrongClaude());
    return;
  }
  const said = el('p', { role: 'status' });
  const suspects = Object.keys(run.verdict.why_not ?? {});
  const service = el('select', { id: 'why-not' }, suspects.map((s) => el('option', {}, s)));
  $('tools').replaceChildren(el('h2', {}, 'Try to break it'),
    el('h3', {}, 'Change the record'), el('p', {}, 'Every step is signed. Rewrite the verdict in storage, then press Check the record in the panel.'),
    el('button', { type: 'button', onclick: () => {
      tamper(key, 2);
      tampered.textContent = 'Entry 2 now names another service. Press Check the record.';
    } }, 'Rewrite entry 2'), tampered,
    ...(suspects.length ? [el('h3', {}, 'Ask why not'), el('p', {}, "What the Rovo agent's action answers, from the finished run. No AI."),
      el('label', { htmlFor: 'why-not' }, 'Service'), service,
      el('button', { type: 'button', onclick: async () => { said.textContent = await whyNot(key, service.value); } }, 'Ask'), said] : []), ...wrongClaude());
}
const tampered = el('p', { role: 'status' });

// --- the page follows what the app stores --------------------------------------------------------------------------
let last = '';
async function follow() {
  if (incident()) run = await invoke('get', null, incident().key);
  const now = JSON.stringify([site, run?.phase, run?.fixCheck]);
  if (now !== last) {
    const phase = JSON.stringify(run?.phase);
    if (!last.includes(phase)) drawTools();
    last = now;
    drawSteps();
    shown.drawLive?.();
  }
  window.setTimeout(follow, 300);
}

$('outage').append(...roots.map((root, i) => el('option', { value: String(i) }, root)));
const params = new URLSearchParams(window.location.search);
$('outage').value = String(Math.max(0, roots.indexOf(params.get('broke') ?? roots[0])));
$('claude').value = params.get('claude') === 'wrong' ? 'wrong' : 'recorded';
const broke = roots[Number($('outage').value)];
pick(Number($('outage').value));
answerWith($('claude').value === 'wrong' ? blaming(broke === HEALTHY ? 'cart' : HEALTHY) : null);
const restart = () => { window.location.assign(`?${new URLSearchParams({ broke: roots[Number($('outage').value)], claude: $('claude').value })}`); };
for (const id of ['outage', 'claude']) $(id).addEventListener('change', restart);
$('again').addEventListener('click', restart);
window.addEventListener('hashchange', () => at() !== NOTES && show());
show();
drawTools();
drawSteps();
follow();

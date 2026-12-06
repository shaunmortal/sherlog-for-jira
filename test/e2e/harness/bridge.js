// The browser side of the harness, loaded before a page of src/frontend: Forge's bridge, as @forge/bridge and
// @forge/react look for it (globalThis.__bridge). Each ForgeDoc the reconciler sends is drawn with React DOM through
// forge-html.js; each resolver call, and each call of the view API a page waits on, goes to the test, in Node, through
// the function it exposes (__sherlogInvoke), with the path the page was opened at, as Forge knows the issue a panel is on. window.__harness tells the test when the
// page has settled, and what went wrong.
/* global window, document */
import { createElement as h, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { draw, unmapped } from './forge-html.js';

const harness = { pending: 0, reconciled: 0, drawn: 0, last: performance.now(), errors: [], bridged: [] };
window.__harness = harness;
const busy = () => { harness.last = performance.now(); };
const fail = (e) => {
  harness.errors.push(String(e?.message ?? e));
  busy();
};
window.addEventListener('error', (e) => fail(e.error ?? e.message));
window.addEventListener('unhandledrejection', (e) => fail(e.reason));

// the colour mode as Atlassian's setGlobalTheme sets it for colorMode 'auto': from the system's preference
document.documentElement.dataset.colorMode = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

function Drawn({ doc, version }) {
  useLayoutEffect(() => {
    harness.drawn = version;
    busy();
  });
  return draw(doc);
}

const root = createRoot(document.getElementById('root'), { onRecoverableError: fail });

/** Draw a ForgeDoc; one holding a type with no mapping is refused before anything is drawn. */
harness.draw = (doc) => {
  const missing = [...unmapped(doc)];
  if (missing.length) throw new Error(`No HTML mapping for: ${missing.join(', ')}`);
  harness.reconciled += 1;
  busy();
  root.render(h(Drawn, { doc, version: harness.reconciled }));
};

// the view API's calls a page waits on, answered from the test's table as resolvers are: the context Forge gives the
// page (a dashboard gadget's configuration) under 'view:getContext', and a gadget's edit view saving under 'view:submit'
const VIEW = { getContext: 'view:getContext', submit: 'view:submit' };

globalThis.__bridge = {
  async callBridge(cmd, data) {
    if (cmd === 'reconcile') {
      try {
        harness.draw(data.forgeDoc);
      } catch (e) {
        fail(e);
      }
      return undefined;
    }
    if (cmd !== 'invoke' && !(cmd in VIEW)) {
      harness.bridged.push(cmd);
      return undefined;
    }
    harness.pending += 1;
    busy();
    try {
      const [key, payload] = cmd === 'invoke' ? [data.functionKey, data.payload] : [VIEW[cmd], data];
      return await window.__sherlogInvoke(key, payload ?? null, window.location.pathname);
    } finally {
      harness.pending -= 1;
      busy();
    }
  },
};

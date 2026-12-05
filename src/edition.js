// The Forge-only edition's switch (editions/forge-only/manifest.yml): turned on by that edition's entry,
// src/forge-only.js, as it loads, and never in the full edition. With it on, Sherlog fetches nothing over the internet
// (src/shared.js: no lab, and no store but the demo store bundled in the app), the settings keep no store but the demo
// store (src/settings-page.js), and the panel offers no lab. Read at each call, never at load, since the entry turns
// it on after the modules it passes on have loaded.
let forgeOnly = false;

/** Whether this is the Forge-only edition, which fetches nothing over the internet. */
export const noEgress = () => forgeOnly;

/** The Forge-only edition's entry calls this once, as it loads. */
export function turnOffEgress() {
  forgeOnly = true;
}

export const NO_STORE = 'This edition reads no store over the internet: send incidents to its alert intake (Sherlog settings) from Alertmanager or scripts/push-incident.mjs.';
export const NO_LAB = "This edition has no lab: drills and Moriarty need Sherlog's full edition. The sample outage still works.";

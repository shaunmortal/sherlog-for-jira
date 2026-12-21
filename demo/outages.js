// The demo store's outages in the browser demo: the bundled ones (src/samples/demo-outages.js), with the one picked on
// the page served whatever the hour, where the app takes turns by the hour.
import DATA from '../src/samples/demo-outages.js';

export const roots = DATA.outages.map((o) => o.root);
let picked = 0;
export const pick = (i) => { picked = i; };
export default { ...DATA, get outages() { return DATA.outages.map(() => DATA.outages[picked]); } };

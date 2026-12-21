// One step of a real chain of rollbacks, for the lab's runner (the engine of record's testbed/chain.py): the app's own
// fix check (plain code, no AI) on a recording that is still running. Reads {calls, series, end, service} as JSON on
// stdin, where `series` holds the incident's 10 minutes and every reading since, and `end` is the last tick read; says
// what the check found on the 10 minutes ending there, with `service` rolled back: {cleared, partly, still_abnormal,
// next}, or {refused} when it will not judge. The runner rolls back `next.next` for real, and asks again.
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON eval/chain-step.mjs < step.json
import { SherlogError } from '../src/sherlog.js';
import { WINDOW_TICKS } from '../src/engine/incident.js';
import { LAB_FROM, fixOf, labWindow } from './fixcheck.mjs';

/** What the fix check says of the recording `doc` at tick `end`, `service` rolled back. */
export async function step({ calls, series, end, service }) {
  const cut = labWindow({ calls, series });
  try {
    const { cleared, partly = false, still_abnormal: still, next = null } = await fixOf(cut(WINDOW_TICKS - 1), cut(end), LAB_FROM, service);
    return { cleared, partly, still_abnormal: still, next };
  } catch (err) {
    if (!(err instanceof SherlogError)) throw err;
    return { cleared: null, refused: err.message };
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  console.log(JSON.stringify(await step(JSON.parse(text))));
}

// The chain of rollbacks on a real running system, the next rollback chosen by this app's own fix check. The engine of
// record's lab ran it (its testbed/chain.py holds the protocol, fixed before the first outage ran): each outage on the
// eight real services under load; the first rollback, for real, of a wrong service (by rule, no model: the service that
// looked worst after the culprit); then, after every rollback, this app's fix check (eval/chain-step.mjs: plain code,
// no AI) on the 10 minutes ending 2 minutes later, and the service it named rolled back for real, until it said the
// outage or its symptoms had stopped, named nobody or a service already rolled back, or three rollbacks were made.
//
// Here the kept recordings are read again: every check is recomputed (`same`: it says what it said while the system
// ran), and the chains are counted.
//
//   node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON eval/chain-lab.mjs [ENGINE_RUNS_REAL_CHAIN_DIR]
//
// With the directory (the engine's runs/real-chain), eval/fixtures/chain-lab.json.gz is written from it first, and
// chain-lab-aside.json.gz from the runs set aside there (its SET-ASIDE.md says why): kept, counted apart.
import { readFileSync, writeFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { gzipSync } from 'node:zlib';
import { step } from './chain-step.mjs';
import { fixture } from './recorded.mjs';

export const CHAIN_FIXTURE = 'chain-lab.json.gz';
/** Runs of the same outages that are not counted: `busy`, made while the laptop that runs the lab was also running
    this repository's tests; `slept`, made across that laptop's sleep. Each was run again. */
export const ASIDE_FIXTURE = 'chain-lab-aside.json.gz';
export const ASIDE = { busy: 'busy-machine', slept: 'slept-machine' };

/** Each chain as one recording: the incident's 10 minutes, then the 2 minutes after each rollback in the order they
    were made. `end`: the tick a rollback was judged at; `said`: what the check said then, while the system ran. */
export function chainFixture(dir) {
  const lines = readFileSync(`${dir}/outages.jsonl`, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  return Object.fromEntries(lines.map((o) => {
    const doc = JSON.parse(readFileSync(`${dir}/${o.doc}`, 'utf8'));
    const series = Object.fromEntries(Object.entries(doc.series).map(([s, ms]) => [s, Object.fromEntries(Object.entries(ms)
      .map(([m, v]) => [m, [...v, ...o.steps.flatMap((x) => x.after[s][m])]]))]));
    return [o.id, { calls: doc.calls, hard: o.hard, culprit: o.truth.service, decoy: o.truth.decoy, series,
      steps: o.steps.map(({ service, end, check }) => ({ service, end, said: check })) }];
  }));
}

/** Every chain with each of its checks run again on the kept recording. `same`: each says what it said while the
    system ran. A step's `next` is the service the check named to look at next, or null. */
export async function chainRows(chains = fixture(CHAIN_FIXTURE)) {
  const rows = [];
  for (const [id, { calls, series, hard, culprit, decoy, steps }] of Object.entries(chains)) {
    const found = [];
    for (const { service, end } of steps) found.push(JSON.parse(JSON.stringify(await step({ calls, series, end, service }))));
    rows.push({ case_id: id, hard, culprit, decoy, same: steps.every(({ said }, k) => isDeepStrictEqual(said, found[k])),
      steps: steps.map(({ service }, k) => ({ service, cleared: found[k].cleared, partly: !!found[k].partly, next: found[k].next?.next ?? null })) });
  }
  return rows;
}

/** The chains counted. Of the first rollback, of a wrong service: `open`, the check said the outage was still going;
    `pointed`, it named the culprit. `reached`: the culprit was rolled back within the chain (`second`: as its second
    rollback); after that rollback the check said the outage had stopped (`cleared`), that its symptoms had (`partly`),
    or neither (`held`). `lost`: the chain ended without the culprit rolled back. */
export function chainFigures(rows) {
  const f = { chains: rows.length, open: 0, pointed: 0, reached: 0, second: 0, cleared: 0, partly: 0, held: 0, lost: 0 };
  for (const { culprit, steps } of rows) {
    const [first] = steps;
    if (first.cleared === false && !first.partly) f.open += 1;
    if (first.next === culprit) f.pointed += 1;
    const at = steps.findIndex((s) => s.service === culprit);
    if (at < 0) {
      f.lost += 1;
      continue;
    }
    f.reached += 1;
    if (at === 1) f.second += 1;
    f[steps[at].cleared ? 'cleared' : steps[at].partly ? 'partly' : 'held'] += 1;
  }
  return f;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const [dir] = process.argv.slice(2);
  if (dir) {
    const aside = Object.fromEntries(Object.entries(ASIDE).map(([name, folder]) => [name, chainFixture(`${dir}/${folder}`)]));
    for (const [name, data] of [[CHAIN_FIXTURE, chainFixture(dir)], [ASIDE_FIXTURE, aside]]) {
      const packed = gzipSync(JSON.stringify(data), { level: 9 });
      writeFileSync(new URL(`./fixtures/${name}`, import.meta.url), packed);
      console.log(`${name}: ${packed.length} bytes`);
    }
  }
  const rows = await chainRows();
  writeFileSync(new URL('./records/chain-lab.jsonl', import.meta.url), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  const aside = fixture(ASIDE_FIXTURE);
  for (const [name, list] of [['all', rows], ['normal', rows.filter((r) => !r.hard)], ['hard, with a decoy', rows.filter((r) => r.hard)],
    ['set aside, busy machine', await chainRows(aside.busy)], ['set aside, machine slept', await chainRows(aside.slept)]]) {
    const f = chainFigures(list);
    console.log(`${name}: ${f.chains} chains; after the wrong rollback the check said still going in ${f.open} and named the culprit in ${f.pointed}; `
      + `the culprit was rolled back in ${f.reached} (second rollback in ${f.second}): stopped ${f.cleared}, symptoms stopped ${f.partly}, neither ${f.held}; `
      + `never reached ${f.lost}; recomputed the same in ${list.filter((r) => r.same).length}`);
  }
}

import { useState, useEffect, useRef, useCallback } from "react";
import { DEFAULT_LIVE_URL } from "./liveSim.js";

// ─────────────────────────────────────────────────────────────────
//  ALL CARS: regressions for every car, from one page (AllCarsPanel.jsx)
//  Each car has its own bridge (944turbo_dme_klr dme_klr/live/bridge.mjs
//  --variant <v>), its own simulator build and its own RUN REGRESSIONS
//  (runall.mjs). This page talks to all of them (the bridges let any
//  localhost page in) and runs the picked setups as a queue, one run at a
//  time: each run already takes up to 75% of the cores, so two at once
//  would only fight over them.
//  The queue lives in this page (useAllCarsQueue, held by App so it keeps
//  going with the panel closed) and in localStorage, so a reload picks it
//  up again; each run itself goes on on its bridge regardless.
// ─────────────────────────────────────────────────────────────────

const HOST = (() => { try { return new URL(DEFAULT_LIVE_URL).hostname; } catch { return '127.0.0.1'; } })();
// The cars, with each bridge's default port (bridge.mjs) and the commands
// that build and start it
export const CARS = [
  { id: '951', name: '951',      port: 8951, build: './build_live.sh',       start: 'node bridge.mjs' },
  { id: 'na',  name: '944 NA',   port: 8944, build: './build_live.sh --na',  start: 'node bridge.mjs --variant na' },
  { id: 'e30', name: 'E30 325i', port: 8325, build: './build_live.sh --e30', start: 'node bridge.mjs --variant e30' },
  { id: '911', name: '911',      port: 8911, build: './build_live.sh --911', start: 'node bridge.mjs --variant 911' },
];
export const defaultCarUrl = car => `http://${HOST}:${car.port}`;

const STORE = 'dmeklr.allCars.queue';
const load = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode: not kept */ } };
export const loadPrefs = (k, d) => load(`dmeklr.allCars.${k}`, d);
export const savePrefs = (k, v) => save(`dmeklr.allCars.${k}`, v);

const TICK_MS = 3000;
const START_WAIT_MS = 90000;    // a started run must show up on its bridge by then
const GONE_MS = 120000;         // a bridge that stops answering mid-run for this long: the item fails
export const FINAL = new Set(['done', 'failed', 'skipped', 'stopped', 'cancelled', 'paused']);

// A run's verdict counts over all its suites
export function runCounts(run) {
  const c = { PASS: 0, WARN: 0, FAIL: 0, tests: 0 };
  for (const su of Object.values(run?.suites ?? {})) {
    for (const k of ['PASS', 'WARN', 'FAIL']) c[k] += su.counts?.[k] ?? 0;
    c.tests += Object.keys(su.tests ?? {}).length - (su.counts?.cancelled ?? 0);
  }
  return c;
}
export const runPct = run => (run?.total_s > 0 ? Math.min(100, 100 * run.done_s / run.total_s) : 0);

async function getInfo(url) {
  const r = await fetch(`${url}/runall`);
  if (!r.ok) throw new Error(r.status === 404 ? 'this bridge has no RUN REGRESSIONS (update 944turbo_dme_klr)' : `bridge answered ${r.status}`);
  return r.json();
}

// The queue: [{id, car, url, label, body, state, note, t0, runId, pct, counts, exit}]
// state: queued → starting → running → done | failed | skipped | stopped | cancelled | paused
// (waiting: queued, but its bridge has another run going)
export function useAllCarsQueue() {
  const [q, setQ] = useState(() => load(STORE, { active: false, items: [] }));
  const ref = useRef(q);
  const busy = useRef(false);
  const commit = useCallback(next => { ref.current = next; save(STORE, next); setQ(next); }, []);
  const patch = useCallback((id, p) => {
    const cur = ref.current;
    commit({ ...cur, items: cur.items.map(it => (it.id === id ? { ...it, ...p } : it)) });
  }, [commit]);

  const tick = useCallback(async () => {
    if (busy.current || !ref.current.active) return;
    busy.current = true;
    try {
      const it = ref.current.items.find(x => !FINAL.has(x.state));
      if (!it) { commit({ ...ref.current, active: false }); return; }
      let info;
      try { info = await getInfo(it.url); }
      catch (e) {
        const msg = e.message === 'Failed to fetch' || e.name === 'TypeError' ? `no bridge at ${it.url}` : e.message;
        if (it.state === 'queued' || it.state === 'waiting') return patch(it.id, { state: 'skipped', note: msg });
        if (!it.lostAt) return patch(it.id, { lostAt: Date.now(), note: `${msg}: waiting for it` });
        if (Date.now() - it.lostAt > GONE_MS) return patch(it.id, { state: 'failed', note: `${msg} for ${GONE_MS / 60000} min` });
        return;
      }
      if (it.state === 'queued' || it.state === 'waiting') {
        if (!info.mode) return patch(it.id, { state: 'skipped', note: 'the bridge found neither run_all.sh nor run_tests.py' });
        if (info.run?.running || info.installRun?.running)
          return it.state === 'waiting' ? undefined : patch(it.id, { state: 'waiting', note: 'another run is going on this bridge: waiting for it to end' });
        // workers: what this bridge allows (75% of its cores, as its own page)
        const cpuN = info.cpus > 0 ? info.cpus : 8;
        const maxW = Math.min(64, Math.max(1, Math.floor(cpuN * 3 / 4)));
        const body = { ...it.body, workers: Math.min(maxW, it.body.workers ?? maxW) };
        if (info.mode === 'lite') { delete body.sims; delete body.perTestBuild; delete body.installTests; delete body.pull; delete body.plot; }
        const t0 = Date.now();
        patch(it.id, { state: 'starting', note: '', t0 });
        try {
          const r = await fetch(`${it.url}/runall/start`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
          if (!r.ok) patch(it.id, { state: 'failed', note: `couldn't start: ${(await r.text()) || r.status}` });
        } catch (e) { patch(it.id, { state: 'failed', note: `couldn't start: ${e.message}` }); }
        return;
      }
      // starting / running: the run on the bridge that began after we asked
      const run = info.run;
      const ours = run && (it.runId ? run.id === it.runId : run.startedAt >= (it.t0 ?? 0) - 5000);
      if (!ours) {
        if (it.runId) return patch(it.id, { state: 'failed', note: 'its run is gone from the bridge (restarted?)' });
        if (Date.now() - (it.t0 ?? 0) > START_WAIT_MS) return patch(it.id, { state: 'failed', note: "the run didn't start on the bridge" });
        return;
      }
      const base = { runId: run.id, pct: runPct(run), counts: runCounts(run), lostAt: null,
                     threads: run.threads?.local ? { local: run.threads.local, maxLocal: run.threads.maxLocal ?? run.threads.local } : null };
      if (run.running) return patch(it.id, { ...base, state: 'running', note: run.pause ? `pause: ${run.pause}` : '' });
      if (run.resumable) {
        // paused on its own page: the queue stops here (RUN again carries on with the rest)
        const cur = ref.current;
        return commit({ active: false, items: cur.items.map(x => (x.id === it.id ? { ...x, ...base, state: 'paused', note: 'paused: resume it on its own page, then RUN the rest' } : x)) });
      }
      patch(it.id, { ...base, pct: run.exit === 0 ? 100 : base.pct, state: run.stopping ? 'stopped' : run.exit === 0 ? 'done' : 'failed', exit: run.exit,
                     note: run.exit === 0 ? '' : run.stopping ? 'stopped' : `run_all exit ${run.exit}` });
    } finally { busy.current = false; }
  }, [commit, patch]);

  useEffect(() => {
    if (!q.active) return;
    tick();
    const id = setInterval(tick, TICK_MS);
    return () => clearInterval(id);
  }, [q.active, tick]);

  // RUN: queue these (replacing whatever has finished) and go
  const run = useCallback(items => {
    const keep = ref.current.items.filter(x => !FINAL.has(x.state));
    const stamp = Date.now().toString(36);
    commit({ active: true, items: [...keep, ...items.map((x, i) => ({ ...x, id: `${stamp}-${i}`, state: 'queued' }))] });
  }, [commit]);
  // STOP: the running run is stopped on its bridge, the rest never start
  const stop = useCallback(async () => {
    const cur = ref.current;
    const it = cur.items.find(x => x.state === 'running' || x.state === 'starting');
    commit({ active: false, items: cur.items.map(x => (FINAL.has(x.state) || x === it ? x : { ...x, state: 'cancelled', note: '' })) });
    if (it) {
      try { await fetch(`${it.url}/runall/stop`, { method: 'POST' }); } catch { /* the bridge is gone: nothing to stop */ }
      patch(it.id, { state: 'stopped', note: 'stopped from ALL CARS' });
    }
  }, [commit, patch]);
  // carry on with the queued ones (after a pause)
  const resume = useCallback(() => commit({ ...ref.current, active: true }), [commit]);
  const clear = useCallback(() => commit({ active: ref.current.active, items: ref.current.items.filter(x => !FINAL.has(x.state)) }), [commit]);
  const remove = useCallback(id => commit({ ...ref.current, items: ref.current.items.filter(x => x.id !== id) }), [commit]);

  const left = q.items.filter(x => !FINAL.has(x.state)).length;
  const cur = q.items.find(x => x.state === 'running' || x.state === 'starting');
  return { ...q, left, cur, run, stop, resume, clear, remove };
}

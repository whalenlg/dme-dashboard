import { useState, useMemo, useRef, useEffect } from "react";
import { usePopouts } from "./popouts.js";
import { Popout } from "./popout.jsx";
import RegressHosts from "./RegressHosts.jsx";
import HostTest from "./HostTest.jsx";
import InstallTestsPanel from "./InstallTestsPanel.jsx";
import RomVariants from "./RomVariants.jsx";
import RegionCat from "./RegionCat.jsx";
import CategoryReport from "./CategoryReport.jsx";
import { REPORT_CATS } from "./reports.js";
import { SetupPicker } from "./newSetup.jsx";
import { useRegressHosts, usableThreads, romFolder, romStem } from "./runAll.js";
import { ReplayAddButton } from "./ReplayAdd.jsx";

// ─────────────────────────────────────────────────────────────────
//  RUN REGRESSIONS: the regression suite from the dashboard
//  Talks to dme_klr/live/runall.mjs on the bridge (944turbo_dme_klr):
//    GET  <url>/runall        the tests in the manuals' Appendix A groups,
//                             with their simulated lengths, and the run
//    POST <url>/runall/start  JSON options (below)
//    POST <url>/runall/stop
//    POST <url>/runall/threads  {host: 'local' | <host id>, threads}: while a
//                             run goes, tests at a time here or on a host
//    POST <url>/runall/cancel   {sim, rom, tests}: queued tests never start
//                             (running ones end as they would have)
//    POST <url>/runall/pause    no new test starts; once the running ones end
//                             the run stops, paused (run.pause 'pausing', then
//                             'paused'); /unpause takes it back while pausing
//    POST <url>/runall/resume   go on with a paused run (also after a git pull
//                             and a bridge restart: run.resumable); /discard
//                             forgets it
//    GET  <url>/runall/fqs?rom=<folder>  the FQS analysis (fqs_analysis.py)
//                             of one ROM pair's dash logs as they are now
//                             (developer install)
//    GET  <url>/runall/romdiff?roms=a,b  ROM VARIANTS: two or more ROM
//                             pairs' tests side by side (RomVariants.jsx)
//    GET  <url>/runall/regioncat?roms=a,b  REGION/ALT, on the region group's line: the region and
//                             altitude tests against their
//                             baselines, per ROM pair (RegionCat.jsx)
//    GET  <url>/runall/report?cat=<group>&roms=a,b  a group's report button,
//                             on its line in the test list (idle, closed_loop,
//                             open_loop, knock, dme_faults, klr_faults, boost;
//                             greyed while the run has the group's tests to
//                             finish), a table per ROM pair (CategoryReport.jsx)
//  Each ROM pair's runs write in its own folder, $DMEKLR_TMP/dme_klr/<rom>
//  (1989_stock, 1986_stock, CarPokes_performance, a setup's name or <dme>+<klr>:
//  the preset's folder, else romFolder in runAll.js).
//  Developer install: the named pairs can be ticked together (89 alone by
//  default), {pairs: ['89', '86', 'carpokes']}: each test then runs once per
//  pair and simulator (run_all.sh --roms), each pair in its own folder, and
//  the run's suites are 'vl:<rom>' / 'iv:<rom>'.
//  Developer install: dme_klr/run_all.sh with every option it takes.
//  Lite package: run_tests.py (Verilator only, so iverilog and the
//  run_all-only options are greyed out).
//  Progress is simulated time against each test's length; the run keeps
//  going on the bridge when this panel is closed.
//  The OS installer tests have their own page, INSTALLER TESTS
//  (InstallTestsPanel.jsx), from the button in the title bar.
// ─────────────────────────────────────────────────────────────────

const C = {
  bg:'#040a04', panelBg:'#060e06', panelBg2:'#0a150a', border:'#0d2e0d', border2:'#1a3a1a',
  text:'#00e060', textDim:'#ccddcc', textBright:'#00ff80', amber:'#ffaa00', red:'#ff4444', blue:'#44aaff', grey:'#557755',
};
const VERDICT_COL = { PASS:C.textBright, WARN:C.amber, FAIL:C.red, SKIP:C.grey };
// Wall seconds per simulated second of one test on one thread, before
// this machine has run any (then the bridge's speeds, measured on its last
// runs of this variant, take over): the shared builds on a recent desktop,
// Verilator with its C++ clocks. The NA has no KLR, so it runs 2-3 times
// faster under either simulator.
const WALL_PER_SIM_S = { '951': { vl: 6, iv: 40 }, na: { vl: 2.5, iv: 20 } };
const SIM_NAME = { vl: 'Verilator', iv: 'iverilog' };
// The manuals, kept with the simulator; a group's MANUAL button opens its
// section of Appendix A (the bridge names the manual and the anchor)
const DOCS_URL = 'https://github.com/whalenlg/944turbo_dme_klr/blob/main';

const fmtDur = s => {
  if (s == null || !isFinite(s)) return '—';
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, '0')} s`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor(s % 3600 / 60)).padStart(2, '0')} min`;
};
const fmtSim = s => (s >= 60 && s % 60 === 0 ? `${s / 60} min` : `${+s.toFixed(1)} s`);

// A test's settings for the tooltip on its name: the -D flags it is built
// with (a replay: its window arguments), one per line, as the bridge's
// GET /runall gives them (opts; the developer runners also print them to
// <test>.runner.log, which the lite package doesn't keep)
function optsTitle(t) {
  if (!t) return undefined;
  const lines = [];
  for (const a of t.opts ?? []) {
    if (a.startsWith('-') || !lines.length) lines.push(a);
    else lines[lines.length - 1] += ` ${a}`;
  }
  const replay = /^replay_/.test(t.name);
  const loop = replay ? 'log replay' : (t.opts ?? []).includes('-DCL_MODE') ? 'closed loop (files_cl)' : 'open loop (files)';
  return [`${t.name} · ${fmtSim(t.sim_s ?? 40)} simulated · ${loop}`, ...(lines.length ? lines : ['(no settings from the bridge: update 944turbo_dme_klr)'])].join('\n');
}
const pctOf = (d, t) => (t > 0 ? Math.min(100, (100 * d) / t) : 0);
// iv_disk_rates.json is in MiB (du); shown in decimal MB / GB, as Finder and Explorer show file sizes
const fmtSize = mb => {
  if (mb == null) return '—';
  const b = mb * 1048576;
  return b >= 1e9 ? `${(b / 1e9).toFixed(b >= 1e11 ? 0 : 1)} GB` : `${Math.round(b / 1e6)} MB`;
};

// The longest-first schedule run_tests.py and run_dashboard_parallel.sh
// use, over the tests' wall seconds: a run can't end before its longest
// test, and N workers share the rest
function estimateWall(walls, workers) {
  const w = Array(Math.max(1, workers)).fill(0);
  for (const l of [...walls].sort((a, b) => b - a)) {
    let i = 0;
    for (let k = 1; k < w.length; k++) if (w[k] < w[i]) i = k;
    w[i] += l;
  }
  return Math.max(...w);
}

function Bar({ pct, color = C.textBright, height = 8, label, title }) {
  return (
    <div title={title} style={{position:'relative',height,background:'#020602',border:`1px solid ${C.border2}`,
                               borderRadius:'2px',overflow:'hidden',flex:1,minWidth:'60px'}}>
      <div style={{width:`${pct}%`,height:'100%',background:color,opacity:.75,transition:'width .4s'}} />
      {label != null && <div style={{position:'absolute',inset:0,display:'flex',alignItems:'center',justifyContent:'center',
                                     fontSize:'10px',color:'#e8ffe8',textShadow:'0 0 3px #000,0 0 3px #000'}}>{label}</div>}
    </div>
  );
}

export default function RunAllPanel({ url, state, onClose, onAllCars, closeLabel }) {
  const { info, err, refresh } = state;
  const mode = info?.mode;
  const lite = mode === 'lite';
  // the 944 NA bridge (bridge.mjs --variant na): no KLR, so no KLR image,
  // no DME + KLR pairs, and its logs in tmp/dme_na/<DME image>
  // (the E30 bridge, --variant e30, goes by the same rules: tmp/dme_e30)
  // (and the 911 bridge, --variant 911: tmp/dme_911)
  const na = info?.variant === 'na' || info?.variant === 'e30' || info?.variant === '911';
  const vdir = info?.variant === 'e30' ? 'dme_e30' : info?.variant === '911' ? 'dme_911' : na ? 'dme_na' : 'dme_klr';
  const run = info?.run;
  const groups = useMemo(() => info?.groups ?? [], [info?.groups]);
  const allTests = useMemo(() => groups.flatMap(g => g.tests), [groups]);
  const lenOf = useMemo(() => Object.fromEntries(allTests.map(t => [t.name, t.sim_s])), [allTests]);
  const testOf = useMemo(() => Object.fromEntries(allTests.map(t => [t.name, t])), [allTests]);

  // ── Options ───────────────────────────────────────────────
  const [sel, setSel] = useState(null);             // Set of picked tests; null = all
  // (only tests the bridge lists now: a pick kept from before its list
  // changed, e.g. a renamed test or another variant's, is dropped)
  const picked = useMemo(() => {
    const known = new Set(allTests.map(t => t.name));
    return sel ? new Set([...sel].filter(n => known.has(n))) : known;
  }, [sel, allTests]);
  const [vl, setVl] = useState(true);
  const [iv, setIv] = useState(true);
  const [workers, setWorkers] = useState(null);
  const [perTest, setPerTest] = useState(false);
  const [debug, setDebug] = useState({});             // test → iverilog debug flags (step 4)
  const [page, setPage] = useState('regressions');   // or 'installer': the INSTALLER TESTS page
  const [pull, setPull] = useState(true);
  const [plot, setPlot] = useState(true);             // step 5's difference plots (off: --no-plot)
  const [interval, setIntervalMs] = useState(100);
  const [simMs, setSimMs] = useState('');
  // The ROM images every test runs on (the bridge's list; 1989 by default)
  const romInfo = info?.roms;
  const [rom, setRom] = useState(null);              // {dme, klr}: a custom pair; null = the ticked pair(s)
  const [pairs, setPairs] = useState(() => new Set(['89']));   // the named pairs ticked (developer install)
  // the 911's presets are its images: tick the default one when none of them is ticked
  useEffect(() => {
    const ps = (romInfo?.presets ?? []).filter(p => !p.custom && p.folder);
    if (!na || !ps.length || ps.some(p => pairs.has(p.folder))) return;
    const d = ps.find(p => p.dme === romInfo?.default?.dme) ?? ps[0];
    setPairs(new Set([d.folder]));
  }, [na, romInfo]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [open, setOpen] = useState({});              // group name → expanded
  const [showOut, setShowOut] = useState(false);
  const [fqs, setFqs] = useState(null);              // null = closed; {loading} | {text, at, ...} | {error}
  const [fqsRom, setFqsRom] = useState(null);        // the FQS analysis' ROM folder; null = the picked pair's
  const [variants, setVariants] = useState(false);    // the ROM VARIANTS view is open
  const pop = usePopouts();                            // the group reports' windows (REPORT_CATS), report_<cat> → window
  // the reports draw into their windows from here: close them with the panel
  useEffect(() => () => pop.closeAll(), [pop.closeAll]);   // eslint-disable-line react-hooks/exhaustive-deps
  const [busy, setBusy] = useState(null);
  const hostState = useRegressHosts(url, true);
  const [useHosts, setUseHosts] = useState(true);
  const remoteW = useHosts ? usableThreads(hostState.hosts) : 0;
  const ivOn = iv && !lite;
  // the picked tests with iverilog debug switches on (each its own build, always here)
  const DBG = [['DME_DEBUG', 'D', 'DME debug'], ['DME_DEEP_DEBUG', 'DD', 'DME deep debug'], ...(na ? [] : [['KLR_DEBUG', 'K', 'KLR debug']])];
  const dbgTests = ivOn ? Object.keys(debug).filter(t => picked.has(t)) : [];
  const toggleDbg = (t, f) => setDebug(d => {
    const cur = d[t] ?? [];
    const next = cur.includes(f) ? cur.filter(x => x !== f) : [...cur, f];
    const o = { ...d };
    if (next.length) o[t] = next; else delete o[t];
    return o;
  });
  // up to 75% of this machine's cores (the bridge cuts a count above
  // that: corecap.mjs), and that many to start
  const cpuN = info?.cpus > 0 ? info.cpus : 8;
  const maxW = Math.min(64, Math.max(1, Math.floor(cpuN * 3 / 4)));
  const w = Math.min(maxW, workers ?? maxW);

  const toggle = names => setSel(() => {
    const s = new Set(picked);
    const on = names.every(n => s.has(n));
    for (const n of names) on ? s.delete(n) : s.add(n);
    return s;
  });

  const nSims = (vl ? 1 : 0) + (ivOn ? 1 : 0);
  // The named ROM pairs ticked (developer install); a custom pair is one
  // (setups saved from the dashboard come as custom presets: a pair to pick, not a run_all.sh --roms pair)
  const presets = (romInfo?.presets ?? []).filter(p => !p.custom);
  const pairList = !lite && !rom ? presets.map(p => p.folder).filter(f => pairs.has(f)) : [];
  const nPairs = Math.max(1, pairList.length);
  const multi = pairList.length > 1;
  const pickedLens = [...picked].map(n => (lite && +simMs > 0 ? Math.min(+simMs / 1000, lenOf[n] ?? 40) : lenOf[n] ?? 40));
  // run_all.sh runs every suite (each simulator, each ROM pair) at the same
  // time, sharing the workers and the hosts' threads: a thread that frees up
  // starts the next waiting test of any suite, longest first in each
  const nSuites = Math.max(1, nSims) * nPairs;
  // each simulator's rate: its speed on this machine's last runs of this
  // variant when the bridge has one, else the typical one
  const simsOn = [vl && 'vl', ivOn && 'iv'].filter(Boolean);
  const wallRate = sim => {
    const v = info?.speeds?.[sim];
    return v > 0 ? { s: 1 / v, measured: true } : { s: WALL_PER_SIM_S[na ? 'na' : '951'][sim], measured: false };
  };
  const est = estimateWall((simsOn.length ? simsOn : ['vl']).flatMap(sim =>
    Array.from({ length: nPairs }, () => pickedLens.map(l => l * wallRate(sim).s)).flat()), w + remoteW);
  const rateText = simsOn.map(sim => {
    const r = wallRate(sim), v = r.s < 10 ? +r.s.toFixed(1) : Math.round(r.s);
    return `${v} s per simulated second${simsOn.length > 1 ? ` (${SIM_NAME[sim]})` : ''}${r.measured ? '' : ', typical'}`;
  }).join(' and ');
  const rateTitle = simsOn.some(sim => wallRate(sim).measured)
    ? 'Measured: each simulator\'s speed on the last runs here (the time-left estimate while a run goes uses the same)'
    : 'Typical speeds until this machine has run some tests; after a run the estimate uses the speeds it measured';
  const simTotal = pickedLens.reduce((a, b) => a + b, 0);

  // ── iverilog debug runs: the disk they take ───────────────
  // The bridge's ivDisk (dme_klr/iv_disk_rates.json, measured by
  // iv_disk_usage.sh): MB per simulated second for each combination of
  // the debug flags. A test's estimate is its length times that, plus its
  // own .vvp; "while running" adds the raw .log and VCD the longest W
  // tests hold at once before they are gzipped / turned into FST.
  // per test: its debug switches' rates, if iv_disk_rates.json has that combination
  const rateOf = n => (dbgTests.includes(n) ? info?.ivDisk?.configs?.[[...debug[n]].sort().join('+')] ?? null : null);
  const diskOf = n => { const r = rateOf(n); return r ? (lenOf[n] ?? 40) * r.kept_mb_per_sim_s + (r.build_mb ?? 0) : null; };
  const showDisk = dbgTests.length > 0 && !!info?.ivDisk;
  const diskTotal = nPairs * dbgTests.reduce((a, n) => a + (diskOf(n) ?? 0), 0);   // once per ROM pair
  const diskPeak = dbgTests.map(n => { const r = rateOf(n); return r ? (lenOf[n] ?? 40) * Math.max(0, r.peak_mb_per_sim_s - r.kept_mb_per_sim_s) : 0; })
    .sort((a, b) => b - a).slice(0, w).reduce((a, b) => a + b, 0);
  const diskTitle = n => {
    const r = rateOf(n);
    return r ? `iverilog output with --${[...debug[n]].sort().join(' --')}: about ${r.kept_mb_per_sim_s} MB kept per simulated second `
      + `(FST ${r.fst_mb_per_sim_s} MB/s), up to ${r.peak_mb_per_sim_s} MB/s on disk while it runs; `
      + `from iv_disk_usage.sh (${info.ivDisk.measured?.date ?? 'undated'})`
      : 'No measurement for this combination in dme_klr/iv_disk_rates.json (iv_disk_usage.sh --save-rates)';
  };
  const totalTitle = `iverilog debug output of the ${dbgTests.length} test(s) with D / DD / K on, kept after the run; `
    + `the second figure is the raw log and VCD the ${w} longest of them hold while running, before gzip / vcd2fst`;

  const active = !!run?.running;
  const runPairs = active ? run?.opts?.roms?.pairs : null;    // the run's own, while it goes
  const onePair = pairList.length === 1 ? presets.find(p => p.folder === pairList[0]) : null;
  const romSel = (active && !runPairs && run?.opts?.roms) || rom || onePair || romInfo?.default || { dme:'', klr:'' };
  const romPreset = romInfo?.presets?.find(p => p.dme === romSel.dme && p.klr === romSel.klr);
  // the picked pair's log folder, and the ones there are, for FQS ANALYSIS
  const pickFolder = na && !multi ? romStem(romSel.dme || '944NA_Rogue88_28pin.mem').replace(/[^A-Za-z0-9_.+-]/g, '_').replace(/^\./, '_')
    : multi ? pairList[0] : (romPreset?.folder ?? romFolder(romSel.dme, romSel.klr));
  const fqsFolder = fqsRom ?? pickFolder;
  const folders = [...new Set([pickFolder, ...(info?.romFolders ?? [])])];
  const noPair = !na && !lite && !!romInfo && !rom && !pairList.length;
  const start = async () => {
    setBusy('starting');
    const body = { workers: w, interval_ms: +interval || 100, tests: [...picked] };
    body.useHosts = useHosts;
    if (multi) body.pairs = pairList;
    else if (romInfo) body.roms = na ? { dme: romSel.dme } : { dme: romSel.dme, klr: romSel.klr };
    if (lite) { if (+simMs > 0) body.sim_ms = +simMs; }
    else Object.assign(body, { sims: [vl && 'verilator', ivOn && 'iverilog'].filter(Boolean),
                               // the installer tests run from their own page (INSTALLER TESTS), not as step 6
                               perTestBuild: perTest, installTests: [], macosTest: 'none',
                               pull, plot,
                               ...(ivOn && dbgTests.length ? { debug: Object.fromEntries(dbgTests.map(t => [t, debug[t]])) } : {}) });
    try {
      const r = await fetch(`${url}/runall/start`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(body) });
      if (!r.ok) alertLine(setBusy, `couldn't start: ${await r.text() || r.status}`);
      else setBusy(null);
    } catch (e) { alertLine(setBusy, `couldn't start: ${e.message}`); }
    refresh();
  };
  const loadFqs = async rom => {
    setFqs(f => ({ ...(f ?? {}), loading: true }));
    try {
      const r = await fetch(`${url}/runall/fqs?rom=${encodeURIComponent(rom ?? fqsFolder)}`);
      setFqs(r.ok ? await r.json() : { error: `${r.status} ${await r.text()}` });
    } catch (e) { setFqs({ error: e.message }); }
  };
  // ── Changing the run as it goes ───────────────────────────
  // threads: tests at a time here ('local') or on a regression host
  const setThreads = async (host, n) => {
    try {
      const r = await fetch(`${url}/runall/threads`, { method:'POST', headers:{'Content-Type':'application/json'},
                                                       body: JSON.stringify({ host, threads: n }) });
      if (!r.ok) alertLine(setBusy, `threads: ${await r.text() || r.status}`);
    } catch (e) { alertLine(setBusy, `threads: ${e.message}`); }
    refresh();
  };
  // A cancel can't be taken back, so its button asks once more: the first
  // click arms it (CONFIRM?) for a few seconds, the second cancels
  const [armed, setArmed] = useState(null);
  // the PLOT DIFFERENCES box: its ROM pair tab (null = the first) and a test group filter (null = all)
  const [plotTab, setPlotTab] = useState(null);
  const [plotGroup, setPlotGroup] = useState(null);
  const plotBox = useRef(null);
  const cancelQueued = async (key, scope) => {
    if (armed !== key) {
      setArmed(key);
      setTimeout(() => setArmed(a => (a === key ? null : a)), 4000);
      return;
    }
    setArmed(null);
    try {
      const r = await fetch(`${url}/runall/cancel`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(scope) });
      if (!r.ok) alertLine(setBusy, `cancel: ${await r.text() || r.status}`);
    } catch (e) { alertLine(setBusy, `cancel: ${e.message}`); }
    refresh();
  };
  // PAUSE / KEEP GOING / RESUME / DISCARD: a plain POST, its error on the line
  const runPost = async (what, label) => {
    setBusy(label);
    try {
      const r = await fetch(`${url}/runall/${what}`, { method:'POST' });
      if (!r.ok) alertLine(setBusy, `${what}: ${await r.text() || r.status}`);
      else setBusy(null);
    } catch (e) { alertLine(setBusy, `${what}: ${e.message}`); }
    refresh();
  };
  const stop = async () => {
    setBusy('stopping');
    try { await fetch(`${url}/runall/stop`, { method:'POST' }); } catch { /* the next poll says */ }
    setBusy(null);
    refresh();
  };

  // ── Styles ────────────────────────────────────────────────
  const box = {background:C.panelBg,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'10px',marginBottom:'10px'};
  const ttl = {color:C.textDim,fontSize:'9px',letterSpacing:'0.2em',textTransform:'uppercase',
               borderBottom:`1px solid ${C.border}`,paddingBottom:'4px',marginBottom:'8px',display:'flex',gap:'8px',alignItems:'baseline'};
  const btn = (v, dis) => ({padding:'6px 16px',background:v==='p'?'#0d4a0d':v==='r'?'#3a0d0d':C.panelBg,
                            border:`1px solid ${v==='p'?C.textBright:v==='r'?C.red:C.border}`,
                            color:dis?C.grey:v==='p'?C.textBright:v==='r'?C.red:C.textDim,fontFamily:'inherit',
                            fontSize:'11px',letterSpacing:'0.1em',cursor:dis?'default':'pointer',opacity:dis?.5:1});
  const lbl = dis => ({display:'flex',alignItems:'center',gap:'6px',color:dis?C.grey:C.textDim,opacity:dis?.55:1,
                       cursor:dis?'not-allowed':'pointer',fontSize:'11px'});
  const inp = {background:'#030803',border:`1px solid ${C.border2}`,color:C.textBright,fontFamily:'inherit',fontSize:'11px',padding:'3px 5px'};
  const locked = active;
  // ── Progress views ────────────────────────────────────────
  const suites = run?.suites ?? {};
  const suiteKeys = Object.keys(suites);
  const hasIv = suiteKeys.some(k => suites[k].sim === 'iv' || k === 'iv');
  const runMulti = (run?.roms?.length ?? 1) > 1;
  // "Verilator", or "Verilator · 86" when the run has several ROM pairs
  const suiteName = su => (runMulti && su?.rom ? `${su.label} · ${su.rom}` : su?.label ?? '');
  // step 5's plots, per ROM pair: run_all.sh's line for each pair (plotNotes) and the plots it made (diffs)
  const plotPairs = (() => {
    if (!run) return [];
    const notes = { ...(run.plotNotes ?? {}) };
    for (const r of Object.keys(run.diffs ?? {})) notes[r] ??= '';
    const step5 = run.steps?.find(s => s.n === 5);
    // a bridge from before plotNotes: say only what the run's diffs show, once step 5 is over
    if (!Object.keys(notes).length && run.opts?.plot && step5?.state === 'done' && !run.running)
      notes[run.rom] = 'nothing to plot, no test differed between iverilog and Verilator';
    // in the run's order of ROM pairs (89, 86, carpokes), not the keys' order
    const order = run.roms ?? [];
    const rank = r => (order.includes(r) ? order.indexOf(r) : order.length);
    return Object.entries(notes).sort(([a], [b]) => rank(a) - rank(b)).map(([rom, note]) => {
      const plots = run.diffs?.[rom] ?? {};
      return { rom, note, plots, n: Object.values(plots).reduce((a, l) => a + l.length, 0) };
    });
  })();
  const plotTabCur = plotPairs.find(p => p.rom === plotTab) ?? plotPairs[0];
  // a group's tests with a DME / KLR plot, in any ROM pair: {DME: [[rom, test]], KLR: [...]}
  const groupPlots = g => {
    const out = { DME: [], KLR: [] };
    for (const { rom, plots } of plotPairs)
      for (const t of g.tests) for (const ecu of plots[t.name] ?? []) out[ecu]?.push([rom, t.name]);
    return out;
  };
  const plotHref = (rom, test, ecu) =>
    `${url}/runall/diff?rom=${encodeURIComponent(rom)}&test=${encodeURIComponent(test)}&ecu=${ecu}&run=${run?.id}`;
  const plotIcon = (rom, test, ecu) => (
    <a key={ecu} href={plotHref(rom, test, ecu)} target="_blank" rel="noreferrer"
       title={`${test}${plotPairs.length > 1 ? ` (${rom})` : ''}: where its iverilog and Verilator ${ecu} values differ (${test}_${ecu}_diff.jpg)`}
       style={{padding:'0 4px',fontSize:'9px',lineHeight:'14px',border:`1px solid ${C.amber}`,color:C.amber,textDecoration:'none',whiteSpace:'nowrap'}}>
      ◪ {ecu}</a>
  );
  const testRow = (name, su) => {
    const t = su?.tests?.[name];
    const len = t?.len_s ?? lenOf[name] ?? 40;
    const p = t ? (t.state === 'done' ? 100 : t.state === 'cancelled' ? 0 : pctOf(t.t_s, len)) : 0;
    const col = t?.verdict ? VERDICT_COL[t.verdict] : t?.state === 'running' ? C.blue : C.grey;
    const state = !t ? '' : t.verdict ?? (t.state === 'running' ? `${fmtSim(t.t_s)} / ${fmtSim(len)}` : t.state);
    return (
      <div key={`${su?.label}-${su?.rom ?? ""}-${name}`} style={{display:'flex',alignItems:'center',gap:'8px',padding:'1px 0'}}
           title={t?.detail || undefined}>
        <span style={{width:runMulti ? '120px' : '72px',textAlign:'right',color:C.textDim,fontSize:'10px',whiteSpace:'nowrap'}}>{suiteKeys.length > 1 ? suiteName(su) : ''}</span>
        <Bar pct={p} color={col} height={10} label={`${Math.floor(p)}%`} />
        <span style={{width:'130px',textAlign:'left',color:col,fontSize:'10px',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{state}</span>
        <span style={{width:'110px',textAlign:'left',color:C.textDim,fontSize:'10px',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}
              title={t?.host ? `Ran on the regression host ${t.host}` : undefined}>{t?.host ? `@${t.host}` : ''}</span>
        {/* step 5's plots of where iverilog and Verilator differ (on the iverilog line) */}
        <span style={{width:'92px',display:'flex',gap:'3px',flexShrink:0}}>
          {/* a test not started yet: cancel it in this suite only (asks once more) */}
          {run?.running && run.cancels && t?.state === 'queued' && (() => {
            const key = `t:${su.sim}:${su.rom ?? ''}:${name}`;
            return (
              <button style={{...btn(armed === key ? 'r' : 's'),padding:'0 5px',fontSize:'9px',lineHeight:'14px',whiteSpace:'nowrap'}}
                title={`Cancel ${name}${suiteKeys.length > 1 ? ` in ${suiteName(su)} only` : ''}: it never starts`}
                onClick={() => cancelQueued(key, { sim: su.sim, rom: su.rom, tests: [name] })}>
                {armed === key ? 'CONFIRM?' : '✕ CANCEL'}</button>
            );
          })()}
          {(su?.sim === 'iv' || !hasIv) && (run?.diffs?.[su?.rom ?? run.rom]?.[name] ?? []).map(ecu => (
            <a key={ecu} href={`${url}/runall/diff?rom=${encodeURIComponent(su?.rom ?? run.rom)}&test=${encodeURIComponent(name)}&ecu=${ecu}&run=${run.id}`} target="_blank" rel="noreferrer"
               title={`${name}${runMulti ? ` (${su.rom})` : ''}: where its iverilog and Verilator ${ecu} values differ (${name}_${ecu}_diff.jpg, compare_sim_logs.py --plot)`}
               style={{padding:'0 4px',fontSize:'9px',lineHeight:'14px',border:`1px solid ${C.amber}`,color:C.amber,textDecoration:'none',whiteSpace:'nowrap'}}>
              ◪ {ecu}</a>
          ))}
        </span>
      </div>
    );
  };
  const groupProgress = g => {
    let d = 0, tot = 0;
    const v = { PASS:0, WARN:0, FAIL:0 };
    let inRun = false, pending = 0;
    for (const su of Object.values(suites)) for (const { name } of g.tests) {
      const t = su.tests[name];
      if (!t || t.state === 'cancelled') continue;
      inRun = true;
      if (t.state !== 'done') pending++;
      tot += t.len_s; d += t.state === 'done' ? t.len_s : t.t_s;
      if (v[t.verdict] != null) v[t.verdict]++;
    }
    return inRun ? { p: pctOf(d, tot), v, pending } : null;
  };

  // the run's tests not started yet: in a group (every suite), or in the suites of one simulator
  const queuedIn = (names, keep = () => true) => suiteKeys.filter(k => keep(suites[k]))
    .reduce((a, k) => a + names.filter(n => suites[k].tests[n]?.state === 'queued').length, 0);
  const queuedOf = keep => suiteKeys.filter(k => keep(suites[k])).reduce((a, k) => a + suites[k].counts.queued, 0);
  // tests running here (no host) and on each regression host
  const runningOn = host => suiteKeys.reduce((a, k) => a + Object.values(suites[k].tests)
    .filter(t => t.state === 'running' && (t.host ?? null) === host).length, 0);
  const cancelBtn = (key, scope, label, n, title) => (
    <button key={key} style={{...btn(armed === key ? 'r' : 's', !n),padding:'2px 8px',fontSize:'9px'}} disabled={!n}
      title={`${title}: ${n} test${n === 1 ? '' : 's'} not started yet never start; running ones end as they would have`}
      onClick={() => cancelQueued(key, scope)}>{armed === key ? `CONFIRM: CANCEL ${n}?` : `✕ ${label} (${n})`}</button>
  );
  const stepper = (host, n, min, max, name, title) => (
    <span key={host} style={{display:'inline-flex',alignItems:'center',gap:'4px',fontSize:'10px',color:C.textDim}} title={title}>
      {name}
      <button style={{...btn('s', n <= min),padding:'0 6px',fontSize:'11px',lineHeight:'14px'}} disabled={n <= min}
        onClick={() => setThreads(host, n - 1)}>−</button>
      <span style={{color:C.textBright,minWidth:'18px',textAlign:'center'}}>{n}</span>
      <button style={{...btn('s', n >= max),padding:'0 6px',fontSize:'11px',lineHeight:'14px'}} disabled={n >= max}
        onClick={() => setThreads(host, n + 1)}>+</button>
      <span style={{color:C.grey}}>({runningOn(host === 'local' ? null : host)} running)</span>
    </span>
  );

  const stepIcon = s => s.state === 'running' ? '◐' : s.state === 'done' ? '●' : s.state === 'skipped' ? '⊘' : s.state === 'stopped' ? '■' : s.state === 'paused' ? '❚❚' : '○';
  const overall = run ? (run.running ? Math.min(99.9, pctOf(run.done_s, run.total_s)) : run.exit === 0 ? 100 : pctOf(run.done_s, run.total_s)) : 0;
  const paused = !!run?.resumable;
  const runCol = !run ? C.grey : run.running ? (run.pause ? C.amber : C.blue) : paused ? C.amber : run.exit === 0 ? C.textBright : run.stopping ? C.amber : C.red;
  // PAUSE: a bridge that has it says run.pause; a developer run only up to its dashboard suites (steps 5-6 run to the end)
  const canPause = !!run?.running && 'pause' in run && !(run.mode === 'dev' && run.cur >= 5);
  const leftN = run ? suiteKeys.reduce((a, k) => a + suites[k].counts.queued, 0) : 0;
  const runningN = run ? suiteKeys.reduce((a, k) => a + suites[k].counts.running, 0) : 0;
  const totalElapsed = run ? run.elapsed_s + (run.prevElapsed_s ?? 0) : 0;

  // The INSTALLER TESTS page, in place of this one
  const ir = info?.installRun;
  if (page === 'installer') return <InstallTestsPanel url={url} state={state} onBack={() => setPage('regressions')} onClose={onClose} />;
  const irDone = (ir?.tests ?? []).filter(t => !['queued', 'running'].includes(t.state)).length;

  const fqsView = fqs && (<div style={{marginTop:'10px',borderTop:`1px solid ${C.border}`,paddingTop:'8px'}}>
    <div style={{display:'flex',alignItems:'center',gap:'10px',fontSize:'10px',color:C.textDim}}>
      <span style={{color:C.textBright,letterSpacing:'.15em',fontSize:'9px'}}>FQS ANALYSIS</span>
      <span>{fqs.loading ? 'running fqs_analysis.py…' : fqs.error ? <span style={{color:C.red}}>{fqs.error}</span>
        : `fqs_analysis.py on the ${fqs.rom ?? fqsFolder} logs as of ${new Date(fqs.at).toLocaleTimeString()}${fqs.exit ? ` (exit ${fqs.exit})` : ''}`}</span>
      <label style={{display:'flex',alignItems:'center',gap:'5px'}} title={na ? 'Whose logs: each DME image\'s runs are in its own folder, tmp/dme_na/<folder>' : 'Whose logs: each ROM pair\'s runs are in its own folder, tmp/dme_klr/<folder>'}>ROM folder
        <select value={fqsFolder} disabled={fqs.loading} style={{...inp,fontSize:'10px',padding:'1px 4px'}}
          onChange={e => { setFqsRom(e.target.value); loadFqs(e.target.value); }}>
          {folders.map(f => <option key={f} value={f}>{f}</option>)}
        </select></label>
      {active && <span style={{color:C.amber}}>a run is going: tests not done yet show their older logs or none</span>}
      <button style={{...btn('s', fqs.loading),marginLeft:'auto',padding:'2px 8px',fontSize:'9px'}} disabled={fqs.loading}
        onClick={() => loadFqs()}>REFRESH</button>
    </div>
    {fqs.text != null && <pre style={{background:'#030803',border:`1px solid ${C.border}`,color:'#00cc66',fontSize:'10px',padding:'8px',
                                      maxHeight:'480px',overflow:'auto',whiteSpace:'pre',lineHeight:1.35,margin:'6px 0 0'}}>{fqs.text}</pre>}
  </div>);

  // a group's report button, on its line: greyed while the run has its tests
  // still to finish; the report opens in a window of its own (popouts.js)
  const reportOf = g => REPORT_CATS.find(r => r.anchor === g.anchor);
  const winOf = r => pop.wins[`report_${r.cat}`];
  const openReport = r => {
    if (winOf(r)) { pop.close(`report_${r.cat}`); return; }
    if (pop.open(`report_${r.cat}`, `${r.label} REPORT — DME 951 regressions`, 1400, 900) && r.cat === 'fqs') loadFqs();
  };
  const reportView = cat => cat === 'fqs' ? fqsView
    : cat === 'region' ? <RegionCat url={url} folders={folders} active={active} btn={btn} inp={inp} />
    : <CategoryReport key={cat} url={url} cat={cat} folders={folders} active={active} btn={btn} inp={inp} />;

  return (
    <div style={{position:'fixed',inset:0,background:'#020502ee',zIndex:100,display:'flex',justifyContent:'center',overflow:'auto'}}>
      {/* the group reports, each in its window */}
      {!lite && REPORT_CATS.map(r => <Popout key={r.cat} entry={winOf(r)} title={`${r.label} REPORT`} sub={r.title} fitWidth>
        {reportView(r.cat)}</Popout>)}
      <div style={{background:C.bg,border:`1px solid #0d4a0d`,borderRadius:'4px',padding:'16px',width:'1100px',maxWidth:'96vw',
                   margin:'2vh 0',height:'fit-content',textAlign:'left',color:C.text}}>
        {/* ── Title ── */}
        <div style={{display:'flex',alignItems:'baseline',gap:'12px',borderBottom:'1px solid #0d4a0d',paddingBottom:'10px',marginBottom:'12px',whiteSpace:'nowrap'}}>
          <div style={{color:C.textBright,fontSize:'13px',fontFamily:"'Orbitron',monospace",letterSpacing:'0.08em'}}>▶ {info?.variant === 'e30' ? 'E30' : info?.variant === '911' ? '911' : na ? '944 NA' : '951'} RUN REGRESSIONS</div>
          {mode && <span style={{color:'#66ddaa',fontSize:'10px',whiteSpace:'normal'}}>
            {lite ? 'lite package · run_tests.py' : 'developer install · dme_klr/run_all.sh'} · {url}
          </span>}
          {onAllCars && <button style={{...btn('s'),marginLeft:'auto',padding:'3px 10px'}} onClick={onAllCars}
            title="Regressions for every car (951, 944 NA, E30 325i, 911) from one page, each on its own bridge, one run at a time">ALL CARS ▶</button>}
          {mode && <button style={{...btn('s'),marginLeft:onAllCars ? 0 : 'auto',padding:'3px 10px',
                                   ...(ir?.running ? {borderColor:C.blue,color:C.blue} : {})}}
            onClick={() => setPage('installer')}
            title="The OS installer tests (clean macOS / Windows VMs, an Arch container), on their own page">
            {ir?.running ? `◐ INSTALLER TESTS (${irDone}/${ir.tests.length})` : 'INSTALLER TESTS ▶'}</button>}
          <a style={{...btn('s'),marginLeft:mode ? 0 : 'auto',padding:'3px 10px',textDecoration:'none',display:'inline-block',lineHeight:'normal'}}
            href={`${DOCS_URL}/${info?.manual ?? 'docs/USER_MANUAL.md'}`} target="_blank" rel="noopener noreferrer"
            title={`Open the ${lite ? 'user' : 'developer'} manual in a new tab`}>MANUAL ↗</a>
          <a style={{...btn('s'),padding:'3px 10px',textDecoration:'none',display:'inline-block',lineHeight:'normal'}}
            href="?tutorials" target="_blank" rel="noopener noreferrer"
            title="Open the tutorial videos in a new tab">TUTORIAL VIDEOS ↗</a>
          <button style={{...btn('s'),padding:'3px 10px'}} onClick={onClose}
            title="Close; a run keeps going on the bridge">{closeLabel ?? 'CLOSE ✕'}</button>
        </div>
        {err && <div style={{...box,color:C.amber}}>{err}</div>}
        {info && !mode && <div style={{...box,color:C.amber}}>The bridge found neither dme_klr/run_all.sh nor run_tests.py next to it.</div>}

        {mode && <>
        {/* ── Options ── */}
        <div style={box}>
          <div style={ttl}>Options{locked && <span style={{color:C.amber,letterSpacing:0,textTransform:'none'}}>(fixed while a run is going)</span>}</div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(240px,1fr))',gap:'10px 18px'}}>
            {romInfo && <div style={{gridColumn:'1 / -1'}}>
              {/* the SETUP row first, as in the live ROM IMAGES row: LOAD SETUP picks its pair for the run */}
              <div style={{display:'flex',flexWrap:'wrap',gap:'6px',alignItems:'center',marginBottom:'6px'}}>
                <SetupPicker url={url} disabled={locked} start={romSel} reloadKey={info?.roms?.presets?.length} noKlr={na}
                  loadTitle={x => na ? `Run every test on ${x.dme} (DME)` : `Run every test on ${x.dme} (DME) + ${x.klr} (KLR)`}
                  onLoad={x => {
                    // the 911's two images are tickable presets too
                    const p = presets.find(y => y.dme === x.dme && (na || (y.klr ?? null) === (x.klr ?? null)));
                    if (na && !(p && !lite)) { setRom({ dme: x.dme, klr: null }); refresh?.(); return; }
                    if (p && !lite) { setRom(null); setPairs(new Set([p.folder])); } else setRom({ dme: x.dme, klr: x.klr });
                    refresh?.();
                  }} />
              </div>
              <div style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em',marginBottom:'4px'}}>ROM IMAGES (EVERY TEST)</div>
              {!lite && presets.length > 0 && <div style={{display:'flex',flexWrap:'wrap',gap:'4px 16px',alignItems:'center',marginBottom:'5px'}}>
                <span style={{color:C.textDim,fontSize:'10px'}} title={`Each test runs once per ticked ${na ? 'image' : 'pair'} and simulator (run_all.sh --roms), each in its own folder`}>{na ? 'DME images:' : 'ROM pairs:'}</span>
                {presets.map(p => {
                  const on = runPairs ? runPairs.includes(p.folder) : !rom && pairs.has(p.folder);
                  return (
                    <label key={p.folder} style={lbl(locked)} title={`${p.name}: DME ${p.dme}${p.klr ? `, KLR ${p.klr}` : ''} → tmp/${vdir}/${p.folder}`}>
                      <input type="checkbox" checked={on} disabled={locked} onChange={() => {
                        setRom(null);
                        setPairs(ps => { const n = new Set(rom ? [] : ps); n.has(p.folder) ? n.delete(p.folder) : n.add(p.folder); return n; });
                      }} />{p.folder} <span style={{color:C.textDim,fontSize:'10px'}}>({p.name.replace(/ \(.*\)$/, '')})</span>
                    </label>
                  );
                })}
                {(multi || runPairs?.length > 1) && <span style={{color:C.textDim,fontSize:'10px'}}>
                  each test runs {(runPairs ?? pairList).length * Math.max(1, nSims)} times ({(runPairs ?? pairList).length} {na ? 'images' : 'pairs'} × {Math.max(1, nSims)} simulator{nSims === 1 ? '' : 's'}), each in its own folder,
                  {' '}<code style={{color:C.text,background:'transparent',fontSize:'10px',padding:0}}>tmp/{vdir}/{'{'}{(runPairs ?? pairList).join(',')}{'}'}</code></span>}
                {!lite && !rom && !pairList.length && !runPairs && <span style={{color:C.amber,fontSize:'10px'}}>{na ? 'Tick an image, or pick one below.' : 'Tick a ROM pair, or pick one below.'}</span>}
              </div>}
              {!(multi || runPairs?.length > 1) && <div style={{display:'flex',flexWrap:'wrap',gap:'6px 14px',alignItems:'center'}}>
                {!na && <select value={romPreset ? romPreset.name : 'custom'} disabled={locked} style={inp}
                  title="A DME + KLR pair the developer scripts use (run89.sh, run86.sh, run_carpokes.sh), or any two images"
                  onChange={e => { const p = romInfo.presets.find(x => x.name === e.target.value);
                                   if (p?.custom) setRom({ dme: p.dme, klr: p.klr });
                                   else if (p) { setRom(null); setPairs(new Set([p.folder ?? romFolder(p.dme, p.klr)])); } }}>
                  {romInfo.presets.map(p => <option key={p.name} value={p.name}>{p.name}</option>)}
                  <option value="custom" disabled={!!romPreset}>custom pair</option>
                </select>}
                {(na ? ['dme'] : ['dme', 'klr']).map(cpu => (
                  <label key={cpu} style={lbl(locked)}>
                    <span style={{color:cpu === 'klr' ? C.blue : C.textBright}}>{cpu.toUpperCase()}</span>
                    <select value={romSel[cpu]} disabled={locked} style={inp}
                      onChange={e => { const n = { ...romSel, [cpu]: e.target.value };
                                       const p = presets.find(x => x.dme === n.dme && (na || x.klr === n.klr));
                                       if (p && !lite) { setRom(null); setPairs(new Set([p.folder])); } else setRom(n); }}>
                      {(romInfo.images[cpu] ?? []).map(i => (
                        <option key={i.name} value={i.name}>{i.name}{i.saved ? ' (edited)' : i.src === 'upload' ? ' (uploaded)' : ''}{i.name === romInfo.default[cpu] ? ' (default)' : ''}</option>
                      ))}
                    </select>
                  </label>
                ))}
                <span style={{color:C.textDim,fontSize:'10px'}}>{na ? `as DME_ROM_FILE (the ${info?.variant === 'e30' ? 'E30' : info?.variant === '911' ? '911' : '944 NA'}'s images: no KLR)` : 'as DME_ROM_FILE / KLR_ROM_FILE'}; the CPU regressions keep their own images.
                  The tests' logs go in this {na ? 'image' : 'pair'}'s folder, <code style={{color:C.text,background:'transparent',fontSize:'10px',padding:0}}>tmp/{vdir}/{pickFolder}</code></span>
              </div>}
            </div>}
            <div>
              <div style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em',marginBottom:'4px'}}>SIMULATOR</div>
              <label style={lbl(locked)}><input type="checkbox" checked={vl} disabled={locked} onChange={e=>setVl(e.target.checked)} />Verilator</label>
              <label style={lbl(locked || lite)} title={lite ? 'The lite package has only the prebuilt Verilator simulators' : 'run_all.sh steps 4 and 5'}>
                <input type="checkbox" checked={ivOn} disabled={locked || lite} onChange={e=>setIv(e.target.checked)} />iverilog
                {lite && <span style={{fontSize:'9px'}}>(not in the lite package)</span>}
              </label>
              {!lite && !(vl && ivOn) && <div style={{color:C.amber,fontSize:'10px',marginTop:'3px'}}>
                One simulator only: step 5 compares against the other's older logs</div>}
            </div>
            <div>
              <div style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em',marginBottom:'4px'}}>{lite ? 'TESTS AT A TIME (-j)' : 'WORKERS (THREADS)'}</div>
              <input type="number" min={1} max={maxW} value={w} disabled={locked} style={{...inp,width:'60px'}}
                onChange={e=>setWorkers(Math.min(maxW, Math.max(1, +e.target.value || 1)))} />
              <span style={{color:C.textDim,fontSize:'10px',marginLeft:'8px'}}>{info.cpus} CPUs here: 1 to {maxW} (75% of them)</span>
            </div>
            <div>
              <div style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em',marginBottom:'4px'}}>SNAPSHOT INTERVAL</div>
              <input type="number" min={1} value={interval} disabled={locked} style={{...inp,width:'60px'}}
                onChange={e=>setIntervalMs(e.target.value)} /> <span style={{color:C.textDim,fontSize:'10px'}}>simulated ms (DASH_INTERVAL_MS)</span>
            </div>
            <div>
              <div style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em',marginBottom:'4px',opacity:lite?.55:1}}>BUILD</div>
              <label style={lbl(locked || lite)} title={lite ? 'run_all.sh only' : 'Build every test on its own instead of one shared testbench'}>
                <input type="checkbox" checked={perTest && !lite} disabled={locked || lite} onChange={e=>setPerTest(e.target.checked)} />per-test build (--per-test-build)
              </label>
              <label style={lbl(locked || lite)} title={lite ? 'run_all.sh only' : 'git checkout main and git pull before the run; off runs the checkout as it is (--no-pull)'}>
                <input type="checkbox" checked={pull && !lite} disabled={locked || lite} onChange={e=>setPull(e.target.checked)} />update first (git checkout main + pull)
              </label>
            </div>
            <div>
              <div style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em',marginBottom:'4px',opacity:lite?.55:1}}>COMPARISON (STEP 5)</div>
              <label style={lbl(locked || lite)}
                title={lite ? 'run_all.sh only (the lite package has no iverilog to compare with)'
                  : 'Plot where each test\'s iverilog and Verilator logs differ (compare_sim_logs.py --plot; off: --no-plot). '
                    + 'A ◪ DME / ◪ KLR icon on the test\'s line opens its plot'}>
                <input type="checkbox" checked={plot && !lite} disabled={locked || lite} onChange={e=>setPlot(e.target.checked)} />Plot Differences
              </label>
            </div>
            <div>
              <div style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em',marginBottom:'4px',opacity:lite?1:.55}}>QUICK CHECK (LITE)</div>
              <input type="number" min={0} placeholder="full length" value={lite ? simMs : ''} disabled={locked || !lite}
                style={{...inp,width:'90px',opacity:lite?1:.55}} onChange={e=>setSimMs(e.target.value)}
                title={lite ? 'Stop every test at this many simulated ms (--sim-ms); verdicts assume the full length' : 'run_tests.py only'} />
              <span style={{color:C.textDim,fontSize:'10px',marginLeft:'6px',opacity:lite?1:.55}}>ms per test (--sim-ms)</span>
            </div>
          </div>
        </div>

        {/* ── Regression hosts: other machines that take some of the tests ── */}
        <div style={box}>
          <div style={ttl}>Regression hosts</div>
          <RegressHosts url={url} state={hostState} locked={locked} useHosts={useHosts} setUseHosts={setUseHosts} lite={lite} />
          <div style={{borderTop:`1px solid ${C.border}`,marginTop:'10px',paddingTop:'8px'}}>
            <div style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em',marginBottom:'6px'}}>TEST THE NETWORK RUN (INSTALL/TEST_REGRESS_HOSTS.SH)</div>
            <HostTest url={url} info={info} hosts={hostState.hosts?.hosts ?? []} runActive={active} refresh={refresh} />
          </div>
        </div>

        {/* ── Run controls + full-run progress ── */}
        <div style={box}>
          <div style={{display:'flex',alignItems:'center',gap:'12px',flexWrap:'wrap'}}>
            {!active && paused && <>
              <button style={btn('p', !!busy)} disabled={!!busy} onClick={() => runPost('resume', 'resuming')}
                title="Go on with the paused run: the same options and thread counts, only the tests not checked yet (on the software as it is now: after a git pull and a bridge restart, the new code); the earlier verdicts stay">
                {busy === 'resuming' ? 'RESUMING…' : `▶ RESUME (${leftN} test${leftN === 1 ? '' : 's'} left)`}</button>
              <button style={btn('s', !!busy)} disabled={!!busy} onClick={() => runPost('discard', 'discarding')}
                title="Forget the paused run (its logs stay); START runs the picked tests from the beginning">DISCARD</button>
            </>}
            {!active
              ? <button style={btn(paused ? 's' : 'p', !picked.size || !nSims || busy || noPair)} disabled={!picked.size || !nSims || !!busy || noPair} onClick={start}
                  title={paused ? 'A new run of the picked tests, from the beginning: the paused run is forgotten' : undefined}>
                  {busy === 'starting' ? 'STARTING…' : `▶ START ${paused ? 'NEW ' : ''}RUN (${picked.size} test${picked.size === 1 ? '' : 's'})`}</button>
              : <button style={btn('r', !!busy)} disabled={!!busy} onClick={stop}>{busy === 'stopping' || run.stopping ? 'STOPPING…' : '■ STOP RUN'}</button>}
            {active && run.pause === 'pausing'
              ? <button style={{...btn('s', !!busy),borderColor:C.amber,color:C.amber}} disabled={!!busy} onClick={() => runPost('unpause', 'unpausing')}
                  title="Take the pause back: the tests start again">▶ KEEP GOING</button>
              : canPause && <button style={{...btn('s', !!busy),borderColor:C.amber,color:C.amber}} disabled={!!busy} onClick={() => runPost('pause', 'pausing')}
                  title="Start no more tests: the running ones end as they would, then the run stops with the rest waiting. Then git pull, rebuild and restart the bridge if you like, and RESUME">❚❚ PAUSE</button>}
            {active && run.pause === 'pausing' && <span style={{color:C.amber,fontSize:'10px'}}>
              pausing: {runningN} running test{runningN === 1 ? '' : 's'} to finish, then it stops with {leftN} waiting</span>}
            {!active && paused && <span style={{color:C.amber,fontSize:'10px'}}>
              paused: git pull, rebuild and restart the bridge if you like, then RESUME</span>}
            {!active && <span style={{color:C.textDim,fontSize:'10px'}}>
              {fmtDur(simTotal)} simulated{nSims > 1 || multi ? ` per ${[nSims > 1 && 'simulator', multi && 'ROM pair'].filter(Boolean).join(' and ')}` : ''} · about {fmtDur(est)} at <span title={rateTitle}>{rateText}</span>
              {' '}with {w} at a time{remoteW ? ` here + ${remoteW} on regression hosts` : ''}
              {nSuites > 1 ? <> ({nSuites} suites at once, sharing them: a free one takes the next waiting test of any suite)</> : ''}{!lite ? ', plus the CPU regressions and comparison' : ''}
              {showDisk && <span style={{color:C.amber}} title={totalTitle}> · iverilog debug output ({dbgTests.length} test{dbgTests.length === 1 ? '' : 's'}):
                about {fmtSize(diskTotal)} on disk (+{fmtSize(diskPeak)} while running)</span>}</span>}
            {busy && busy !== 'starting' && busy !== 'stopping' && <span style={{color:C.red,fontSize:'10px'}}>{busy}</span>}
            {!lite && <button style={{...btn('s'),marginLeft:'auto',padding:'3px 10px',fontSize:'10px'}}
              title="Two or more ROM pairs' tests side by side, from the logs each pair's runs left in its folder: verdicts and the values that differ"
              onClick={() => setVariants(v => !v)}>{variants ? 'HIDE ROM VARIANTS' : 'ROM VARIANTS'}</button>}
          </div>
          {variants && <RomVariants url={url} folders={folders} pickFolder={pickFolder} active={active} btn={btn} inp={inp} />}
          {run && <div style={{marginTop:'10px'}}>
            <div style={{display:'flex',alignItems:'center',gap:'10px'}}>
              <span style={{width:'72px',textAlign:'right',color:C.textBright,fontSize:'10px',letterSpacing:'.1em'}}>FULL RUN</span>
              <Bar pct={overall} color={runCol} height={16} label={`${overall.toFixed(1)}%`}
                title="Simulated seconds done of every picked test's length, over all simulators" />
              <span style={{width:'210px',fontSize:'10px',color:runCol}}>
                {run.running ? `${fmtDur(totalElapsed)} so far${run.pause ? ' · pausing' : ` · ${run.eta_s != null ? `~${fmtDur(run.eta_s)} left` : 'estimating…'}`}`
                  : paused ? `paused after ${fmtDur(totalElapsed)} · ${leftN} test${leftN === 1 ? '' : 's'} left`
                  : `${run.stopping ? 'stopped' : run.exit === 0 ? 'finished' : `ended (exit ${run.exit})`} after ${fmtDur(totalElapsed)}`}
              </span>
            </div>
            <div style={{color:C.textDim,fontSize:'10px',margin:'4px 0 0 82px',whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}
                 title={run.command}>{run.command}</div>
            {run.opts?.hosts?.length > 0 && <div style={{color:C.textDim,fontSize:'10px',margin:'2px 0 0 82px'}}>
              also on: {run.opts.hosts.map(h => `${h.name} (${h.threads})`).join(' · ')}</div>}
            {/* While it runs: tests at a time per machine, and cancelling the tests not started yet */}
            {run.running && !run.threads && <div style={{color:C.amber,fontSize:'10px',margin:'8px 0 0 82px'}}>
              THREADS and CANCEL QUEUED need the updated bridge (944turbo_dme_klr): git pull, then restart dme_klr/live/bridge.mjs.
              A run the old bridge started can't be changed (restarting the bridge stops it).</div>}
            {run.running && run.threads && <div style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:'6px 16px',margin:'8px 0 0 82px'}}>
              <span style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em'}}
                title="Tests at a time on each machine, from the next test that starts; a test already running ends as it would have">THREADS</span>
              {stepper('local', run.threads.local, 1, run.threads.maxLocal, 'here',
                `Tests at a time on this machine (1 to ${run.threads.maxLocal})${suiteKeys.length > 1 ? ', shared by every suite' : ''}`)}
              {Object.entries(run.threads.hosts ?? {}).map(([id, n]) => stepper(id, n, 0, run.threads.maxHosts?.[id] ?? 64, id,
                `Tests at a time on the regression host ${id} (0: no more tests there)`))}
            </div>}
            {run.running && run.cancels && <div style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:'6px 8px',margin:'6px 0 0 82px'}}>
              <span style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em',marginRight:'8px'}}>CANCEL QUEUED</span>
              {suiteKeys.some(k => suites[k].sim === 'vl') && cancelBtn('vl', { sim:'vl' }, 'ALL VERILATOR', queuedOf(su => su.sim === 'vl'), 'Every Verilator suite')}
              {suiteKeys.some(k => suites[k].sim === 'iv') && cancelBtn('iv', { sim:'iv' }, 'ALL IVERILOG', queuedOf(su => su.sim === 'iv'), 'Every iverilog suite')}
              {suiteKeys.length > 1 && cancelBtn('all', {}, 'EVERYTHING', queuedOf(() => true), 'Every suite')}
              <span style={{color:C.grey,fontSize:'10px'}}>or a test group's, on its line below, or one test's, on its line{runMulti ? ", or one suite's, on its bar" : ''}</span>
            </div>}
            {/* The steps (run_all.sh's 1/6 … 6/6) */}
            <div style={{display:'flex',flexWrap:'wrap',gap:'4px 14px',margin:'8px 0 0 82px',fontSize:'10px'}}>
              {run.steps.map(s => (
                <span key={s.n} title={s.note || undefined}
                      style={{color:s.verdict ? VERDICT_COL[s.verdict] : s.state === 'running' ? C.blue : s.state === 'paused' ? C.amber : C.grey}}>
                  {stepIcon(s)} {run.steps.length > 1 ? `${s.n}/${run.steps.length} ` : ''}{s.label}
                  {s.verdict ? ` · ${s.verdict}` : s.state === 'skipped' ? ' · skipped' : s.state === 'paused' ? ' · paused' : ''}
                </span>
              ))}
            </div>
            {/* What step 5's Plot Differences did: a tab per ROM pair, its plots listed by test group */}
            {plotPairs.length > 0 && plotTabCur && (() => {
              const cur = plotTabCur;
              const tabBtn = (on, label, onClick, title) => (
                <button key={label} onClick={onClick} title={title}
                  style={{...btn(on ? 'p' : 's'),padding:'1px 8px',fontSize:'10px',letterSpacing:'.05em'}}>{label}</button>
              );
              // the plotted tests in Appendix A's groups (a test in none of them goes under "Other")
              const plotted = new Set(Object.keys(cur.plots));
              const byGroup = groups.map(g => [g.name, g.tests.map(t => t.name).filter(n => plotted.has(n))]);
              const inGroups = new Set(byGroup.flatMap(([, l]) => l));
              const other = [...plotted].filter(n => !inGroups.has(n)).sort();
              if (other.length) byGroup.push(['Other', other]);
              const shown = byGroup.filter(([name, l]) => l.length && (!plotGroup || name === plotGroup));
              return (
                <div ref={plotBox} style={{margin:'8px 0 0 82px',fontSize:'10px',color:C.textDim,border:`1px solid ${C.border}`,padding:'6px 8px'}}
                     title="run_all.sh step 5: compare_sim_logs.py --plot on each test whose iverilog and Verilator logs differ (DIFF or NOTE)">
                  <div style={{display:'flex',flexWrap:'wrap',alignItems:'center',gap:'4px 6px'}}>
                    <span style={{marginRight:'6px'}}><span style={{color:C.amber}}>◪</span> PLOT DIFFERENCES</span>
                    {plotPairs.length > 1 && plotPairs.map(p => tabBtn(p.rom === cur.rom, `${p.rom} · ${p.n}`,
                      () => setPlotTab(p.rom), `The ${p.rom} pair: ${p.n} plot(s)`))}
                    {plotGroup && <span style={{display:'inline-flex',alignItems:'center',gap:'4px',marginLeft:'6px'}}>
                      group: <span style={{color:C.textBright}}>{plotGroup}</span>
                      <button style={{...btn('s'),padding:'0 5px',fontSize:'9px'}} onClick={() => setPlotGroup(null)} title="Show every group's plots">✕ ALL GROUPS</button>
                    </span>}
                  </div>
                  <div style={{margin:'4px 0'}}>{plotPairs.length > 1 || cur.rom !== run.rom ? `${cur.rom}: ` : ''}{cur.note || `${cur.n} plot(s)`}</div>
                  {shown.length > 0 && <div style={{maxHeight:'240px',overflowY:'auto',display:'flex',flexDirection:'column',gap:'4px',paddingRight:'4px'}}>
                    {shown.map(([name, tests]) => (
                      <div key={name} style={{display:'flex',alignItems:'flex-start',gap:'8px'}}>
                        <span style={{width:'240px',flexShrink:0,color:C.textBright,cursor:'pointer',lineHeight:'16px'}}
                              title={`Only ${name}'s plots`} onClick={() => setPlotGroup(g => (g === name ? null : name))}>{name}
                          <span style={{color:C.textDim}}> · {tests.length}</span></span>
                        <div style={{display:'flex',flexWrap:'wrap',gap:'3px 10px'}}>
                          {tests.map(test => {
                            const inRun = suiteKeys.some(k => suites[k].tests?.[test]);
                            return (
                              <span key={test} style={{display:'inline-flex',alignItems:'center',gap:'3px',whiteSpace:'nowrap'}}>
                                <span style={{color:inRun ? C.text : C.textDim}}
                                      title={inRun ? undefined : `${test} wasn't in this run: step 5 compared its logs from an earlier run`}>
                                  {test}{inRun ? '' : ' (earlier run)'}</span>
                                {cur.plots[test].map(ecu => plotIcon(cur.rom, test, ecu))}
                              </span>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>}
                  {plotGroup && !shown.length && <div>No plots in {plotGroup} for {cur.rom}.</div>}
                </div>
              );
            })()}
            {/* One bar per dashboard suite */}
            {suiteKeys.map(k => {
              const su = suites[k];
              return (
                <div key={k} style={{display:'flex',alignItems:'center',gap:'10px',marginTop:'6px'}}>
                  <span style={{width:runMulti ? '120px' : '72px',textAlign:'right',color:C.textDim,fontSize:'10px',whiteSpace:'nowrap'}}>{suiteName(su)}</span>
                  <Bar pct={pctOf(su.done_s, su.total_s)} color={C.text} height={10} label={`${pctOf(su.done_s, su.total_s).toFixed(1)}%`} />
                  <span style={{width:'210px',fontSize:'10px',color:C.textDim}}>
                    {su.building ? 'building the testbench… · ' : ''}{su.counts.done}/{Object.keys(su.tests).length - (su.counts.cancelled ?? 0)} done
                    {su.counts.cancelled ? <span style={{color:C.grey}}> · {su.counts.cancelled} cancelled</span> : null}
                    {su.counts.running ? ` · ${su.counts.running} running` : ''}
                    {su.counts.PASS ? <span style={{color:VERDICT_COL.PASS}}> · {su.counts.PASS} PASS</span> : null}
                    {su.counts.WARN ? <span style={{color:VERDICT_COL.WARN}}> · {su.counts.WARN} WARN</span> : null}
                    {su.counts.FAIL ? <span style={{color:VERDICT_COL.FAIL}}> · {su.counts.FAIL} FAIL</span> : null}
                  </span>
                  {run.running && runMulti && <span style={{width:'150px'}}>
                    {cancelBtn(`su:${k}`, { sim: su.sim, rom: su.rom }, 'CANCEL', su.counts.queued, `${suiteName(su)}`)}</span>}
                </div>
              );
            })}
          </div>}
        </div>

        {/* ── Test groups (the manuals' Appendix A) ── */}
        <div style={box}>
          <div style={ttl}>
            Test groups <span style={{letterSpacing:0,textTransform:'none'}}>as in the manuals' Appendix A{!lite &&
              <> · {na ? 'D / DD on a test: its iverilog DME / DME deep' : 'D / DD / K on a test: its iverilog DME / DME deep / KLR'} debug output (large; that test runs here, built on its own)</>}</span>
            <span style={{marginLeft:'auto',display:'flex',gap:'6px'}}>
              <button style={{...btn('s', locked),padding:'2px 8px',fontSize:'9px'}} disabled={locked} onClick={()=>setSel(null)}>ALL</button>
              <button style={{...btn('s', locked),padding:'2px 8px',fontSize:'9px'}} disabled={locked} onClick={()=>setSel(new Set())}>NONE</button>
              <button style={{...btn('s'),padding:'2px 8px',fontSize:'9px'}}
                onClick={()=>setOpen(o => Object.values(o).some(Boolean) ? {} : Object.fromEntries(groups.map(g => [g.name, true])))}>
                {Object.values(open).some(Boolean) ? 'COLLAPSE' : 'EXPAND'}</button>
            </span>
          </div>
          {groups.map(g => {
            const names = g.tests.map(t => t.name);
            const n = names.filter(x => picked.has(x)).length;
            const gp = groupProgress(g);
            const isOpen = !!open[g.name];
            const sim = g.tests.reduce((a, t) => a + t.sim_s, 0);
            const gDbg = names.filter(x => dbgTests.includes(x));
            const gDisk = gDbg.reduce((a, x) => a + (diskOf(x) ?? 0), 0);
            const gPlots = groupPlots(g);
            const gr = reportOf(g);
            return (
              <div key={g.name} style={{borderTop:`1px solid ${C.border}`,padding:'4px 0'}}>
                <div style={{display:'flex',alignItems:'center',gap:'8px'}}>
                  <input type="checkbox" checked={n === names.length} disabled={locked}
                    ref={el => { if (el) el.indeterminate = n > 0 && n < names.length; }}
                    onChange={()=>toggle(names)} title="Pick or drop the whole group" />
                  <span style={{cursor:'pointer',color:C.textBright,width:'400px',flexShrink:0}} onClick={()=>setOpen(o => ({...o, [g.name]: !isOpen}))}>
                    {isOpen ? '▾' : '▸'} {g.name}
                    <span style={{color:C.textDim,fontSize:'10px'}}> · {n}/{names.length} tests · {fmtDur(sim)}</span>
                    {gDbg.length > 0 && <span style={{color:C.amber,fontSize:'10px'}} title={totalTitle}> · {gDbg.length} with iverilog debug
                      {showDisk ? ` · ~${fmtSize(gDisk)}` : ''}</span>}
                  </span>
                  {/* the group's step 5 plots: opens them in the PLOT DIFFERENCES box above */}
                  {Object.entries(gPlots).filter(([, l]) => l.length).map(([ecu, l]) => (
                    <button key={ecu} onClick={() => { setPlotGroup(g.name);
                                                       if (l.length && !l.some(([r]) => r === plotTabCur?.rom)) setPlotTab(l[0][0]);
                                                       plotBox.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); }}
                      title={`${new Set(l.map(([, t]) => t)).size} ${g.name} test(s) with a ${ecu} difference plot${plotPairs.length > 1
                        ? ` (${[...new Set(l.map(([r]) => r))].join(', ')})` : ''}: show them in PLOT DIFFERENCES`}
                      style={{background:'transparent',padding:'0 4px',fontSize:'9px',lineHeight:'14px',border:`1px solid ${C.amber}`,
                              color:C.amber,cursor:'pointer',fontFamily:'inherit',flexShrink:0,whiteSpace:'nowrap'}}>
                      ◪ {ecu} {new Set(l.map(([, t]) => t)).size}</button>
                  ))}
                  {g.anchor && <a href={`${DOCS_URL}/${info.manual ?? 'docs/USER_MANUAL.md'}#${g.anchor}`} target="_blank" rel="noopener noreferrer"
                     style={{...btn('s'),padding:'2px 8px',fontSize:'9px',textDecoration:'none',flexShrink:0,display:'inline-block',lineHeight:'normal'}}
                     title={`What the ${g.name} tests check: the ${lite ? 'user' : 'developer'} manual, Appendix A`}>MANUAL ↗</a>}
                  {run?.running && run.cancels && queuedIn(names) > 0 && cancelBtn(`g:${g.name}`, { tests: names }, 'CANCEL', queuedIn(names),
                    `The ${g.name} group${suiteKeys.length > 1 ? ', in every suite' : ''}`)}
                  {gp ? <>
                    <Bar pct={gp.p} color={gp.v.FAIL ? C.red : gp.v.WARN ? C.amber : C.text} height={10} label={`${Math.floor(gp.p)}%`} />
                    <span style={{width:'130px',fontSize:'10px',color:C.textDim}}>
                      {gp.v.PASS ? <span style={{color:VERDICT_COL.PASS}}>{gp.v.PASS} PASS </span> : null}
                      {gp.v.WARN ? <span style={{color:VERDICT_COL.WARN}}>{gp.v.WARN} WARN </span> : null}
                      {gp.v.FAIL ? <span style={{color:VERDICT_COL.FAIL}}>{gp.v.FAIL} FAIL</span> : null}
                    </span>
                  </> : <span style={{flex:1}} />}
                  {!lite && gr && <button disabled={!!gp?.pending}
                    title={gp?.pending ? `${gr.label}: once the run has finished this group's tests (${gp.pending} to go)` : gr.title}
                    style={{...btn('s', !!gp?.pending),padding:'2px 8px',fontSize:'9px',flexShrink:0,whiteSpace:'nowrap',
                            ...(gp?.pending ? { opacity:0.35, cursor:'default' } : {}),
                            ...(winOf(gr) ? { borderColor:C.textBright, color:C.textBright } : {})}}
                    onClick={() => openReport(gr)}>{winOf(gr) ? `CLOSE ${gr.label}` : `${gr.label} ↗`}</button>}
                </div>
                {isOpen && <div style={{margin:'4px 0 6px 22px'}}>
                  {g.tests.map(t => (
                    <div key={t.name} style={{display:'flex',alignItems:'flex-start',gap:'8px',padding:'1px 0'}}>
                      <label style={{...lbl(locked),width:'378px',flexShrink:0}}>
                        <input type="checkbox" checked={picked.has(t.name)} disabled={locked} onChange={()=>toggle([t.name])} />
                        <span style={{color:picked.has(t.name) ? C.text : C.grey}} title={optsTitle(t)}>{t.name}</span>
                        <span style={{color:C.textDim,fontSize:'10px',marginLeft:'auto'}}>{fmtSim(t.sim_s)}</span>
                      </label>
                      {!lite && <span style={{display:'flex',gap:'3px',flexShrink:0}}>
                        {DBG.map(([f, short, long]) => {
                          const on = ivOn && (debug[t.name] ?? []).includes(f);
                          const dis = locked || !ivOn || !picked.has(t.name);
                          return (
                            <button key={f} disabled={dis} onClick={()=>toggleDbg(t.name, f)}
                              title={!ivOn ? 'iverilog debug: tick iverilog first'
                                : `${long} (--${f}) for ${t.name} in the iverilog suite: built on its own, always on this machine; large dumps`}
                              style={{padding:'0 5px',fontSize:'9px',fontFamily:'inherit',lineHeight:'14px',cursor:dis?'default':'pointer',
                                      background:on ? '#2a1a00' : C.panelBg,border:`1px solid ${on ? C.amber : C.border}`,
                                      color:on ? C.amber : dis ? '#334433' : C.textDim}}>{short}</button>
                          );
                        })}
                      </span>}
                      {!lite && <span style={{width:'58px',flexShrink:0,textAlign:'right',color:C.amber,fontSize:'10px',lineHeight:'16px'}}
                        title={dbgTests.includes(t.name) ? diskTitle(t.name) : undefined}>
                        {dbgTests.includes(t.name) && info?.ivDisk ? (diskOf(t.name) != null ? `~${fmtSize(diskOf(t.name))}` : '?') : ''}</span>}
                      <div style={{flex:1,display:'flex',flexDirection:'column'}}>
                        {suiteKeys.filter(k => suites[k].tests[t.name]).map(k => testRow(t.name, suites[k]))}
                      </div>
                    </div>
                  ))}
                  {/* the Log replay group: add a recorded log as a replay test (developer install, 951) */}
                  {g.anchor === 'tests-log-replay' && info?.replayAdd &&
                    <ReplayAddButton url={url} presets={romInfo?.presets} locked={locked || !!run?.running} onAdded={() => refresh?.()} />}
                </div>}
              </div>
            );
          })}
        </div>

        {/* ── Running now, and the output ── */}
        {run && <div style={box}>
          <div style={ttl}>Running now</div>
          {suiteKeys.flatMap(k => Object.entries(suites[k].tests).filter(([, t]) => t.state === 'running').map(([name]) => (
            <div key={`${k}-${name}`} style={{display:'flex',alignItems:'center',gap:'8px'}}>
              <span style={{width:'400px',color:C.text,fontSize:'11px'}} title={optsTitle(testOf[name])}>{name}</span>
              <div style={{flex:1}}>{testRow(name, suites[k])}</div>
            </div>
          )))}
          {!suiteKeys.some(k => suites[k].counts.running) &&
            <div style={{color:C.textDim,fontSize:'10px'}}>{run.running ? 'No dashboard test running (another step, or the build)' : 'Nothing; the run has ended'}</div>}
          <div style={{marginTop:'8px'}}>
            <button style={{...btn('s'),padding:'2px 8px',fontSize:'9px'}} onClick={()=>setShowOut(v=>!v)}>
              {showOut ? 'HIDE OUTPUT' : 'SHOW OUTPUT'}</button>
          </div>
          {showOut && <pre style={{background:'#030803',border:`1px solid ${C.border}`,color:'#00cc66',fontSize:'10px',padding:'8px',
                                   maxHeight:'320px',overflow:'auto',whiteSpace:'pre-wrap',margin:'6px 0 0'}}>
            {run.out.join('\n')}</pre>}
        </div>}
        </>}
      </div>
    </div>
  );
}

// A start error shows for a few seconds in place of the busy state
function alertLine(setBusy, msg) {
  setBusy(msg);
  setTimeout(() => setBusy(b => (b === msg ? null : b)), 6000);
}

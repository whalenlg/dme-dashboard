import { useState, useMemo, useEffect } from "react";
import { useRunAll, useRegressHosts } from "./runAll.js";
import RegressHosts from "./RegressHosts.jsx";
import { CARS, defaultCarUrl, loadPrefs, savePrefs, FINAL } from "./allCars.js";

// ─────────────────────────────────────────────────────────────────
//  ALL CARS RUN REGRESSIONS: pick setups and tests for every car (951,
//  944 NA, BMW E30, 911) and run them one after another (allCars.js).
//  Each car's box reads its own bridge's GET /runall: the setups it can
//  run (its built-in ROM pairs / images, and saved setups) and its test
//  groups. A car whose bridge isn't running says so, with the commands
//  that build and start it, and its runs are skipped.
//  OPEN ▸ shows that car's own RUN REGRESSIONS page (its reports, plots,
//  thread counts and cancels), on top of this one.
// ─────────────────────────────────────────────────────────────────

const C = {
  bg:'#040a04', panelBg:'#060e06', border:'#0d2e0d', border2:'#1a3a1a',
  text:'#00e060', textDim:'#ccddcc', textBright:'#00ff80', amber:'#ffaa00', red:'#ff4444', blue:'#44aaff', grey:'#557755',
};
// wall seconds per simulated second on one thread before a bridge has measured its own (RunAllPanel's)
const WALL_PER_SIM_S = { '951': { vl: 6, iv: 40 }, na: { vl: 2.5, iv: 20 } };
const STATE_COL = { queued:C.grey, waiting:C.amber, starting:C.blue, running:C.blue, done:C.textBright, failed:C.red,
                    skipped:C.amber, stopped:C.amber, cancelled:C.grey, paused:C.amber };

const fmtDur = s => {
  if (s == null || !isFinite(s)) return '—';
  s = Math.max(0, Math.round(s));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  return `${Math.floor(s / 3600)} h ${String(Math.floor(s % 3600 / 60)).padStart(2, '0')} min`;
};

const box = {background:C.panelBg,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'10px',marginBottom:'10px'};
const ttl = {color:C.textDim,fontSize:'9px',letterSpacing:'0.2em',textTransform:'uppercase',
             borderBottom:`1px solid ${C.border}`,paddingBottom:'4px',marginBottom:'8px',display:'flex',gap:'8px',alignItems:'baseline'};
const btn = (v, dis) => ({padding:'6px 16px',background:v==='p'?'#0d4a0d':v==='r'?'#3a0d0d':C.panelBg,
                          border:`1px solid ${v==='p'?C.textBright:v==='r'?C.red:C.border}`,
                          color:dis?C.grey:v==='p'?C.textBright:v==='r'?C.red:C.textDim,fontFamily:'inherit',
                          fontSize:'11px',letterSpacing:'0.1em',cursor:dis?'default':'pointer',opacity:dis?.5:1});
const small = (v, dis) => ({...btn(v, dis),padding:'1px 8px',fontSize:'9px'});
const lbl = dis => ({display:'inline-flex',alignItems:'center',gap:'5px',color:dis?C.grey:C.textDim,opacity:dis?.55:1,
                     cursor:dis?'not-allowed':'pointer',fontSize:'11px'});
const inp = {background:'#030803',border:`1px solid ${C.border2}`,color:C.textBright,fontFamily:'inherit',fontSize:'11px',padding:'3px 5px'};
const code = {color:C.text,background:'#030803',fontSize:'10px',padding:'1px 4px'};

function Bar({ pct, color = C.textBright }) {
  return (
    <div style={{position:'relative',height:10,background:'#020602',border:`1px solid ${C.border2}`,borderRadius:'2px',overflow:'hidden',flex:1,minWidth:'60px'}}>
      <div style={{width:`${pct}%`,height:'100%',background:color,opacity:.75,transition:'width .4s'}} />
      <div style={{position:'absolute',inset:0,display:'flex',alignItems:'center',justifyContent:'center',
                   fontSize:'9px',color:'#e8ffe8',textShadow:'0 0 3px #000,0 0 3px #000'}}>{Math.floor(pct)}%</div>
    </div>
  );
}

// Which of a bridge's DME images are this car's (each bridge lists every
// image in bin_images/dme): the car's own chips by name, and its default
const CAR_IMAGES = { na: /^944NA/i, e30: /E30/i, '911': /911/i };

// The setups a car's bridge offers: its built-in ROM pairs / images
// (presets, several run side by side in one run: run_all.sh --roms), the
// setups saved from the dashboard (the 951's custom presets, the others'
// GET /setups: a run each), and, on a bridge with no built-in presets,
// each of the car's own DME images (a run each)
function setupsOf(info, car, saved) {
  const r = info?.roms;
  if (!r) return [];
  const presets = r.presets ?? [];
  const out = presets.filter(p => !p.custom).map(p => ({ key: `pair:${p.folder}`, name: p.name.replace(/ \(.*\)$/, ''), title: [p.dme, p.klr].filter(Boolean).join(' + '), pair: p.folder,
                                                          roms: { dme: p.dme, klr: p.klr } }));
  const add = (name, title, roms, extra = {}, setup = null) => {
    const key = `rom:${roms.dme}+${roms.klr ?? ''}`;
    const dup = out.find(x => x.key === key || (x.pair && x.title === title));
    if (!dup) { out.push({ key, name, title, roms, ...extra }); return; }
    // a saved setup on the same image(s) as one already listed is the same
    // run (the same log folder): named on that entry, so it isn't lost
    if (setup && !(dup.setups ?? []).includes(setup)) {
      dup.setups = [...(dup.setups ?? []), setup];
      dup.name = `${dup.name.replace(/ \(.*\)$/, '')} (${dup.setups.join(', ')})`;
      dup.title = `${dup.title.replace(/ · setups? .*$/, '')} · setup${dup.setups.length > 1 ? 's' : ''} ${dup.setups.join(', ')}: the same image${roms.klr ? 's' : ''}, the same run`;
    }
  };
  for (const p of presets.filter(p => p.custom)) add(p.name, [p.dme, p.klr].filter(Boolean).join(' + '), { dme: p.dme, klr: p.klr }, {}, p.name.replace(/ \(setup\)$/, ''));
  if (car.id !== '951') {
    const own = CAR_IMAGES[car.id];
    if (!presets.some(p => !p.custom))
      for (const i of r.images?.dme ?? [])
        if (i.name === r.default?.dme || own?.test(i.name))
          add(i.name.replace(/\.mem$/i, ''), i.name, { dme: i.name }, { isDefault: i.name === r.default?.dme });
    for (const x of saved ?? []) if (x.ok !== false && !x.builtin) add(`${x.name} (setup)`, x.dme, { dme: x.dme }, {}, x.name);
  } else if (!out.length && r.default?.dme) add('default pair', [r.default.dme, r.default.klr].filter(Boolean).join(' + '), { dme: r.default.dme, klr: r.default.klr }, { isDefault: true });
  return out;
}
const defaultSetups = list => {
  const d = list.find(s => s.pair) ?? list.find(s => s.isDefault) ?? list[0];
  return d ? [d.key] : [];
};

// One car: its bridge's state, setups and tests
function CarBox({ car, prefs, setPrefs, opts, locked, onOpen, report }) {
  const url = prefs.url || defaultCarUrl(car);
  const { info, err } = useRunAll(url, true);
  const groups = useMemo(() => info?.groups ?? [], [info?.groups]);
  const all = useMemo(() => groups.flatMap(g => g.tests), [groups]);
  // the saved setups of a car without a KLR (GET /setups: the 951's come in GET /runall)
  const [saved, setSaved] = useState(null);
  const ok = !!info?.mode;
  useEffect(() => {
    if (!ok || car.id === '951') return;
    let gone = false;
    // again whenever this window comes back to the front: a setup saved
    // in the car's own dashboard window then shows here
    const load = () => fetch(`${url}/setups`).then(r => (r.ok ? r.json() : [])).then(j => { if (!gone) setSaved(Array.isArray(j) ? j : []); }, () => {});
    load();
    window.addEventListener('focus', load);
    return () => { gone = true; window.removeEventListener('focus', load); };
  }, [ok, url, car.id]);
  const setups = useMemo(() => setupsOf(info, car, saved), [info, car, saved]);
  const [open, setOpen] = useState({});
  // the picks: tests (null = all) and setups (null = the default), kept per car
  const known = new Set(all.map(t => t.name));
  const picked = prefs.tests ? new Set(prefs.tests.filter(n => known.has(n))) : known;
  const setupKeys = (prefs.setups ?? defaultSetups(setups)).filter(k => setups.some(s => s.key === k));
  const up = p => setPrefs({ ...prefs, ...p });
  const toggleTests = names => {
    const s = new Set(picked);
    const on = names.every(n => s.has(n));
    for (const n of names) on ? s.delete(n) : s.add(n);
    up({ tests: s.size === known.size ? null : [...s] });
  };
  const toggleSetup = k => up({ setups: setupKeys.includes(k) ? setupKeys.filter(x => x !== k) : [...setupKeys, k] });

  const on = prefs.enabled !== false;
  const run = info?.run;
  const lite = info?.mode === 'lite';
  const noBridge = !!err && !info;
  const stale = !!err && !!info;
  const ready = !!info?.mode && !noBridge;
  const wrongCar = ready && (info.variant ?? '951') !== car.id;

  // the runs this car adds to the queue: one for its ticked built-in pairs (side by side), one per other setup
  // (the lite package runs one setup at a time: a run for each, built-in ones too)
  const chosen = setups.filter(s => setupKeys.includes(s.key));
  const pairs = lite ? [] : chosen.filter(s => s.pair);
  const singles = lite ? chosen : chosen.filter(s => !s.pair);
  const nRuns = (pairs.length ? 1 : 0) + singles.length;
  const nSims = lite ? 1 : (opts.vl ? 1 : 0) + (opts.iv ? 1 : 0);
  // a rough estimate: each picked test once per setup and simulator, shared by the workers
  const est = (() => {
    if (!ready || !picked.size || !chosen.length || !nSims) return null;
    const cpuN = info.cpus > 0 ? info.cpus : 8;
    const w = Math.min(opts.workers || 64, Math.max(1, Math.floor(cpuN * 3 / 4)));
    const typ = WALL_PER_SIM_S[car.id === '951' ? '951' : 'na'];
    const lens = all.filter(t => picked.has(t.name)).map(t => t.sim_s ?? 40);
    let tot = 0, longest = 0;
    for (const sim of lite ? ['vl'] : [opts.vl && 'vl', opts.iv && 'iv'].filter(Boolean)) {
      const rate = info.speeds?.[sim] > 0 ? 1 / info.speeds[sim] : typ[sim];
      for (const l of lens) { tot += l * rate * chosen.length; longest = Math.max(longest, l * rate); }
    }
    return Math.max(longest, tot / w);
  })();
  // hand the parent what RUN needs (and the estimate), each render
  useEffect(() => {
    report(car.id, { url, cpus: info?.cpus ?? null, ready: ready && !wrongCar, on, nRuns, est, picked: picked.size, total: known.size,
                     tests: [...picked], pairs, singles, lite });
  });

  const status = noBridge
    ? <span style={{color:C.amber}}>bridge not running</span>
    : !info ? <span style={{color:C.grey}}>connecting…</span>
    : !info.mode ? <span style={{color:C.red}}>no run_all.sh / run_tests.py next to the bridge</span>
    : wrongCar ? <span style={{color:C.red}}>this address is the {info.variant ?? '951'} bridge, not the {car.name}</span>
    : run?.running ? <span style={{color:C.blue}}>run going · {Math.floor(run.total_s > 0 ? 100 * run.done_s / run.total_s : 0)}%</span>
    : <span style={{color:C.textBright}}>ready{lite ? ' · lite package' : ''}{stale ? ' (not answering just now)' : ''}</span>;

  return (
    <div style={{...box,opacity:on ? 1 : .6}}>
      <div style={{display:'flex',alignItems:'center',gap:'10px',flexWrap:'wrap',marginBottom: on ? '8px' : 0}}>
        <label style={{...lbl(locked),fontSize:'13px',color:C.textBright,fontFamily:"'Orbitron',monospace",letterSpacing:'.06em'}}>
          <input type="checkbox" checked={on} disabled={locked} onChange={e => up({ enabled: e.target.checked })} />{car.name}</label>
        <input value={url} disabled={locked} style={{...inp,width:'170px',fontSize:'10px'}}
          title={`This car's bridge (default ${defaultCarUrl(car)}: ${car.start} in dme_klr/live)`}
          onChange={e => up({ url: e.target.value.trim().replace(/\/+$/, '') || null })} />
        <span style={{fontSize:'10px'}}>{status}</span>
        {on && ready && !wrongCar && <span style={{color:C.textDim,fontSize:'10px'}}>
          {picked.size}/{known.size} tests · {chosen.length} setup{chosen.length === 1 ? '' : 's'} · {nRuns} run{nRuns === 1 ? '' : 's'}{est != null ? ` · about ${fmtDur(est)}` : ''}</span>}
        <button style={{...small('s', !ready),marginLeft:'auto'}} disabled={!ready} onClick={() => onOpen(url)}
          title={`Open the ${car.name}'s own RUN REGRESSIONS page (reports, plots, threads, cancels)`}>OPEN ▸</button>
      </div>
      {on && noBridge && <div style={{color:C.textDim,fontSize:'10px',lineHeight:1.7}}>
        Nothing answers at {url}. In <code style={code}>dme_klr/live</code>: build it once with <code style={code}>{car.build}</code>,
        then start it with <code style={code}>{car.start}</code> (or every car at once: <code style={code}>./run_all_dme_models.sh</code>).
        Its runs are skipped until it answers.</div>}
      {on && ready && !wrongCar && <>
        <div style={{display:'flex',flexWrap:'wrap',gap:'4px 14px',alignItems:'center',marginBottom:'6px'}}>
          <span style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em'}}>SETUPS</span>
          {setups.map(s => (
            <label key={s.key} style={lbl(locked)} title={`${s.title}${s.pair ? ' · ticked built-in setups run side by side in one run' : ' · a run of its own'}`}>
              <input type="checkbox" checked={setupKeys.includes(s.key)} disabled={locked} onChange={() => toggleSetup(s.key)} />{s.name}</label>
          ))}
          {!setups.length && <span style={{color:C.grey,fontSize:'10px'}}>the bridge lists no images</span>}
          {!chosen.length && setups.length > 0 && <span style={{color:C.amber,fontSize:'10px'}}>tick a setup to run this car</span>}
        </div>
        <div style={{display:'flex',alignItems:'center',gap:'8px',marginBottom:'4px'}}>
          <span style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em'}}>TESTS</span>
          <button style={small('s', locked)} disabled={locked} onClick={() => up({ tests: null })}>ALL</button>
          <button style={small('s', locked)} disabled={locked} onClick={() => up({ tests: [] })}>NONE</button>
        </div>
        <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(250px,1fr))',gap:'2px 14px'}}>
          {groups.map(g => {
            const names = g.tests.map(t => t.name);
            const n = names.filter(x => picked.has(x)).length;
            const isOpen = !!open[g.name];
            return (
              <div key={g.name} style={{gridColumn: isOpen ? '1 / -1' : undefined}}>
                <div style={{display:'flex',alignItems:'center',gap:'5px'}}>
                  <span style={{cursor:'pointer',color:C.grey,width:'10px',fontSize:'10px'}} onClick={() => setOpen(o => ({ ...o, [g.name]: !isOpen }))}>{isOpen ? '▾' : '▸'}</span>
                  <label style={lbl(locked)}>
                    <input type="checkbox" checked={n === names.length && n > 0} disabled={locked}
                      ref={el => { if (el) el.indeterminate = n > 0 && n < names.length; }}
                      onChange={() => toggleTests(names)} />
                    {g.name} <span style={{color:C.grey,fontSize:'10px'}}>({n}/{names.length})</span></label>
                </div>
                {isOpen && <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(250px,1fr))',gap:'0 14px',padding:'2px 0 4px 26px'}}>
                  {g.tests.map(t => (
                    <label key={t.name} style={{...lbl(locked),fontSize:'10px'}} title={`${t.name} · ${t.sim_s ?? 40} s simulated`}>
                      <input type="checkbox" checked={picked.has(t.name)} disabled={locked} onChange={() => toggleTests([t.name])} />{t.name}</label>
                  ))}
                </div>}
              </div>
            );
          })}
        </div>
      </>}
    </div>
  );
}

export default function AllCarsPanel({ queue, onOpenCar, onBack, onClose }) {
  const [prefs, setPrefsAll] = useState(() => loadPrefs('cars', {}));
  const setPrefs = (id, p) => setPrefsAll(all => { const n = { ...all, [id]: p }; savePrefs('cars', n); return n; });
  const [opts, setOptsS] = useState(() => ({ vl: true, iv: true, workers: null, pull: true, plot: true, useHosts: true, ...loadPrefs('opts', {}) }));
  const setOpts = p => setOptsS(o => { const n = { ...o, ...p }; savePrefs('opts', n); return n; });
  const [cars, setCars] = useState({});        // car id → what its box reported
  const report = (id, r) => setCars(c => (JSON.stringify(c[id]) === JSON.stringify(r) ? c : { ...c, [id]: r }));
  const [msg, setMsg] = useState(null);

  // the hosts list, from the first car whose bridge is up (they all read the same file)
  const hostsCar = CARS.find(c => cars[c.id]?.ready);
  const hostsUrl = hostsCar ? cars[hostsCar.id].url : null;
  const hostState = useRegressHosts(hostsUrl, !!hostsUrl);
  // this machine's cores, from any bridge that's up (they all run here): threads go up to 75% of them
  const cpuN = CARS.map(c => cars[c.id]?.cpus).find(n => n > 0) ?? null;
  const maxW = cpuN ? Math.min(64, Math.max(1, Math.floor(cpuN * 3 / 4))) : 64;
  // the run going: its threads here, changed as it runs (POST /runall/threads, as on a car's own page)
  const setThreads = async (it, n) => {
    try {
      const r = await fetch(`${it.url}/runall/threads`, { method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify({ host: 'local', threads: n }) });
      setMsg(r.ok ? null : `threads: ${(await r.text()) || r.status}`);
    } catch (e) { setMsg(`threads: ${e.message}`); }
  };
  const active = queue.active;
  const locked = false;   // the picks only shape the next RUN; a queued run keeps what it was given
  // every answering bridge a lite package: no iverilog to offer (as its own page greys it out)
  const upCars = CARS.filter(c => cars[c.id]?.ready);
  const allLite = upCars.length > 0 && upCars.every(c => cars[c.id].lite);
  const sims = [opts.vl && 'verilator', opts.iv && !allLite && 'iverilog'].filter(Boolean);
  const runnable = CARS.filter(c => cars[c.id]?.on && cars[c.id]?.nRuns > 0 && cars[c.id]?.picked > 0);
  const notUp = CARS.filter(c => cars[c.id]?.on && !cars[c.id]?.ready);
  const totalEst = runnable.reduce((a, c) => a + (cars[c.id].ready ? cars[c.id].est ?? 0 : 0), 0);
  const totalRuns = runnable.reduce((a, c) => a + cars[c.id].nRuns, 0);

  const start = () => {
    if (!sims.length) return setMsg('tick a simulator');
    const items = [];
    let first = !queue.left;
    for (const c of runnable) {
      const r = cars[c.id];
      const base = { interval_ms: 100, tests: r.tests, useHosts: opts.useHosts, sims, perTestBuild: false, installTests: [],
                     macosTest: 'none', plot: opts.plot, ...(opts.workers ? { workers: opts.workers } : {}) };
      // run_all.sh's git pull: on the first run only (the others share the checkout)
      const pull = () => { const p = first && opts.pull; first = false; return p; };
      if (r.pairs.length) items.push({ car: c.id, carName: c.name, url: r.url, label: r.pairs.map(s => s.name).join(' + '),
                                       body: { ...base, pull: pull(), pairs: r.pairs.map(s => s.pair) } });
      for (const s of r.singles) items.push({ car: c.id, carName: c.name, url: r.url, label: s.name, body: { ...base, pull: pull(), roms: s.roms } });
    }
    if (!items.length) return setMsg('nothing picked: tick a car with a setup and tests');
    setMsg(null);
    queue.run(items);
  };

  return (
    <div style={{position:'fixed',inset:0,background:'#020502ee',zIndex:100,display:'flex',justifyContent:'center',overflow:'auto'}}>
      <div style={{background:C.bg,border:`1px solid #0d4a0d`,borderRadius:'4px',padding:'16px',width:'1100px',maxWidth:'96vw',
                   margin:'2vh 0',height:'fit-content',textAlign:'left',color:C.text}}>
        <div style={{display:'flex',alignItems:'baseline',gap:'12px',borderBottom:'1px solid #0d4a0d',paddingBottom:'10px',marginBottom:'12px'}}>
          <div style={{color:C.textBright,fontSize:'13px',fontFamily:"'Orbitron',monospace",letterSpacing:'0.08em'}}>▶ ALL CARS RUN REGRESSIONS</div>
          <span style={{color:'#66ddaa',fontSize:'10px'}}>every car's bridge · one run at a time</span>
          {onBack && <button style={{...btn('s'),marginLeft:'auto',padding:'3px 10px'}} onClick={onBack}
            title="Back to this bridge's own RUN REGRESSIONS page">◂ ONE CAR</button>}
          <button style={{...btn('s'),marginLeft:onBack ? 0 : 'auto',padding:'3px 10px'}} onClick={onClose}
            title="Close; the queue keeps going while this dashboard tab is open, and each run keeps going on its bridge">CLOSE ✕</button>
        </div>

        {/* ── Options, shared by every car's runs ── */}
        <div style={box}>
          <div style={ttl}>Options (every car)</div>
          <div style={{display:'flex',flexWrap:'wrap',gap:'8px 22px',alignItems:'center'}}>
            <span style={{color:C.textDim,fontSize:'9px',letterSpacing:'.15em'}}>SIMULATOR</span>
            <label style={lbl(false)}><input type="checkbox" checked={opts.vl} onChange={e => setOpts({ vl: e.target.checked })} />Verilator</label>
            <label style={lbl(allLite)} title="Not in the lite package (its runs use Verilator only)">
              <input type="checkbox" checked={opts.iv && !allLite} disabled={allLite} onChange={e => setOpts({ iv: e.target.checked })} />iverilog
              {allLite && <span style={{fontSize:'9px'}}> (not in the lite package)</span>}
            </label>
            <label style={lbl(false)} title={`Tests at a time on this machine in each run (as WORKERS on a car's own page): 1 to ${maxW}, 75% of its cores. The regression hosts' threads are set in their box below; a run's threads can be changed as it goes, on its line in the queue`}>
              THREADS HERE
              <input type="number" min={1} max={maxW} value={opts.workers ? Math.min(maxW, opts.workers) : maxW} style={{...inp,width:'55px'}}
                onChange={e => setOpts({ workers: +e.target.value > 0 ? Math.min(maxW, +e.target.value) : null })} />
              <span style={{color:C.grey,fontSize:'10px'}}>{cpuN ? `${cpuN} CPUs here: 1 to ${maxW}` : 'up to 75% of the cores'}</span></label>
            <label style={lbl(false)} title="git checkout main + git pull before the first run (the cars share one checkout, so only once)">
              <input type="checkbox" checked={opts.pull} onChange={e => setOpts({ pull: e.target.checked })} />git pull first</label>
            <label style={lbl(false)} title="Step 5's iverilog/Verilator difference plots (off: --no-plot)">
              <input type="checkbox" checked={opts.plot} onChange={e => setOpts({ plot: e.target.checked })} />difference plots</label>
          </div>
          {(!opts.vl || !opts.iv) && <div style={{color:C.amber,fontSize:'10px',marginTop:'5px'}}>One simulator only: step 5 compares against the other's older logs</div>}
        </div>

        {/* ── Regression hosts: one list on this machine, every car's bridge uses it ── */}
        <div style={box}>
          <div style={ttl}>Regression hosts (every car)
            {hostsCar && <span style={{letterSpacing:0,textTransform:'none',color:C.grey}}>through the {hostsCar.name} bridge · one list for every car on this machine</span>}</div>
          {hostsCar ? <RegressHosts url={hostsUrl} state={hostState} locked={false} useHosts={opts.useHosts}
                                    setUseHosts={v => setOpts({ useHosts: v })} lite={!!cars[hostsCar.id]?.lite} />
            : <div style={{color:C.grey,fontSize:'10px'}}>No car's bridge is running: start one to see and change the hosts.</div>}
        </div>

        {CARS.map(c => <CarBox key={c.id} car={c} prefs={prefs[c.id] ?? {}} setPrefs={p => setPrefs(c.id, p)} opts={opts} locked={locked}
                               onOpen={onOpenCar} report={report} />)}

        {/* ── Run, and the queue ── */}
        <div style={box}>
          <div style={ttl}>Queue{active && <span style={{color:C.blue,letterSpacing:0,textTransform:'none'}}>running · {queue.left} left</span>}</div>
          <div style={{display:'flex',alignItems:'center',gap:'10px',flexWrap:'wrap',marginBottom: queue.items.length ? '8px' : 0}}>
            <button style={btn('p', !totalRuns)} disabled={!totalRuns} onClick={start}
              title="Add the picked runs to the queue and start it: one run at a time, car by car">
              {active ? `▶ ADD ${totalRuns} RUN${totalRuns === 1 ? '' : 'S'}` : `▶ RUN ${totalRuns} RUN${totalRuns === 1 ? '' : 'S'}`}</button>
            {active && <button style={btn('r')} onClick={queue.stop} title="Stop the run going now; the queued ones never start">■ STOP ALL</button>}
            {!active && queue.left > 0 && <button style={btn('s')} onClick={queue.resume}>▶ CARRY ON ({queue.left})</button>}
            {queue.items.some(x => FINAL.has(x.state)) && <button style={small('s')} onClick={queue.clear}>CLEAR FINISHED</button>}
            <span style={{color:C.textDim,fontSize:'10px'}}>
              {totalRuns ? `${runnable.map(c => `${c.name} ${cars[c.id].nRuns}`).join(' · ')} · about ${fmtDur(totalEst)} in all` : 'nothing picked'}</span>
            {notUp.length > 0 && <span style={{color:C.amber,fontSize:'10px'}}>{notUp.map(c => c.name).join(', ')}: bridge not running, skipped</span>}
            {msg && <span style={{color:C.amber,fontSize:'10px'}}>{msg}</span>}
          </div>
          {queue.items.map(it => (
            <div key={it.id} style={{display:'flex',alignItems:'center',gap:'10px',padding:'2px 0',fontSize:'10px'}} title={it.note || undefined}>
              <span style={{width:'70px',color:C.textBright}}>{it.carName}</span>
              <span style={{width:'230px',color:C.textDim,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}} title={it.label}>{it.label}</span>
              <Bar pct={it.state === 'done' && it.exit === 0 ? 100 : it.pct ?? 0} color={STATE_COL[it.state]} />
              <span style={{width:'70px',color:STATE_COL[it.state]}}>{it.state}</span>
              <span style={{width:'150px',whiteSpace:'nowrap'}}>
                {it.counts && <><span style={{color:C.textBright}}>{it.counts.PASS} PASS</span> <span style={{color:C.amber}}>{it.counts.WARN} WARN</span> <span style={{color:C.red}}>{it.counts.FAIL} FAIL</span></>}</span>
              {it.state === 'running' && it.threads ? (
                <span style={{display:'inline-flex',alignItems:'center',gap:'4px',width:'210px',color:C.textDim}}
                      title={`Tests at a time on this machine in this run (1 to ${it.threads.maxLocal}); the next runs start with THREADS HERE`}>
                  threads here
                  <button style={small('s', it.threads.local <= 1)} disabled={it.threads.local <= 1} onClick={() => setThreads(it, it.threads.local - 1)}>−</button>
                  <span style={{color:C.textBright,minWidth:'16px',textAlign:'center'}}>{it.threads.local}</span>
                  <button style={small('s', it.threads.local >= it.threads.maxLocal)} disabled={it.threads.local >= it.threads.maxLocal} onClick={() => setThreads(it, it.threads.local + 1)}>+</button>
                  {it.note && <span style={{color:C.grey,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{it.note}</span>}
                </span>)
                : <span style={{width:'210px',color:C.grey,whiteSpace:'nowrap',overflow:'hidden',textOverflow:'ellipsis'}}>{it.note}</span>}
              <button style={small('s')} onClick={() => onOpenCar(it.url)} title="This car's own RUN REGRESSIONS page">OPEN ▸</button>
              {it.state === 'queued' && <button style={small('s')} onClick={() => queue.remove(it.id)} title="Take it out of the queue">✕</button>}
            </div>
          ))}
          <div style={{color:C.grey,fontSize:'10px',marginTop:'6px'}}>
            The queue moves on while this dashboard tab is open (closing this page is fine); the run going keeps going on its bridge either way.
          </div>
        </div>
      </div>
    </div>
  );
}

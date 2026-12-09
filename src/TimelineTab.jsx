import { useState, useMemo, memo, useContext } from "react";
import {
  ComposedChart, Line, Scatter, XAxis, YAxis, Tooltip,
  ResponsiveContainer, CartesianGrid, ReferenceLine,
  useXAxisScale, usePlotArea
} from "recharts";
import { thin, syncNearest, inRange } from "./thin.js";
import { CursorLine, CursorContext } from "./cursor.jsx";
import { useZoom, zoomHandlers, ZoomBox, DragArea, ZoomBar } from "./zoom.jsx";
import { prpmToRpm, ntcLinToC, battRawToV, memName } from "./memDefs.js";
import { MemSearch } from "./memSearch.jsx";
import { rpmAtFn } from "./rpmAt.js";
import { searchMaps, mapEntry } from "./mapSearch.js";

// ─────────────────────────────────────────────────────────────────
//  TIMELINE TAB
//  DME and KLR on one shared time axis. Zoom any chart (see zoom.jsx) to
//  zoom all of them, and the DME and KLR CHARTS tabs with them; click to
//  move the playback scrubber to that time. Default graphs: RPM, injector
//  pulse + fuel command, AFM, TPS, load, spark dwell (DME and KLR), ISV,
//  cycling valve duty, ADC raw, and the two memory pickers (vs time and vs
//  RPM). Any graph can add traces (built-in series, RAM bytes / bits, maps)
//  and remove all but its first; see GRAPHS.
//
//  Reads the combined dme_klr_dashboard_tb.v log:
//    DME: [DS] <ms>,<256hex iram>,<p1p2p3>,<ref_rpm>
//    KLR: [DS] <ms>,<256hex ram>,<p1p2>,<tach><klr_ign_out><full_load><ext_trigger><ext_ign>
//    DME: [PHASE] / KLR: [PHASE]  → vertical markers, IGN_OUT pulses
// ─────────────────────────────────────────────────────────────────

// Palette mirrors C in App.jsx
const C = {
  panelBg:'#060e06', panelBg2:'#0a150a', border:'#0d2e0d',
  textDim:'#ccddcc', textBright:'#00ff80', blue:'#44aaff',
};
const PICK_COLS = ['#ffcc44','#44aaff','#ff44aa','#66ff66','#cc66ff','#ff8844','#44cccc','#ff4444'];

// Raw ADC bytes as the firmware stores them. DS dumps can catch a
// muxed channel mid-scan, so short spikes here are sampling, not signal.
const ADCS = [
  {addr:0x10, name:'AFM',       col:'#44cccc'},
  {addr:0x11, name:'BATTERY',   col:'#ffcc44'},
  {addr:0x12, name:'AIR TEMP',  col:'#ff8844'},
  {addr:0x13, name:'COOLANT',   col:'#44aaff'},
  {addr:0x14, name:'ALTITUDE',  col:'#cc66ff'},
  {addr:0x16, name:'TPS',       col:'#66ff66'},
  {addr:0x17, name:'FUEL QUAL', col:'#ff44aa'},
];

// KLR [PHASE] lines that fire every revolution (or, for FULL_LOAD, repeat
// every ~40 ms in real logs) — plotted as data, not markers
const KLR_NOISY_PHASE = /IGN_OUT|Knock pulse|KNOCK_LOGIC|KNOCK_OUT|FULL_LOAD/i;
const MAX_MARKERS = 400;
const MAX_IGN_POINTS = 1500;
const DEFAULT_PICKS = [{src:'dme', addr:0x7D}, {src:'klr', addr:0x33}];
const PICKS_KEY = 'dme951.timeline.picks';
const RPM_PICKS_KEY = 'dme951.timeline.rpmPicks';
const DEFAULT_RPM_PICKS = [{src:'dme', addr:0x7D, unit:'raw'}];

// prpmToRpm (37h × 40 rpm),
// valid for prpm >= 3 once EngineSync (iram[21h].0) has been seen. The bit
// is latched here because real logs show it clearing again after sync
// (21h goes 0x13 → 0x70 at ~1.6 s in warm_idle_5s) while prpm stays valid.
const fwRpm = (ir, synced) => synced ? prpmToRpm(ir[0x37]) : null;
const hx = v => v.toString(16).toUpperCase().padStart(2, '0');
// A pick is a memory byte or bit { src, addr, bit?, unit? } or a map /
// table's lookup results { src, map: 'M27' | 'T10F4', unit? } (the
// [LKUP] lines, as on the MAPS tabs)
const pickKey = p => p.map ? `${p.src}_${p.map}` : `${p.src}_${hx(p.addr)}${p.bit != null ? `_${p.bit}` : ''}`;
const pickLabel = p => {
  if (p.map) {
    const e = mapEntry(p.src, p.map);
    return `${p.src.toUpperCase()} ${p.map[0] === 'T' && p.src === 'dme' ? 'table ' : ''}${e.tag}${e.name ? ` ${e.name}` : ''}`;
  }
  const n = memName(p.src, p.addr, p.bit);
  return `${p.src === 'dme' ? 'DME iram' : 'KLR ram'}[${hx(p.addr)}h]${p.bit != null ? `.${p.bit}` : ''}${n ? ` ${n}` : ''}`;
};

// Display units for a picked byte: the chart still plots the raw byte, the
// tooltip shows the converted value (and the raw byte beside it). Each
// conversion returns null where the byte has no meaning in that unit.
const UNITS = {
  raw:   { label: 'raw',             conv: null },
  adcV:  { label: 'V (ADC 0-5 V)',   conv: v => (v * 5 / 255).toFixed(2), unit: 'V',
           note: 'raw × 5/255: the voltage at the ADC input' },
  battV: { label: 'V (battery)',     conv: v => battRawToV(v).toFixed(1), unit: 'V',
           note: 'raw × 0.05263 + 2.132: the DME battery scale (iram 11h), as on the Overview tile' },
  degC:  { label: '°C (NTC)',        conv: v => ntcLinToC(v), unit: '°C',
           note: 'raw × 165/255 − 40: the DME NTC linearised scale (iram 12h/13h after linearisation)' },
  rpm:   { label: 'RPM (prpm)',      conv: v => prpmToRpm(v), unit: 'rpm',
           note: 'raw × 40: DME engine speed prpm (iram 37h), in units of 40 rpm; blank below 3' },
};
// Unit a newly added pick starts with, by what the byte is known to hold
const defaultUnit = (src, addr) =>
  src === 'dme' ? ({ 0x11: 'battV', 0x12: 'degC', 0x13: 'degC', 0x37: 'rpm' }[addr] ?? 'raw') : 'raw';

const fmtPick = (p, v) => {
  if (p.bit != null) return `${v}`;
  const u = UNITS[p.unit ?? 'raw'] ?? UNITS.raw;
  if (!u.conv) return `0x${hx(v)} (${v})`;
  const c = u.conv(v);
  return `${c ?? '--'} ${u.unit}  (0x${hx(v)})`;
};


// ── The graphs ─────────────────────────────────────────────────────
// Each graph draws a list of traces. A trace is a built-in series
// { b: key } (BUILTIN below) or a pick: a memory byte / bit or a map's
// lookups, as the MEMORY PICKER adds them. Every graph starts with its
// default traces and can take more of either kind; its first trace is
// fixed (no ✕), the others can be removed. The lists are saved in the
// browser (GRAPHS_KEY; the two memory graphs keep their own keys).
//
// unit: which y axis a trace goes on. The first trace's unit is the left
// axis, the next unit the right one; a third unit gets a hidden axis of its
// own (the tooltip still gives each value). klr: a KLR series, hidden on
// the 944 NA, as are KLR picks and the graphs marked klr.
const BUILTIN = {
  rpm:       { label: 'RPM stimulus (ref sensor)',     col: '#00ff80', unit: 'rpm' },
  fwRpm:     { label: 'RPM firmware prpm (37h)',       col: '#ffaa00', unit: 'rpm', dash: true },
  inj:       { label: 'injector pulse',                col: '#aaffaa', unit: 'ms' },
  fuel:      { label: 'fuel command 4A:4B',            col: '#66ff66', unit: 'ms', dash: true },
  afm:       { label: 'AFM 10h',                       col: '#44cccc', unit: 'byte' },
  tps:       { label: 'TPS 16h',                       col: '#66ff66', unit: 'byte' },
  loadIdx:   { label: 'load 49h',                      col: '#88ccff', unit: 'byte' },
  dwell:     { label: 'DME dwell 2Fh',                 col: '#ff8844', unit: 'ms' },
  ignPulse:  { label: 'KLR IGN_OUT pulse',             col: '#ffcc44', unit: 'ms', scatter: true },
  isv:       { label: 'ISV 7Fh',                       col: '#ff44aa', unit: 'byte' },
  cvDuty:    { label: 'cycling valve duty (KLR 41h)',  col: '#ffaa00', unit: 'pct', klr: true },
  timingAdv: { label: 'advance 31h+57h',               col: '#ff4444', unit: 'deg' },
  icv:       { label: 'ICV duty 41:40 / 45:44',        col: '#ff77cc', unit: 'pct' },
  coolant:   { label: 'coolant',                       col: '#44aaff', unit: 'degC' },
  klr52:     { label: 'KLR MAP ram[52h]',              col: '#44aaff', unit: 'byte', klr: true },
  klr33:     { label: 'KLR DTC ram[33h]',              col: '#ff4444', unit: 'byte', klr: true },
  fullLoad:  { label: 'KLR full_load pin',             col: '#66ff66', unit: 'bit', klr: true, step: true },
  ...Object.fromEntries(ADCS.flatMap(a => [
    [`in_${hx(a.addr)}`,  { label: `ADC ${a.name} ch${a.addr - 0x10}`, col: a.col, unit: 'byte' }],
    [`adc_${hx(a.addr)}`, { label: `${a.name} ${hx(a.addr)}h (RAM copy)`, col: a.col, unit: 'byte' }],
  ])),
};
// y axis per unit: domain, tick text, tooltip suffix
const AXES = {
  rpm:  { dom: [0, 'auto'], sfx: ' rpm' },
  ms:   { dom: [0, 'auto'], sfx: ' ms' },
  byte: { dom: [0, 255], ticks: [0, 64, 128, 192, 255] },
  bit:  { dom: [0, 1], ticks: [0, 1] },
  pct:  { dom: [0, 100], sfx: ' %' },
  deg:  { dom: [0, 'auto'], sfx: ' °BTDC' },
  degC: { dom: ['auto', 'auto'], sfx: ' °C' },
};

const b = k => ({ b: k });
const ADC_IN = ADCS.map(a => b(`in_${hx(a.addr)}`));
// The default graphs, top to bottom. picks: a memory graph (its traces
// start as the saved picks); xRpm: plotted against engine speed
const GRAPHS = [
  { id: 'rpm',   title: 'ENGINE SPEED (RPM)',               traces: [b('rpm'), b('fwRpm')], h: 130 },
  { id: 'fuel',  title: 'INJECTOR PULSE + FUEL COMMAND',    traces: [b('inj'), b('fuel')], h: 130 },
  { id: 'afm',   title: 'AFM',                              traces: [b('afm')], h: 110 },
  { id: 'tps',   title: 'TPS',                              traces: [b('tps')], h: 110 },
  { id: 'load',  title: 'LOAD',                             traces: [b('loadIdx')], h: 110 },
  { id: 'dwell', title: 'SPARK DWELL',                      traces: [b('dwell'), b('ignPulse')], h: 130 },
  { id: 'isv',   title: 'ISV',                              traces: [b('isv')], h: 110 },
  { id: 'cv',    title: 'CYCLING VALVE DUTY CYCLE',         traces: [b('cvDuty')], h: 110, klr: true },
  { id: 'adc',   title: 'ADC RAW (ADC inputs)',             traces: ADC_IN, h: 170 },
  { id: 'picks', title: 'MEMORY PICKER',                    picks: PICKS_KEY, dflt: DEFAULT_PICKS, h: 170 },
  { id: 'rpmPicks', title: 'MEMORY vs RPM',                 picks: RPM_PICKS_KEY, dflt: DEFAULT_RPM_PICKS, h: 220, xRpm: true },
];
const GRAPHS_KEY = 'dme951.timeline.graphs';

const traceKey = t => t.b ?? pickKey(t);
const isKlrTrace = t => t.b ? !!BUILTIN[t.b]?.klr : t.src === 'klr';
const traceUnit = t => t.b ? BUILTIN[t.b]?.unit ?? 'byte' : t.bit != null ? 'bit' : 'byte';
const sameTrace = (a, c) => traceKey(a) === traceKey(c);

// Saved trace lists: { graph id: [trace] }, unknown built-ins dropped; a
// built-in graph always starts with its default first trace
function loadGraphs() {
  const out = {};
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(GRAPHS_KEY)) ?? {}; } catch { /* storage unavailable */ }
  for (const g of GRAPHS) {
    if (g.picks) { out[g.id] = loadPicks(g.picks, g.dflt); continue; }
    const s = Array.isArray(saved[g.id]) ? saved[g.id].filter(t => t && (t.b ? BUILTIN[t.b] : t.src)) : null;
    out[g.id] = s?.length && sameTrace(s[0], g.traces[0]) ? s : g.traces;
  }
  return out;
}
function saveGraphs(all) {
  const plain = {};
  for (const g of GRAPHS) {
    if (g.picks) savePicks(all[g.id], g.picks);
    else plain[g.id] = all[g.id];
  }
  try { localStorage.setItem(GRAPHS_KEY, JSON.stringify(plain)); } catch { /* storage unavailable */ }
}

function seriesLabel(k, traces = []) {
  if (BUILTIN[k]) return BUILTIN[k].label;
  const p = traces.find(q => !q.b && pickKey(q) === k);
  return p ? pickLabel(p) : k;
}
// A value as the tooltip shows it
function fmtValue(k, v, traces) {
  const p = traces.find(q => !q.b && pickKey(q) === k);
  if (p) return fmtPick(p, v);
  const u = BUILTIN[k]?.unit;
  if (u === 'byte') return `0x${hx(v)} (${v})`;
  return `${v}${AXES[u]?.sfx ?? ''}`;
}

// Compact synced tooltip; also lists any PHASE markers within ±60 ms
function TipBox({ active, payload, label, markers, traces = [] }) {
  if (!active || label == null) return null;
  const near = markers.filter(m => Math.abs(m.t - label) <= 60);
  return (
    <div style={{background:'#060e06ee',border:`1px solid ${C.border}`,padding:'4px 7px',fontSize:'10px',lineHeight:1.35}}>
      <div style={{color:C.textBright}}>t={label} ms</div>
      {(payload ?? []).filter(e => e.dataKey !== 't' && e.value != null).map(e => (
        <div key={e.dataKey} style={{color:e.color ?? e.stroke}}>
          {e.name}: {fmtValue(e.dataKey, e.value, traces)}
        </div>
      ))}
      {near.map((m, i) => <div key={i} style={{color:m.col}}>▸ {m.t} ms {m.msg}</div>)}
    </div>
  );
}

// MEMORY vs RPM tooltip: the engine speed, the sample's time, and each
// picked byte at that sample in its chosen unit
function RpmTipBox({ active, payload, label, picks }) {
  if (!active || label == null) return null;
  const row = payload?.[0]?.payload;
  return (
    <div style={{background:'#060e06ee',border:`1px solid ${C.border}`,padding:'4px 7px',fontSize:'10px',lineHeight:1.35}}>
      <div style={{color:C.textBright}}>{Math.round(label)} rpm{row?.t != null && <span style={{color:C.textDim}}> · t={row.t} ms</span>}</div>
      {(payload ?? []).filter(e => e.value != null).map(e => {
        const p = picks.find(q => pickKey(q) === e.dataKey);
        return <div key={e.dataKey} style={{color:e.color ?? e.fill}}>{e.name}: {p ? fmtPick(p, e.value) : e.value}</div>;
      })}
    </div>
  );
}

// The playback cursor on the MEMORY vs RPM chart: a line at the engine
// speed at the scrubber time
function RpmCursor({ rpmAt, ...props }) {
  const t = useContext(CursorContext);
  const r = t == null ? null : rpmAt(t);
  return r > 0 ? <ReferenceLine yAxisId="l" x={r} {...props} /> : null;
}

function loadPicks(key = PICKS_KEY, dflt = DEFAULT_PICKS) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    if (Array.isArray(v)) return v;
  } catch { /* storage unavailable */ }
  return dflt;
}
function savePicks(p, key = PICKS_KEY) {
  try { localStorage.setItem(key, JSON.stringify(p)); } catch { /* storage unavailable */ }
}

// A graph's title row: its traces' chips (unit selector for a picked byte,
// ✕ on all but the first) and the controls to add a trace: a built-in
// series, a DME / KLR byte or bit, or a map / table.
// traces / setTraces: the graph's (shown) list; chip: the legend chip that
// toggles a series; colOf: a trace's colour; builtins: the built-in series
// this graph can add (none on MEMORY vs RPM); onReset: back to the defaults.
function TraceBar({ title, traces, setTraces, hasKlr, chip, colOf, inp, btn, lookups, klrLookups, builtins, onReset }) {
  const [src, setSrc] = useState(builtins.length ? 'builtin' : 'dme');   // builtin, dme, klr, or dmeMap / klrMap
  const [addr, setAddr] = useState('');     // search text: hex address or name
  const [bit, setBit] = useState('');
  const [bk, setBk] = useState('');         // the built-in series to add
  const push = t => { if (!traces.some(q => sameTrace(q, t))) setTraces([...traces, t]); };
  const addAt = (a, bt) => {
    if (isNaN(a) || a < 0 || a > 0x7F || (bt != null && (isNaN(bt) || bt < 0 || bt > 7))) return;
    setAddr(''); setBit('');
    push({ src, addr: a, ...(bt != null ? { bit: bt } : { unit: defaultUnit(src, a) }) });
  };
  // ADD / Enter: the text as a hex address (Enter on a highlighted search match picks that)
  const bitIn = () => bit === '' ? null : parseInt(bit, 10);
  const add = () => addAt(parseInt(addr.replace(/^0x/i, '').replace(/h$/i, ''), 16), bitIn());
  const pickMatch = (m, byKey) => addAt(m.addr, (byKey ? bitIn() : null) ?? m.bit ?? null);
  // Maps and tables
  const mapSrc = src === 'dmeMap' ? 'dme' : src === 'klrMap' ? 'klr' : null;
  const logged = mapSrc === 'klr' ? klrLookups : lookups;
  // (not memoized: the lookups object gains maps in place while live)
  const search = mapSrc ? q => searchMaps(mapSrc, q, Object.keys(logged ?? {})) : undefined;
  const addMap = m => { setAddr(''); if (m) push({ src: mapSrc, map: m.id, unit: 'raw' }); };
  // Built-ins not already on the graph
  const free = builtins.filter(k => !traces.some(t => t.b === k));
  const addBuiltin = () => { const k = free.includes(bk) ? bk : free[0]; if (k) { push({ b: k }); setBk(''); } };
  const remove = k => setTraces(traces.filter(t => traceKey(t) !== k));
  const setUnit = (k, unit) => setTraces(traces.map(t => traceKey(t) === k ? { ...t, unit } : t));
  const xs = {cursor:'pointer',color:'#886666'};
  return (<>
    {title}
    {traces.map((t, i) => {
      const k = traceKey(t);
      return (
        <span key={k} style={{display:'inline-flex',gap:'4px',alignItems:'center'}}>
          {chip(k, seriesLabel(k, traces), colOf(t))}
          {!t.b && t.bit == null &&
            <select value={t.unit ?? 'raw'} onChange={e => setUnit(k, e.target.value)}
                    title={`Tooltip unit${UNITS[t.unit]?.note ? ` — ${UNITS[t.unit].note}` : ''}`}
                    style={{...inp,padding:'1px 2px',fontSize:'9px',textTransform:'none',letterSpacing:0}}>
              {Object.entries(UNITS).map(([u, d]) => <option key={u} value={u}>{d.label}</option>)}
            </select>}
          {i > 0
            ? <span onClick={() => remove(k)} style={xs} title="Remove from this graph">✕</span>
            : traces.length > 1 && <span style={{color:'#335533'}} title="The graph's first trace stays">●</span>}
        </span>
      );
    })}
    <span style={{display:'inline-flex',gap:'4px',alignItems:'center',marginLeft:'auto',textTransform:'none',letterSpacing:0}}>
      <select value={src} onChange={e => { setSrc(e.target.value); setAddr(''); }} style={inp} title="What to add to this graph">
        {builtins.length > 0 && <option value="builtin">built-in</option>}
        <option value="dme">DME iram</option>
        {hasKlr && <option value="klr">KLR ram</option>}
        <option value="dmeMap">DME map / table</option>
        {hasKlr && <option value="klrMap">KLR map / table</option>}
      </select>
      {src === 'builtin' ? <>
        <select value={free.includes(bk) ? bk : free[0] ?? ''} onChange={e => setBk(e.target.value)}
                style={{...inp,width:'176px'}} disabled={!free.length}>
          {free.map(k => <option key={k} value={k}>{BUILTIN[k].label}</option>)}
        </select>
        <button style={btn} onClick={addBuiltin} disabled={!free.length}>ADD</button>
      </> : mapSrc ? <>
        <MemSearch key={src} src={mapSrc} value={addr} onChange={setAddr} search={search}
                   onPick={addMap} onEnter={() => addMap(search(addr)[0])}
                   placeholder="search map no., addr or name" style={{...inp,width:'202px'}} />
        <button style={btn} onClick={() => addMap(search(addr)[0])}>ADD</button>
      </> : <>
        <MemSearch src={src} value={addr} onChange={setAddr} onPick={pickMatch} onEnter={add}
                   style={{...inp,width:'170px'}} />
        <input value={bit} onChange={e => setBit(e.target.value)} placeholder="bit"
               onKeyDown={e => e.key === 'Enter' && add()} style={{...inp,width:'32px'}} />
        <button style={btn} onClick={add}>ADD</button>
      </>}
      {onReset && <button style={btn} onClick={onReset} title="Back to this graph's default traces">↺</button>}
    </span>
  </>);
}

// A KLR pick or series's byte from a snapshot's RAM
const pickVal = (ram, p) => { const v = ram[p.addr]; return v == null ? null : p.bit != null ? (v >> p.bit) & 1 : v; };

// Memoized: live mode re-renders the page on every sim tick
// range/setRange: the zoom shared with the other chart tabs ([t0, t1] or null = whole log)
// lookups / klrLookups: the DME's and KLR's map and table lookups (id -> [{ t, v, in }],
// appended in place while live, so lookupsVer / klrLookupsVer key the memos)
// injSeries: live only, the engine series of the LIVE banner (one point per
// DME snapshot), whose inj is the measured injector pulse on P1.0
// noKlr: the 944 NA (no KLR): no KLR markers, graphs, series or bytes; the
// spark dwell graph shows the DME's own spark (pin 1) dwell from NA: [SPARK]
const TimelineTab = memo(function TimelineTab({ chartData, dmeSnapshots, dmePhases, klrData, onSeek, range, setRange,
                                               lookups, lookupsVer, klrLookups, klrLookupsVer, noKlr, injSeries }) {
  const [showDmeMk, setShowDmeMk] = useState(true);
  const [showKlrMk, setShowKlrMk] = useState(true);
  const [hidden, setHidden] = useState({});     // graph:series key → true when hidden
  const [graphsAll, setGraphsAll] = useState(loadGraphs);
  // Shown traces per graph (the NA: KLR traces stay saved for the 951, but aren't shown)
  const graphs = useMemo(() => Object.fromEntries(GRAPHS.map(g =>
    [g.id, noKlr ? graphsAll[g.id].filter(t => !isKlrTrace(t)) : graphsAll[g.id]])), [graphsAll, noKlr]);
  const setTraces = (id, list) => {
    const n = { ...graphsAll, [id]: noKlr ? [...list, ...graphsAll[id].filter(isKlrTrace)] : list };
    setGraphsAll(n); saveGraphs(n);
  };
  const resetGraph = g => setTraces(g.id, g.traces);
  const [rpmRange, setRpmRange] = useState(null);   // MEMORY vs RPM zoom: [rpm0, rpm1] or null

  // Every pick on a time graph (each needs its own column in the rows)
  const timePicks = useMemo(() => {
    const m = new Map();
    for (const g of GRAPHS) if (!g.xRpm) for (const t of graphs[g.id]) if (!t.b) m.set(pickKey(t), t);
    return [...m.values()];
  }, [graphs]);
  const pickSig = timePicks.map(pickKey).join(',');

  // ── One row per timestamp, DME and KLR DS snapshots merged ────
  const rows = useMemo(() => {
    const byT = new Map();
    const row = t => { if (!byT.has(t)) byT.set(t, { t }); return byT.get(t); };
    for (const d of chartData) Object.assign(row(d.t), {
      rpm: d.rpm, fuel: d.fuel, isv: d.isv, dwell: d.dwell, timingAdv: d.timingAdv,
      afm: d.afm, tps: d.tps, loadIdx: d.loadIdx, icv: d.icv, coolant: d.coolant,
    });
    let synced = false;
    for (const s of dmeSnapshots) {
      if (s.raw?.includes('[STATUS]')) continue;   // DS only: full iram, raw ADC bytes
      const r = row(s.t), ir = s.iram;
      if ((ir[0x21] ?? 0) & 1) synced = true;
      r.fwRpm = fwRpm(ir, synced);
      // Injector pulse from the snapshot: fire_inj loads T0 with 4A:4B plus
      // 5 × iram[54h] dead time (2 us per count); 0 in a coast fuel cut
      if (!injSeries) {
        const cmd = ((ir[0x4B] ?? 0) << 8 | (ir[0x4A] ?? 0)) * 0.002;
        r.inj = ((ir[0x23] ?? 0) >> 5) & 1 ? 0 : +(cmd + 5 * (ir[0x54] ?? 0) * 0.002).toFixed(3);
      }
      for (const a of ADCS) r[`adc_${hx(a.addr)}`] = ir[a.addr] ?? null;
      // ADC channel inputs (channel = iram address - 10h), newer logs only
      if (s.adcIn) for (const a of ADCS) r[`in_${hx(a.addr)}`] = s.adcIn[a.addr - 0x10];
      for (const p of timePicks) if (p.src === 'dme' && !p.map) r[pickKey(p)] = pickVal(ir, p);
    }
    // Live: the measured injector pulse (the LIVE banner's INJ PULSE)
    for (const p of injSeries ?? []) if (p.inj != null) row(p.t).inj = p.inj;
    for (const s of klrData.snapshots ?? []) {
      const r = row(s.t);
      r.klr52 = s.ram[0x52] ?? null;
      r.klr33 = s.ram[0x33] ?? null;
      // CV_DUTY_FINAL, 0xFF = 100 % (as on KLR OVERVIEW)
      r.cvDuty = s.ram[0x41] != null ? +(s.ram[0x41] * 100 / 255).toFixed(1) : null;
      const bits = s.extra ?? '';
      r.fullLoad = /^[01]$/.test(bits[2] ?? '') ? +bits[2] : null;
      for (const p of timePicks) if (p.src === 'klr' && !p.map) r[pickKey(p)] = pickVal(s.ram, p);
    }
    // Map / table picks: a row at each lookup
    for (const p of timePicks) if (p.map)
      for (const l of (p.src === 'klr' ? klrLookups : lookups)?.[p.map] ?? []) row(l.t)[pickKey(p)] = l.v;
    return [...byT.values()].sort((a, c) => a.t - c.t);
    // lookupsVer / klrLookupsVer: the lookup arrays grow in place while live
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chartData, dmeSnapshots, klrData.snapshots, pickSig, injSeries, lookups, lookupsVer, klrLookups, klrLookupsVer]);

  const tMin = rows[0]?.t ?? 0, tMax = rows[rows.length - 1]?.t ?? 0;
  const [t0, t1] = range ?? [tMin, tMax];
  const full = useMemo(() => [tMin, tMax], [tMin, tMax]);
  const zoom = useZoom(range, setRange, full, onSeek);
  const hasAdcIn = useMemo(() => dmeSnapshots.some(s => s.adcIn), [dmeSnapshots]);
  // Older logs have no ADC input field: the ADC inputs fall back to the
  // firmware's copies in RAM
  const seriesKey = k => !hasAdcIn && k.startsWith('in_') ? `adc_${k.slice(3)}` : k;

  // Rows in the zoom range (plus one either side so lines reach the edges),
  // thinned per graph to the series it draws
  const graphSig = GRAPHS.filter(g => !g.xRpm).map(g => graphs[g.id].map(traceKey).join(',')).join('|');
  const shown = useMemo(() => {
    const vis = inRange(rows, [t0, t1]);
    return Object.fromEntries(GRAPHS.filter(g => !g.xRpm).map(g =>
      [g.id, thin(vis, graphs[g.id].filter(t => !BUILTIN[t.b]?.scatter).map(t => seriesKey(traceKey(t))))]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, t0, t1, graphSig, hasAdcIn]);

  // ── Event markers ─────────────────────────────────────────────
  const markers = useMemo(() => {
    const out = [];
    if (showDmeMk) for (const p of dmePhases) out.push({ t: p.t, msg: p.msg, col: '#ffaa00' });
    if (showKlrMk && !noKlr) for (const p of klrData.phases ?? [])
      if (p.cat === 'klr' && !KLR_NOISY_PHASE.test(p.msg)) out.push({ t: p.t, msg: p.msg, col: C.blue });
    return out.filter(m => m.t >= t0 && m.t <= t1);
  }, [dmePhases, klrData.phases, showDmeMk, showKlrMk, noKlr, t0, t1]);
  const shownMarkers = markers.slice(0, MAX_MARKERS);

  // IGN_OUT pulses from KLR [PHASE] deasserted lines (carry pulse_width).
  // Strided when zoomed out so thousands of points don't stall the SVG.
  // The NA: the coil dwell of each spark (NA: [SPARK] dwell_us, pin 1 low)
  const ignPts = useMemo(() => {
    const all = noKlr
      ? (klrData.sparks ?? []).filter(s => s.na && s.dwell_us != null && s.t >= t0 && s.t <= t1)
          .map(s => ({ t: s.t, pulse_ms: s.dwell_us / 1000 }))
      : (klrData.phases ?? []).filter(p =>
          p.cat === 'klr' && p.deasserted && p.pulse_ms != null && p.t >= t0 && p.t <= t1);
    const step = Math.max(1, Math.ceil(all.length / MAX_IGN_POINTS));
    return { total: all.length, pts: all.filter((_, i) => i % step === 0).map(p => ({ t: p.t, ignPulse: +p.pulse_ms.toFixed(3) })) };
  }, [noKlr, klrData.phases, klrData.sparks, t0, t1]);

  // ── MEMORY vs RPM ─────────────────────────────────────────────
  // Engine speed at any time from the DME's rpm (as the KLR RPM MAPS tab
  // does): a DME sample gets its own snapshot's rpm, a KLR sample the DME
  // rpm at its time (linear between DME samples, none across a 500 ms gap).
  // Only samples inside the Timeline's time zoom are plotted.
  const rpmPicks = graphs.rpmPicks;
  const rpmAt = useMemo(() => rpmAtFn(chartData.filter(d => d.rpm != null).map(d => ({ t: d.t, rpm: d.rpm }))), [chartData]);
  const rpmPickSig = rpmPicks.map(pickKey).join(',');
  const rpmRows = useMemo(() => {
    const out = [];
    const add = (t, ram, src) => {
      const ps = rpmPicks.filter(p => p.src === src && !p.map);
      if (!ps.length || !ram || t < t0 || t > t1) return;
      const r = rpmAt(t);
      if (!(r > 0)) return;
      const row = { t, rpm: Math.round(r) };
      for (const p of ps) row[pickKey(p)] = pickVal(ram, p);
      out.push(row);
    };
    for (const s of dmeSnapshots) if (!s.raw?.includes('[STATUS]')) add(s.t, s.iram, 'dme');
    for (const s of klrData.snapshots ?? []) add(s.t, s.ram, 'klr');
    // Map / table picks: a dot per lookup, at the DME rpm at its time
    for (const p of rpmPicks) if (p.map)
      for (const l of (p.src === 'klr' ? klrLookups : lookups)?.[p.map] ?? []) {
        if (l.t < t0 || l.t > t1) continue;
        const r = rpmAt(l.t);
        if (r > 0) out.push({ t: l.t, rpm: Math.round(r), [pickKey(p)]: l.v });
      }
    return out.sort((a, c) => a.rpm - c.rpm || a.t - c.t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dmeSnapshots, klrData.snapshots, rpmPickSig, rpmAt, t0, t1, lookups, lookupsVer, klrLookups, klrLookupsVer]);
  const rpmLo = rpmRows[0]?.rpm, rpmHi = rpmRows[rpmRows.length - 1]?.rpm;
  const rpmFull = useMemo(() => rpmLo != null && rpmHi > rpmLo ? [rpmLo, rpmHi] : null, [rpmLo, rpmHi]);
  const rpmZoom = useZoom(rpmRange, setRpmRange, rpmFull);
  const rpmShown = useMemo(() => thin(inRange(rpmRows, rpmRange, 'rpm'), rpmPickSig ? rpmPickSig.split(',') : []),
                           [rpmRows, rpmRange, rpmPickSig]);

  if (!rows.length) return (
    <div style={{textAlign:'center',color:C.textDim,padding:'60px',fontSize:'14px'}}>
      No snapshot data loaded — use LOAD LOG to parse a log file
    </div>
  );

  const hasKlr = !noKlr && (klrData.snapshots?.length ?? 0) > 0;
  const ax = {fill:C.textDim,fontSize:10,fontFamily:"'Share Tech Mono',monospace"};
  const panel = {background:C.panelBg,border:`1px solid ${C.border}`,borderRadius:'2px',padding:'8px 10px',marginBottom:'8px'};
  const title = {color:C.textDim,fontSize:'9px',letterSpacing:'0.2em',textTransform:'uppercase',marginBottom:'4px',
                 display:'flex',gap:'12px',alignItems:'center',flexWrap:'wrap'};
  const btn = {padding:'3px 10px',background:C.panelBg2,border:`1px solid ${C.border}`,color:C.textDim,
               fontFamily:'inherit',fontSize:'10px',cursor:'pointer'};
  const inp = {background:'#030803',border:`1px solid ${C.border}`,color:C.textBright,fontFamily:'inherit',
               fontSize:'10px',padding:'3px 5px'};
  // Built-in series a graph can add (no KLR ones without a KLR)
  const builtinKeys = Object.keys(BUILTIN).filter(k => (hasKlr || !BUILTIN[k].klr) && (hasAdcIn || !k.startsWith('in_')));

  // Legend chip that toggles a series on/off
  const chip = (k, label, col) => (
    <span key={k} onClick={() => setHidden(h => ({ ...h, [k]: !h[k] }))}
      style={{cursor:'pointer',color:hidden[k] ? '#446644' : col,textDecoration:hidden[k] ? 'line-through' : 'none',
              letterSpacing:'0.05em',textTransform:'none'}}>
      ■ {label}
    </span>
  );
  // A graph's chips hide its own trace, not the same series on another graph
  const chipFor = g => (k, label, col) => chip(`${g.id}:${k}`, label, col);
  // Picks take the picker colours in the order they were added to the graph
  const colorOf = list => t => t.b ? BUILTIN[t.b].col : PICK_COLS[list.filter(q => !q.b).indexOf(t) % PICK_COLS.length];
  // The NA spark dwell graph's second trace is the DME's own spark (pin 1)
  const label = (k, list) => k === 'ignPulse'
    ? `${noKlr ? 'spark dwell, pin 1' : BUILTIN.ignPulse.label} (ms)${ignPts.total > ignPts.pts.length ? ` · 1 in ${Math.ceil(ignPts.total / ignPts.pts.length)}` : ''}`
    : k === 'inj' ? `injector pulse ${injSeries ? '(measured, P1.0)' : '(4A:4B + dead time 54h)'}`
    : seriesLabel(k, list);

  // A time graph: one y axis per unit, in the order the traces bring them
  // (left, right, then hidden ones); every graph has a right axis of the
  // same width so the plot areas, and so the time axes, line up.
  const timeGraph = g => {
    const list = graphs[g.id];
    const col = colorOf(list);
    const units = [...new Set(list.map(traceUnit))];
    const axisOf = t => `u_${traceUnit(t)}`;
    const yAxes = units.map((u, i) => {
      const a = AXES[u];
      const first = list.find(t => traceUnit(t) === u);
      const tf = u === 'byte' && !first.b ? v => `${hx(v)}h` : undefined;
      return <YAxis key={u} yAxisId={`u_${u}`} orientation={i === 1 ? 'right' : 'left'} hide={i > 1}
                    tick={ax} stroke={i === 0 ? C.textDim : col(first)} domain={a.dom} ticks={a.ticks}
                    width={i === 1 ? 36 : 44} tickFormatter={tf} allowDataOverflow={u === 'bit'} />;
    });
    if (units.length < 2) yAxes.push(<YAxis key="pad" yAxisId="pad" orientation="right" width={36} tick={false} axisLine={false} />);
    const children = list.map(t => {
      const k = traceKey(t), hk = `${g.id}:${k}`;
      if (hidden[hk]) return null;
      const name = label(k, list);
      if (BUILTIN[k]?.scatter)
        return <Scatter key={k} yAxisId={axisOf(t)} data={ignPts.pts} dataKey="ignPulse" name={name}
                        fill={col(t)} shape={<IgnTick />} isAnimationActive={false} />;
      const step = BUILTIN[k]?.step || t.bit != null || t.map;
      return <Line key={k} yAxisId={axisOf(t)} dataKey={seriesKey(k)} name={name} stroke={col(t)} dot={false}
                   strokeWidth={1.4} isAnimationActive={false} connectNulls type={step ? 'stepAfter' : 'linear'}
                   strokeDasharray={BUILTIN[k]?.dash ? '4 2' : undefined} />;
    });
    return (
      <ZoomBox zoom={zoom}><ResponsiveContainer width="100%" height={g.h}>
        <ComposedChart data={shown[g.id]} syncId="timeline" syncMethod={syncNearest}
          margin={{top:4,right:8,bottom:0,left:0}} {...zoomHandlers(zoom)}>
          <CartesianGrid strokeDasharray="2 4" stroke="#0d2e0d" />
          <XAxis dataKey="t" type="number" domain={[t0, t1]} allowDataOverflow tick={ax}
                 tickFormatter={v => `${v}ms`} stroke={C.textDim} />
          {yAxes}
          <Tooltip content={<TipBox markers={markers} traces={list} />} isAnimationActive={false} />
          <MarkerLines markers={shownMarkers} />
          <CursorLine stroke={C.textBright} strokeWidth={1.5} />
          <DragArea zoom={zoom} fill={C.textBright} />
          {children}
        </ComposedChart>
      </ResponsiveContainer></ZoomBox>
    );
  };

  const rpmGraph = g => (
    <>
      <div style={{display:'flex',gap:'12px',alignItems:'center',flexWrap:'wrap',marginBottom:'2px'}}>
        <ZoomBar zoom={rpmZoom} range={rpmRange} full={rpmFull} btn={btn} color={C.textBright} dim={C.textDim} unit="rpm" />
        <span style={{color:C.textDim,fontSize:'8px'}}>
          One dot per snapshot in {range ? 'the zoomed time span' : 'the whole log'}.{hasKlr ? " KLR bytes are placed at the DME's engine speed at the same time." : ''}
        </span>
      </div>
      {rpmPicks.length > 0 && (rpmShown.length ? (
        <ZoomBox zoom={rpmZoom}><ResponsiveContainer width="100%" height={g.h}>
          <ComposedChart data={rpmShown} margin={{top:4,right:8,bottom:0,left:0}} {...zoomHandlers(rpmZoom)}>
            <CartesianGrid strokeDasharray="2 4" stroke="#0d2e0d" />
            <XAxis dataKey="rpm" type="number" domain={rpmRange ?? rpmFull ?? ['auto', 'auto']} allowDataOverflow tick={ax}
                   tickFormatter={v => `${v}`} stroke={C.textDim} />
            <YAxis yAxisId="l" tick={ax} stroke={C.textDim} domain={[0, 255]} width={44} tickFormatter={v => `${hx(v)}h`} />
            <YAxis yAxisId="r" orientation="right" tick={rpmPicks.some(p => p.bit != null) && ax}
                   axisLine={rpmPicks.some(p => p.bit != null)} stroke={C.textDim} domain={[0, 1]} ticks={[0, 1]} width={36} />
            <Tooltip content={<RpmTipBox picks={rpmPicks} />} isAnimationActive={false} />
            <RpmCursor rpmAt={rpmAt} stroke={C.textBright} strokeDasharray="3 3" />
            <DragArea zoom={rpmZoom} fill={C.textBright} />
            {rpmPicks.map((p, i) => !hidden[`${g.id}:${pickKey(p)}`] && (
              <Line key={pickKey(p)} yAxisId={p.bit != null ? 'r' : 'l'} dataKey={pickKey(p)} name={pickLabel(p)}
                    stroke="none" dot={{ r: 1.5, fill: PICK_COLS[i % PICK_COLS.length], stroke: 'none' }}
                    activeDot={{ r: 3 }} isAnimationActive={false} />
            ))}
          </ComposedChart>
        </ResponsiveContainer></ZoomBox>
      ) : (
        <div style={{color:C.textDim, fontSize:'10px', padding:'12px 4px'}}>
          No samples with an engine speed {range ? 'in the zoomed time span' : 'in this log'} yet.
        </div>
      ))}
    </>
  );

  return (
    <div style={{userSelect:'none'}}>
      {/* ── Controls ─────────────────────────────────────────── */}
      <div style={{...panel,display:'flex',gap:'14px',alignItems:'center',flexWrap:'wrap'}}>
        <ZoomBar zoom={zoom} range={range} full={full} btn={btn} color={C.textBright} dim={C.textDim} hint={false} />
        <label style={{color:'#ffaa00',fontSize:'10px',cursor:'pointer'}}>
          <input type="checkbox" checked={showDmeMk} onChange={e => setShowDmeMk(e.target.checked)} /> DME PHASE
        </label>
        {!noKlr && <label style={{color:C.blue,fontSize:'10px',cursor:'pointer'}}>
          <input type="checkbox" checked={showKlrMk} onChange={e => setShowKlrMk(e.target.checked)} /> KLR PHASE
        </label>}
        {markers.length > MAX_MARKERS &&
          <span style={{color:'#ffaa00',fontSize:'9px'}}>showing first {MAX_MARKERS} of {markers.length} markers — zoom in for the rest</span>}
        <span style={{color:C.textDim,fontSize:'9px',marginLeft:'auto'}}>drag to zoom · ctrl+wheel zoom · shift+wheel pan · double-click reset · click to move scrubber</span>
      </div>

      {GRAPHS.filter(g => !(g.klr && !hasKlr)).map(g => {
        const list = graphs[g.id];
        return (
          <div key={g.id} style={panel}>
            <div style={title}>
              <TraceBar title={g.title} traces={list} setTraces={l => setTraces(g.id, l)} hasKlr={hasKlr}
                        chip={(k, _l, c) => chipFor(g)(k, label(k, list), c)} colOf={colorOf(list)} inp={inp} btn={btn}
                        lookups={lookups} klrLookups={klrLookups} builtins={g.xRpm ? [] : builtinKeys}
                        onReset={g.picks ? null : () => resetGraph(g)} />
            </div>
            {g.xRpm ? rpmGraph(g) : list.length > 0 && timeGraph(g)}
            {g.id === 'adc' && !hasAdcIn &&
              <div style={{color:C.textDim, fontSize:'8px', marginTop:'2px'}}>
                This log has no ADC input field in its DME [DS] lines (it is from an older testbench), so
                these are the values the firmware stored in RAM (10h–17h).
              </div>}
          </div>
        );
      })}
    </div>
  );
});

// PHASE markers drawn as one dashed SVG path per colour. As <ReferenceLine>s
// each marker was its own chart-store subscriber, and hundreds of them per
// chart made the tab take tens of seconds to render.
function MarkerLines({ markers }) {
  const x = useXAxisScale();
  const area = usePlotArea();
  if (!x || !area) return null;
  const lo = area.x, hi = area.x + area.width;
  const paths = {};
  for (const m of markers) {
    const px = x(m.t);
    if (px == null || px < lo || px > hi) continue;
    paths[m.col] = (paths[m.col] ?? '') + `M${px.toFixed(1)},${area.y}v${area.height}`;
  }
  return (
    <g className="timeline-markers" pointerEvents="none">
      {Object.entries(paths).map(([col, d]) => (
        <path key={col} d={d} stroke={col} strokeOpacity={0.45} strokeDasharray="2 3" fill="none" />
      ))}
    </g>
  );
}

// Short vertical tick for each IGN_OUT pulse
function IgnTick({ cx, cy, fill }) {
  if (cx == null || cy == null) return null;
  return <line x1={cx} x2={cx} y1={cy - 4} y2={cy + 4} stroke={fill} strokeWidth={1} />;
}

export default TimelineTab;

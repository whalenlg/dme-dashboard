import { useEffect, useMemo, useState } from 'react';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ReferenceArea, ReferenceLine, ResponsiveContainer } from 'recharts';
import { thin } from './thin.js';

// COMPARE LOGS (LOAD LOG's button): pick two of the regression logs the
// bridge lists (GET <bridge>/logs, as LOAD LOG's list), and the bridge runs
// compare_sim_logs.py --json on them (GET <bridge>/logs/compare?a=&b=):
// its verdict and issues, and each [STATUS] / [DS] field of both logs over
// time, a chart per field: A and B's values, or B − A, with the rows where
// the difference counts (compare_sim_logs.py's qualifying mismatches)
// shaded. Log A is the script's iverilog side, log B its Verilator side.
// The charts share one time axis and one hover line.
const C = { bg:'#040a04', panel:'#060e06', border:'#0d2e0d', border2:'#0d4a0d', textDim:'#ccddcc',
            textBright:'#00ff80', text:'#00e060', faint:'#7a8a7a', red:'#ff4444' };
// A and B's lines (checked for colour-blind separation on this background)
const COL = { a:'#d4862a', b:'#3a94e0', d:'#00e060', miss:'#ff4444' };
const VERDICT = { MATCH:'#00ff80', 'NEAR-MATCH':'#88dd88', NOTE:'#ffaa00', DIFF:'#ff4444', ERROR:'#ff4444' };
const VERDICT_SAYS = {
  MATCH: 'the two logs are functionally equivalent',
  'NEAR-MATCH': 'only near-match differences',
  NOTE: 'they differ, but from where iverilog\'s KLR branched on X (expected, not counted as a DIFF)',
  DIFF: 'meaningful differences',
  ERROR: 'one or both logs could not be read',
};

const SIM = { v_dash_logs:'Verilator', dash_logs:'iverilog', live_dash_logs:'Live' };
const simOf = dir => `${SIM[String(dir).replace(/^release_/, '')] ?? dir}${String(dir).startsWith('release_') ? ' (release)' : ''}`;
const pathOf = l => `${l.rom != null ? `${l.rom}/` : ''}${l.dir}/${l.name}`;
const shortName = l => l.name.replace(/\.dash\.log$/, '');
const fmtDate = ms => {
  const d = new Date(ms), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const btn = (v, on = true) => ({
  padding:'5px 14px', background:v === 'p' ? '#0d4a0d' : C.panel,
  border:`1px solid ${v === 'p' ? C.textBright : C.border}`, color:v === 'p' ? C.textBright : C.textDim,
  fontFamily:'inherit', fontSize:'11px', letterSpacing:'0.1em', cursor:on ? 'pointer' : 'default', opacity:on ? 1 : 0.45,
});
const input = { background:'#030803', border:`1px solid ${C.border}`, color:C.text, fontFamily:'inherit',
                fontSize:'11px', padding:'3px 6px', outline:'none' };

// The same test's log from the other simulator (same ROM pair), for the
// other side when only one is picked
function partnerOf(l, logs) {
  const same = logs.filter(x => x !== l && x.name === l.name && x.rom === l.rom);
  const order = { dash_logs:'v_dash_logs', v_dash_logs:'dash_logs' };
  return same.find(x => x.dir === order[l.dir]) ?? same[0] ?? null;
}

// A picker's columns (as LOAD LOG's list): heading, width (null: the rest),
// sort value. Click a heading to sort by it, again to reverse.
const PICK_COLS = [
  { key:'name',  label:'Test',      width:null,    val:l => shortName(l).toLowerCase() },
  { key:'sim',   label:'Simulator', width:'92px',  val:l => simOf(l.dir).toLowerCase() },
  { key:'rom',   label:'ROM',       width:'90px',  val:l => String(l.rom ?? 'older').toLowerCase() },
  { key:'mtime', label:'Modified',  width:'104px', val:l => l.mtime },
];
const pickColStyle = c => c.width ? { width:c.width, flexShrink:0 } : { flex:1, minWidth:0 };

function LogPicker({ label, color, logs, sel, onPick }) {
  const [filter, setFilter] = useState('');
  // Newest first to start, as LOAD LOG
  const [sort, setSort] = useState({ key:'mtime', dir:-1 });
  const sortBy = key => setSort(s => s.key === key ? { key, dir:-s.dir } : { key, dir:key === 'mtime' ? -1 : 1 });
  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
    const val = PICK_COLS.find(c => c.key === sort.key).val;
    return logs.filter(l => words.every(w => `${pathOf(l)} ${simOf(l.dir)}`.toLowerCase().includes(w)))
      .sort((a, b) => {
        const x = val(a), y = val(b);
        const c = typeof x === 'string' ? x.localeCompare(y, undefined, { numeric:true }) : x - y;
        return sort.dir * c || b.mtime - a.mtime;
      });
  }, [logs, filter, sort]);
  return (
    <div style={{flex:1,minWidth:'280px'}}>
      <div style={{display:'flex',alignItems:'center',gap:'8px',marginBottom:'4px'}}>
        <span style={{display:'inline-block',width:'10px',height:'3px',background:color,borderRadius:'2px'}} />
        <span style={{color:C.textBright,fontSize:'11px',letterSpacing:'0.1em',flexShrink:0}}>{label}</span>
        <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="filter"
          aria-label={`Filter the logs for ${label}`} style={{...input,flex:1,minWidth:0}} />
      </div>
      <div style={{height:'170px',overflowY:'auto',border:`1px solid ${C.border}`,background:'#030803'}}>
        <div style={{display:'flex',gap:'8px',padding:'2px 8px',fontSize:'10px',lineHeight:'14px',
                     position:'sticky',top:0,zIndex:1,background:'#0a1a0a',borderBottom:`1px solid ${C.border}`}}>
          {PICK_COLS.map(c => (
            <span key={c.key} role="button" tabIndex={0}
              aria-sort={sort.key === c.key ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none'}
              title={`Sort by ${c.label.toLowerCase()}`}
              onClick={() => sortBy(c.key)} onKeyDown={e => { if (e.key === 'Enter') sortBy(c.key); }}
              style={{...pickColStyle(c),cursor:'pointer',userSelect:'none',letterSpacing:'0.08em',
                      color:sort.key === c.key ? C.textBright : C.textDim}}>
              {c.label}{sort.key === c.key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''}
            </span>
          ))}
        </div>
        {shown.map(l => {
          const on = sel && pathOf(sel) === pathOf(l);
          return (
            <div key={pathOf(l)} role="button" tabIndex={0} title={pathOf(l)}
              onClick={() => onPick(l)} onKeyDown={e => { if (e.key === 'Enter') onPick(l); }}
              style={{display:'flex',gap:'8px',padding:'2px 8px',cursor:'pointer',fontSize:'11px',lineHeight:'16px',
                      borderBottom:`1px solid ${C.border}`,background:on ? '#0d3a1a' : undefined,
                      outline:on ? `1px solid ${color}` : undefined}}>
              <span style={{flex:1,minWidth:0,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',
                            color:on ? C.textBright : C.textDim}}>{shortName(l)}</span>
              <span style={{width:'92px',flexShrink:0,color:C.faint,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{simOf(l.dir)}</span>
              <span style={{width:'90px',flexShrink:0,color:C.faint,overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>{l.rom ?? 'older'}</span>
              <span style={{width:'104px',flexShrink:0,color:C.faint}}>{fmtDate(l.mtime)}</span>
            </div>
          );
        })}
        {!shown.length && <div style={{color:C.faint,fontSize:'10px',padding:'4px 8px'}}>
          {filter ? `No log matches “${filter}”.` : 'No logs.'}</div>}
      </div>
      <div style={{color:sel ? C.textDim : C.faint,fontSize:'10px',marginTop:'3px',minHeight:'14px',
                   overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}}>
        {sel ? `${pathOf(sel)} (${simOf(sel.dir)})` : 'Click a log to pick it'}
      </div>
    </div>
  );
}

// The runs of rows where the difference counts: [[t0, t1], ...]
function missRuns(s) {
  const out = [];
  for (let i = 0; i < s.t.length; i++) {
    if (!s.mismatch[i]) continue;
    let j = i;
    while (j + 1 < s.t.length && s.mismatch[j + 1]) j++;
    out.push([s.t[i], s.t[j]]);
    i = j;
  }
  return out;
}

const fmtV = v => v == null ? '—' : typeof v === 'number' ? (Number.isInteger(v) ? v : v.toFixed(3)) : v;

function FieldTip({ active, payload, label }) {
  if (!active || !payload?.length) return null;
  const r = payload[0].payload;
  return (
    <div style={{background:'#060e06',border:`1px solid ${C.border2}`,padding:'4px 8px',fontSize:'10px',color:C.textDim}}>
      <div style={{color:C.textBright}}>t={label} ms</div>
      <div><span style={{color:COL.a}}>■</span> A {fmtV(r.a)}</div>
      <div><span style={{color:COL.b}}>■</span> B {fmtV(r.b)}</div>
      {r.d != null && <div>B − A {fmtV(r.d)}</div>}
      {r.m ? <div style={{color:COL.miss}}>differs here</div> : null}
    </div>
  );
}

function FieldChart({ s, mode, xdom }) {
  const rows = useMemo(() => s.t.map((t, i) => {
    const a = s.a[i], b = s.b[i];
    const num = typeof a === 'number' && typeof b === 'number';
    return s.numeric
      ? { t, a, b, d: num ? +(b - a).toFixed(6) : null, m: s.mismatch[i] }
      : { t, a, b, d: a == null || b == null ? null : a === b ? 0 : 1, m: s.mismatch[i] };
  }), [s]);
  const diff = mode === 'diff' || !s.numeric;
  const data = useMemo(() => thin(rows, diff ? ['d'] : ['a', 'b']), [rows, diff]);
  const runs = useMemo(() => missRuns(s), [s]);
  const ax = { fill:C.textDim, fontSize:9, fontFamily:"'Courier New',monospace" };
  return (
    <div style={{border:`1px solid ${C.border}`,background:C.panel,padding:'4px 6px 2px',marginBottom:'6px'}}>
      <div style={{display:'flex',gap:'10px',alignItems:'baseline',fontSize:'11px'}}>
        <span style={{color:C.textBright}}>{s.field}</span>
        <span style={{color:C.faint,fontSize:'10px'}}>{s.prefix}</span>
        <span style={{marginLeft:'auto',fontSize:'10px',color:s.differs ? COL.miss : C.faint}}>
          {s.differs ? `${s.mismatches} row${s.mismatches === 1 ? '' : 's'} differ, from t=${s.first_t} ms` : 'no difference that counts'}
          {!s.numeric && ' · not numeric: 1 = A and B differ'}
        </span>
      </div>
      <div style={{height:'130px'}}>
        <ResponsiveContainer width="100%" height="100%">
          <LineChart data={data} syncId="cmplogs" syncMethod="value" margin={{top:4,right:8,bottom:0,left:0}}>
            <CartesianGrid strokeDasharray="2 4" stroke="#0d2e0d" />
            <XAxis dataKey="t" type="number" domain={xdom} allowDataOverflow tick={ax} tickFormatter={v => `${v}ms`} stroke={C.faint} />
            <YAxis tick={ax} width={48} stroke={C.faint} domain={diff && !s.numeric ? [0, 1] : ['auto', 'auto']} />
            {runs.map(([x1, x2]) => (
              <ReferenceArea key={x1} x1={x1} x2={x2 === x1 ? x1 + 1 : x2} fill={COL.miss} fillOpacity={0.14} stroke="none" ifOverflow="hidden" />
            ))}
            <Tooltip content={<FieldTip />} cursor={{stroke:C.textDim,strokeDasharray:'3 3'}} isAnimationActive={false} />
            {diff ? <>
              <ReferenceLine y={0} stroke={C.faint} />
              <Line dataKey="d" name="B − A" type={s.numeric ? 'linear' : 'stepAfter'} stroke={COL.d} strokeWidth={1.5}
                    dot={false} isAnimationActive={false} connectNulls={false} />
            </> : <>
              <Line dataKey="a" name="A" type="linear" stroke={COL.a} strokeWidth={1.5} dot={false} isAnimationActive={false} />
              <Line dataKey="b" name="B" type="linear" stroke={COL.b} strokeWidth={1.5} dot={false} isAnimationActive={false} />
            </>}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

function Results({ res, aLog, bLog }) {
  const ecus = Object.keys(res.series ?? {});
  const [ecu, setEcu] = useState(null);
  const [onlyDiff, setOnlyDiff] = useState(true);
  const [mode, setMode] = useState('values');
  const [filter, setFilter] = useState('');
  const cur = ecus.includes(ecu) ? ecu
    : ecus.find(e => res.series[e].some(s => s.differs)) ?? ecus[0];
  const all = res.series?.[cur] ?? [];
  const words = filter.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = all.filter(s => (!onlyDiff || s.differs) && words.every(w => s.label.toLowerCase().includes(w)))
                   .sort((x, y) => (y.differs - x.differs) || ((x.first_t ?? 0) - (y.first_t ?? 0)) || x.field.localeCompare(y.field));
  // One time axis for every chart
  const xdom = useMemo(() => {
    let lo = Infinity, hi = -Infinity;
    for (const e of ecus) for (const s of res.series[e]) if (s.t.length) { lo = Math.min(lo, s.t[0]); hi = Math.max(hi, s.t[s.t.length - 1]); }
    return lo <= hi ? [lo, hi] : ['auto', 'auto'];
  }, [res, ecus]);
  const vc = VERDICT[res.verdict] ?? C.textDim;
  const tab = on => ({ ...btn(on ? 'p' : 's'), padding:'3px 12px' });
  return (
    <div style={{marginTop:'12px'}}>
      <div style={{border:`1px solid ${vc}`,padding:'8px 10px',marginBottom:'8px',background:'#050b05'}}>
        <div style={{display:'flex',gap:'10px',alignItems:'baseline',flexWrap:'wrap'}}>
          <span style={{color:vc,fontFamily:"'Orbitron',monospace",fontSize:'13px',letterSpacing:'0.08em'}}>{res.verdict}</span>
          <span style={{color:C.textDim,fontSize:'11px'}}>{VERDICT_SAYS[res.verdict] ?? ''}</span>
        </div>
        <div style={{fontSize:'10px',color:C.faint,marginTop:'4px'}}>
          <span style={{color:COL.a}}>■</span> A = {aLog ? pathOf(aLog) : res.a} (the script's “iv” side) ·{' '}
          <span style={{color:COL.b}}>■</span> B = {bLog ? pathOf(bLog) : res.b} (its “vl” side)
        </div>
        {res.issues?.length > 0 && (
          <ul style={{margin:'6px 0 0',paddingLeft:'18px',fontSize:'11px',color:C.textDim}}>
            {res.issues.map((i, n) => <li key={n}>{i}</li>)}
          </ul>
        )}
        {!res.issues?.length && res.detail && <div style={{fontSize:'11px',color:C.textDim,marginTop:'4px'}}>{res.detail}</div>}
      </div>

      {ecus.length > 0 && (
        <div style={{display:'flex',gap:'8px',alignItems:'center',flexWrap:'wrap',marginBottom:'8px'}}>
          {ecus.map(e => {
            const n = res.series[e].filter(s => s.differs).length;
            return <button key={e} style={tab(e === cur)} onClick={() => setEcu(e)}
              title={`${e} fields: ${n} of ${res.series[e].length} differ`}>{e} ({n} differ)</button>;
          })}
          <span style={{width:'10px'}} />
          <button style={tab(mode === 'values')} onClick={() => setMode('values')} title="A's and B's values over time">A AND B</button>
          <button style={tab(mode === 'diff')} onClick={() => setMode('diff')} title="B's value minus A's over time">B − A</button>
          <label style={{display:'flex',alignItems:'center',gap:'4px',fontSize:'10px',color:C.textDim,cursor:'pointer'}}>
            <input type="checkbox" checked={onlyDiff} onChange={e => setOnlyDiff(e.target.checked)} style={{margin:0}} />
            Only fields that differ
          </label>
          <input value={filter} onChange={e => setFilter(e.target.value)} placeholder="filter fields"
            aria-label="Filter the fields" style={{...input,width:'140px'}} />
          <span style={{fontSize:'10px',color:C.faint,marginLeft:'auto'}}>
            <span style={{display:'inline-block',width:'12px',height:'9px',background:COL.miss,opacity:0.35,verticalAlign:'middle',marginRight:'4px'}} />
            where the difference counts (2+ rows in a row, beyond tolerance)
          </span>
        </div>
      )}
      {shown.map(s => <FieldChart key={s.label} s={s} mode={mode} xdom={xdom} />)}
      {ecus.length > 0 && !shown.length && (
        <div style={{color:C.faint,fontSize:'11px',padding:'6px 0'}}>
          {onlyDiff && !filter ? `No ${cur} field differs. Uncheck “Only fields that differ” to see them all.` : 'No field matches.'}
        </div>
      )}
      {!ecus.length && res.verdict !== 'ERROR' && (
        <div style={{color:C.faint,fontSize:'11px'}}>Neither log has [STATUS] or [DS] fields to plot.</div>
      )}
    </div>
  );
}

export default function CompareLogsPanel({ bridge, onClose, onOpen }) {
  const [logs, setLogs] = useState(null);   // null: loading; false: no bridge
  const [a, setA] = useState(null);
  const [b, setB] = useState(null);
  const [res, setRes] = useState(null);     // {..., aLog, bLog}
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);

  useEffect(() => {
    let live = true;
    fetch(`${bridge}/logs`, { cache:'no-store' })
      .then(r => r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`)))
      .then(l => { if (live) setLogs(Array.isArray(l) ? l : false); })
      .catch(() => { if (live) setLogs(false); });
    return () => { live = false; };
  }, [bridge]);

  // Esc closes
  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);

  const pickA = l => { setA(l); if (!b && logs) setB(partnerOf(l, logs)); };
  const pickB = l => { setB(l); if (!a && logs) setA(partnerOf(l, logs)); };
  const same = a && b && pathOf(a) === pathOf(b);
  const ready = a && b && !same && !busy;

  const compare = () => {
    if (!ready) return;
    setBusy(true); setErr(null);
    const q = `a=${encodeURIComponent(pathOf(a))}&b=${encodeURIComponent(pathOf(b))}`;
    fetch(`${bridge}/logs/compare?${q}`, { cache:'no-store' })
      .then(r => r.ok ? r.json() : r.text().then(t => Promise.reject(new Error(
        r.status === 404 && !/^no log /.test(t) ? 'this bridge can\'t compare logs yet: update the install' : (t || `HTTP ${r.status}`)))))
      .then(r => setRes({ ...r, aLog:a, bLog:b }))
      .catch(e => { setErr(e.message); setRes(null); })
      .finally(() => setBusy(false));
  };
  const openLog = l => onOpen?.(`${bridge}/logs/${l.rom != null ? `${encodeURIComponent(l.rom)}/` : ''}${l.dir}/${encodeURIComponent(l.name)}`,
                                l.name, `${pathOf(l)} (${simOf(l.dir)})`);

  return (
    <div style={{position:'fixed',inset:0,background:'#020502ee',zIndex:110,display:'flex',justifyContent:'center',overflow:'auto'}}>
      <div style={{background:C.bg,border:`1px solid ${C.border2}`,borderRadius:'4px',padding:'16px',width:'1200px',maxWidth:'96vw',
                   margin:'2vh 0',height:'fit-content',textAlign:'left',color:C.text}}>
        <div style={{display:'flex',alignItems:'baseline',gap:'12px',borderBottom:`1px solid ${C.border2}`,paddingBottom:'10px',marginBottom:'12px'}}>
          <div style={{color:C.textBright,fontSize:'13px',fontFamily:"'Orbitron',monospace",letterSpacing:'0.08em'}}>▶ COMPARE LOGS</div>
          <span style={{color:'#66ddaa',fontSize:'10px'}}>compare_sim_logs.py on the bridge · {bridge}</span>
          <button style={{...btn('s'),marginLeft:'auto',padding:'3px 10px'}} onClick={onClose} title="Back to LOAD LOG (Esc)">CLOSE ✕</button>
        </div>

        {logs === null && <div style={{color:C.faint,fontSize:'11px'}}>Looking for logs on the bridge…</div>}
        {logs === false && (
          <div style={{color:C.faint,fontSize:'11px'}}>
            Start the bridge (<code>dme_klr/live/bridge.mjs</code>, or the lite package's run_lite) to compare logs: the comparison runs there.
          </div>
        )}
        {logs && logs.length < 2 && <div style={{color:C.faint,fontSize:'11px'}}>The bridge lists {logs.length} log{logs.length === 1 ? '' : 's'}: two are needed.</div>}
        {logs && logs.length >= 2 && <>
          <div style={{color:C.textDim,fontSize:'10px',marginBottom:'6px'}}>
            Pick two logs. Picking one picks the same test's log from the other simulator for the other side, if there is one.
          </div>
          <div style={{display:'flex',gap:'14px',flexWrap:'wrap'}}>
            <LogPicker label="LOG A" color={COL.a} logs={logs} sel={a} onPick={pickA} />
            <LogPicker label="LOG B" color={COL.b} logs={logs} sel={b} onPick={pickB} />
          </div>
          <div style={{display:'flex',gap:'8px',alignItems:'center',marginTop:'8px',flexWrap:'wrap'}}>
            <button style={btn('p', ready)} disabled={!ready} onClick={compare}
              title="Run compare_sim_logs.py on the two logs (A as its iverilog side, B as Verilator)">
              {busy ? 'COMPARING…' : 'COMPARE'}</button>
            <button style={btn('s', !!(a || b))} disabled={!(a || b)} onClick={() => { setA(b); setB(a); }} title="Swap A and B">SWAP A ⇄ B</button>
            {onOpen && a && <button style={btn('s')} onClick={() => openLog(a)} title={`Open ${pathOf(a)} on the dashboard`}>OPEN A</button>}
            {onOpen && b && <button style={btn('s')} onClick={() => openLog(b)} title={`Open ${pathOf(b)} on the dashboard`}>OPEN B</button>}
            {same && <span style={{color:C.faint,fontSize:'10px'}}>A and B are the same log.</span>}
            {err && <span style={{color:C.red,fontSize:'11px'}}>⚠ {err}</span>}
          </div>
        </>}

        {res && <Results key={`${res.a}|${res.b}`} res={res} aLog={res.aLog} bLog={res.bLog} />}
      </div>
    </div>
  );
}

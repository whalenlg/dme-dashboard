import { useEffect, useState } from "react";
import { REPORT_CATS, fmtAge, stateLabel, compareTables } from "./reports.js";
import { VerdictBoxes, VerdictLinesRow, AnalyzeButton, AnalyzeFailures } from "./FailureTools.jsx";
import { useVerdictFilter } from "./failureFilter.js";

// ─────────────────────────────────────────────────────────────────
//  The test-group reports (in RUN REGRESSIONS): one button per group,
//  each a table per ROM folder of what that group's logs say.
//    GET <url>/runall/report?cat=<cat>&roms=a,b[,..]&sim=verilator|iverilog|both
//  (dme_klr/live/runall.mjs → dme_klr/regression_report.py, developer
//  install). The columns come from the bridge ({key, label, unit, title,
//  dec}); a value's ✓ ⚠ ✗ is the validator's own check of it, so a row
//  never disagrees with its verdict.
//  Every row also says which log it is: its age, whether the test is
//  running, waiting or never ran, and whether the log is from the current
//  (or last) run or an older one, which is dimmed. The verdict is the
//  validator's on that log now; where the run logged another, it has a *.
//  Open-loop sweeps: timing advance and dwell against rpm, a line per
//  test, the hovered row's drawn bright.
// ─────────────────────────────────────────────────────────────────

const C = {
  border:'#0d2e0d', border2:'#1a3a1a', text:'#00e060', textDim:'#ccddcc', textBright:'#00ff80',
  amber:'#ffaa00', red:'#ff4444', grey:'#557755', surface:'#060e06', hi:'#338ced',
};
const VERDICT_COL = { PASS:C.textBright, WARN:C.amber, FAIL:C.red };
const CHECK = { pass: { s: '✓', c: C.textBright }, warn: { s: '⚠', c: C.amber }, fail: { s: '✗', c: C.red } };
const SIDE_DIR = { verilator: 'v_dash_logs', iverilog: 'dash_logs' };

const fmtVal = (v, c) => {
  if (v == null) return '—';
  if (typeof v !== 'number') return String(v);
  const s = v.toFixed(c.dec ?? 0);
  return (c.key.endsWith('_pct') || c.key.endsWith('_d')) && v >= 0 ? `+${s}` : s;
};

// GET /runall/report: the report, or {error}
async function fetchReport(url, cat, sim, roms) {
  try {
    const q = `cat=${cat}&sim=${sim}${roms.length ? `&roms=${roms.map(encodeURIComponent).join(',')}` : ''}`;
    const r = await fetch(`${url}/runall/report?${q}`);
    if (!r.ok) {
      const msg = await r.text();
      return { error: r.status === 404 && !msg.includes('developer')
        ? 'this bridge has no group reports (update 944turbo_dme_klr and restart the bridge)' : `${r.status} ${msg}` };
    }
    const j = await r.json();
    return j.error ? { error: j.error } : j;
  } catch (e) { return { error: e.message }; }
}

// Timing advance (°) or dwell (half-teeth) against rpm: a grey line per
// test, the hovered one bright and labelled. One measure per chart.
function CurveChart({ title, unit, idx, rows, hot, setHot }) {
  const W = 420, H = 170, L = 34, R = 10, T = 8, B = 22;
  const lines = rows.filter(r => r.curve?.length);
  const pts = lines.flatMap(r => r.curve);
  if (!pts.length) return null;
  const x0 = Math.min(...pts.map(p => p[0])), x1 = Math.max(...pts.map(p => p[0]));
  let y0 = Math.min(0, ...pts.map(p => p[idx])), y1 = Math.max(...pts.map(p => p[idx]));
  y1 += (y1 - y0) * 0.08 || 1;
  const x = v => L + (v - x0) / ((x1 - x0) || 1) * (W - L - R);
  const y = v => H - B - (v - y0) / ((y1 - y0) || 1) * (H - T - B);
  const xs = [], ys = [];
  for (let v = Math.ceil(x0 / 1000) * 1000; v <= x1; v += 1000) xs.push(v);
  const ystep = [1, 2, 5, 10, 20, 50].find(s => (y1 - y0) / s <= 5) ?? 100;
  for (let v = Math.ceil(y0 / ystep) * ystep; v <= y1; v += ystep) ys.push(v);
  const path = c => c.map((p, i) => `${i ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[idx]).toFixed(1)}`).join(' ');
  const hotRow = lines.find(r => r.test === hot);
  return (
    <div style={{flex:'1 1 380px',minWidth:0}}>
      <div style={{color:C.textBright,fontSize:'10px',letterSpacing:'.1em',marginBottom:'2px'}}>{title}</div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{width:'100%',maxWidth:`${W * 1.4}px`,display:'block'}} onMouseLeave={() => setHot(null)}>
        {ys.map(v => <g key={v}>
          <line x1={L} x2={W - R} y1={y(v)} y2={y(v)} stroke={C.border} strokeWidth={0.5} />
          <text x={L - 4} y={y(v) + 3} fill={C.grey} fontSize="9" textAnchor="end">{v}{unit}</text></g>)}
        {xs.map(v => <text key={v} x={x(v)} y={H - 8} fill={C.grey} fontSize="9" textAnchor="middle">{v}</text>)}
        <text x={W - R} y={H - 8} fill={C.grey} fontSize="9" textAnchor="end">rpm</text>
        {lines.filter(r => r.test !== hot).map(r => <path key={r.test} d={path(r.curve)} fill="none" stroke={C.grey}
          strokeWidth={1.5} opacity={0.55} onMouseEnter={() => setHot(r.test)} style={{cursor:'default'}} />)}
        {lines.map(r => <path key={`hit-${r.test}`} d={path(r.curve)} fill="none" stroke="transparent" strokeWidth={8}
          onMouseEnter={() => setHot(r.test)} />)}
        {hotRow && <>
          <path d={path(hotRow.curve)} fill="none" stroke={C.hi} strokeWidth={2} pointerEvents="none" />
          <text x={L + 4} y={T + 10} fill={C.textDim} fontSize="10" pointerEvents="none">{hotRow.test}</text>
        </>}
      </svg>
    </div>
  );
}

// COMPARE ROMS: every table of the report (a ROM folder, and a simulator
// with "Verilator + iverilog") side by side in one: a row per test, and
// under each column a cell per table. Where the tables disagree the cells
// are marked; numbers within 1 % of each other, and a missing value (no
// log there), don't count as a difference.
export function CompareTable({ tables, cols, now, onlyDiff, hot, setHot, keep = () => true }) {
  const th = { padding:'2px 8px 2px 0', color:C.grey, fontWeight:'normal', textAlign:'right', whiteSpace:'nowrap' };
  const td = { padding:'2px 8px 2px 0', textAlign:'right', whiteSpace:'nowrap' };
  const tests = [...new Set(tables.flatMap(t => t.rows.map(x => x.test)))];
  const rowOf = Object.fromEntries(tables.map(t => [t.key, Object.fromEntries(t.rows.map(x => [x.test, x]))]));
  // each compared column: how a table's row shows it (text compared, cell drawn)
  const ccols = [
    { key: 'verdict', label: 'verdict', title: 'validate_dash_log.py on the log now',
      text: x => x?.verdict ?? null,
      cell: x => <span style={{color:VERDICT_COL[x?.verdict] ?? C.grey}}>{x?.verdict ?? '—'}{x?.verdict_note ? '*' : ''}</span> },
    { key: 'age', label: 'age', title: 'How long ago the log was written; amber: from an older run', noDiff: true,
      text: x => x?.mtime ?? null,
      cell: x => <span style={{color: x?.run === 'older' ? C.amber : C.textDim}}>{x?.mtime ? fmtAge(now - x.mtime) : stateLabel(x ?? {})[0]}</span> },
    ...cols.map(c => ({ key: c.key, dec: c.dec, label: `${c.label}${c.unit ? ` ${c.unit}` : ''}`, title: c.title,
      text: x => (x?.values?.[c.key] ?? null),
      cell: x => { const ck = CHECK[x?.checks?.[c.key]];
                   return <>{fmtVal(x?.values?.[c.key], c)}{ck && <span style={{color:ck.c}}> {ck.s}</span>}</>; } })),
  ];
  const differs = (cc, test) => {
    if (cc.noDiff) return false;
    const v = tables.map(t => cc.text(rowOf[t.key][test])).filter(x => x != null);
    if (v.length < 2) return false;
    // numbers: within 1 % of each other is the same; the
    // steady state wanders that much from run to run
    if (v.every(x => typeof x === 'number')) {
      const lo = Math.min(...v), hi = Math.max(...v);
      return hi - lo > Math.max(Math.abs(hi), Math.abs(lo)) * 0.01 && hi - lo >= 0.5 * 10 ** -(cc.dec ?? 0);
    }
    return new Set(v.map(String)).size > 1;
  };
  const shown = tests.filter(t => (!onlyDiff || ccols.some(cc => differs(cc, t)))
    && tables.some(tb => rowOf[tb.key][t] && keep(rowOf[tb.key][t])));
  const sep = { borderLeft:`1px solid ${C.border}`, paddingLeft:'8px' };
  return (
    <div style={{overflowX:'auto',marginTop:'10px'}}>
      <table style={{borderCollapse:'collapse',fontSize:'10px',color:C.textDim}}>
        <thead>
          <tr>
            <th style={{...th,textAlign:'left'}} rowSpan={2}>test</th>
            {ccols.map(cc => <th key={cc.key} colSpan={tables.length} title={cc.title}
                                 style={{...th,...sep,textAlign:'center',color:C.text}}>{cc.label}</th>)}
          </tr>
          <tr style={{borderBottom:`1px solid ${C.border}`}}>
            {ccols.map(cc => tables.map((t, i) => <th key={`${cc.key}-${t.key}`} title={t.title}
                                                       style={{...th,...(i === 0 ? sep : {}),fontSize:'9px'}}>{t.short}</th>))}
          </tr>
        </thead>
        <tbody>
          {shown.map(test => (
            <tr key={test} onMouseEnter={() => setHot(test)} onMouseLeave={() => setHot(null)}
                style={{background: hot === test ? '#0a1a0a' : undefined}}>
              <td style={{...td,textAlign:'left',color:C.text}}>{test}</td>
              {ccols.map(cc => { const d = differs(cc, test);
                return tables.map((t, i) => { const x = rowOf[t.key][test];
                  return <td key={`${cc.key}-${t.key}`} title={x?.detail ? `${t.title}: ${x.detail}` : t.title}
                             style={{...td,...(i === 0 ? sep : {}),
                                     ...(d ? { background:'#2a1f00', color:C.amber } : {}),
                                     opacity: x?.run === 'older' ? 0.62 : 1}}>
                    {x ? cc.cell(x) : '—'}</td>; }); })}
            </tr>))}
          {shown.length === 0 && <tr><td colSpan={1 + ccols.length * tables.length} style={{...td,textAlign:'left',color:C.grey}}>
            no test differs between these {tables.length} tables</td></tr>}
        </tbody>
      </table>
      <div style={{color:C.grey,fontSize:'10px',marginTop:'4px'}}>
        Each column has a cell per {tables.map(t => t.short).join(' / ')}; amber cells: the tables disagree there (numbers
        within 1 % of each other and a missing value don't count). Dimmed: a log from an older run. Hover a cell for its table and the validator's detail line.</div>
    </div>
  );
}

export default function CategoryReport({ url, cat, folders, active, btn, inp }) {
  const meta = REPORT_CATS.find(c => c.cat === cat);
  const [pick, setPick] = useState(null);      // null: every folder with these logs
  const [sim, setSim] = useState('verilator');
  const [res, setRes] = useState({ loading: true });
  const [hot, setHot] = useState(null);        // the test hovered in the table or chart
  const [cmp, setCmp] = useState(false);       // COMPARE ROMS: the tables side by side in one
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [analyze, setAnalyze] = useState(false);   // ANALYZE FAILURES open
  const vf = useVerdictFilter();
  const order = pick ? folders.filter(f => pick.has(f)) : [];

  const load = async (o = {}) => {
    setRes(r => ({ ...(r ?? {}), loading: true }));
    setRes(await fetchReport(url, cat, o.sim ?? sim, o.order ?? order));
  };
  // load once when the view opens (RunAllPanel keys it by cat, so another group's button opens a new one)
  useEffect(() => { fetchReport(url, cat, 'verilator', []).then(setRes); }, [url, cat]);
  const toggle = f => {
    const n = new Set(pick ?? []);
    n.has(f) ? n.delete(f) : n.add(f);
    const next = n.size ? n : null;
    setPick(next);
    load({ order: next ? folders.filter(x => next.has(x)) : [] });
  };
  const logHref = (rom, s, test) =>
    `${window.location.origin}${window.location.pathname}?log=${encodeURIComponent(`${url}/logs/${encodeURIComponent(rom)}/${SIDE_DIR[s]}/${test}.dash.log`)}`;

  const roms = res?.roms ?? [];
  const cols = res?.columns ?? [];
  const all = roms.flatMap(r => r.sides.flatMap(sd => sd.rows));
  const count = k => all.filter(k).length;
  const nFail = count(x => x.verdict === 'FAIL'), nWarn = count(x => x.verdict === 'WARN');
  const nOld = count(x => x.run === 'older'), nRun = count(x => x.state === 'running' || x.state === 'queued');
  const nNever = count(x => x.state === 'not run'), nDiff = count(x => x.verdict_note);
  const now = res?.now ?? (res?.at ?? 0) / 1000;
  // the report's tables (a ROM folder, by simulator), for COMPARE ROMS
  const tables = compareTables(roms);
  const comparing = cmp && tables.length > 1;

  const th = { padding:'2px 10px 2px 0', color:C.grey, fontWeight:'normal', textAlign:'right', whiteSpace:'nowrap' };
  const td = { padding:'2px 10px 2px 0', textAlign:'right', whiteSpace:'nowrap' };

  return (
    <div style={{marginTop:'10px',borderTop:`1px solid ${C.border}`,paddingTop:'8px'}}>
      <div style={{display:'flex',alignItems:'center',gap:'10px',flexWrap:'wrap',fontSize:'10px',color:C.textDim}}>
        <span style={{color:C.textBright,letterSpacing:'.15em',fontSize:'9px'}}>{(res?.title ?? meta?.label ?? cat).toUpperCase()} REPORT</span>
        <span title="Each ROM pair's runs are in its own folder, tmp/dme_klr/<folder>. None ticked: every folder with this group's logs">
          ROM folders:</span>
        {folders.map(f => <label key={f} style={{display:'flex',alignItems:'center',gap:'4px',cursor:'pointer'}}>
          <input type="checkbox" checked={!!pick?.has(f)} onChange={() => toggle(f)} />{f}</label>)}
        {!pick && <span style={{color:C.grey}}>(none ticked: all with logs)</span>}
        <label style={{display:'flex',alignItems:'center',gap:'5px'}}>logs
          <select value={sim} style={{...inp,fontSize:'10px',padding:'1px 4px'}}
            onChange={e => { setSim(e.target.value); load({ sim: e.target.value }); }}>
            <option value="verilator">Verilator</option>
            <option value="iverilog">iverilog</option>
            <option value="both">Verilator + iverilog</option>
          </select></label>
        <button style={{...btn('s', tables.length < 2),padding:'2px 8px',fontSize:'9px',
                        ...(comparing ? { borderColor:C.textBright, color:C.textBright } : {})}}
          disabled={tables.length < 2}
          title={tables.length < 2 ? 'Tick two or more ROM folders (or pick Verilator + iverilog) to compare them'
            : 'One table: a row per test, each ROM\'s value side by side under every column, the ones that differ marked'}
          onClick={() => setCmp(v => !v)}>{comparing ? 'SEPARATE TABLES' : 'COMPARE ROMS'}</button>
        {comparing && <label style={{display:'flex',alignItems:'center',gap:'4px',cursor:'pointer'}}>
          <input type="checkbox" checked={onlyDiff} onChange={e => setOnlyDiff(e.target.checked)} />only tests that differ</label>}
        <VerdictBoxes vf={vf} />
        {meta?.anchor && <AnalyzeButton open={analyze} setOpen={setAnalyze} btn={btn} />}
        <button style={{...btn('s', res?.loading),marginLeft:'auto',padding:'2px 8px',fontSize:'9px'}}
          disabled={!!res?.loading} onClick={() => load()}>REFRESH</button>
      </div>
      {res?.loading && <div style={{color:C.textDim,fontSize:'10px',marginTop:'6px'}}>running regression_report.py {cat}…</div>}
      {res?.error && <div style={{color:C.red,fontSize:'10px',marginTop:'6px'}}>{res.error}</div>}
      {res?.at && !res.loading && <div style={{color:C.textDim,fontSize:'10px',marginTop:'4px'}}>
        {roms.length === 0 ? `no ROM folder has logs of this group yet: run the "${res.title}" group first`
          : <>{nFail ? <span style={{color:C.red}}>{nFail} FAIL</span> : <span style={{color:C.textBright}}>no FAIL</span>}
              {nWarn > 0 && <span style={{color:C.amber}}> · {nWarn} WARN</span>}
              {nRun > 0 && <span style={{color:C.hi}}> · {nRun} running or queued</span>}
              {nOld > 0 && <span style={{color:C.amber}} title="Their logs are older than the current (or last) run: it didn't include them, or hasn't got to them yet"> · {nOld} from an older run</span>}
              {nNever > 0 && <span style={{color:C.grey}}> · {nNever} never run</span>}
              {nDiff > 0 && <span style={{color:C.amber}} title="The verdict shown is the validator's on the log now; the run logged another"> · {nDiff} verdict(s) changed since the run (*)</span>}
              {` · as of ${new Date(res.at).toLocaleTimeString()}`}</>}
        {(active || res.running) && <span style={{color:C.amber}}> · a run is going: REFRESH as tests finish</span>}
        {res.missing?.length > 0 && <span style={{color:C.amber}}> · no logs in {res.missing.join(', ')}</span>}
      </div>}

      {analyze && meta?.anchor && <AnalyzeFailures url={url} anchor={meta.anchor} roms={order} sim={sim} keep={vf.keep} stamp={res?.at}
                                                   onChange={() => load()} btn={btn} />}
      {!res?.loading && comparing && <CompareTable tables={tables} cols={cols} now={now} onlyDiff={onlyDiff} hot={hot} setHot={setHot} keep={vf.keep} />}
      {!res?.loading && !comparing && roms.map(r => r.sides.map(sd => (
        <div key={`${r.rom}/${sd.sim}`} style={{marginTop:'10px'}}>
          <div style={{color:C.textBright,fontSize:'10px',letterSpacing:'.1em'}}>
            {r.rom} <span style={{color:C.textDim,letterSpacing:0}}>
              · {sd.sim === 'verilator' ? 'Verilator' : 'iverilog'} · {sd.images?.DME ?? '?'} + {sd.images?.KLR ?? '?'}
              {!sd.run_known && <span style={{color:C.grey}} title="The bridge hasn't run tests since it started: which run a log is from comes from the folder's validation.log"> · run state from the folder</span>}</span></div>
          {vf.on && !sd.rows.some(vf.keep) ? <div style={{color:C.grey,fontSize:'10px'}}>no rows with the ticked verdicts</div> :
          <div style={{overflowX:'auto'}}>
            <table style={{borderCollapse:'collapse',fontSize:'10px',color:C.textDim,marginTop:'2px'}}>
              <thead><tr style={{borderBottom:`1px solid ${C.border}`}}>
                <th style={{...th,textAlign:'left'}}>test</th>
                <th style={{...th,textAlign:'left'}} title="done in this (or the last) run, from an older run, running, queued, never run">state</th>
                <th style={th} title="How long ago its log was written">age</th>
                <th style={{...th,textAlign:'left'}} title="validate_dash_log.py on this log now; * where the run logged another">verdict</th>
                {cols.map(c => <th key={c.key} style={th} title={c.title}>{c.label}{c.unit ? ` ${c.unit}` : ''}</th>)}
              </tr></thead>
              <tbody>
                {sd.rows.filter(vf.keep).map(x => {
                  const [sl, sc] = stateLabel(x);
                  const old = x.run === 'older' || (x.mtime && x.state !== 'done' && x.state !== 'running');
                  const age = x.mtime ? now - x.mtime : null;
                  return [
                    <tr key={x.test} onMouseEnter={() => setHot(x.test)} onMouseLeave={() => setHot(null)}
                        style={{opacity: old ? 0.62 : 1, background: hot === x.test ? '#0a1a0a' : undefined}}
                        title={x.detail || undefined}>
                      <td style={{...td,textAlign:'left',color:C.text}}>
                        {x.mtime ? <a href={logHref(r.rom, sd.sim, x.test)} target="_blank" rel="noreferrer"
                                     style={{color:C.text,textDecoration:'none'}} title={`${x.test}: open its .dash.log in a new tab`}>{x.test}</a>
                                 : x.test}</td>
                      <td style={{...td,textAlign:'left',color:sc}}>{sl}</td>
                      <td style={{...td,color: x.run === 'older' ? C.amber : C.textDim}}
                          title={x.mtime ? new Date(x.mtime * 1000).toLocaleString() : undefined}>{fmtAge(age)}</td>
                      <td style={{...td,textAlign:'left',color:VERDICT_COL[x.verdict] ?? C.grey}}
                          title={x.verdict_note ?? undefined}>{x.verdict ?? '—'}{x.verdict_note ? '*' : ''}</td>
                      {cols.map(c => {
                        const v = x.values?.[c.key], ck = CHECK[x.checks?.[c.key]];
                        return <td key={c.key} style={{...td,maxWidth: c.key === 'extra' ? '340px' : undefined,
                                                         overflow:'hidden',textOverflow:'ellipsis'}}
                                   title={typeof v === 'string' && v.length > 30 ? v : undefined}>
                          {fmtVal(v, c)}{ck && <span style={{color:ck.c}}> {ck.s}</span>}</td>;
                      })}
                    </tr>,
                    vf.on && <VerdictLinesRow key={`${x.test}-why`} x={x} cols={cols.length + 3} opacity={old ? 0.62 : 1} />,
                    x.note && <tr key={`${x.test}-note`} style={{opacity: old ? 0.62 : 1}}>
                      <td />
                      <td colSpan={cols.length + 3} style={{...td,textAlign:'left',color:C.amber}}>{x.note}</td></tr>,
                    ...(x.sub ?? []).map(sub => <tr key={`${x.test}-${sub.label}`} style={{opacity: old ? 0.62 : 1}}>
                      <td style={{...td,textAlign:'left',color:C.grey,paddingLeft:'12px'}}>· {sub.label}</td>
                      <td colSpan={cols.length + 3} style={{...td,textAlign:'left'}}>{sub.text}
                        {CHECK[sub.check] && <span style={{color:CHECK[sub.check].c}}> {CHECK[sub.check].s}</span>}</td></tr>),
                  ];
                })}
              </tbody>
            </table>
          </div>}
          {sd.rows.some(x => x.curve?.length) && <div style={{display:'flex',gap:'16px',flexWrap:'wrap',marginTop:'8px'}}>
            <CurveChart title="TIMING ADVANCE (°) AGAINST RPM" unit="°" idx={1} rows={sd.rows} hot={hot} setHot={setHot} />
            <CurveChart title="DWELL (HALF-TEETH) AGAINST RPM" unit="" idx={2} rows={sd.rows} hot={hot} setHot={setHot} />
          </div>}
        </div>
      )))}

      {res?.roms && !res.loading && <div style={{color:C.grey,fontSize:'10px',marginTop:'6px'}}>
        Values are the settled steady state (last 30 % of the run) unless the column says otherwise; hover a column head for
        what it is. ✓ ⚠ ✗ are the validator's own checks of that value. Rows from an older run are dimmed, with their age in
        amber. The verdict is validate_dash_log.py on the log now; * marks one the run logged differently. Hover a row for
        the validator's detail line; click a test to open its log. The same from the command line:
        dme_klr/regression_report.py {cat}. "show failures" / "show warnings" keep only those rows, each with the
        validator's lines under it; ANALYZE FAILURES compares the folders' ROM tables with the images they were made from.</div>}
    </div>
  );
}

import { useEffect, useState } from "react";
import { verdictLines } from "./failureFilter.js";

// ─────────────────────────────────────────────────────────────────
//  What every group report window has for its FAIL and WARN rows:
//    - "show failures" / "show warnings": only those rows, each with the
//      validator's FAIL: / WARN: lines under it (VerdictFilter)
//    - ANALYZE FAILURES: the ROM tables each folder's images change
//      against the image they were made from, and which of them each
//      FAIL / WARN row's lines point at (AnalyzeFailures)
//        GET <url>/runall/analyze?anchor=<group anchor>&roms=a,b&sim=...
//      (dme_klr/live/runall.mjs → dme_klr/analyze_failures.py, developer
//      install)
//    - ACCEPT FAILURES (in the analysis, per folder): a new setup's FAIL rows
//      become its local expectations, kept on that machine's disk and never
//      in git (LocalExpectations)
//        GET / POST / DELETE <url>/runall/expectations?rom=<folder>&sim=...&test=...
//      (runall.mjs → dme_klr/local_expectations.py)
// ─────────────────────────────────────────────────────────────────

const C = {
  border:'#0d2e0d', border2:'#1a3a1a', text:'#00e060', textDim:'#ccddcc', textBright:'#00ff80',
  amber:'#ffaa00', red:'#ff4444', grey:'#557755',
};
const VERDICT_COL = { FAIL: C.red, WARN: C.amber };

// "show failures" / "show warnings" (useVerdictFilter, failureFilter.js)
export function VerdictBoxes({ vf }) {
  return [['FAIL', 'show failures'], ['WARN', 'show warnings']].map(([v, label]) => (
    <label key={v} style={{display:'flex',alignItems:'center',gap:'4px',cursor:'pointer',color:VERDICT_COL[v]}}
           title={`Only the ${v} rows, each with the validator's ${v}: lines under it (both ticked: both)`}>
      <input type="checkbox" checked={vf.show[v]} onChange={e => vf.setShow(s => ({ ...s, [v]: e.target.checked }))} />{label}</label>));
}

// A row's FAIL: / WARN: lines, for under it in a table
export function VerdictLinesRow({ x, cols, opacity = 1 }) {
  const lines = verdictLines(x?.detail);
  if (!lines.length) return null;
  return (
    <tr style={{opacity}}>
      <td />
      <td colSpan={cols} style={{padding:'0 10px 3px 0',fontSize:'10px',whiteSpace:'normal'}}>
        {lines.map((l, i) => <div key={i} style={{color: l.startsWith('FAIL') ? C.red : C.amber}}>{l}</div>)}</td>
    </tr>
  );
}

const hex = b => b.map(v => v.toString(16).toUpperCase().padStart(2, '0')).join(' ');
const addr = a => a.toString(16).toUpperCase().padStart(4, '0');

// GET /runall/analyze: the analysis, or {error}
async function fetchAnalysis(url, anchor, sim, roms) {
  try {
    const q = `anchor=${encodeURIComponent(anchor)}&sim=${sim}${roms.length ? `&roms=${roms.map(encodeURIComponent).join(',')}` : ''}`;
    const r = await fetch(`${url}/runall/analyze?${q}`);
    if (!r.ok) {
      const msg = await r.text();
      return { error: r.status === 404 && !msg.includes('developer')
        ? 'this bridge has no failure analysis (update 944turbo_dme_klr and restart the bridge)' : `${r.status} ${msg}` };
    }
    const j = await r.json();
    return j.error ? { error: j.error } : j;
  } catch (e) { return { error: e.message }; }
}

// The ANALYZE FAILURES button: toggles the panel
export function AnalyzeButton({ open, setOpen, btn }) {
  return (
    <button style={{...btn('s'),padding:'2px 8px',fontSize:'9px',...(open ? { borderColor:C.textBright, color:C.textBright } : {})}}
      title="The ROM tables these folders' images change against the image they were made from (the stock '89 for a 951 tune), and which of them each FAIL / WARN row points at"
      onClick={() => setOpen(v => !v)}>{open ? 'HIDE ANALYSIS' : 'ANALYZE FAILURES'}</button>
  );
}

// The built-in setups: their expectations are the ones in git
const BUILTIN = new Set(['1989_stock', '1986_stock', 'CarPokes_performance']);

async function expectReq(url, method, rom, q = '') {
  try {
    const r = await fetch(`${url}/runall/expectations?rom=${encodeURIComponent(rom)}${q}`, { method });
    if (!r.ok) {
      const msg = await r.text();
      return { error: r.status === 404 && !msg.includes('local_expectations')
        ? 'this bridge has no local expectations (update 944turbo_dme_klr and restart the bridge)' : msg || `${r.status}` };
    }
    return await r.json();
  } catch (e) { return { error: e.message }; }
}

const fmtVal = v => Array.isArray(v) ? `[${v.join(', ')}]` : String(v);

// A folder's local expectations (dme_klr/local_expectations.py): what it has,
// ACCEPT FAILURES for its FAIL rows, ✕ to take a test's away
function LocalExpectations({ url, rom, sim, fails, onChange, btn }) {
  const [got, setGot] = useState(null);      // GET | {error}
  const [busy, setBusy] = useState(null);    // what's running
  const [ask, setAsk] = useState(false);     // the YES / NO step
  const [res, setRes] = useState(null);      // the last accept's answer
  const [open, setOpen] = useState(false);
  const reload = () => expectReq(url, 'GET', rom).then(setGot);
  useEffect(() => { reload(); }, [url, rom]);   // eslint-disable-line react-hooks/exhaustive-deps
  if (BUILTIN.has(rom)) return null;
  const tests = Object.entries(got?.tests ?? {});
  const accept = async () => {
    setAsk(false); setBusy('accept'); setRes(null);
    const r = await expectReq(url, 'POST', rom, `&sim=${sim}${fails.map(t => `&test=${encodeURIComponent(t)}`).join('')}`);
    setBusy(null); setRes(r); await reload(); onChange?.();
  };
  const remove = async test => {
    setBusy(test ?? 'all');
    await expectReq(url, 'DELETE', rom, test ? `&test=${encodeURIComponent(test)}` : '');
    setBusy(null); await reload(); onChange?.();
  };
  const small = { ...btn('s', !!busy), padding:'1px 6px', fontSize:'9px' };
  const td = { padding:'1px 10px 1px 0', verticalAlign:'top' };
  return (
    <div style={{marginTop:'4px',fontSize:'10px',color:C.textDim}}>
      <div style={{display:'flex',alignItems:'center',gap:'8px',flexWrap:'wrap'}}>
        <span style={{color:C.grey}} title={`Kept on the bridge machine's disk ($DMEKLR_TMP/expectations/dme_klr/${rom}.json), never in git. The validator reads them for every log of this folder, after the built-in ones: "set" replaces a field, "accept" makes a FAIL line a WARN.`}>
          local expectations:</span>
        {got?.error ? <span style={{color:C.red}}>{got.error}</span>
          : <span style={{cursor: tests.length ? 'pointer' : 'default'}} onClick={() => tests.length && setOpen(v => !v)}>
            {tests.length ? `${open ? '▾' : '▸'} ${tests.length} test(s)` : 'none'}</span>}
        {fails.length > 0 && !ask && <button style={{...small,borderColor:C.amber,color:C.amber}} disabled={!!busy}
          title="Each FAIL row's lines become this folder's local expectations: a fuel range or RPM target is set to what the run measured, any other FAIL line is accepted (shown as a WARN from now on). Not in git."
          onClick={() => setAsk(true)}>{busy === 'accept' ? 'ACCEPTING…' : `ACCEPT ${fails.length} FAILURE${fails.length === 1 ? '' : 'S'}`}</button>}
        {ask && <span style={{color:C.amber}}>make {fails.length} FAIL row(s) of {rom} ({sim}) pass from now on?
          <button style={{...small,marginLeft:'6px'}} onClick={accept}>YES</button>
          <button style={{...small,marginLeft:'4px'}} onClick={() => setAsk(false)}>NO</button></span>}
        {tests.length > 0 && <button style={small} disabled={!!busy} title="Take away all of this folder's local expectations"
          onClick={() => remove(null)}>{busy === 'all' ? 'CLEARING…' : 'CLEAR ALL'}</button>}
      </div>
      {res?.error && <div style={{color:C.red}}>{res.error}</div>}
      {res?.rows && <div style={{color:C.textDim}}>
        {(() => { const n = res.rows.filter(x => x.before === 'FAIL').length, left = res.rows.filter(x => x.after === 'FAIL');
          return <>accepted: {n - left.length} of {n} FAIL row(s) now pass or warn
            {left.length > 0 && <span style={{color:C.red}}> · still FAIL: {left.map(x => x.test).join(', ')}</span>}</>; })()}</div>}
      {open && tests.length > 0 && <table style={{borderCollapse:'collapse',marginTop:'2px'}}>
        <tbody>{tests.map(([t, e]) => (
          <tr key={t}>
            <td style={td}><button style={small} disabled={!!busy} title={`Take away ${t}'s local expectations`} onClick={() => remove(t)}>✕</button></td>
            <td style={{...td,color:C.text,whiteSpace:'nowrap'}}>{t}</td>
            <td style={{...td,whiteSpace:'normal'}}>
              {Object.entries(e.set ?? {}).map(([k, v]) => <div key={k}>set {k} = {fmtVal(v)}</div>)}
              {(e.accept ?? []).map((a, i) => <div key={i} style={{color:C.amber}}>accept "{a}"</div>)}
              {e.note && <div style={{color:C.grey}}>{e.note}</div>}</td>
          </tr>))}</tbody>
      </table>}
    </div>
  );
}

// One folder's (and simulator's) analysis
function SideAnalysis({ url, rom, sd, keep, onlyRows, onChange, btn }) {
  const [openT, setOpenT] = useState(() => new Set());
  const rows = sd.rows.filter(keep);
  const hot = new Set(rows.flatMap(x => x.related));
  const td = { padding:'1px 10px 1px 0', whiteSpace:'nowrap', verticalAlign:'top' };
  const refs = Object.entries(sd.refs ?? {});
  return (
    <div style={{marginTop:'8px'}}>
      <div style={{color:C.textBright,fontSize:'10px',letterSpacing:'.1em'}}>
        {rom} <span style={{color:C.textDim,letterSpacing:0}}>· {sd.sim === 'verilator' ? 'Verilator' : 'iverilog'} · {Object.values(sd.images ?? {}).join(' + ')}</span></div>
      {btn && <LocalExpectations url={url} rom={rom} sim={sd.sim} fails={sd.rows.filter(x => x.verdict === 'FAIL').map(x => x.test)}
                                 onChange={onChange} btn={btn} />}
      {!onlyRows && (refs.length === 0
        ? <div style={{color:C.grey,fontSize:'10px'}}>No reference image: these are stock images, or none of the known images is near enough to compare with.</div>
        : <>
          <div style={{color:C.textDim,fontSize:'10px'}}>
            {refs.map(([cpu, ref]) => { const n = sd.tables.filter(t => t.cpu === cpu);
              return <span key={cpu} style={{marginRight:'14px'}}>{cpu} against {ref}: {n.length} table(s), {n.reduce((s, t) => s + t.changed, 0)} bytes changed</span>; })}
            {sd.tables.length > 0 && <span style={{color:C.grey}}>· the ones a shown FAIL / WARN row points at are bright; click a table for its bytes</span>}</div>
          <table style={{borderCollapse:'collapse',fontSize:'10px',color:C.textDim,marginTop:'2px'}}>
            <tbody>
              {sd.tables.map((t, i) => {
                const open = openT.has(i);
                return [
                  <tr key={i} style={{cursor:'pointer',opacity: hot.size && !hot.has(i) ? 0.55 : 1}}
                      onClick={() => setOpenT(s => { const n = new Set(s); n.has(i) ? n.delete(i) : n.add(i); return n; })}>
                    <td style={{...td,color:C.grey}}>{open ? '▾' : '▸'} [{i}]</td>
                    <td style={td}>{t.cpu} {addr(t.start)}{t.end !== t.start ? `–${addr(t.end)}` : ''}</td>
                    <td style={{...td,color: hot.has(i) ? C.textBright : C.text}}>{t.name || '(no label)'}</td>
                    <td style={{...td,textAlign:'right'}}>{t.changed} byte{t.changed === 1 ? '' : 's'}</td>
                    <td style={{...td,color:C.amber,whiteSpace:'normal'}}>{t.note}</td>
                  </tr>,
                  ...(open ? t.runs.map(r => <tr key={`${i}-${r.start}`}>
                    <td /><td style={{...td,color:C.grey}}>{addr(r.start)}</td>
                    <td colSpan={3} style={{...td,fontFamily:'monospace'}}>{hex(r.ref)} <span style={{color:C.grey}}>→</span> <span style={{color:C.textBright}}>{hex(r.new)}</span></td>
                  </tr>) : []),
                ];
              })}
            </tbody>
          </table>
        </>)}
      <div style={{marginTop:'4px'}}>
        {rows.length === 0 ? <div style={{color:C.textBright,fontSize:'10px'}}>no {onlyRows ? 'such ' : ''}FAIL or WARN rows</div>
          : <table style={{borderCollapse:'collapse',fontSize:'10px',color:C.textDim}}>
            <tbody>{rows.map(x => (
              <tr key={x.test}>
                <td style={{...td,color:VERDICT_COL[x.verdict]}}>{x.verdict}</td>
                <td style={{...td,color:C.text}}>{x.test}</td>
                <td style={{...td,whiteSpace:'normal'}}>
                  {x.messages.map((m, i) => <div key={i} style={{color: m.startsWith('FAIL') ? C.red : C.amber}}>{m}</div>)}
                  {!onlyRows && <div style={{color:C.grey}}>tables: {x.related.length
                    ? x.related.map(i => `[${i}] ${sd.tables[i]?.name || 'no label'}`).join(', ')
                    : (refs.length ? 'none of the changed tables matches these lines' : 'no ROM changes to compare')}</div>}
                </td>
              </tr>))}</tbody>
          </table>}
      </div>
    </div>
  );
}

// The analysis panel. onlyRows: just the FAIL / WARN rows (a report with
// no table of its own, the FQS analysis), without the table diff.
export function AnalyzeFailures({ url, anchor, roms, sim, keep = () => true, onlyRows = false, stamp, onChange, btn }) {
  const [got, setGot] = useState(null);        // {key, ...GET /runall/analyze | {error}}
  const key = `${anchor}|${sim}|${roms.join(',')}|${stamp ?? ''}`;
  useEffect(() => {
    let live = true;
    fetchAnalysis(url, anchor, sim, roms).then(r => { if (live) setGot({ ...r, key }); });
    return () => { live = false; };
  }, [url, key]);   // eslint-disable-line react-hooks/exhaustive-deps
  const res = got?.key === key ? got : { loading: true };
  return (
    <div style={{marginTop:'8px',border:`1px solid ${C.border2}`,padding:'6px 8px'}}>
      <div style={{color:C.textBright,fontSize:'9px',letterSpacing:'.15em'}}>{onlyRows ? 'FAIL / WARN ROWS' : 'FAILURE ANALYSIS'}</div>
      {res?.loading && <div style={{color:C.textDim,fontSize:'10px'}}>running analyze_failures.py…</div>}
      {res?.error && <div style={{color:C.red,fontSize:'10px'}}>{res.error}</div>}
      {!res?.loading && res?.roms && (res.roms.length === 0
        ? <div style={{color:C.grey,fontSize:'10px'}}>no ROM folder has logs of this group</div>
        : res.roms.map(r => r.sides.map(sd => <SideAnalysis key={`${r.rom}/${sd.sim}`} url={url} rom={r.rom} sd={sd} keep={keep} onlyRows={onlyRows}
                                                   onChange={onChange} btn={btn} />)))}
      {!onlyRows && !res?.loading && res?.roms && <div style={{color:C.grey,fontSize:'10px',marginTop:'6px'}}>
        Each folder's images against the nearest known image (a known tune counts as its stock base, so a 951 tune is
        compared with the '89 images). Bytes are grouped into tables by the '89 disassembly's labels; images of other
        layouts are given by address only. A row's tables are the changed ones its FAIL / WARN lines point at, by keyword
        (an FQS line points at the FQS table, a fuel line at the fuel maps, an idle line at the idle tables): a lead, not a
        proof. The same from the command line: dme_klr/analyze_failures.py {anchor}.</div>}
    </div>
  );
}

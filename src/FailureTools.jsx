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

// One folder's (and simulator's) analysis
function SideAnalysis({ rom, sd, keep, onlyRows }) {
  const [openT, setOpenT] = useState(() => new Set());
  const rows = sd.rows.filter(keep);
  const hot = new Set(rows.flatMap(x => x.related));
  const td = { padding:'1px 10px 1px 0', whiteSpace:'nowrap', verticalAlign:'top' };
  const refs = Object.entries(sd.refs ?? {});
  return (
    <div style={{marginTop:'8px'}}>
      <div style={{color:C.textBright,fontSize:'10px',letterSpacing:'.1em'}}>
        {rom} <span style={{color:C.textDim,letterSpacing:0}}>· {sd.sim === 'verilator' ? 'Verilator' : 'iverilog'} · {Object.values(sd.images ?? {}).join(' + ')}</span></div>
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
export function AnalyzeFailures({ url, anchor, roms, sim, keep = () => true, onlyRows = false, stamp }) {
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
        : res.roms.map(r => r.sides.map(sd => <SideAnalysis key={`${r.rom}/${sd.sim}`} rom={r.rom} sd={sd} keep={keep} onlyRows={onlyRows} />)))}
      {!onlyRows && !res?.loading && res?.roms && <div style={{color:C.grey,fontSize:'10px',marginTop:'6px'}}>
        Each folder's images against the nearest known image (a known tune counts as its stock base, so a 951 tune is
        compared with the '89 images). Bytes are grouped into tables by the '89 disassembly's labels; images of other
        layouts are given by address only. A row's tables are the changed ones its FAIL / WARN lines point at, by keyword
        (an FQS line points at the FQS table, a fuel line at the fuel maps, an idle line at the idle tables): a lead, not a
        proof. The same from the command line: dme_klr/analyze_failures.py {anchor}.</div>}
    </div>
  );
}

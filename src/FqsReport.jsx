import { useEffect, useState } from "react";
import { VerdictBoxes, AnalyzeButton, AnalyzeFailures } from "./FailureTools.jsx";
import { useVerdictFilter } from "./failureFilter.js";

// ─────────────────────────────────────────────────────────────────
//  The FQS ANALYSIS report: fqs_analysis.py (run_all.sh's step 5) on
//  each ROM folder's iverilog and Verilator dash logs, one block per
//  folder, ticked like the other reports' folders (none ticked: every
//  folder that has FQS logs).
//    GET <url>/runall/fqs?rom=<folder>   {exit, at, rom, iv_dir, vl_dir, text}
//  Its FAIL / WARN rows (the boxes) and ANALYZE FAILURES come from
//  FailureTools.jsx.
// ─────────────────────────────────────────────────────────────────

const C = { border:'#0d2e0d', textDim:'#ccddcc', textBright:'#00ff80', amber:'#ffaa00', red:'#ff4444', grey:'#557755' };
const ANCHOR = 'tests-fuel-quality-sweeps';
// a folder with FQS logs: fqs_analysis.py printed at least one pulse width
const hasData = t => /\d\.\d{3}ms/.test(t ?? '');

async function fetchFqs(url, rom) {
  try {
    const r = await fetch(`${url}/runall/fqs?rom=${encodeURIComponent(rom)}`);
    return r.ok ? await r.json() : { error: `${r.status} ${await r.text()}` };
  } catch (e) { return { error: e.message }; }
}

export default function FqsReport({ url, folders, active, btn, na }) {
  const [pick, setPick] = useState(null);     // null: every folder with FQS logs
  const [res, setRes] = useState({});         // {<folder>: {loading} | GET /runall/fqs | {error}}
  const [at, setAt] = useState(null);
  const [analyze, setAnalyze] = useState(false);
  const vf = useVerdictFilter();
  const shown = pick ? folders.filter(f => pick.has(f)) : folders;
  const fetchAll = list => Promise.all(list.map(f => fetchFqs(url, f))).then(got => {
    setRes(Object.fromEntries(list.map((f, i) => [f, got[i]])));
    setAt(Date.now());
  });
  const load = list => {
    setRes(r => Object.fromEntries(list.map(f => [f, { ...(r[f] ?? {}), loading: true }])));
    fetchAll(list);
  };
  // every folder once when the window opens
  useEffect(() => { fetchAll(folders); }, [url, folders.join(',')]);   // eslint-disable-line react-hooks/exhaustive-deps
  const toggle = f => {
    const n = new Set(pick ?? []);
    n.has(f) ? n.delete(f) : n.add(f);
    const next = n.size ? n : null;
    setPick(next);
    load(next ? folders.filter(x => next.has(x)) : folders);
  };
  const loading = shown.some(f => !res[f] || res[f].loading);
  // none ticked: only the folders with FQS logs; ticked: each one asked for
  const blocks = shown.filter(f => pick || !res[f] || res[f].loading || res[f].error || hasData(res[f].text));
  const empty = shown.filter(f => !blocks.includes(f));
  const order = pick ? shown : [];

  return (
    <div style={{marginTop:'10px',borderTop:`1px solid ${C.border}`,paddingTop:'8px'}}>
      <div style={{display:'flex',alignItems:'center',gap:'10px',flexWrap:'wrap',fontSize:'10px',color:C.textDim}}>
        <span style={{color:C.textBright,letterSpacing:'.15em',fontSize:'9px'}}>FQS ANALYSIS</span>
        <span title={na ? 'Each DME image\'s runs are in its own folder, tmp/dme_na/<folder>. None ticked: every folder with FQS logs'
                        : 'Each ROM pair\'s runs are in its own folder, tmp/dme_klr/<folder>. None ticked: every folder with FQS logs'}>
          ROM folders:</span>
        {folders.map(f => <label key={f} style={{display:'flex',alignItems:'center',gap:'4px',cursor:'pointer'}}>
          <input type="checkbox" checked={!!pick?.has(f)} onChange={() => toggle(f)} />{f}</label>)}
        {!pick && <span style={{color:C.grey}}>(none ticked: all with logs)</span>}
        <VerdictBoxes vf={vf} />
        <AnalyzeButton open={analyze} setOpen={setAnalyze} btn={btn} />
        {active && <span style={{color:C.amber}}>a run is going: tests not done yet show their older logs or none</span>}
        <button style={{...btn('s', loading),marginLeft:'auto',padding:'2px 8px',fontSize:'9px'}} disabled={loading}
          onClick={() => load(shown)}>REFRESH</button>
      </div>
      {at && !loading && <div style={{color:C.textDim,fontSize:'10px',marginTop:'4px'}}>
        fqs_analysis.py as of {new Date(at).toLocaleTimeString()}
        {empty.length > 0 && <span style={{color:C.grey}}> · no FQS logs in {empty.join(', ')}</span>}
        {blocks.length === 0 && <span style={{color:C.amber}}> · no folder has FQS logs yet: run the "Fuel quality sweeps" group first</span>}</div>}
      {(vf.on || analyze) && <AnalyzeFailures url={url} anchor={ANCHOR} roms={order} sim="verilator" keep={vf.keep}
                                              onlyRows={!analyze} stamp={at} onChange={() => load(shown)} btn={btn} />}
      {blocks.map(f => { const x = res[f] ?? { loading: true };
        return (
          <div key={f} style={{marginTop:'10px'}}>
            <div style={{color:C.textBright,fontSize:'10px',letterSpacing:'.1em'}}>{f}
              <span style={{color:C.textDim,letterSpacing:0}}>{x.loading ? ' · running fqs_analysis.py…'
                : x.error ? '' : x.exit ? ` · exit ${x.exit}` : ''}</span></div>
            {x.error && <div style={{color:C.red,fontSize:'10px'}}>{x.error}</div>}
            {x.text != null && <pre style={{background:'#030803',border:`1px solid ${C.border}`,color:'#00cc66',fontSize:'10px',padding:'8px',
                                            maxHeight:'480px',overflow:'auto',whiteSpace:'pre',lineHeight:1.35,margin:'4px 0 0'}}>{x.text}</pre>}
          </div>);
      })}
    </div>
  );
}

import { useState } from "react";

// ─────────────────────────────────────────────────────────────────
//  ADD REPLAY: on the Log replay group's line in RUN REGRESSIONS, when it
//  is expanded (developer install, 951). Adds a recorded car log (.xlsx) as
//  a log-replay test: the log, the image setup it ran on (a DME + KLR
//  pair from the ROM pair list), the car's injectors (cc/min at 3 bar) and
//  its fuel pressure regulator (bar). POST <bridge>/runall/replays runs
//  dme_klr/replay/add_replay_test.py, which copies the log into
//  dme_klr/bench/verilog, adds the test to both suite runners, the Replay
//  group and the manual, and the group lists it on the next refresh. It
//  replays the log's first 60 s; edit the test's --start-s / --end-s in
//  the runners for another window.
// ─────────────────────────────────────────────────────────────────

const C = { border:'#0d2e0d', panelBg2:'#0a150a', text:'#00e060', textDim:'#ccddcc', textBright:'#00ff80',
            amber:'#ffaa00', red:'#ff4444', grey:'#557755' };
const btn = (on, col = C.textBright) => ({
  padding:'2px 8px', background: on ? '#0d4a0d' : C.panelBg2, border:`1px solid ${on ? col : C.border}`,
  color: on ? col : C.textDim, fontFamily:'inherit', fontSize:'9px', letterSpacing:'0.08em', cursor:'pointer',
});
const inp = { background:'#030803', border:`1px solid ${C.border}`, color:C.textBright, fontFamily:'inherit',
              fontSize:'10px', padding:'2px 5px' };
const lbl = { display:'flex', alignItems:'center', gap:'6px', fontSize:'10px', color:C.textDim };

// the file as base64, in slices (String.fromCharCode on a whole 10 MB log overflows the stack)
async function base64Of(file) {
  const b = new Uint8Array(await file.arrayBuffer());
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}

// presets: GET /runall's roms.presets ({name, dme, klr, folder, custom});
// locked: a run is going (the bridge refuses then: adding edits the runners);
// onAdded(name): after the bridge added it (refresh the test list)
export function ReplayAddButton({ url, presets, locked, onAdded }) {
  const [open, setOpen] = useState(false);
  const pairs = (presets ?? []).filter(p => p.dme && p.klr);
  const [form, setForm] = useState({ file: null, setup: '', cc: '384', bar: '2.5' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);     // {ok, text}
  const setup = pairs.find(p => p.name === form.setup) ?? pairs[0];
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const cc = +form.cc, bar = +form.bar;
  const ok = !!form.file && !!setup && cc >= 50 && cc <= 3000 && bar >= 1 && bar <= 8;

  const add = async () => {
    setBusy(true); setMsg(null);
    try {
      const body = JSON.stringify({ xlsx_name: form.file.name, xlsx_b64: await base64Of(form.file),
                                    dme: setup.dme, klr: setup.klr, inj_cc: cc, fpr_bar: bar });
      const r = await fetch(`${url}/runall/replays`, { method: 'POST', body });
      const t = await r.text();
      if (!r.ok) { setMsg({ ok: false, text: t || `HTTP ${r.status}` }); return; }
      const j = JSON.parse(t);
      setMsg({ ok: true, text: `Added ${j.name}: the first 60 s of ${form.file.name} on ${setup.name}. Review the changes (git diff) before committing.` });
      setForm(f => ({ ...f, file: null }));
      setOpen(false);
      onAdded?.(j.name);
    } catch (e) {
      setMsg({ ok: false, text: e.message });
    } finally { setBusy(false); }
  };

  if (!open)
    return (
      <div style={{padding:'3px 0'}}>
        <button style={btn(false)} disabled={locked} onClick={() => setOpen(true)}
          title={locked ? 'Once the run has finished: adding a test edits the suite scripts'
            : 'Add a recorded car log (.xlsx) as a replay test, on the image setup it ran on'}>＋ ADD REPLAY…</button>
        {msg?.ok && <span style={{marginLeft:'8px',fontSize:'10px',color:C.textBright}}>{msg.text}</span>}
      </div>
    );
  return (
    <div style={{margin:'4px 0',padding:'6px 8px',border:`1px solid ${C.border}`,background:C.panelBg2,
                 display:'flex',flexDirection:'column',gap:'5px',maxWidth:'640px'}}>
      <div style={{fontSize:'10px',color:C.textBright,letterSpacing:'0.08em'}}>ADD A LOG REPLAY TEST</div>
      <label style={lbl}>
        <span style={{width:'130px'}}>Log (.xlsx)</span>
        <input type="file" accept=".xlsx" disabled={busy} style={{...inp,flex:1}}
          onChange={e => set('file', e.target.files?.[0] ?? null)} />
      </label>
      <label style={lbl}>
        <span style={{width:'130px'}}>ROM setup</span>
        <select value={setup?.name ?? ''} disabled={busy} style={{...inp,flex:1}} onChange={e => set('setup', e.target.value)}>
          {pairs.map(p => <option key={p.name} value={p.name}>{p.name} — {p.dme} + {p.klr}</option>)}
        </select>
      </label>
      <label style={lbl} title="The injectors' rated flow at 3 bar (the stock 951's: 384 cc/min)">
        <span style={{width:'130px'}}>Injector size</span>
        <input type="number" min="50" max="3000" step="1" value={form.cc} disabled={busy} style={{...inp,width:'70px'}}
          onChange={e => set('cc', e.target.value)} />
        <span>cc/min at 3 bar</span>
      </label>
      <label style={lbl} title="The fuel pressure regulator's rating, over manifold pressure (the stock 951's: 2.5 bar)">
        <span style={{width:'130px'}}>FPR rating</span>
        <input type="number" min="1" max="8" step="0.1" value={form.bar} disabled={busy} style={{...inp,width:'70px'}}
          onChange={e => set('bar', e.target.value)} />
        <span>bar</span>
      </label>
      <div style={{fontSize:'9px',color:C.grey}}>
        Replays the log's first 60 s. The log is copied into dme_klr/bench/verilog and the test is added to both suites and the manual.
      </div>
      <div style={{display:'flex',gap:'6px',alignItems:'center'}}>
        <button style={btn(ok && !busy)} disabled={!ok || busy || locked} onClick={add}>{busy ? 'ADDING…' : 'ADD TEST'}</button>
        <button style={btn(false)} disabled={busy} onClick={() => { setOpen(false); setMsg(null); }}>CANCEL</button>
        {msg && <span style={{fontSize:'10px',color:msg.ok ? C.textBright : C.red,whiteSpace:'pre-wrap'}}>{msg.text}</span>}
      </div>
    </div>
  );
}

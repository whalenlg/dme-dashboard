import { useState } from "react";

// ─────────────────────────────────────────────────────────────────
//  ADD REPLAY: on the Log replay group's line in RUN REGRESSIONS, when it
//  is expanded (the 951: the developer install, or a lite package with the
//  replay model; lite: the package's own data/ folder). Adds a recorded car log (an ftech9
//  .xlsx) as a log-replay test: the log, the car's DME and KLR images (its
//  own files, or a DME + KLR pair from the ROM pair list), its injectors
//  (cc/min at 3 bar), its fuel pressure regulator (bar) and the window to
//  replay. POST <bridge>/runall/replays runs dme_klr/replay/add_replay_test.py,
//  which keeps the test on this machine's disk ($DMEKLR_TMP/replay_tests),
//  not in git; the group lists it on the next refresh, with a ✕ that
//  removes it (ReplayRemoveButton: DELETE <bridge>/runall/replays/<name>).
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
export function ReplayAddButton({ url, presets, locked, onAdded, lite = false }) {
  // where the bridge keeps the tests: $DMEKLR_TMP, which run_lite.sh sets to the package's data/
  const where = lite ? "this computer (the package's data/replay_tests)" : 'this machine ($DMEKLR_TMP/replay_tests), not in git';
  const [open, setOpen] = useState(false);
  const pairs = (presets ?? []).filter(p => p.dme && p.klr);
  const [form, setForm] = useState({ file: null, src: 'files', dmeFile: null, klrFile: null, setup: '',
                                     cc: '384', bar: '2.5', start: '0', end: '60', name: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);     // {ok, text}
  const setup = pairs.find(p => p.name === form.setup) ?? pairs[0];
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }));
  const cc = +form.cc, bar = +form.bar, s0 = +form.start, s1 = +form.end;
  const files = form.src === 'files';
  const nameOk = !form.name || /^replay_[A-Za-z0-9_]+$/.test(form.name);
  const ok = !!form.file && (files ? !!form.dmeFile && !!form.klrFile : !!setup) && cc >= 50 && cc <= 3000
    && bar >= 1 && bar <= 8 && form.start !== '' && s0 >= 0 && s1 >= s0 + 1 && nameOk;
  const onWhat = files ? `${form.dmeFile?.name} + ${form.klrFile?.name}` : setup?.name;

  const add = async () => {
    setBusy(true); setMsg(null);
    try {
      const roms = files
        ? { dme_name: form.dmeFile.name, dme_b64: await base64Of(form.dmeFile),
            klr_name: form.klrFile.name, klr_b64: await base64Of(form.klrFile) }
        : { dme: setup.dme, klr: setup.klr };
      const body = JSON.stringify({ xlsx_name: form.file.name, xlsx_b64: await base64Of(form.file), ...roms,
                                    inj_cc: cc, fpr_bar: bar, start_s: s0, end_s: s1, ...(form.name ? { name: form.name } : {}) });
      const r = await fetch(`${url}/runall/replays`, { method: 'POST', body });
      const t = await r.text();
      if (!r.ok) { setMsg({ ok: false, text: t || `HTTP ${r.status}` }); return; }
      const j = JSON.parse(t);
      setMsg({ ok: true, text: `Added ${j.name}: ${s0}–${s1} s of ${form.file.name} on ${onWhat}, kept on this machine (not in git).` });
      setForm(f => ({ ...f, file: null, dmeFile: null, klrFile: null, name: '' }));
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
          title={locked ? 'Once the run has finished'
            : `Add a recorded car log (ftech9 .xlsx) as a replay test, on the car's own ROM images; kept on ${where}`}>＋ ADD REPLAY…</button>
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
        <span style={{width:'130px'}}>ROM images</span>
        <select value={form.src} disabled={busy} style={inp} onChange={e => set('src', e.target.value)}>
          <option value="files">the car's own files</option>
          <option value="setup">a ROM setup from the list</option>
        </select>
      </label>
      {files ? <>
        <label style={lbl}>
          <span style={{width:'130px'}}>DME image</span>
          <input type="file" accept=".bin,.hex,.ihx,.mem" disabled={busy} style={{...inp,flex:1}}
            onChange={e => set('dmeFile', e.target.files?.[0] ?? null)} />
        </label>
        <label style={lbl}>
          <span style={{width:'130px'}}>KLR image</span>
          <input type="file" accept=".bin,.hex,.ihx,.mem" disabled={busy} style={{...inp,flex:1}}
            onChange={e => set('klrFile', e.target.files?.[0] ?? null)} />
        </label>
      </> : <label style={lbl}>
        <span style={{width:'130px'}}>ROM setup</span>
        <select value={setup?.name ?? ''} disabled={busy} style={{...inp,flex:1}} onChange={e => set('setup', e.target.value)}>
          {pairs.map(p => <option key={p.name} value={p.name}>{p.name} — {p.dme} + {p.klr}</option>)}
        </select>
      </label>}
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
      <label style={lbl} title="The part of the log to replay, in seconds from its first row">
        <span style={{width:'130px'}}>Window</span>
        <input type="number" min="0" step="1" value={form.start} disabled={busy} style={{...inp,width:'70px'}}
          onChange={e => set('start', e.target.value)} />
        <span>to</span>
        <input type="number" min="1" step="1" value={form.end} disabled={busy} style={{...inp,width:'70px'}}
          onChange={e => set('end', e.target.value)} />
        <span>s</span>
      </label>
      <label style={lbl} title="replay_<letters, digits, _>; empty: made from the log's name">
        <span style={{width:'130px'}}>Test name</span>
        <input type="text" value={form.name} placeholder="replay_… (from the log's name)" disabled={busy}
          style={{...inp,flex:1,...(nameOk ? {} : { borderColor:C.red })}} onChange={e => set('name', e.target.value.trim())} />
      </label>
      <div style={{fontSize:'9px',color:C.grey}}>
        The test, its log and images are kept on {where}, and run here only (never on a regression host).
      </div>
      <div style={{display:'flex',gap:'6px',alignItems:'center'}}>
        <button style={btn(ok && !busy)} disabled={!ok || busy || locked} onClick={add}>{busy ? 'ADDING…' : 'ADD TEST'}</button>
        <button style={btn(false)} disabled={busy} onClick={() => { setOpen(false); setMsg(null); }}>CANCEL</button>
        {msg && <span style={{fontSize:'10px',color:msg.ok ? C.textBright : C.red,whiteSpace:'pre-wrap'}}>{msg.text}</span>}
      </div>
    </div>
  );
}

// ✕ on a replay test kept on this machine's disk (catalog entry disk: true):
// DELETE <bridge>/runall/replays/<name>, then onRemoved (refresh the list)
export function ReplayRemoveButton({ url, name, locked, onRemoved }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const remove = async () => {
    if (!window.confirm(`Remove the replay test ${name}? Its log and images on this machine are deleted too.`)) return;
    setBusy(true); setErr(null);
    try {
      const r = await fetch(`${url}/runall/replays/${encodeURIComponent(name)}`, { method: 'DELETE' });
      if (!r.ok) { setErr((await r.text()) || `HTTP ${r.status}`); return; }
      onRemoved?.(name);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <span style={{display:'inline-flex',alignItems:'center',gap:'4px',flexShrink:0}}>
      <button disabled={locked || busy} onClick={remove}
        title={locked ? 'Once the run has finished' : `Remove ${name} (kept on this machine, not in git)`}
        style={{padding:'0 5px',fontSize:'9px',fontFamily:'inherit',lineHeight:'14px',cursor:locked || busy ? 'default' : 'pointer',
                background:C.panelBg2,border:`1px solid ${C.border}`,color:locked || busy ? '#334433' : C.red}}>✕</button>
      {err && <span style={{fontSize:'9px',color:C.red}}>{err}</span>}
    </span>
  );
}

import { useState, useEffect, useRef } from "react";

// ─────────────────────────────────────────────────────────────────
//  MEMORY EDITOR (live mode)
//  Click a byte, a 16-bit pair or a flag bit on the DME IRAM / KLR RAM
//  views: this shows the value the sim holds now (its newest snapshot),
//  takes a new one and SAVE writes it into the running sim with the
//  bridge's `poke dme|klr <mem>[.<bit>] <val> ...` command (sim_main.cpp).
//  Paused, the sim sends a fresh snapshot at once; running, the next
//  snapshot shows it (and the firmware may overwrite it straight away).
//
//  target: {cpu: 'dme'|'klr', a, bits: 1|8|16, bit? (bits 1), hi?, lo?
//           (bits 16), n: name, d: description}
//  edit:   {send, mem: {dme, klr} newest RAM images, running}
// ─────────────────────────────────────────────────────────────────

const C = {
  panelBg:'#060e06', panelBg2:'#0a150a', border:'#0d2e0d', border2:'#1a3a1a',
  text:'#00e060', textDim:'#ccddcc', textBright:'#00ff80', amber:'#ffaa00', red:'#ff4444', blue:'#44aaff',
};
const hx = (v, n = 2) => v.toString(16).toUpperCase().padStart(n, '0');
const bin = (v, n) => v.toString(2).padStart(n, '0').replace(/(\d{8})(?=\d)/, '$1 ');

// The target's value in a RAM image (undefined: not known yet)
function memValue(ram, t) {
  if (!ram) return undefined;
  if (t.bits === 16) return ram[t.hi] === undefined || ram[t.lo] === undefined ? undefined : (ram[t.hi] << 8) | ram[t.lo];
  const v = ram[t.a];
  if (v === undefined) return undefined;
  return t.bits === 1 ? (v >> t.bit) & 1 : v;
}

// "3F", "0x3F", "3Fh" in hex; "63" or "63d" in dec (radix 'dec'), "#63"
// always dec → number, or null
function parseVal(s, radix) {
  s = s.trim().replace(/_/g, '');
  if (!s) return null;
  let m;
  if ((m = /^0x([0-9a-f]+)$/i.exec(s)) || (m = /^([0-9a-f]+)h$/i.exec(s))) return parseInt(m[1], 16);
  if ((m = /^#?(\d+)d?$/i.exec(s)) && (radix === 'dec' || s.startsWith('#') || /d$/i.test(s))) return parseInt(m[1], 10);
  if (radix === 'hex' && /^[0-9a-f]+$/i.test(s)) return parseInt(s, 16);
  return null;
}

// The poke command for value v
function pokeCmd(t, v) {
  if (t.bits === 1) return `poke ${t.cpu} ${hx(t.a)}.${t.bit} ${v}`;
  if (t.bits === 16) return `poke ${t.cpu} ${hx(t.hi)} ${hx(v >> 8)} ${hx(t.lo)} ${hx(v & 0xFF)}`;
  return `poke ${t.cpu} ${hx(t.a)} ${hx(v)}`;
}

const addrText = t => {
  const ram = t.cpu === 'dme' ? 'iram' : 'ram';
  if (t.bits === 16) return `${ram}[${hx(t.hi)}h:${hx(t.lo)}h]`;
  return `${ram}[${hx(t.a)}h]${t.bits === 1 ? `.${t.bit}` : ''}`;
};

export default function MemEditor({ target: t, edit, onClose }) {
  const max = t.bits === 1 ? 1 : t.bits === 16 ? 0xFFFF : 0xFF;
  const digits = t.bits === 16 ? 4 : 2;
  const cur = memValue(edit?.mem?.[t.cpu], t);
  const [radix, setRadix] = useState('hex');
  const [text, setText] = useState(() => cur === undefined ? '' : t.bits === 1 ? String(cur) : hx(cur, digits));
  const [saved, setSaved] = useState(null);   // {v, cur at save}: waiting for the sim to show it
  const input = useRef(null), box = useRef(null);
  useEffect(() => { input.current?.focus(); input.current?.select(); }, []);
  useEffect(() => {
    const k = e => { if (e.key === 'Escape') onClose(); };
    const w = box.current?.ownerDocument?.defaultView ?? window;   // a popout window's own
    w.addEventListener('keydown', k);
    return () => w.removeEventListener('keydown', k);
  }, [onClose]);

  const v = t.bits === 1 ? (text === '1' ? 1 : text === '0' ? 0 : null) : parseVal(text, radix);
  const bad = v === null || v < 0 || v > max;
  const live = !!edit?.send;
  const show = n => radix === 'hex' ? hx(n, digits) : String(n);
  const setV = n => setText(show(n));
  const switchRadix = r => {
    if (r === radix) return;
    const n = parseVal(text, radix);
    setRadix(r);
    if (n !== null) setText(r === 'hex' ? hx(n, digits) : String(n));
  };
  const save = () => {
    if (bad || !live) return;
    edit.send(pokeCmd(t, v));
    setSaved({ v });
  };
  const landed = saved && cur === saved.v;

  const btn = (on, col = C.textBright) => ({
    padding:'3px 10px', fontFamily:'inherit', fontSize:'10px', letterSpacing:'0.08em', cursor:'pointer',
    background: on ? `${col}22` : 'transparent', color: on ? col : C.textDim,
    border:`1px solid ${on ? col : C.border2}`, borderRadius:'2px',
  });
  const row = { display:'flex', alignItems:'center', gap:'10px', marginTop:'8px' };
  const lbl = { color:C.textDim, fontSize:'9px', letterSpacing:'0.15em', width:'70px', flexShrink:0 };
  const col = t.cpu === 'klr' ? C.blue : C.textBright;

  return (
    <div onClick={onClose} style={{position:'fixed',inset:0,background:'#020502cc',zIndex:200,
         display:'flex',alignItems:'center',justifyContent:'center'}}>
      <div ref={box} onClick={e => e.stopPropagation()} role="dialog" aria-label={`Edit ${addrText(t)}`}
           style={{background:C.panelBg,border:`1px solid ${col}`,borderRadius:'4px',padding:'14px 18px',
                   width: t.bits === 16 ? '520px' : '440px',maxWidth:'92vw',textAlign:'left',boxShadow:`0 0 18px ${col}33`,fontSize:'12px',color:C.text}}>
        <div style={{display:'flex',alignItems:'baseline',gap:'8px'}}>
          <span style={{color:col,fontSize:'9px',letterSpacing:'0.2em'}}>EDIT {t.cpu.toUpperCase()} {t.bits === 1 ? 'FLAG' : 'MEMORY'}</span>
          <button onClick={onClose} title="Close (Esc)" style={{marginLeft:'auto',background:'none',border:'none',
                  color:C.textDim,cursor:'pointer',fontSize:'14px',fontFamily:'inherit'}}>✕</button>
        </div>
        <div style={{color:C.textBright,fontSize:'14px',fontWeight:'bold',margin:'2px 0 4px'}}>
          {addrText(t)}{t.n ? <>&nbsp;&nbsp;{t.n}</> : null}
        </div>
        {t.d && <div style={{color:C.textDim,fontSize:'10px',lineHeight:'1.4',maxHeight:'60px',overflow:'auto'}}>{t.d}</div>}

        <div style={{...row,marginTop:'12px'}}>
          <span style={lbl}>CURRENT</span>
          <span style={{color:cur === undefined ? '#335533' : C.textBright,fontWeight:'bold',fontSize:'15px'}}>
            {cur === undefined ? '--' : t.bits === 1 ? cur : `0x${hx(cur, digits)}`}
          </span>
          {cur !== undefined && t.bits !== 1 && (
            <span style={{color:C.textDim,fontSize:'10px'}}>{cur}d&nbsp;&nbsp;{bin(cur, t.bits)}b</span>
          )}
        </div>

        <div style={row}>
          <span style={lbl}>NEW VALUE</span>
          {t.bits === 1 ? (
            <span style={{display:'flex',gap:'6px'}}>
              {[0, 1].map(b => (
                <button key={b} style={{...btn(v === b, col),fontSize:'13px',width:'34px'}} onClick={() => setText(String(b))}>{b}</button>
              ))}
            </span>
          ) : (
            <>
              <input ref={input} value={text} onChange={e => setText(e.target.value)}
                     onKeyDown={e => { if (e.key === 'Enter') save(); }}
                     spellCheck={false} aria-label="New value"
                     style={{width:'90px',background:'#020802',color:bad && text ? C.red : C.textBright,
                             border:`1px solid ${bad && text ? C.red : C.border2}`,borderRadius:'2px',
                             padding:'4px 6px',fontFamily:'inherit',fontSize:'14px',fontWeight:'bold'}} />
              <span style={{display:'flex',gap:'2px'}}>
                <button style={btn(radix === 'hex', col)} onClick={() => switchRadix('hex')}>HEX</button>
                <button style={btn(radix === 'dec', col)} onClick={() => switchRadix('dec')}>DEC</button>
              </span>
            </>
          )}
        </div>
        {t.bits !== 1 && (
          <div style={row}>
            <span style={lbl}>BITS</span>
            <span style={{display:'flex',gap: t.bits === 16 ? '1px' : '2px'}}>
              {Array.from({ length: t.bits }, (_, i) => t.bits - 1 - i).map(b => {
                const on = !bad && ((v >> b) & 1) === 1;
                return (
                  <button key={b} title={`bit ${b}: click to flip`} disabled={bad}
                          onClick={() => setV(v ^ (1 << b))}
                          style={{width: t.bits === 16 ? '18px' : '22px',height:'24px',padding:0,fontFamily:'inherit',fontSize:'11px',fontWeight:'bold',
                                  cursor: bad ? 'default' : 'pointer', borderRadius:'2px',
                                  marginLeft: b === 7 && t.bits === 16 ? '6px' : 0,
                                  background: on ? `${col}33` : '#0a0f0a', color: on ? col : '#335533',
                                  border:`1px solid ${on ? col : '#1a3a1a'}`}}>
                    {bad ? '·' : (v >> b) & 1}
                  </button>
                );
              })}
            </span>
          </div>
        )}
        {t.bits !== 1 && (
          <div style={{...row,marginTop:'2px'}}>
            <span style={lbl} />
            <span style={{color:'#557755',fontSize:'9px'}}>
              {bad && text ? `not a value: ${radix === 'hex' ? 'hex' : 'decimal'} 0 to ${radix === 'hex' ? hx(max, digits) : max}` : 'bit ' + (t.bits - 1) + ' … bit 0'}
            </span>
          </div>
        )}

        <div style={{...row,marginTop:'14px'}}>
          <button onClick={save} disabled={bad || !live}
                  title={!live ? 'Only in live mode: a log can\'t be changed' : `Write it into the sim: ${bad ? '' : pokeCmd(t, v)}`}
                  style={{padding:'6px 18px',fontFamily:'inherit',fontSize:'11px',letterSpacing:'0.1em',
                          cursor: bad || !live ? 'not-allowed' : 'pointer', opacity: bad || !live ? 0.4 : 1,
                          background:'#0d4a0d',border:`1px solid ${C.textBright}`,color:C.textBright}}>
            SAVE
          </button>
          <button onClick={onClose} style={{padding:'6px 14px',fontFamily:'inherit',fontSize:'11px',letterSpacing:'0.1em',
                  cursor:'pointer',background:'transparent',border:`1px solid ${C.border2}`,color:C.textDim}}>
            CLOSE
          </button>
          <span style={{fontSize:'10px',color: landed ? C.textBright : C.amber}}>
            {saved && (landed ? '✓ written: the sim now holds it' : edit.running ? 'sent: shown with the next snapshot' : 'sent…')}
          </span>
        </div>
        <div style={{color:'#557755',fontSize:'9px',marginTop:'10px',lineHeight:'1.4'}}>
          {edit?.running
            ? 'The sim is running: the value is written now, and the firmware may change it again at once. Pause first to set it and step from there.'
            : 'Written into the paused sim now; it carries on from it at RUN or STEP. Not in the write log (no instruction made it).'}
        </div>
      </div>
    </div>
  );
}

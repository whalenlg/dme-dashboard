import { useState, useEffect, useRef } from "react";
import { CARS, defaultCarUrl } from "./allCars.js";

// ─────────────────────────────────────────────────────────────────
//  The header title as a car picker (live mode): the car this page is
//  connected to, and every other car whose bridge answers, to move to its
//  live page. Each bridge says which car it runs (GET /version: variant).
//  A page served by a bridge (the lite build, ?live on :8951 and the
//  others) goes to the other bridge's own page; a dev server or the
//  published page stays where it is and connects to it (?live=<url>).
// ─────────────────────────────────────────────────────────────────

const CAR_TITLES = {
  '951': 'PORSCHE 951 DME AND KLR',
  na:    'PORSCHE 944 NA DME',
  e30:   'BMW E30 325i DME',
  '911': 'PORSCHE 911 CARRERA 3.2 DME',
};
const POLL_MS = 10000;

// The bridges that answer now: [{ id, url }], in CARS order
function useLiveBridges(currentUrl) {
  const [up, setUp] = useState([]);
  useEffect(() => {
    let gone = false;
    const urls = [...new Set([currentUrl, ...CARS.map(defaultCarUrl)].filter(Boolean))];
    const probe = async () => {
      const found = await Promise.all(urls.map(async url => {
        try {
          const ctl = new AbortController();
          const t = setTimeout(() => ctl.abort(), 1500);
          const r = await fetch(`${url}/version`, { signal: ctl.signal });
          clearTimeout(t);
          const v = r.ok ? (await r.json())?.variant : null;
          return v && CAR_TITLES[v] ? { id: v, url } : null;
        } catch { return null; }
      }));
      if (gone) return;
      // one entry per car (the connected bridge first, then its default port)
      const byCar = new Map();
      for (const b of found) if (b && !byCar.has(b.id)) byCar.set(b.id, b);
      setUp(CARS.map(c => byCar.get(c.id)).filter(Boolean));
    };
    probe();
    const timer = setInterval(probe, POLL_MS);
    window.addEventListener('focus', probe);
    return () => { gone = true; clearInterval(timer); window.removeEventListener('focus', probe); };
  }, [currentUrl]);
  return up;
}

// Move this tab to another bridge's live page
function goToBridge(url, currentUrl) {
  const here = window.location.origin;
  const servedByBridge = (() => { try { return new URL(currentUrl).origin === here; } catch { return false; } })();
  if (servedByBridge) { window.location.href = `${url}/?live`; return; }
  const q = new URLSearchParams(window.location.search);
  q.set('live', url);
  window.location.search = q.toString();
}

// The title with its ▶: when other cars' bridges are up, ▶ opens a list of
// them (▼ while open); otherwise ▶ is just the title's marker
export default function CarPicker({ car, liveUrl }) {
  const bridges = useLiveBridges(liveUrl);
  const others = liveUrl ? bridges.filter(b => b.id !== car) : [];
  const title = CAR_TITLES[car] ?? CAR_TITLES['951'];
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = e => { if (!ref.current?.contains(e.target)) setOpen(false); };
    const esc = e => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  if (!others.length) return <>▶ {title}</>;
  return (
    <span ref={ref} style={{ position:'relative' }}>
      <span role="button" tabIndex={0} aria-haspopup="menu" aria-expanded={open}
            title="Move to another car's live simulator (the bridges running now)"
            onClick={() => setOpen(o => !o)}
            onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen(o => !o); } }}
            style={{ cursor:'pointer', display:'inline-block', width:'1.1em' }}>{open ? '▼' : '▶'}</span>
      {' '}{title}
      {open && (
        <div role="menu" style={{ position:'absolute', top:'100%', left:0, marginTop:'4px', zIndex:1000,
                                  background:'#030803', border:'1px solid #3a5a3a', padding:'3px 0',
                                  whiteSpace:'nowrap', textAlign:'left', boxShadow:'0 4px 12px #000a' }}>
          {others.map(b => (
            <div key={b.id} role="menuitem" tabIndex={0}
                 onClick={() => goToBridge(b.url, liveUrl)}
                 onKeyDown={e => { if (e.key === 'Enter') goToBridge(b.url, liveUrl); }}
                 onMouseEnter={e => { e.currentTarget.style.background = '#0d4a0d'; }}
                 onMouseLeave={e => { e.currentTarget.style.background = 'transparent'; }}
                 style={{ padding:'4px 12px', cursor:'pointer' }}>▶ {CAR_TITLES[b.id]}</div>
          ))}
        </div>
      )}
    </span>
  );
}

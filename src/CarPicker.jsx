import { useState, useEffect } from "react";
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

// The title: a drop-down when other cars' bridges are up, plain text otherwise
export default function CarPicker({ car, liveUrl, style }) {
  const bridges = useLiveBridges(liveUrl);
  const others = bridges.filter(b => b.id !== car);
  const title = CAR_TITLES[car] ?? CAR_TITLES['951'];
  if (!liveUrl || !others.length) return <>{title}</>;
  return (
    <select value={car} title="Move to another car's live simulator (the bridges running now)"
            onChange={e => { const b = bridges.find(x => x.id === e.target.value); if (b) goToBridge(b.url, liveUrl); }}
            style={{ font:'inherit', color:'inherit', letterSpacing:'inherit', textShadow:'inherit',
                     background:'transparent', border:'none', borderBottom:'1px dashed #3a5a3a',
                     cursor:'pointer', padding:0, margin:0, ...style }}>
      <option value={car} style={{ background:'#030803' }}>{title}</option>
      {others.map(b => <option key={b.id} value={b.id} style={{ background:'#030803' }}>{CAR_TITLES[b.id]}</option>)}
    </select>
  );
}

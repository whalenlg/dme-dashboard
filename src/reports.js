// The RUN REGRESSIONS group reports (CategoryReport.jsx) and REGION/ALT
// (RegionCat.jsx): the groups, and how a row's log is described.

export const REPORT_CATS = [
  { cat: 'idle', label: 'IDLE', title: 'Idle tests next to warm_idle_5s: settled rpm, fuel, dwell, idle valve and its integral, the sensor readback' },
  { cat: 'closed_loop', label: 'CLOSED LOOP', title: 'Closed-loop drive cycles: rpm target and reached, fuel, O2 and lambda integrator swing, dwell cap, overrun cut and re-entry, serial DONE lines, a row per condition-cycle phase' },
  { cat: 'open_loop', label: 'OPEN LOOP', title: 'Open-loop RPM sweeps, ignition and idle valve: rpm, fuel, timing and dwell at the top against the dwell cap, cold idle valve, load droop; timing and dwell against rpm' },
  { cat: 'knock', label: 'KNOCK', title: 'Knock tests: pulses injected and detected, per-cylinder retard peak and end, boost pulled, the blink code and when it set' },
  { cat: 'dme_faults', label: 'DME FAULTS', title: 'DME sensor faults: the injected value read back, fuel and idle valve integral against the baseline, O2 state, fault signatures confirmed' },
  { cat: 'klr_faults', label: 'KLR FAULTS', title: 'KLR sensor and wiring faults: the blink code and when it set, trigger / ignition inputs, TPS raw, fault signatures confirmed' },
  { cat: 'boost', label: 'BOOST', title: 'Boost tests: MAP peak and settled, boost target, control valve duty, the blink code and when it set' },
];

const COL = { textDim:'#ccddcc', amber:'#ffaa00', red:'#ff4444', grey:'#557755', hi:'#338ced' };

export const fmtAge = s => s == null ? '—' : s < 90 ? `${Math.round(s)} s` : s < 5400 ? `${Math.round(s / 60)} min`
  : s < 172800 ? `${(s / 3600).toFixed(1)} h` : `${Math.round(s / 86400)} d`;

// A row's state, in a word or two, and its colour
export function stateLabel(x) {
  if (x.state === 'done') return x.run === 'older' ? ['older run', COL.amber] : ['this run', COL.textDim];
  if (x.state === 'running') return ['running', COL.hi];
  if (x.state === 'queued') return [x.mtime ? 'queued; older log' : 'queued', COL.grey];
  if (x.state === 'not run') return ['never run', COL.grey];
  if (x.state === 'incomplete') return ['incomplete', COL.red];
  return [x.mtime ? `${x.state}; older log` : x.state, COL.grey];
}


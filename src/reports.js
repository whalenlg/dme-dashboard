// The RUN REGRESSIONS group reports, one per test group (by its anchor in
// test_groups.json), on the group's line: CategoryReport.jsx for most,
// RegionCat.jsx for 'region', fqs_analysis.py's text for 'fqs'. Also how a
// row's log is described.

export const REPORT_CATS = [
  { cat: 'idle', anchor: 'tests-idle', label: 'IDLE', title: 'Idle tests next to warm_idle_5s: settled rpm (the bench holds 840), fuel, dwell, the ROM\'s idle speed target, the idle valve integral, the sensor readback' },
  { cat: 'closed_loop', anchor: 'tests-closed-loop-drive-cycles', label: 'CLOSED LOOP', title: 'Closed-loop drive cycles: rpm target and reached, fuel, O2 and lambda integrator swing, dwell cap, overrun cut and re-entry, serial DONE lines, a row per condition-cycle phase' },
  { cat: 'open_loop', anchor: 'tests-open-loop-rpm-sweeps-ignition-and-idle-valve', label: 'OPEN LOOP', title: 'Open-loop RPM sweeps, ignition and idle valve: rpm, fuel, timing and dwell at the top against the dwell cap, cold idle valve, load droop; timing and dwell against rpm' },
  { cat: 'knock', anchor: 'tests-knock', label: 'KNOCK', title: 'Knock tests: pulses injected and detected, per-cylinder retard peak and end, boost pulled, the blink code and when it set' },
  { cat: 'dme_faults', anchor: 'tests-dme-sensor-faults', label: 'DME FAULTS', title: 'DME sensor faults: the injected value read back, fuel and idle valve integral against the baseline, O2 state, fault signatures confirmed' },
  { cat: 'klr_faults', anchor: 'tests-klr-sensor-and-wiring-faults', label: 'KLR FAULTS', title: 'KLR sensor and wiring faults: the blink code and when it set, trigger / ignition inputs, TPS raw, fault signatures confirmed' },
  { cat: 'region', anchor: 'tests-region-and-altitude', label: 'REGION/ALT', title: 'The region and altitude tests (US, California/Japan, RoW, Switzerland/Sweden) against their baselines (cl_ramp_to_3000 / 6000, warm_idle_5s), one table per ROM pair: fuel %, timing °, rpm and load changes and their expected ranges' },
  { cat: 'fqs', anchor: 'tests-fuel-quality-sweeps', label: 'FQS ANALYSIS', title: 'fqs_analysis.py (run_all.sh step 5) on the iverilog and Verilator dash logs as they are now: how each FQS position changes the injector pulse width and the ignition timing' },
  { cat: 'boost', anchor: 'tests-boost', label: 'BOOST', title: 'Boost tests: MAP peak and settled, boost target, control valve duty, the blink code and when it set' },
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

// a report's tables, for CompareTable: one per ROM folder and simulator
export const compareTables = roms => roms.flatMap(r => r.sides.map(sd => ({
  key: `${r.rom}/${sd.sim}`, rows: sd.rows,
  short: roms.some(o => o.sides.length > 1) ? `${r.rom} ${sd.sim === 'verilator' ? 'VL' : 'IV'}` : r.rom,
  title: `${r.rom} · ${sd.sim === 'verilator' ? 'Verilator' : 'iverilog'} · ${sd.images?.DME ?? '?'} + ${sd.images?.KLR ?? '?'}` })));

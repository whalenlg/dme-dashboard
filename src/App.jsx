import { Footer } from "./footer.jsx";
import { RomName } from "./romEdits.jsx";
import { shownName } from "./romNames.js";
import { useState, useCallback, useMemo, useEffect, useLayoutEffect, useRef, memo, startTransition, useContext } from "react";
import {
  LineChart, ComposedChart, Line, XAxis, YAxis, Tooltip,
  ResponsiveContainer, CartesianGrid, ReferenceLine, DefaultTooltipContent
} from "recharts";
import TimelineTab from "./TimelineTab.jsx";
import MapsTab from "./MapsTab.jsx";
import { IRAM_MAP, KLR_KNOWN, BIT_LABELS, BIT_DESC, prpmToRpm, ntcLinToC, battRawToV } from "./memDefs.js";
import LivePanel from "./LivePanel.jsx";
import MemEditor from "./MemEditor.jsx";
import RunAllPanel from "./RunAllPanel.jsx";
import { useRunAll } from "./runAll.js";
import AllCarsPanel from "./AllCarsPanel.jsx";
import { useAllCarsQueue } from "./allCars.js";
import { Popout } from "./popout.jsx";
import { usePopouts } from "./popouts.js";
import { ATM_KPA, mapKpa, gaugePsi, boostParts, fmtBoost } from "./boost.js";
import { useLiveSim, DEFAULT_LIVE_URL, parseProf } from "./liveSim.js";
import PerfPanel from "./PerfPanel.jsx";
import { useSimVersion, versionLabel } from "./version.js";
import { parseHeaderLine, formatWarning, headerLabel } from "./logFormat.js";
import LogList from "./LogList.jsx";
import CarPicker from "./CarPicker.jsx";
import { SAMPLE_LOGS, logCarOf } from "./samples.js";
import CompareLogsPanel from "./CompareLogs.jsx";
import { thin, extent, inRange } from "./thin.js";
import { CursorContext, CursorLine } from "./cursor.jsx";
import { useZoom, zoomHandlers, ZoomBox, DragArea, ZoomBar } from "./zoom.jsx";


// ─────────────────────────────────────────────────────────────────
//  GROUP COLOUR MAP
// ─────────────────────────────────────────────────────────────────
const GROUPS = {
  reg:    { color: '#8888bb', label: 'Registers'   },
  adc:    { color: '#44aaff', label: 'ADC Inputs'  },
  lambda: { color: '#cc66ff', label: 'Lambda'      },
  flags:  { color: '#ffaa00', label: 'Bit Flags'   },
  ign:    { color: '#ff8844', label: 'Ignition'    },
  rpm:    { color: '#66ffaa', label: 'RPM / Crank' },
  timer:  { color: '#44cccc', label: 'Timers'      },
  fuel:   { color: '#aaffaa', label: 'Fuel / Load' },
  sys:    { color: '#aaaaaa', label: 'System'      },
  enrich: { color: '#ff88cc', label: 'Enrichment'  },
  isv:    { color: '#ff44aa', label: 'ISV'         },
  misc:   { color: '#99cc99', label: 'Work Area'   },
};

const PHASE_COLORS = {
  fuelcut: '#ff4444',
  cold:    '#44aaff',
  sync:    '#66ffaa',
  lambda:  '#cc66ff',
  isv:     '#ff44aa',
  warn:    '#ffaa00',
  enrich:  '#ff88cc',
  info:    '#888888',
};

// ─────────────────────────────────────────────────────────────────
//  BOOST MAP TABLE — JS port of the identical table in klr_tb.v's
//  -DBOOST model (which itself was sourced from the '89 KLR boost
//  map documented at https://jhnbyrn.github.io/951-KLR-PAGES/
//  klr_memory_map.html). Used here to compute the *target* boost
//  the firmware should be reading, for comparison against the
//  actual observed reading (ram[0x52]) on the new Boost Control tab.
// ─────────────────────────────────────────────────────────────────
const BOOST_RPM_BP = [0, 1864, 2041, 2254, 2446, 2674, 2948, 3164, 3415, 3708, 4057, 4479, 4724, 4998, 5653, 6050];
const BOOST_THR_BP = [57.0, 61.3, 65.6, 69.9, 74.2, 78.5, 82.8, 87.1];
const BOOST_TABLE = [
  [137,141,144,145,145,146,146,148,148,148,150,150,150,152,152,152], // 57.0%
  [139,141,145,151,154,157,157,158,158,158,158,158,158,158,158,158], // 61.3%
  [139,141,148,157,164,167,167,170,170,167,167,167,166,165,165,165], // 65.6%
  [141,142,159,170,177,180,180,180,180,177,176,175,174,171,171,171], // 69.9%
  [143,145,171,190,193,193,193,193,193,191,188,186,184,182,180,180], // 74.2%
  [145,152,180,206,206,206,206,206,206,208,206,206,206,206,206,194], // 78.5%
  [145,152,180,206,206,206,206,206,206,208,206,206,206,206,206,194], // 82.8%
  [145,152,180,206,206,206,206,206,206,208,206,206,206,206,206,194], // 87.1%
];

// Throttle% for the boost MAP table, from ram[0x43] — the KLR firmware's
// own throttle-cycling valve map input register (same source klr_tb.v's
// -DBOOST model now reads directly, replacing the earlier tps_raw-based
// approximation that was producing confirmed mismatches). Calibration:
// ram[0x43]=1 -> 58%, ram[0x43]=0x1C(28) -> 88%, linear between (and
// beyond — the boost table's own interpolation clamps out-of-range
// throttle% at its edges, so no clamping needed here).
function ram43ToThrottlePct(ram43) {
  if (ram43 == null) return null;
  return 58.0 + (ram43 - 1.0) * 30.0 / 27.0;
}

// Bilinear interpolation over BOOST_TABLE, clamped at the table edges
// (no extrapolation) — mirrors klr_tb.v's -DBOOST model exactly.
// Returns the target value in "software units" (same post-+10-offset
// scale as ram[0x52] itself, i.e. directly comparable to the actual
// observed reading without any further correction).
function boostTargetSoftwareUnits(rpm, throttlePct) {
  if (rpm == null || throttlePct == null) return null;
  let r = Math.max(BOOST_RPM_BP[0], Math.min(BOOST_RPM_BP[BOOST_RPM_BP.length-1], rpm));

  let rLo = 0, rHi = BOOST_RPM_BP.length - 1;
  for (let i = 0; i < BOOST_RPM_BP.length - 1; i++) {
    if (r >= BOOST_RPM_BP[i] && r <= BOOST_RPM_BP[i+1]) { rLo = i; rHi = i+1; }
  }
  const rFrac = BOOST_RPM_BP[rHi] !== BOOST_RPM_BP[rLo]
    ? (r - BOOST_RPM_BP[rLo]) / (BOOST_RPM_BP[rHi] - BOOST_RPM_BP[rLo]) : 0;

  let tLo, tHi, tFrac;
  if (throttlePct <= BOOST_THR_BP[0]) {
    tLo = 0; tHi = 0; tFrac = 0;
  } else if (throttlePct >= BOOST_THR_BP[BOOST_THR_BP.length-1]) {
    tLo = tHi = BOOST_THR_BP.length - 1; tFrac = 0;
  } else {
    tLo = 0; tHi = BOOST_THR_BP.length - 1;
    for (let j = 0; j < BOOST_THR_BP.length - 1; j++) {
      if (throttlePct >= BOOST_THR_BP[j] && throttlePct <= BOOST_THR_BP[j+1]) { tLo = j; tHi = j+1; }
    }
    tFrac = BOOST_THR_BP[tHi] !== BOOST_THR_BP[tLo]
      ? (throttlePct - BOOST_THR_BP[tLo]) / (BOOST_THR_BP[tHi] - BOOST_THR_BP[tLo]) : 0;
  }

  const v00 = BOOST_TABLE[tLo][rLo], v01 = BOOST_TABLE[tLo][rHi];
  const v10 = BOOST_TABLE[tHi][rLo], v11 = BOOST_TABLE[tHi][rHi];
  const v0 = v00 + (v01 - v00) * rFrac;
  const v1 = v10 + (v11 - v10) * rFrac;
  return v0 + (v1 - v0) * tFrac;
}

// ─────────────────────────────────────────────────────────────────
//  PORT DEFINITIONS
// ─────────────────────────────────────────────────────────────────
const PORT_DEFS = {
  P1: [
    {bit:7, name:'O2_LEAN',   dir:'IN',  desc:'O2/Lambda sensor top threshold: 1=lean (sensor < 0.45V), 0=rich'},
    {bit:6, name:'O2_RICH',   dir:'IN',  desc:'O2/Lambda sensor bottom threshold: 1=lean or crossover (sensor < 0.50V), 0=rich'},
    {bit:5, name:'KLR_TRIGGER',dir:'OUT', desc:'Ignition/trigger signal to KLR trigger input — triggered by extint1_handler at computed spark angle'},
    {bit:4, name:'IDLE_SPD',  dir:'OUT', desc:'Idle speed positioner output — also used as firmware watchdog heartbeat'},
    {bit:3, name:'UNUSED',    dir:'?',   desc:'Unused — P1.3 not connected to any DME function'},
    {bit:2, name:'DME_RELAY', dir:'OUT', desc:'DME main relay / fuel pump relay driver — active-low'},
    {bit:1, name:'TACH/KLRIgn',dir:'OUT', desc:'Ignition signal output — drives both the tachometer (instrument cluster rev counter) and the KLR ignition input'},
    {bit:0, name:'INJ_OUT',   dir:'OUT', desc:'Fuel injector driver — active-low pulse width set by FUEL_HB/LB (iram[4B:4A])'},
  ],
  P2: [
    {bit:7, name:'ADR_A15', dir:'OUT', desc:'External address bit 15 (high byte output during MOVX)'},
    {bit:6, name:'ADR_A14', dir:'OUT', desc:'External address bit 14'},
    {bit:5, name:'ADR_A13', dir:'OUT', desc:'External address bit 13'},
    {bit:4, name:'ADR_A12', dir:'OUT', desc:'External address bit 12'},
    {bit:3, name:'ADR_A11', dir:'OUT', desc:'External address bit 11'},
    {bit:2, name:'ADC_S2',  dir:'OUT', desc:'ADC mux channel select bit 2 — P2[2:0] selects ch0..7'},
    {bit:1, name:'ADC_S1',  dir:'OUT', desc:'ADC mux channel select bit 1'},
    {bit:0, name:'ADC_S0',  dir:'OUT', desc:'ADC mux bit 0 (0=AFM, 1=Batt, 2=AirNTC, 3=Coolant, 4=AltCorr, 5=spare, 6=TPS, 7=FQS)'},
  ],
  P3: [
    {bit:7, name:'/RD',      dir:'OUT', desc:'External RAM read strobe — active-low'},
    {bit:6, name:'/WR',      dir:'OUT', desc:'External RAM write strobe — active-low'},
    {bit:5, name:'T1/AC',    dir:'IN',  desc:'Timer 1 external clock / A/C compressor clutch input'},
    {bit:4, name:'T0/CODE',  dir:'IN',  desc:'Timer 0 / Codes plug (variant select) — floating=0xFF (default tune)'},
    {bit:3, name:'INT1/CRNK',dir:'IN',  desc:'External INT1 / Crank speed sensor — falling edge = tooth pulse'},
    {bit:2, name:'INT0/REF', dir:'IN',  desc:'External INT0 / Crank reference sensor — falling edge = TDC reference'},
    {bit:1, name:'TXD/LMB',  dir:'OUT', desc:'TXD serial / lambda diagnostic bit-bang (P3.1 dual use when bit1Fh=TXDLambdaDiag)'},
    {bit:0, name:'RXD',      dir:'IN',  desc:'Serial receive — diagnostic communications'},
  ],
};

// The 944 NA (no KLR): P1.1 drives the coil's final stage itself (pin 1),
// and P1.5 (pin 31) is not connected
const NA_PORT_DEFS = {
  ...PORT_DEFS,
  P1: PORT_DEFS.P1.map(b =>
    b.bit === 5 ? {bit:5, name:'NC (pin 31)', dir:'OUT', desc:'Not connected on the 944 NA: on the 951 this is the trigger to the KLR'}
    : b.bit === 1 ? {bit:1, name:'SPARK/TACH', dir:'OUT', desc:'Ignition: drives the coil final stage (pin 1) directly: coil on while low, spark as it rises; also the tachometer'}
    : b),
};

// ─────────────────────────────────────────────────────────────────
//  KLR 8048 PORT DEFINITIONS
// ─────────────────────────────────────────────────────────────────
const KLR_PORT_DEFS = {
  P1: [
    {bit:7, name:'ADC_CH2',   dir:'IN',  desc:'ADC input channel 2'},
    {bit:6, name:'ADC_CH1',   dir:'IN',  desc:'ADC input channel 1'},
    {bit:5, name:'FULL_LOAD', dir:'OUT', desc:'Full-load / WOT flag output → DME TPS ch6'},
    {bit:4, name:'ADC_CH0',   dir:'IN',  desc:'ADC input channel 0'},
    {bit:3, name:'ADC_A2',    dir:'OUT', desc:'ADC mux address bit 2'},
    {bit:2, name:'ADC_A1',    dir:'OUT', desc:'ADC mux address bit 1'},
    {bit:1, name:'ADC_A0',    dir:'OUT', desc:'ADC mux address bit 0'},
    {bit:0, name:'ADC_START', dir:'OUT', desc:'ADC start conversion'},
  ],
  P2: [
    {bit:7, name:'IGN_OUT',   dir:'OUT', desc:'Ignition coil output → DME ign input (processed spark signal)'},
    {bit:6, name:'IGN_OUT_N', dir:'OUT', desc:'Ignition coil output active-low complement'},
    {bit:5, name:'CV_PWM',    dir:'OUT', desc:'Boost control valve (CV) PWM output'},
    {bit:4, name:'KNOCK_DET', dir:'OUT', desc:'Diag LED Output'},
    {bit:3, name:'P2_3',      dir:'?',   desc:'P2.3 — function TBD'},
    {bit:2, name:'P2_2',      dir:'?',   desc:'P2.2 — function TBD'},
    {bit:1, name:'P2_1',      dir:'?',   desc:'P2.1 — function TBD'},
    {bit:0, name:'P2_0',      dir:'?',   desc:'P2.0 — function TBD'},
  ],
};

// Parse compact dashboard snapshot line:
//   [DS] <time_ms>,<256-hex-iram>,<p1hex><p2hex><p3hex>,<rpm>[,<16-hex-adc>]
//   adc: the testbench's ADC channel inputs 0-7 (newer logs only)
function parseDsLine(line) {
  // Strip "[DS] " prefix
  const body = line.replace(/^(?:DME:\s*)?\[DS\]\s*/,'').trim();
  const parts = body.split(',');
  if (parts.length < 3) return null;
  const t    = parseInt(parts[0]);
  const hex  = parts[1].trim();
  const ports = parts[2].trim();
  if (isNaN(t) || hex.length < 256) return null;

  const snap = { iram: {}, t, raw: line };
  // Unpack 128 iram bytes — skip 'xx' (X-state/uninitialised) entries
  for (let i = 0; i < 128; i++) {
    const byteStr = hex.slice(i*2, i*2+2);
    if (byteStr.indexOf('x') === -1 && byteStr.indexOf('X') === -1) {
      const v = parseInt(byteStr, 16);
      if (!isNaN(v)) snap.iram[i] = v;
    }
  }
  // Unpack ports (6 hex chars: P1 P2 P3)
  if (ports.length >= 6) {
    snap.p1 = parseInt(ports.slice(0,2), 16);
    snap.p2 = parseInt(ports.slice(2,4), 16);
    snap.p3 = parseInt(ports.slice(4,6), 16);
  }
  // Fourth field: RPM from reference sensor edge timing (0 = not yet synced)
  if (parts.length >= 4) {
    const rpm = parseInt(parts[3].trim());
    if (!isNaN(rpm) && rpm > 0) snap.refRpm = rpm;
  }
  // Fifth field: what each ADC channel is being fed, not what's in iram
  if (parts.length >= 5 && /^[0-9a-f]{16}$/i.test(parts[4].trim())) {
    const a = parts[4].trim();
    snap.adcIn = Array.from({ length: 8 }, (_, i) => parseInt(a.slice(i*2, i*2+2), 16));
  }
  return snap;
}

// DME: [SER] <ms>,<tester on>,<peek addr asked>,<frames>,<rpm><adv><fuel><peek>,
//   <7Ah for that peek>,<next slot>,<slot 0..5 bytes>,<hellos>,<replies>
// (dme_klr_dashboard_tb's serial diagnostic tester / TXD decoder)
function parseSerLine(line) {
  const p = line.replace(/^DME:\s*\[SER\]\s*/, '').trim().split(',');
  if (p.length < 10) return null;
  const hx = (str, i) => parseInt(str.slice(i * 2, i * 2 + 2), 16);
  const t = parseInt(p[0]);
  if (isNaN(t)) return null;
  return {
    t, tester: p[1] === '1', peekReq: parseInt(p[2], 16), frames: parseInt(p[3]),
    rpm: hx(p[4], 0), adv: hx(p[4], 1), fuel: hx(p[4], 2), peek: hx(p[4], 3),
    peekAddr: parseInt(p[5], 16), slot: parseInt(p[6]),
    slots: Array.from({ length: 6 }, (_, i) => hx(p[7], i)),
    hellos: parseInt(p[8]), replies: parseInt(p[9]),
  };
}

function parseStatusLine(line) {
  const snap = { iram: {}, raw: line };
  const tm = line.match(/t=(\d+)\s*ms/);
  if (!tm) return null;
  snap.t = parseInt(tm[1]);

  // Named single-byte:  name(HH)=0xNN
  for (const m of line.matchAll(/([a-zA-Z_]\w*)\(([0-9A-Fa-f]{1,2})\)=0x([0-9A-Fa-f]{1,4})/g)) {
    const addr = parseInt(m[2], 16);
    const val  = parseInt(m[3], 16);
    snap[m[1].toLowerCase()] = val;
    snap.iram[addr] = val;
  }
  // Named 16-bit:  name(HH:LL)=0xNNNN
  for (const m of line.matchAll(/([a-zA-Z_]\w*)\(([0-9A-Fa-f]{1,2}):([0-9A-Fa-f]{1,2})\)=0x([0-9A-Fa-f]{1,4})/g)) {
    const addrH = parseInt(m[2], 16);
    const addrL = parseInt(m[3], 16);
    const val16 = parseInt(m[4], 16);
    snap[m[1].toLowerCase()] = val16;
    snap.iram[addrH] = (val16 >> 8) & 0xFF;
    snap.iram[addrL] = val16 & 0xFF;
  }
  // Lambda triple:  lmbdadj(AA:BB:CC)=0xNN/0xNN/0xNN
  const lm = line.match(/lmbdadj\(([0-9a-f]+):([0-9a-f]+):([0-9a-f]+)\)=0x([0-9a-f]+)\/0x([0-9a-f]+)\/0x([0-9a-f]+)/i);
  if (lm) {
    [parseInt(lm[1],16), parseInt(lm[2],16), parseInt(lm[3],16)].forEach((a,i) => {
      snap.iram[a] = parseInt(lm[4+i], 16);
    });
    snap.lmbdadj_unc   = parseInt(lm[4], 16);
    snap.lmbdadj_lean  = parseInt(lm[5], 16);
    snap.lmbdadj_nlean = parseInt(lm[6], 16);
  }
  // Standalone (HH)=0xNN — flags without name prefix
  for (const m of line.matchAll(/\(([0-9A-Fa-f]{2})\)=0x([0-9A-Fa-f]{1,2})/g)) {
    const addr = parseInt(m[1], 16);
    const val  = parseInt(m[2], 16);
    if (snap.iram[addr] === undefined) snap.iram[addr] = val;
  }
  // Explicit RPM in status line: prpm(37)=0x15 (840 RPM)
  const rpmEx = line.match(/prpm[^=]*=0x[0-9a-f]+\s+\((\d+)\s+RPM\)/i);
  if (rpmEx) snap.explicitRpm = parseInt(rpmEx[1]);
  // Explicit ground-truth temps in status line: coolant(13)=0xde (80 degC).
  // Prefer these over the NTC-curve estimate when present — 9999 degC is a
  // startup sentinel for "sensor not yet sampled", so it's ignored.
  const coolEx = line.match(/coolant\([0-9A-Fa-f]{1,2}\)=0x[0-9A-Fa-f]+\s+\((-?\d+)\s*degC\)/i);
  if (coolEx) { const v = parseInt(coolEx[1]); if (v < 200) snap.explicitCoolantC = v; }
  const airEx = line.match(/airtemp\([0-9A-Fa-f]{1,2}\)=0x[0-9A-Fa-f]+\s+\((-?\d+)\s*degC\)/i);
  if (airEx) { const v = parseInt(airEx[1]); if (v < 200) snap.explicitAirC = v; }
  return snap;
}

function parsePhaseLine(line) {
  const tm = line.match(/t=(\d+)\s*ms/);
  if (!tm) return null;
  const msg = line.replace(/^(?:DME:\s*)?\[PHASE\]\s*t=\d+\s*ms\s*/,'').trim();
  let category = 'info';
  if (/FUEL CUT/i.test(msg))               category = 'fuelcut';
  else if (/COLD.START/i.test(msg))        category = 'cold';
  else if (/ENGINE SYNC/i.test(msg))       category = 'sync';
  else if (/LAMBDA|O2/i.test(msg))         category = 'lambda';
  else if (/ISV/i.test(msg))               category = 'isv';
  else if (/WATCHDOG|WDOG/i.test(msg))     category = 'warn';
  else if (/AFTER.START ENRICH/i.test(msg))category = 'enrich';
  else if (/ENRICH|MAP1140|UseMap/i.test(msg)) category = 'enrich';
  else if (/INTERRUPT BLOCK/i.test(msg))   category = 'sync';
  return { t: parseInt(tm[1]), msg, category };
}

// Stable sorted insert by t: same order as pushing everything and then
// Array.sort (stable), without re-sorting the whole list on every line.
function insertByT(arr, item) {
  if (!arr.length || arr[arr.length - 1].t <= item.t) { arr.push(item); return; }
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid].t <= item.t) lo = mid + 1; else hi = mid; }
  arr.splice(lo, 0, item);
}

// Drop the oldest entries once a list passes max (down to 3/4 of max, so
// trimming is occasional). Returns how many were dropped.
function trimFront(arr, max) {
  if (!max || arr.length <= max) return 0;
  const n = arr.length - Math.floor(max * 3 / 4);
  arr.splice(0, n);
  return n;
}

// What live mode keeps: about the last 10 simulated minutes (DS + STATUS
// every 100 ms per CPU, ~100 KLR [PHASE] lines per second at idle)
const LIVE_MAX = { snapshots: 12000, status: 6000, phases: 60000, lookups: 8000 };   // lookups: points per map

// Incremental DME log parser: push() lines as they arrive (live sim) and
// read result() whenever needed, instead of re-parsing the whole log text.
// max = { snapshots, phases } caps what is kept (oldest dropped first).
// Replay runs (944turbo_dme_klr dme_klr/replay, expect_to_dash.py) add the
// recorded car log's own outputs at each log row's sim time:
//   REPLAY: [EXPECT] t=<ms> row=<i> seg=<n> ign_adv=30.0 inj_ms=3.8 ...
// One object per line: t plus every key=value as a number
function parseExpectLine(line) {
  const e = {};
  for (const [, k, v] of line.matchAll(/(\w+)=(-?[\d.]+)/g)) e[k] = +v;
  return e.t == null || Number.isNaN(e.t) ? null : e;
}

// Map / table lookups from dme_klr_dashboard_tb.v (MAPS tab):
//   DME: [LKUP] <ms>,M<map>,<result>,<xa>=<xv>[,<ya>=<yv>]   numbered map
//   DME: [LKUP] <ms>,T<addr>,<result>,<xa>=<xv> | in=<index> directly addressed table
// -> { id: 'M27' | 'T112E', p: { t, v, in: [[addr|'in', value], ...] } }, all but t hex
function parseLookupLine(line) {
  const f = line.slice(line.indexOf(']') + 1).trim().split(',');
  const t = parseFloat(f[0]), v = parseInt(f[2], 16);
  if (f.length < 3 || Number.isNaN(t) || Number.isNaN(v) || !/^[MT][0-9A-Fa-f]+$/.test(f[1])) return null;
  const inputs = f.slice(3).map(kv => {
    const [k, x] = kv.split('=');
    return [k === 'in' ? 'in' : parseInt(k, 16), parseInt(x, 16)];
  }).filter(([k, x]) => k != null && !Number.isNaN(k) && !Number.isNaN(x));
  const id = f[1][0] === 'T' ? `T${f[1].slice(1).toUpperCase()}` : `M${parseInt(f[1].slice(1), 10)}`;
  return { id, p: { t, v, in: inputs } };
}

function dmeLogParser(max = {}) {
  const snapshots = [], phases = [], expect = [];
  // lookups: id -> points, appended in place; lookupsVer counts changes so
  // memos can key on it without copying every series on each live tick
  const lookups = {};
  let lookupsVer = 0;
  // The KLR's lookups (KLR: [LKUP], same format, T<addr> ids), for KLR MAPS
  const klrLookups = {};
  let klrLookupsVer = 0;
  // rom: { dme, klr: { file, sha } } from the DME:/KLR: [ROM] lines the run
  // scripts put at the top of a dash.log (rom_stamp.py), or { file, sha: null }
  // from a full sim log's "DME: ROM loaded from <path>" lines; null in older logs
  let rom = null;
  // header: the LOG: [HEADER] line (logFormat.js): log format, software,
  // simulator; null in a log from before it (format 1)
  let header = null;
  // prof: { dme, klr } from the DME:/KLR: [PROF] lines a regression run ends
  // with (the routine profile, parseProf), for the PERF windows; null if none
  let prof = null;
  let dropped = 0, out = null;   // out: last result's arrays, reused while nothing changes
  // Annotate each snapshot with last valid raw temp bytes so Overview
  // can carry-forward across mid-scan raw ADC artifacts.
  // Same 0x57 floor as ntcToC (a raw ADC scan byte, not yet linearised)
  const validTemp = v => v !== undefined && v >= 0x57;
  const validAfm  = v => v !== undefined && v >= 0x08 && v <= 0xF0;
  const validTps  = v => v !== undefined && v >= 0x50;
  let lastCoolantRaw = undefined, lastAirRaw = undefined, lastAfmRaw = undefined, lastTpsRaw = undefined;
  let lastCoolantC = undefined, lastAirC = undefined;
  let lastDsIram = {};
  const addSnap = s => {
    if (!s) return;
    if (validTemp(s.iram[0x13])) lastCoolantRaw = s.iram[0x13];
    if (validTemp(s.iram[0x12])) lastAirRaw     = s.iram[0x12];
    // Only use STATUS snapshots for AFM shadow — DS iram[0x10] is unreliable
    if (s.raw?.includes('[STATUS]') && validAfm(s.iram[0x10])) lastAfmRaw = s.iram[0x10];
    if (validTps(s.iram[0x16]))  lastTpsRaw     = s.iram[0x16];
    if (s.explicitCoolantC !== undefined) lastCoolantC = s.explicitCoolantC;
    if (s.explicitAirC     !== undefined) lastAirC     = s.explicitAirC;
    s._prevCoolant  = lastCoolantRaw;
    s._prevAir      = lastAirRaw;
    s._prevAfm      = lastAfmRaw;
    s._prevTps      = lastTpsRaw;
    s._prevCoolantC = lastCoolantC;
    s._prevAirC     = lastAirC;
    // Track last DS iram for gap-filling STATUS snapshots
    if (!s.raw?.includes('[STATUS]')) {
      lastDsIram = s.iram;
    } else {
      // Fill STATUS iram gaps from previous DS snapshot
      s.iram = { ...lastDsIram, ...s.iram };
    }
    snapshots.push(s);
    out = null;
  };
  return {
    push(lines) {
      for (const line of lines) {
        const t = line.trim();
        if (t.startsWith('[DS]') || t.startsWith('DME: [DS]'))             addSnap(parseDsLine(t));
        else if (t.startsWith('[STATUS]'))                                  addSnap(parseStatusLine(t));
        else if (t.startsWith('[PHASE]') || t.startsWith('DME: [PHASE]'))  { const p = parsePhaseLine(t); if (p) { insertByT(phases, p); out = null; } }
        else if (t.startsWith('DME: [STATUS]'))                            addSnap(parseStatusLine(t.replace(/^DME: /,'')));
        else if (t.startsWith('DME: [SER]')) {
          // the serial diag frames at this snapshot: on the DS snapshot of the same time
          const r = parseSerLine(t);
          const last = r && snapshots.findLast(x => x.t === r.t && !x.raw?.includes('[STATUS]'));
          if (last) { last.ser = r; out = null; }
        }
        else if (t.startsWith('REPLAY: [EXPECT]'))                         { const e = parseExpectLine(t); if (e) { insertByT(expect, e); out = null; } }
        else if (t.startsWith('LOG: [HEADER]')) { header ??= parseHeaderLine(t); }
        else if (t.startsWith('DME: [ROM]') || t.startsWith('KLR: [ROM]')) {
          const m = t.match(/^(DME|KLR): \[ROM\] (\S+) sha=(\S+)/);
          if (m) rom = { ...rom, [m[1].toLowerCase()]: { file: m[2], sha: m[3] } };
        }
        else if (/^(DME|KLR): ROM loaded from /.test(t)) {
          // The file name only (a [ROM] line, with the hash, wins)
          const m = t.match(/^(DME|KLR): ROM loaded from (.+?)\s*$/);
          const cpu = m?.[1].toLowerCase();
          if (m && !rom?.[cpu]) rom = { ...rom, [cpu]: { file: m[2].split(/[\\/]/).pop(), sha: null } };
        }
        else if (t.startsWith('DME: [PROF]') || t.startsWith('KLR: [PROF]')) {
          const cpu = t.slice(0, 3).toLowerCase();
          const pr = parseProf(`${cpu} ${t.slice(12)}`);
          if (pr) prof = { ...prof, [cpu]: pr };
        }
        else if (t.startsWith('DME: [LKUP]')) {
          const l = parseLookupLine(t);
          if (l) {
            const arr = (lookups[l.id] ??= []);
            arr.push(l.p);
            trimFront(arr, max.lookups);
            lookupsVer++;
          }
        }
        else if (t.startsWith('KLR: [LKUP]')) {
          const l = parseLookupLine(t);
          if (l) {
            const arr = (klrLookups[l.id] ??= []);
            arr.push(l.p);
            trimFront(arr, max.lookups);
            klrLookupsVer++;
          }
        }
      }
      const n = trimFront(snapshots, max.snapshots);
      if (n || trimFront(phases, max.phases)) out = null;
      dropped += n;
    },
    // Fresh arrays after any change, so memos keyed on them see it, and the
    // same arrays otherwise. dropped: snapshots trimmed since the last call.
    result() {
      out ??= { snapshots: snapshots.slice(), phases: phases.slice(), expect: expect.slice() };
      const r = { ...out, lookups, lookupsVer, klrLookups, klrLookupsVer, rom, header, prof, dropped };
      dropped = 0;
      return r;
    },
  };
}

function parseLog(text) {
  const p = dmeLogParser();
  p.push(text.split('\n'));
  const { snapshots, phases, expect, lookups, lookupsVer, klrLookups, klrLookupsVer, rom, header, prof } = p.result();
  return { snapshots, phases, expect, lookups, lookupsVer, klrLookups, klrLookupsVer, rom, header, prof };
}

// ─────────────────────────────────────────────────────────────────
//  KLR LOG PARSER
//  Parses [KLR] snapshot lines emitted by i8048_tb.v
//
//  Format: [KLR] <time_ms>,<128hex_64bytes_ram>,<p1hex><p2hex>,<ign><ignout><fl>
//    time_ms  : simulated ms
//    128hex   : 64 bytes of 8048 RAM as 128 hex chars
//    p1,p2    : port bytes
//    ign      : T1 input (DME tach)
//    ignout   : p2[7] ignition output
//    fl       : p1[5] full-load flag
// ─────────────────────────────────────────────────────────────────
// Incremental, like dmeLogParser; max = { snapshots, phases, status }
//
//  KLR: [SPARK] <ms>,<A|B>,<dme_btdc>,<klr_btdc>,<delay_us>,<dme31><dme57><klr73><klr3F>[,<cyl>]
//    one per KLR spark, measured against the crank model's TDC
//    (dme_klr_dashboard_tb.v) -> sparks; logs from before it was made
//    positional have t=<ms> side=.. dme_btdc=.. klr_btdc=.. retard=..
//    delay_us=.. rpm=.. dme31=.. dme57=.. klr73=.. klr3F=.. instead
function klrLogParser(max = {}) {
  const snapshots = [], phases = [], status = [], sparks = [];
  let lastPhase = null;   // last phase added, which timing-only lines merge into
  let dropped = 0;        // phases trimmed off the front since the last result()
  let out = null;         // last result's arrays, reused while nothing changes
  const addPhase = p => { insertByT(phases, p); lastPhase = p; };
  const push = lines => {
    const before = snapshots.length + status.length + phases.length + sparks.length;
    let merged = false;
    for (const line of lines) {
      const t = line.trim();

      // ── [KLR] hex snapshot ──────────────────────────────────
      if (t.startsWith('KLR: [DS]')) {
        const parts = t.slice('KLR: [DS]'.length).trim().split(',');
        if (parts.length < 2) continue;
        const time = parseInt(parts[0]);
        if (isNaN(time)) continue;
        const hex = parts[1].trim();
        const snap = { t: time, ram: {} };
        for (let i = 0; i < Math.min(hex.length / 2, 128); i++) {
          const bs = hex.slice(i * 2, i * 2 + 2);
          if (bs && !/x/i.test(bs)) {
            const v = parseInt(bs, 16); if (!isNaN(v)) snap.ram[i] = v;
          }
        }
        // Ports field may contain X for unknown bits e.g. "X76X"
        // Parse each nibble separately — skip only the unknown nibbles
        if (parts[2]) {
          const pf = parts[2].trim();
          // P1 = first two chars, P2 = next two chars
          // A nibble is valid if it's 0-9 or a-f; X/x means unknown
          const parsePartial = (hi, lo) => {
            const hv = /^[0-9a-fA-F]$/.test(hi) ? parseInt(hi, 16) : null;
            const lv = /^[0-9a-fA-F]$/.test(lo)  ? parseInt(lo, 16)  : null;
            if (hv === null && lv === null) return null;
            // Fill unknown nibble with 0 and mark as partial
            return { val: ((hv ?? 0) << 4) | (lv ?? 0), partial: hv===null||lv===null };
          };
          const p1r = parsePartial(pf[0], pf[1]);
          const p2r = parsePartial(pf[2], pf[3]);
          if (p1r !== null) { snap.p1 = p1r.val; snap.p1partial = p1r.partial; }
          if (p2r !== null) { snap.p2 = p2r.val; snap.p2partial = p2r.partial; }
        }
        if (parts[3]) snap.extra = parts[3].trim();
        snapshots.push(snap);

      // ── KLR: [STATUS] text line ─────────────────────────────
      } else if (t.startsWith('KLR: [STATUS]')) {
        const body = t.slice('KLR: [STATUS]'.length).trim();
        const tm = body.match(/t=(\d+)\s*ms/);
        if (!tm) continue;
        const s = { t: parseInt(tm[1]) };
        // Named fields
        const fields = ['pc','mb','SP','irq','ign_out','full_load','CV_PWM','tps_raw','tps_deg','timer_val'];
        for (const f of fields) {
          const m = body.match(new RegExp(f + '=(\\w+)'));
          if (m && m[1] !== 'x' && m[1] !== 'xx') s[f] = parseInt(m[1], 16);
        }
        // knock — may be 'x'
        const km = body.match(/knock=(\w+)/);
        if (km) s.knock = km[1] === 'x' ? null : parseInt(km[1], 16);
        // knock_count — cumulative decimal counter (not hex)
        const kcm = body.match(/knock_count=(\d+)/);
        if (kcm) s.knock_count = parseInt(kcm[1], 10);
        // boost_target — real internal MAP-table lookup from klr_tb.v itself
        // (authoritative — replaces the dashboard's own independent JS
        // reconstruction when present in the log). 0 when -DBOOST wasn't set.
        const btm = body.match(/boost_target=([0-9a-fA-F]+)/);
        if (btm) s.boost_target = parseInt(btm[1], 16);
        // Registers R0/R2/R4/R5
        for (const r of ['R0','R2','R4','R5']) {
          const m = body.match(new RegExp(r + '=(\\w+)'));
          if (m && m[1] !== 'x') s[r] = parseInt(m[1], 16);
        }
        // ram[n] values — bracket index is HEX (e.g. ram[33] means address 0x33),
        // matching how the KLR firmware log labels RAM addresses.
        s.ramVals = {};
        for (const m of body.matchAll(/ram\[([0-9a-fA-F]+)\]=([0-9a-fA-F]+)/g))
          s.ramVals[parseInt(m[1], 16)] = parseInt(m[2], 16);
        status.push(s);

      // ── KLR: [SPARK] measured spark angles ──────────────────
      } else if (t.startsWith('KLR: [SPARK]')) {
        const body = t.slice('KLR: [SPARK]'.length).trim();
        if (body.includes('=')) {                 // older key=value lines
          const kv = {};
          for (const m of body.matchAll(/(\w+)=(\S+)/g)) kv[m[1]] = m[2];
          const tm = parseInt(kv.t);
          if (isNaN(tm)) continue;
          const hex = k => kv[k] != null ? parseInt(kv[k], 16) : null;
          sparks.push({
            t: tm, side: kv.side,
            dme_btdc: +kv.dme_btdc, klr_btdc: +kv.klr_btdc, retard: +kv.retard, delay_us: +kv.delay_us,
            dme31: hex('dme31'), dme57: hex('dme57'), klr73: hex('klr73'), klr3F: hex('klr3F'),
          });
        } else {
          const f = body.split(',');
          const tm = parseInt(f[0]);
          if (isNaN(tm) || f.length < 6) continue;
          const hex = i => { const v = parseInt(f[5].slice(i * 2, i * 2 + 2), 16); return isNaN(v) ? null : v; };
          const dme = +f[2], klr = +f[3];
          sparks.push({
            t: tm, side: f[1], dme_btdc: dme, klr_btdc: klr, retard: +(dme - klr).toFixed(2), delay_us: +f[4],
            dme31: hex(0), dme57: hex(1), klr73: hex(2), klr3F: hex(3),
            ...(f[6] ? { cyl: parseInt(f[6]) } : {}),   // the sim's own count (newer logs)
          });
        }

      // ── NA: [SPARK] the 944 NA's sparks (no KLR) ────────────
      // <ms>,<A|B>,<btdc>,<dwell_us>,<dme31><dme57>: the DME's own spark on
      // pin 1 (P1.1, the coil's final stage), no retard; dwell_us its low time
      } else if (t.startsWith('NA: [SPARK]')) {
        const f = t.slice('NA: [SPARK]'.length).trim().split(',');
        const tm = parseInt(f[0]);
        if (isNaN(tm) || f.length < 5) continue;
        const hex = i => { const v = parseInt(f[4].slice(i * 2, i * 2 + 2), 16); return isNaN(v) ? null : v; };
        sparks.push({
          t: tm, side: f[1], dme_btdc: +f[2], klr_btdc: +f[2], retard: 0, delay_us: null, dwell_us: +f[3],
          dme31: hex(0), dme57: hex(1), klr73: null, klr3F: null, na: true,
        });

      // ── KLR: [PHASE] timing event ───────────────────────────
      } else if (t.startsWith('KLR: [PHASE]')) {
        const body = t.slice('KLR: [PHASE]'.length).trim();
        const tm = body.match(/t=(\d+)\s*ms/);
        if (!tm) continue;
        const msg = body.replace(/t=\d+\s*ms\s*/, '').trim();
        // Extract timing measurements
        const dm = msg.match(/delay_from_ign_in=([\d.]+)\s*(us|ms)/);
        const pm = msg.match(/pulse_width=([\d.]+)\s*(us|ms)/);
        // spark_delay: ign_in falling edge to ign_out falling edge (the spark)
        const sm = msg.match(/spark_delay=([\d.]+)\s*(us|ms)/);
        const spark_us = sm ? parseFloat(sm[1]) * (sm[2] === 'ms' ? 1000 : 1) : null;
        const delay_us = dm ? parseFloat(dm[1]) * (dm[2] === 'ms' ? 1000 : 1) : null;
        const pulse_ms = pm ? parseFloat(pm[1]) * (pm[2] === 'us' ? 0.001 : 1) : null;
        // Timing-only lines (no parenthetical context) — merge into previous entry
        // Never merge asserted/deasserted lines — they always need their own entry
        const isTiming = (dm || pm) && !/\(/.test(msg) &&
                         !/asserted|deasserted/i.test(msg);
        if (isTiming && lastPhase) {
          const prev = lastPhase;
          merged = true;
          if (delay_us != null) prev.delay_us = delay_us;
          if (pulse_ms != null) prev.pulse_ms = pulse_ms;
          if (spark_us != null) prev.spark_us = spark_us;
        } else {
          const p = { t: parseInt(tm[1]), msg, cat: 'klr' };
          if (delay_us != null) p.delay_us = delay_us;
          if (pulse_ms != null) p.pulse_ms = pulse_ms;
          if (spark_us != null) p.spark_us = spark_us;
          p.asserted   = /asserted/i.test(msg);
          p.deasserted = /deasserted/i.test(msg);
          addPhase(p);
        }

      // ── DME [PHASE] — bare or DME: prefixed (combined log) ───
      // Tag as cat:'dme' so KLR charts filter these out
      } else if (t.startsWith('[PHASE]') || t.startsWith('DME: [PHASE]')) {
        const p = parsePhaseLine(t);
        if (p) { p.cat = 'dme'; addPhase(p); }
      }
    }
    const added = snapshots.length + status.length + phases.length + sparks.length !== before;
    trimFront(snapshots, max.snapshots);
    trimFront(status, max.status);
    trimFront(sparks, max.phases);
    const n = trimFront(phases, max.phases);
    if (added || merged) out = null;
    dropped += n;
  };
  return {
    push,
    result() {
      out ??= { snapshots: snapshots.slice(), phases: phases.slice(), status: status.slice(), sparks: sparks.slice() };
      const r = { ...out, dropped };
      dropped = 0;
      return r;
    },
  };
}

function parseKLRLog(text) {
  const p = klrLogParser();
  p.push(text.split('\n'));
  const { snapshots, phases, status, sparks } = p.result();
  return { snapshots, phases, status, sparks };
}
// ─────────────────────────────────────────────────────────────────
const h2  = v => v !== undefined ? v.toString(16).toUpperCase().padStart(2,'0') : '--';
// DME throttle switch (ch6 -> iram[0x16]) as the firmware buckets it: table
// 0x1124 sorts it into the 23h.0/.1 code. < 0x89 code 3 (fault: lambda off,
// ISV fixed), 0x89-0xB7 code 2 (idle, sim 0x99), 0xB8-0xE6 code 1 (WOT, sim
// 0xCC), >= 0xE7 code 0 (off-idle, sim 0xF2). Exact matches miss the
// in-between values the full-load RC passes through (e.g. 0xCD).
const tpsState = v => v == null ? null
  : v < 0x89 ? {lbl:'FAULT',    code:3}
  : v < 0xB8 ? {lbl:'IDLE',     code:2}
  : v < 0xE7 ? {lbl:'WOT',      code:1}
  :            {lbl:'OFF-IDLE', code:0};
const h4  = v => v !== undefined ? v.toString(16).toUpperCase().padStart(4,'0') : '----';
const b8  = v => v !== undefined ? v.toString(2).padStart(8,'0') : '--------';
const b16 = v => v !== undefined ? `${b8(v >> 8)} ${b8(v & 0xFF)}` : '-------- --------';
const fuelMs = snap => {
  const hb = snap?.iram?.[0x4B] ?? 0, lb = snap?.iram?.[0x4A] ?? 0;
  return ((hb << 8) | lb) * 2 / 1000;
};
const snapRpm   = snap =>
  snap.refRpm                                            // DS log: reference sensor (authoritative)
  ?? snap.explicitRpm                                    // STATUS log with "(RPM)" annotation
  ?? ((snap.iram?.[0x21] & 1)                           // prpm fallback only after EngineSync
      ? prpmToRpm(snap.iram?.[0x37] ?? 0)
      : null);
// Latest-snapshot engine values for the LIVE banner (same sources as the Overview tiles)
// Engine values for the LIVE banner and its charts, one point per DME DS
// snapshot, from the same sources as the Overview tiles. Boost is KLR
// ram[0x52] as gauge PSI (boost.js, as on Boost Control);
// ignition and injector widths are the latest SIM: [IGN] / [INJ] pulse at
// or before each point.
// Idle control valve PWM, from the timer 1 reloads the firmware keeps in
// RAM: the timer 1 ISR (000Bh) toggles P1.4 (IDLE_SPD) and reloads TH1:TL1
// with 41h:40h when it sets P1.4, 45h:44h when it clears it. Each phase
// lasts 10000h - reload counts (2 us each). Duty = the P1.4-high share.
const icvPwm = ir => {
  const r = (h, l) => ir[h] != null && ir[l] != null ? 0x10000 - ((ir[h] << 8) | ir[l]) : null;
  const hi = r(0x41, 0x40), lo = r(0x45, 0x44);
  if (hi == null || lo == null || hi + lo === 0) return null;
  return { pct: 100 * hi / (hi + lo), hi, lo, hz: 1e6 / (2 * (hi + lo)) };
};

// A point is final once a later DME snapshot exists (the KLR snapshot and
// pulses at its time are logged before that), so it is built only once
// ROM 1171h: rev limit on ENGINE_RPM_RAW (37h), 0xA2 = 6480 rpm in every image here
const REV_LIMIT_RAW = 0xA2;
const livePoints = new WeakMap();   // DME snapshot → its series point
const liveSeries = (dmeSnaps, klrSnaps, ign) => {
  const out = [];
  let k = -1, di = -1, ki = -1, ii = -1;
  const lastT = dmeSnaps.findLast(s => s.t != null)?.t;
  for (const s of dmeSnaps) {
    if (s.t == null) continue;
    while (k + 1 < klrSnaps.length && klrSnaps[k + 1].t <= s.t) k++;
    while (di + 1 < ign.dme.length && ign.dme[di + 1].t <= s.t) di++;
    while (ki + 1 < ign.klr.length && ign.klr[ki + 1].t <= s.t) ki++;
    while (ii + 1 < ign.inj.length && ign.inj[ii + 1].t <= s.t) ii++;
    const done = s.t < lastT ? livePoints.get(s) : null;
    if (done) { out.push(done); continue; }
    const b = k >= 0 ? klrSnaps[k].ram?.[0x52] : null;
    const fuelCut = ((s.iram?.[0x23] ?? 0) >> 5) & 1;
    // Rev limiter: fire_inj is also skipped while ENGINE_RPM_RAW (37h, 40
    // rpm/count) is above ROM 1171h (0xA2 = 6480 rpm in the 86, 89 and
    // performance images): ROM 0166h does subb #limit - 37h, then
    // orl C,23h.5; jc. 23h.5 is not set, so 4A:4B still reads ~11 ms.
    const revCut = !fuelCut && (s.iram?.[0x37] ?? 0) > REV_LIMIT_RAW;
    const cut = fuelCut || revCut;
    const revMs = snapRpm(s) > 0 ? 60000 / snapRpm(s) : null;
    // No injector edge for 2+ revs while fuelling: P1.0 (injector, low =
    // on) is either held low (a command longer than a rev: fire_inj
    // reloads T0 before it overflows) or idle high (no fire_inj at all).
    // The snapshot's P1 tells which; without it, assume held.
    const stale = ii >= 0 && revMs != null && !cut && s.t - ign.inj[ii].t > 2 * revMs;
    const pinHigh = s.p1 != null && (s.p1 & 1) === 1;
    const held = stale && !pinHigh;
    const idle = stale && pinHigh;
    // The pulse that ends a held-open stretch reports the whole stretch
    // (hundreds of ms). It is not a per-rev pulse, so plot it as held (one
    // rev) too; otherwise it shows as a huge spike and stays on the chart
    // through a fuel cut, since no new pulse replaces it.
    const lastW = ii >= 0 ? ign.inj[ii].w : null;
    const endHeld = lastW != null && revMs != null && !cut && !idle && lastW > 2 * revMs;
    // Fuel cut (coast or overload) or rev limit: the firmware skips
    // fire_inj, so the injector is closed. Plot 0, not the last pulse.
    const injMs = cut || idle ? 0
      : held || endHeld ? +revMs.toFixed(3)
      : lastW != null ? +lastW.toFixed(3) : null;
    const pt = {
      t:       s.t,
      rpm:     snapRpm(s),
      // inj: measured injector low time on P1.0 (fire_inj loads T0 with
      // 4A:4B + 5 x iram[54h] dead time, 2 us/count). fuel: the firmware's
      // commanded FUEL_PULSE word 4A:4B alone, which is not clamped to a rev.
      inj:     injMs,
      injHeld: held || endHeld,
      injHeldMs: held || endHeld ? injMs : null,
      injDuty: cut || idle ? 0 : held || endHeld ? 100
        : lastW != null && revMs != null ? Math.min(100, +(lastW / revMs * 100).toFixed(1)) : null,
      injOver: !cut && snapRpm(s) > 0 &&
               fuelMs(s) + 5 * (s.iram?.[0x54] ?? 0) * 0.002 > 60000 / snapRpm(s),
      // fuel is the word itself, also during a cut (the firmware keeps
      // computing it but skips fire_inj); fuelCutMs draws those points red
      fuel:    +fuelMs(s).toFixed(3),
      fuelCutMs: cut ? +fuelMs(s).toFixed(3) : null,
      fuelCut: cut ? 1 : 0,
      revCut,
      afm:     s._prevAfm ?? s.iram?.[0x10] ?? null,
      tps:     s._prevTps ?? s.iram?.[0x16] ?? null,
      load:    s.iram?.[0x49] ?? null,
      boost:   b != null ? +gaugePsi(b).toFixed(2) : null,
      // DME A_5 is high for all but ~30 us of each spark, so its high time
      // is the spark-to-spark interval (60000 / rpm / 2), not a dwell
      dmeIgn:  di >= 0 ? +ign.dme[di].w.toFixed(3) : null,
      klrIgn:  ki >= 0 ? +ign.klr[ki].w.toFixed(3) : null,
      // Overload / fuel cutoff timer (58h); 21h.0 pre-timer, 21h.1 lockout
      ovl:     s.iram?.[0x58] ?? null,
      ovlPre:  ((s.iram?.[0x21] ?? 0) & 1) === 1,
      ovlLock: ((s.iram?.[0x21] ?? 0) & 2) === 2,
    };
    if (s.t < lastT) livePoints.set(s, pt);
    out.push(pt);
  }
  return out;
};
// Same length, same first time, same newest point (earlier points only
// depend on data that had already arrived when they were computed)
const sameSeries = (a, b) => {
  if (a.length !== b.length || a[0]?.t !== b[0]?.t) return false;
  const x = a[a.length - 1], y = b[b.length - 1];
  return !x || Object.keys(y).every(k => x[k] === y[k]);
};
// Returns null below 0x57 (≈16 °C): kept from the earlier scale's −40 °C
// cut-off, where iram still holds the raw ADC scan byte because the
// firmware's linearisation hasn't run yet. A genuinely cold engine reads
// here too; the sim's STATUS degC is preferred wherever it exists.
const ntcToC = v => {
  if (v == null || v === undefined) return null;
  return v >= 0x57 ? ntcLinToC(v) : null;
};
// Dwell: iram[0x2F] is in half-teeth (132 teeth × 2 edges = 264 ht/rev)
// 1 half-tooth = 360°/264 = 1.364°
// dwell_ms = half_teeth × 60000 / (RPM × 264)
const HT_PER_REV = 264;
// per: half-teeth a revolution (the 911's 129 teeth: 258)
const dwellHtToDeg = (ht, per = HT_PER_REV) => ht != null ? +(ht * 360 / per).toFixed(1) : null;
const dwellHtToMs  = (ht, rpm, per = HT_PER_REV) => (ht != null && rpm >= 40)
  ? (ht * 60000 / (rpm * per)).toFixed(2) : '--';

// ─────────────────────────────────────────────────────────────────
//  STYLES  (all inline — zero external CSS deps)
// ─────────────────────────────────────────────────────────────────
const C = {
  bg:'#040a04', panelBg:'#060e06', panelBg2:'#0a150a',
  border:'#0d2e0d', border2:'#1a3a1a',
  text:'#00e060', textDim:'#ccddcc', textBright:'#00ff80',
  amber:'#ffaa00', red:'#ff4444', blue:'#44aaff',
};

const S = {
  root:{background:C.bg,color:C.text,fontFamily:"'Share Tech Mono','Courier New',monospace",
        fontSize:'12px',minHeight:'100vh',display:'flex',flexDirection:'column'},
  hdr:{background:C.panelBg,borderBottom:`2px solid ${C.border}`,padding:'8px 14px',
       display:'flex',alignItems:'center',gap:'12px',flexWrap:'wrap'},
  title:{fontFamily:"'Orbitron','Courier New',monospace",fontSize:'15px',fontWeight:900,
         color:C.textBright,letterSpacing:'0.08em',textShadow:`0 0 12px ${C.textBright}66`,margin:0},
  sub:{color:'#88bb88',fontSize:'9px',letterSpacing:'0.2em',marginTop:'1px'},
  version:{color:'#88bb88',fontSize:'10px',fontWeight:400,letterSpacing:'0.05em',marginLeft:'10px',
           fontFamily:"'Courier New',monospace",border:'1px solid #3a5a3a',borderRadius:'3px',padding:'0 5px',
           verticalAlign:'middle',cursor:'default',textShadow:'none'},
  tabBar:{background:C.panelBg,borderBottom:`1px solid ${C.border}`,flexShrink:0},
  tabRow:{display:'flex',gap:'2px',padding:'4px 10px 0'},
  tabRowKlr:{display:'flex',gap:'2px',padding:'2px 10px 0',borderTop:`1px solid #0a2a0a`},
  tab:a=>({padding:'4px 12px',cursor:'pointer',fontFamily:'inherit',fontSize:'10px',
           letterSpacing:'0.08em',border:'none',outline:'none',
           background:a?'#0d2e0d':'transparent',color:a?C.textBright:C.textDim,
           borderTop:a?`1px solid ${C.textBright}`:'1px solid transparent',transition:'all .15s'}),
  tabKlr:a=>({padding:'4px 12px',cursor:'pointer',fontFamily:'inherit',fontSize:'10px',
              letterSpacing:'0.08em',border:'none',outline:'none',
              background:a?'#001a22':'transparent',color:a?'#44aaff':C.textDim,
              borderTop:a?`1px solid #44aaff`:'1px solid transparent',transition:'all .15s'}),
  content:{padding:'10px',flex:1,overflow:'auto'},
  panel:{background:C.panelBg,border:`1px solid ${C.border}`,borderRadius:'2px',
         padding:'10px',marginBottom:'10px'},
  panelTitle:{color:C.textDim,fontSize:'9px',letterSpacing:'0.2em',textTransform:'uppercase',
              borderBottom:`1px solid ${C.border}`,paddingBottom:'4px',marginBottom:'8px'},
  metric:{background:C.panelBg2,border:`1px solid ${C.border}`,borderRadius:'2px',
          padding:'8px 6px',textAlign:'center'},
  metricLbl:{color:C.textDim,fontSize:'9px',letterSpacing:'0.12em',textTransform:'uppercase'},
  metricVal:{color:C.textBright,fontSize:'18px',
             fontFamily:"'Orbitron','Courier New',monospace",textShadow:`0 0 6px ${C.textBright}44`},
  metricUnit:{color:C.textDim,fontSize:'9px'},
  btn:v=>({padding:'6px 16px',background:v==='p'?'#0d4a0d':C.panelBg,
           border:`1px solid ${v==='p'?C.textBright:C.border}`,
           color:v==='p'?C.textBright:C.textDim,fontFamily:'inherit',
           fontSize:'11px',letterSpacing:'0.1em',cursor:'pointer'}),
  scrubber:{background:C.panelBg,borderTop:`1px solid ${C.border}`,borderBottom:`1px solid ${C.border}`,
            padding:'6px 14px',display:'flex',alignItems:'center',gap:'10px',flexShrink:0},
  memCell:(hasVal,hot)=>({
    background: hot?'#0f2a0f':hasVal?C.panelBg2:'#060d06',
    border:`1px solid ${hot?C.textBright:hasVal?C.border2:C.border}`,
    borderRadius:'2px',padding:'4px 3px',cursor:'pointer',
    transition:'all .1s',
  }),
  logOverlay:{position:'fixed',inset:0,background:'#020502ee',display:'flex',
              alignItems:'center',justifyContent:'center',zIndex:100},
  logBox:{background:C.panelBg,border:`1px solid #0d4a0d`,borderRadius:'4px',
          padding:'18px',width:'600px',maxWidth:'92vw'},
};

// ─────────────────────────────────────────────────────────────────
//  MAIN APP
// ─────────────────────────────────────────────────────────────────
// Latest value, but passed on at most once per ms (0 = straight through)
function useThrottled(value, ms) {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    if (!ms) return;
    const id = setTimeout(() => { last.current = Date.now(); setShown(value); },
                          Math.max(0, last.current + ms - Date.now()));
    return () => clearTimeout(id);
  }, [value, ms]);
  return ms ? shown : value;
}
const LIVE_CHART_MS = 2000;

// Tab rows: DME, KLR, then DME + KLR together
const DME_TABS = ['overview','ports','iram','charts','rpm_charts','phase','diag','maps','rpm_maps'];
const KLR_ROW  = ['klr','klr_ports','klr_iram','klr_charts','klr_rpm_charts','klr_phase','klr_diag','klr_maps','klr_rpm_maps'];
// (KLR MAPS keep the DME scrubber: their cursor and click-to-seek follow the DME snapshots)
const KLR_TABS = ['klr','klr_ports','klr_iram','klr_charts','klr_rpm_charts','klr_phase','klr_diag'];
const ALL_TABS = [...DME_TABS, ...KLR_ROW, 'timeline'];
const CHART_TABS = ['charts','rpm_charts','timeline','maps','rpm_maps','klr_maps','klr_rpm_maps'];
const TAB_LABEL = {
  overview:'DME OVERVIEW', ports:'DME PORTS', iram:'DME IRAM', charts:'DME CHARTS', rpm_charts:'DME RPM CHARTS',
  phase:'DME PHASE', diag:'DME DIAG', maps:'DME MAPS', rpm_maps:'DME RPM MAPS',
  klr:'KLR OVERVIEW', klr_ports:'KLR PORTS', klr_iram:'KLR IRAM', klr_charts:'KLR CHARTS', klr_rpm_charts:'KLR RPM CHARTS',
  klr_phase:'KLR PHASE', klr_diag:'KLR DIAG', klr_maps:'KLR MAPS', klr_rpm_maps:'KLR RPM MAPS', timeline:'TIMELINE',
};
const TAB_TITLE = {
  maps:'DME map and table lookup results over time', rpm_maps:'DME maps that take rpm as an input, against rpm',
  klr_maps:'KLR map and table lookup results over time', klr_rpm_maps:'KLR maps and tables against the engine speed',
};
const NO_ROWS = [];
// The user manual, kept with the simulator (944turbo_dme_klr docs/USER_MANUAL.md)
const MANUAL_URL = 'https://github.com/whalenlg/944turbo_dme_klr/blob/main/docs/USER_MANUAL.md';

// The DME values at one scrubber position (log review has one; each live
// window has its own, see LiveTabWindow)
function dmeAt(snapshots, idx) {
  const snap = snapshots[idx] || { iram:{} };
  // Port bytes from the latest snapshot that logged them (the [DS]
  // lines; STATUS snapshots in between carry none), so the PORTS tab
  // holds its values between [DS] lines instead of blinking to '?'.
  // T0 (P3.4): the region code plug, 1 = closed (CA/Japan or CH/Sweden)
  let ports = null;
  for (let i = idx; i >= 0; i--) {
    const s = snapshots[i];
    if (s && (s.p1 != null || s.p3 != null)) { ports = { p1:s.p1, p2:s.p2, p3:s.p3 }; break; }
  }
  // Merged iram: current snap + fill gaps from nearest prior DS snapshot
  let iram = snap.iram ?? {};
  if (snapshots.length) {
    const base = {};
    for (let i = Math.min(idx, snapshots.length - 1); i >= 0; i--) {
      const s = snapshots[i];
      if (s && !s.raw?.includes('[STATUS]')) { Object.assign(base, s.iram); break; }
    }
    // (STATUS values take priority)
    iram = { ...base, ...(snap.iram ?? {}) };
  }
  return {
    snap, iram, ports,
    fuelMsV:  fuelMs(snap),
    fuelNext: (((iram[0x4F]||0)<<8)|(iram[0x4E]||0))*2/1000,
    load16:   ((iram[0x46]||0)<<8)|(iram[0x47]||0),
    wu16:     ((iram[0x58]||0)<<8)|(iram[0x59]||0),
    lmbd16:   ((iram[0x1B]||0)<<8)|(iram[0x1C]||0),
  };
}
// The snapshot nearest time t
function nearestIdx(sn, t) {
  let best = 0;
  for (let i = 1; i < sn.length; i++)
    if (Math.abs(sn[i].t - t) < Math.abs(sn[best].t - t)) best = i;
  return best;
}

export default function DMEDashboard() {
  const [logFileName, setLogFileName] = useState('');
  const [data, setData]         = useState({ snapshots:[], phases:[], expect:[] });
  const [klrData, setKlrData]     = useState({ snapshots:[], phases:[], status:[], sparks:[] });
  const [klrIdx, setKlrIdx]       = useState(0);
  const [klrPlaying, setKlrPlaying] = useState(false);
  const [klrPlaySpeed, setKlrPlaySpeed] = useState(100);
  const [idx, setIdx]           = useState(0);
  const [tab, setTab]           = useState('overview');
  const [tooltip, setTooltip]   = useState(null);
  const [showLog, setShowLog]   = useState(true);
  const [naLog, setNaLog]       = useState(false);   // the loaded log is a 944 NA's (no KLR)
  const [logCar, setLogCar]     = useState('951');   // the loaded log's car (logCarOf)
  const [playing, setPlaying]   = useState(false);
  const [playSpeed, setPlaySpeed] = useState(100); // ms between steps

  // Live simulator (dme_klr/live/bridge.mjs). ?live or ?live=<bridge url>
  // connects on load; otherwise the LIVE button does.
  const [liveUrl, setLiveUrl] = useState(() => {
    const v = new URLSearchParams(window.location.search).get('live');
    return v === null ? null : (v && v !== '1' ? v : DEFAULT_LIVE_URL);
  });
  // Time-axis zoom shared by DME CHARTS, KLR CHARTS and TIMELINE ([t0, t1] or null = all)
  const [zoom, setZoom] = useState(null);
  // The RPM-axis chart tabs' zoom ([rpm0, rpm1]), apart from the time zoom
  const [rpmZoom, setRpmZoom] = useState(null);
  const [rpmMapZoom, setRpmMapZoom] = useState(null);   // DME RPM MAPS: rpm range
  const [klrRpmMapZoom, setKlrRpmMapZoom] = useState(null);   // KLR RPM MAPS: rpm range
  // Live mode: each tab (and each code debugger) opens in a window of its own
  const popouts = usePopouts();
  const liveTabs = liveUrl ? ALL_TABS.filter(t => popouts.wins[t]) : [];
  const shown = liveUrl ? liveTabs : [tab];
  const { closeAll: closePopouts } = popouts;
  useEffect(() => { if (!liveUrl) closePopouts(); }, [liveUrl, closePopouts]);
  const liveRef = useRef(liveUrl);
  useEffect(() => { liveRef.current = liveUrl; }, [liveUrl]);
  // New sim lines go through incremental parsers (re-parsing the whole run
  // every tick grew without bound); fresh = the bridge replayed from scratch
  const liveParsers = useRef(null);
  const handleLiveLines = useCallback((lines, fresh) => {
    if (!liveRef.current) return;
    if (fresh || !liveParsers.current)
      liveParsers.current = { dme: dmeLogParser(LIVE_MAX), klr: klrLogParser(LIVE_MAX) };
    liveParsers.current.dme.push(lines);
    liveParsers.current.klr.push(lines);
    const { dropped: _dd, ...dme } = liveParsers.current.dme.result();
    const { dropped: _kd, ...klr } = liveParsers.current.klr.result();
    // A transition: React renders the new data in short slices that the
    // browser can interrupt, instead of one long frame per update
    startTransition(() => {
      if (fresh) { setZoom(null); setRpmZoom(null); setRpmMapZoom(null); setKlrRpmMapZoom(null); }
      setData(d => d.snapshots === dme.snapshots && d.phases === dme.phases && d.lookupsVer === dme.lookupsVer && d.klrLookupsVer === dme.klrLookupsVer ? d : dme);
      setKlrData(k => k.snapshots === klr.snapshots && k.phases === klr.phases && k.status === klr.status && k.sparks === klr.sparks ? k : klr);
      // Live: these cursors stay on the newest data (what a window with
      // FOLLOW on shows); each window keeps its own cursor for FOLLOW off
      setIdx(Math.max(0, dme.snapshots.length - 1));
      setKlrIdx(Math.max(0, (klr.phases?.length ?? 0) - 1));
    });
  }, []);
  const live = useLiveSim(liveUrl, handleLiveLines);
  // The 944 NA or the E30 (a DME without a KLR: the bridge's --variant na or e30, or a log
  // with NA: lines and no KLR: ones): the KLR tabs have nothing to show
  const noKlr = liveUrl ? live.noKlr : naLog;
  // The E30 or 911 (the bridge's variant, or a log's DME image): the 944 NA's layout, its own title
  const e30 = liveUrl ? live.variant === 'e30' : logCar === 'e30';
  const v911 = liveUrl ? live.variant === '911' : logCar === '911';
  const nextSer = useMemo(() => liveUrl ? liveSeries(data.snapshots, klrData.snapshots, live.ign) : [],
                          [liveUrl, data.snapshots, klrData.snapshots, live.ign]);
  // Pulses arrive with nearly every batch but only those before the newest
  // snapshot show up in the series, so keep the old array (and skip
  // redrawing nine charts) when the recomputed one has the same points
  const [liveSer, setLiveSer] = useState(nextSer);
  if (nextSer !== liveSer && !sameSeries(liveSer, nextSer)) setLiveSer(nextSer);
  // Latest RAM images for the asm panes' operand-value column
  const liveMem = useMemo(() => {
    if (!liveUrl) return null;
    const d = data.snapshots.findLast(s => s.t != null), k = klrData.snapshots.at(-1);
    return { dme: d?.iram ?? null, klr: k?.ram ?? null };
  }, [liveUrl, data.snapshots, klrData.snapshots]);
  // Live: the IRAM / KLR RAM views' memory editors write through the sim's
  // poke command; they show (and compare with) the newest RAM image
  const memEdit = useMemo(() => liveUrl ? { send: live.send, mem: liveMem, running: live.sim.state === 'running' } : null,
                          [liveUrl, live.send, liveMem, live.sim.state]);
  useEffect(() => { if (liveUrl) { setShowLog(false); setLogFileName('live simulation'); } }, [liveUrl]);
  // Loading a static log leaves live mode: pauses the sim (LIVE reconnects
  // to it later, state intact) and hides the debug pane. ?live stays in the
  // URL so a reload goes back to the sim.
  const lastLiveUrl = useRef(liveUrl);
  // live is a new object every render, so reach send through a ref: a
  // leaveLive that changed each render would re-run the ?log= loader
  const sendRef = useRef(live.send);
  sendRef.current = live.send;
  const leaveLive = useCallback(() => {
    if (liveRef.current) { lastLiveUrl.current = liveRef.current; sendRef.current('pause'); }
    liveRef.current = null;
    setLiveUrl(null);
  }, []);
  // Connecting puts ?live in the URL; only the LIVE button's off clears it
  const setLiveParam = on => {
    const u = new URL(window.location.href);
    if (on === u.searchParams.has('live')) return;
    if (on) u.searchParams.set('live', lastLiveUrl.current && lastLiveUrl.current !== DEFAULT_LIVE_URL ? lastLiveUrl.current : '1');
    else u.searchParams.delete('live');
    window.history.replaceState(null, '', u);
  };
  useEffect(() => { if (liveUrl) { lastLiveUrl.current = liveUrl; setLiveParam(true); } }, [liveUrl]);
  // RUN REGRESSIONS: the regression suite on the bridge (RunAllPanel.jsx)
  const [showRunAll, setShowRunAll] = useState(false);
  // COMPARE LOGS (LOAD LOG's button): two logs through compare_sim_logs.py on the bridge
  const [showCompare, setShowCompare] = useState(false);
  // (the bridge last used for LIVE, or the default one)
  const [runAllUrl, setRunAllUrl] = useState(liveUrl || DEFAULT_LIVE_URL);
  // The version in the banner: the bridge's (the simulator's release), else this build's
  const simVersion = useSimVersion(liveUrl ?? DEFAULT_LIVE_URL);
  if (liveUrl && liveUrl !== runAllUrl) setRunAllUrl(liveUrl);
  const runAll = useRunAll(runAllUrl, showRunAll);
  // ALL CARS: every car's regressions from one page (AllCarsPanel.jsx; ?allcars opens it),
  // its queue held here so it moves on with the page closed; OPEN ▸ there shows one
  // car's own RUN REGRESSIONS page (carPage: its bridge) on top of it
  const [showAllCars, setShowAllCars] = useState(() => new URLSearchParams(window.location.search).has('allcars'));
  const allCars = useAllCarsQueue();
  const [carPage, setCarPage] = useState(null);
  const carRunAll = useRunAll(carPage, !!carPage);
  const runAllRun = runAll.info?.run;
  const runAllLabel = runAllRun?.running
    ? `RUN REGRESSIONS ${(runAllRun.total_s ? Math.min(99.9, 100 * runAllRun.done_s / runAllRun.total_s) : 0).toFixed(0)}%`
    : allCars.active ? `RUN REGRESSIONS · ALL CARS (${allCars.left} left)`
    : 'RUN REGRESSIONS ▸';

  // Playback engine
  useEffect(() => {
    if (!playing || data.snapshots.length === 0) return;
    const id = setInterval(() => {
      setIdx(i => {
        if (i >= data.snapshots.length - 1) {
          setPlaying(false);
          return i;
        }
        return i + 1;
      });
    }, playSpeed);
    return () => clearInterval(id);
  }, [playing, playSpeed, data.snapshots.length]);

  // KLR playback engine — steps through KLR phases (events)
  useEffect(() => {
    if (!klrPlaying || !klrData.phases?.length) return;
    const id = setInterval(() => {
      setKlrIdx(i => {
        if (i >= klrData.phases.length - 1) { setKlrPlaying(false); return i; }
        return i + 1;
      });
    }, klrPlaySpeed);
    return () => clearInterval(id);
  }, [klrPlaying, klrPlaySpeed, klrData.phases?.length]);

  // Parse a log's text and open it at the end of the run
  const openLogText = useCallback((text, fname, label = fname) => {
    // Derive test name from filename: cl_tippy_in.dash.log → cl_tippy_in
    const testName = fname.replace(/\.dash\.log$/, '').replace(/\.log$/, '');
    document.title = `DME 951 — ${testName}`;
    leaveLive();
    setLogFileName(label);
    const dme = parseLog(text);
    const klr = parseKLRLog(text);
    // A 944 NA log (dme_na: no KLR) has NA: [SPARK] lines and no KLR: lines
    const na = /^NA: \[/m.test(text) && !/^KLR: \[/m.test(text);
    setNaLog(na);
    setLogCar(logCarOf(text, na));
    setData(dme);
    setKlrData(klr);
    setZoom(null);
    setRpmZoom(null);
    // Open at the end of the run, where both scrubbers can go back from
    setIdx(Math.max(0, dme.snapshots.length - 1));
    setKlrIdx(Math.max(0, (klr.phases?.length ?? 0) - 1));
    setPlaying(false);
    setKlrPlaying(false);
    if (dme.snapshots.length || dme.phases.length ||
        klr.snapshots.length || klr.phases.length) setShowLog(false);
  }, [leaveLive]);

  // Fetch a .dash.log and open it at the end of the run
  const loadLogUrl = useCallback((url, fname, label = fname) => {
    fetch(url)
      .then(r => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.text();
      })
      .then(text => openLogText(text, fname, label))
      .catch(err => console.warn(`[DME951] log fetch failed (${url}):`, err));
  }, [openLogText]);

  // Auto-load log from ?log=<url> query param.
  // The shell script starts a temporary CORS-enabled HTTP server
  // in the log directory and passes the full URL here.
  // With neither ?log= nor ?live, the deployed build opens the bundled
  // sample log so visitors have something to look at straight away.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const logParam = params.get('log');
    if (logParam) loadLogUrl(logParam, logParam.split('/').pop());
    else if (!params.has('live')) {
      const s = SAMPLE_LOGS[params.get('car')] ?? SAMPLE_LOGS['951'];
      if (s) loadLogUrl(s.url, s.name, `${s.name} (sample)`);
    }
  }, [loadLogUrl]);

  // Only simulator .dash.log files can be loaded from disk (picked or dropped).
  // The file dialog can only filter on the last extension (.log), so the full
  // name is checked here and anything else is refused with a note in the modal.
  const [logFileErr, setLogFileErr] = useState('');
  const isDashLog = f => /\.dash\.log$/i.test(f.name);
  const refuseFile = f => setLogFileErr(`${f.name} is not a .dash.log file`);

  // Open a .dash.log from disk straight away (the same as ?log=)
  const openLogFile = useCallback(file => {
    if (!file) return;
    if (!isDashLog(file)) { refuseFile(file); return; }
    setLogFileErr('');
    file.text()
      .then(text => openLogText(text, file.name))
      .catch(err => console.warn(`[DME951] reading ${file.name} failed:`, err));
  }, [openLogText]);

  // Drag-and-drop anywhere on the LOAD LOG window
  const [logDragOver, setLogDragOver] = useState(false);
  const handleDrop = useCallback(e => {
    e.preventDefault();
    setLogDragOver(false);
    openLogFile(e.dataTransfer.files[0]);
  }, [openLogFile]);

  // BROWSE…: pick a log with the browser's file dialog. Reset the input so
  // picking the same file again still fires onChange.
  const logFileRef = useRef(null);
  const handlePick = useCallback(e => {
    const file = e.target.files?.[0];
    e.target.value = '';
    openLogFile(file);
  }, [openLogFile]);

  // The log scrubber's position (and, live, the newest data)
  const logView = useMemo(() => dmeAt(data.snapshots, idx), [data.snapshots, idx]);
  const snap = logView.snap;
  // Move the scrubber to the snapshot nearest time t (Timeline tab clicks)
  // Stable (reads the snapshots through a ref) so it doesn't re-render the
  // memoized Timeline on every live update
  const snapsRef = useRef(data.snapshots);
  useEffect(() => { snapsRef.current = data.snapshots; }, [data.snapshots]);
  const seekTo = useCallback(t => {
    const sn = snapsRef.current;
    if (!sn.length) return;
    setPlaying(false);
    setIdx(nearestIdx(sn, t));
  }, []);

  // Only the chart tabs read these, and on long runs they cost a pass
  // over every snapshot per update, so they are skipped on other tabs
  // maps: no chart rows of its own, but this throttles its live feed too
  const needCharts = shown.some(t => CHART_TABS.includes(t));
  const chartData = useMemo(() => {
    if (!needCharts) return NO_ROWS;
    // Merge DS + STATUS snapshots at same timestamp.
    // DS has full iram[0x00-0x7F]; STATUS has shadowed ADC values.
    // Merged: start with DS iram, overlay STATUS iram on top.
    const byT = new Map();
    for (const s of data.snapshots) {
      const isStatus = s.raw?.includes('[STATUS]');
      if (!byT.has(s.t)) {
        byT.set(s.t, { ...s, iram: { ...s.iram } });
      } else {
        const merged = byT.get(s.t);
        if (isStatus) {
          // STATUS overlays its addresses onto the existing DS iram.
          // For ADC channels with valid-range filtering, skip out-of-range values
          // so they don't overwrite good DS readings with noise.
          for (const [k, v] of Object.entries(s.iram)) {
            const ki = Number(k);
            // STATUS afm_raw(10) uses the shadow register — always authoritative.
            // TPS (0x16) has no STATUS shadow — skip out-of-range values.
            if (ki === 0x16 && v < 0x50) continue;
            merged.iram[ki] = v;
          }
          // Copy STATUS-only fields
          if (s.explicitRpm != null) merged.explicitRpm = s.explicitRpm;
          if (s._prevAfm != null)    merged._prevAfm = s._prevAfm;
          if (s._prevTps != null)    merged._prevTps = s._prevTps;
        } else {
          // DS: only fill addresses not already set by STATUS
          for (const [k,v] of Object.entries(s.iram))
            if (merged.iram[k] === undefined) merged.iram[k] = v;
          if (s.refRpm != null) merged.refRpm = s.refRpm;
          if (s._prevAfm != null && merged._prevAfm == null) merged._prevAfm = s._prevAfm;
          if (s._prevTps != null && merged._prevTps == null) merged._prevTps = s._prevTps;
        }
      }
    }
    const merged = [...byT.values()].sort((a,b) => a.t - b.t);
    let lastCoolant = null, lastAfm = null, lastTps = null, lastLmbdLn = null, lastLmbdNln = null,
        lastLmbdHi = null, lastLmbdLo = null;
    return merged.map(s => {
      const ir = s.iram ?? {};
      // Show 0ms when fuel is cut (FuelOffCoast = iram[23h].5)
      const fuel = ((ir[0x23] ?? 0) >> 5) & 1 ? 0 : +fuelMs(s).toFixed(3);
      // Use only reference-sensor RPM — null = gap in chart (pre-sync)
      const rpm  = s.refRpm ?? s.explicitRpm ?? null;
      // Temperature: once the log has produced at least one explicit STATUS
      // reading, keep riding that carried-forward value (s._prevCoolantC/
      // s._prevAirC) rather than recomputing from iram[0x13]/[0x12] on every
      // [DS] snapshot. The raw byte at that address is shared with other ADC
      // channels via a hardware mux, so a [DS] dump can catch it mid-scan
      // showing a different channel's value — that's what produces the
      // sawtooth/triangle-wave noise. Only fall back to the NTC-curve
      // estimate before any explicit reading has appeared yet in the log.
      const rawCoolant = s._prevCoolantC ?? ntcToC(ir[0x13]);
      if (rawCoolant !== null && rawCoolant !== undefined) lastCoolant = rawCoolant;
      // AFM from STATUS shadow register (afm_raw_shadow) — always correct.
      // _prevAfm is set only from STATUS snapshots in parseLog.
      // AFM: prefer the STATUS shadow register (_prevAfm) when present, but
      // fall back to the DS snapshot's iram[0x10] so the series still populates
      // on logs that have no STATUS lines (e.g. combined DME+KLR dash logs).
      const afmSrc   = (s._prevAfm != null) ? s._prevAfm
                     : (ir[0x10]   != null) ? ir[0x10]
                     : null;
      if (afmSrc !== null) lastAfm = afmSrc;
      const afmNow   = lastAfm;


      return {
        t:         s.t,
        fuel,
        rpm,
        coolant:   lastCoolant,
        lmbdLn:    (() => { const v = ir[0x19] ?? null; if (v !== null) lastLmbdLn = v; return lastLmbdLn; })(),
        lmbdNln:   (() => { const v = ir[0x1A] ?? null; if (v !== null) lastLmbdNln = v; return lastLmbdNln; })(),
        // Lambda correction — 16-bit lambda integrator (Lmbd Int 1B:1C) offset from
        // its 0x8000 centre. Same calculation as the DME Overview callout box.
        lmbdCorr:  (() => {
          const hi = ir[0x1B] ?? null, lo = ir[0x1C] ?? null;
          if (hi !== null) lastLmbdHi = hi;
          if (lo !== null) lastLmbdLo = lo;
          if (lastLmbdHi === null || lastLmbdLo === null) return null;
          return ((lastLmbdHi << 8) | lastLmbdLo) - 0x8000;
        })(),
        isv:       ir[0x7F] ?? null,
        // Overload / fuel-cut timer (58h): loaded from the ROM table (0C19h/0C29h),
        // counted down via the 59h prescaler; 21h.0 pre-timer, 21h.1 lockout
        ovlTimer:  ir[0x58] ?? null,
        // ICV duty: on-time share of the timer 1 PWM (see icvPwm)
        icv:       (() => { const p = icvPwm(ir); return p ? +p.pct.toFixed(1) : null; })(),
        dwell:   rpm != null && rpm >= 40 && ir[0x2F] != null
                   ? +(ir[0x2F] * 60000 / (rpm * (v911 ? 258 : HT_PER_REV))).toFixed(2)
                   : null,
        afm:       afmNow,
        tps:       (() => { const v = ir[0x16] != null && ir[0x16] >= 0x50 ? ir[0x16] : (s._prevTps ?? null); if (v !== null) lastTps = v; return lastTps; })(),
        // Ignition advance is only meaningful once the crank has synced (rpm valid) —
        // before that, ir[0x31] holds stale/uninitialized RAM and produces a spurious
        // spike at the start of the log. Also sanity-clamp to a physically plausible
        // half-teeth range (0-180 half-teeth ≈ 0-245°BTDC) to reject any other garbage.
        // The spark is scheduled from 31h + 57h (accel/decel adjustment, -1/0/+1)
        timingAdv: (rpm != null && rpm >= 40 && ir[0x31] != null && ir[0x31] <= 180)
                     ? +((ir[0x31] + (((ir[0x57] ?? 0) << 24) >> 24)) * 360 / 264).toFixed(1) : null,  // half-teeth → degrees BTDC
        fqsAdv:      ir[0x17] ?? null,  // FQS ADC raw value (0x00=pos0 … 0xA7=pos7)
        // Target (32h) minus applied (31h + 57h): how far the stepped advance trails its target
        timingRetard: (rpm != null && rpm >= 40 && ir[0x31] != null && ir[0x31] <= 180 && ir[0x32] != null)
                        ? +((ir[0x32] - ir[0x31] - (((ir[0x57] ?? 0) << 24) >> 24)) * 360 / 264).toFixed(2)
                        : null,
        loadIdx:   ir[0x49] ?? null,  // load index — fuel map row selector
      };
    });
  }, [data.snapshots, needCharts, v911]);

  // Min/max over all snapshots for the 8 top metrics
  const onOverview = shown.includes('overview');
  const minmax = useMemo(() => {
    if (!onOverview) return null;
    // One allocation-free pass per metric; rounding is applied to the
    // result only (min/max of rounded values = rounded min/max)
    const mm = (fn, fmt) => {
      let lo = Infinity, hi = -Infinity;
      for (const s of data.snapshots) {
        const v = fn(s);
        if (v == null || isNaN(v)) continue;
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      return lo === Infinity ? { mn:'--', mx:'--' } : { mn: fmt(lo), mx: fmt(hi) };
    };

    return {
      fuel:    mm(s => fuelMs(s),                 v => v.toFixed(3)),
      rpm:     mm(s => snapRpm(s) || null,        v => v.toString()),
      isv:     mm(s => s.iram?.[0x7F]??null,        v => h2(v)),
      dwell:   mm(s => { const ht=s.iram?.[0x2F]; const r=s.refRpm??s.explicitRpm; return (ht!=null&&r>=40) ? ht*60000/(r*(v911 ? 258 : HT_PER_REV)) : null; }, v=>`${+v.toFixed(2)}ms`),
      coolant: mm(s => s._prevCoolantC ?? ntcToC(s.iram?.[0x13]), v=>`${v}°C`),
      airtemp: mm(s => s._prevAirC     ?? ntcToC(s.iram?.[0x12]), v=>`${v}°C`),
      batt:    mm(s => s.iram?.[0x11]!=null ? battRawToV(s.iram[0x11]) : null, v=>`${+v.toFixed(1)}V`),
      afm:     mm(s => s._prevAfm??s.iram?.[0x10]??null, v => h2(v)),
      tps:     mm(s => s._prevTps??s.iram?.[0x16]??null, v => h2(v)),
      load:    mm(s => s.iram?.[0x49]??null,        v => h2(v)),
      ovl:     mm(s => s.iram?.[0x58]??null,        v => h2(v)),
      icv:     mm(s => s.iram ? icvPwm(s.iram)?.pct ?? null : null, v => `${v.toFixed(1)}%`),
    };
  }, [data.snapshots, onOverview, v911]);

  // True once any snapshot has FLAGS21.bit1 set — never goes false.
  // Prevents AFR display flickering from snapshot timing artifacts.
  const clEverActive = useMemo(() =>
    data.snapshots.some(s => ((s.iram?.[0x21] ?? 0) >> 1) & 1),
  [data.snapshots]);

  // The chart tabs redraw every chart on each update, so a live run feeds
  // them at most every LIVE_CHART_MS (cursor included while FOLLOW moves it)
  const feedNow = useMemo(() => ({ chartData, data, klrData, liveSer, t: snap.t, klrT: klrData.phases?.[klrIdx]?.t }),
                          [chartData, data, klrData, liveSer, snap.t, klrIdx]);
  const throttled = useThrottled(feedNow, liveUrl ? LIVE_CHART_MS : 0);
  // ...except the first rows after switching to a chart tab
  const feed = throttled.chartData === NO_ROWS ? feedNow : throttled;
  // KLR RPM MAPS: the DME's engine speed over time (the KLR logs none in rpm)
  const klrRpmShown = shown.includes('klr_rpm_maps');
  const dmeRpmRows = useMemo(() => !klrRpmShown ? null : (feed.data.snapshots ?? [])
    .map(s => ({ t: s.t, rpm: snapRpm(s) })).filter(d => d.rpm != null), [klrRpmShown, feed.data.snapshots]);

  // A tab button: shows that tab below (log), or opens it in its own window (live)
  const openTab = t => {
    if (liveUrl) popouts.open(t, `${TAB_LABEL[t]} — DME 951 live`, 1180, 900);
    else setTab(t);
  };
  const tabOn = t => liveUrl ? !!popouts.wins[t] : tab === t;
  // Live: a routine profile's button (opens or closes its window, as the code debuggers')
  const perfButton = cpu => {
    const name = `perf_${cpu}`, on = !!popouts.wins[name], st = cpu === 'dme' ? S.tab : S.tabKlr;
    // Log review: the profile a regression run ends with (DME: / KLR: [PROF]), shown below
    if (!liveUrl) return data.prof?.[cpu] ? (
      <button key={name} style={st(tab === name)} onClick={() => setTab(name)}
        title={`${cpu.toUpperCase()} PERFORMANCE: calls and min / avg / max time of each routine and interrupt over this run`}>
        {cpu.toUpperCase()} PERF
      </button>
    ) : (
      <button key={name} aria-disabled="true" style={{...st(false),opacity:0.35,cursor:'not-allowed'}}
        onClick={e => e.preventDefault()}
        title="This log has no routine profile (regression logs have one from this version on; live mode always does)">
        {cpu.toUpperCase()} PERF
      </button>
    );
    return (
      <button key={name} style={st(on)}
        onClick={()=>on ? popouts.close(name) : popouts.open(name, `${cpu.toUpperCase()} PERFORMANCE — DME 951 live`, 1100, 800)}
        title={on ? `Close the ${cpu.toUpperCase()} performance window`
                  : `Open ${cpu.toUpperCase()} PERFORMANCE: calls and min / avg / max time of each routine and interrupt, as the sim runs`}>
        {cpu.toUpperCase()} PERF ↗
      </button>
    );
  };
  // Live: a code debugger's button (opens or closes its window)
  // (log review: shown grayed out, so the rows look the same in both modes)
  const codeButton = cpu => {
    const name = `code_${cpu}`, on = !!popouts.wins[name];
    if (!liveUrl) return (
      // not disabled: a disabled button shows no tooltip in some browsers
      <button key={name} aria-disabled="true" style={{...(cpu === 'dme' ? S.tab : S.tabKlr)(false),opacity:0.35,cursor:'not-allowed'}}
        onClick={e => e.preventDefault()} title="Only valid in live mode">
        {cpu.toUpperCase()} CODE
      </button>
    );
    return (
      <button key={name} style={(cpu === 'dme' ? S.tab : S.tabKlr)(on)}
        onClick={()=>on ? popouts.close(name) : popouts.open(name, `${cpu.toUpperCase()} CODE — DME 951 live`, 1300, 1080)}
        title={on ? `Close the ${cpu.toUpperCase()} code debugger window` : `Open the ${cpu.toUpperCase()} code debugger in its own window`}>
        {cpu.toUpperCase()} CODE ↗
      </button>
    );
  };

  // One tab's content: below the header (log), or in its own window (live)
  // v: the scrubber position it shows (dmeAt's values, klrIdx, seekTo, and
  // follow: a live window on the newest data)
  const renderTab = (t, v) => {
    const { snap, iram, ports, fuelMsV, fuelNext, load16, wu16, lmbd16, klrIdx, seekTo } = v;
    return (
    <>
    {t==='overview' && <OverviewTab snap={snap} iram={iram} isLive={!!liveUrl} noKlr={noKlr} v911={v911} p3={ports?.p3}
      fuelMsV={fuelMsV} fuelNext={fuelNext} load16={load16} wu16={wu16} lmbd16={lmbd16}
      minmax={minmax} clEverActive={clEverActive} />}
    {t==='ports'    && <PortsTab ports={ports} noKlr={noKlr}
        logHasPorts={data.snapshots.some(s=>s.p1!==undefined)}
        logLoaded={data.snapshots.length>0} />}
    {t==='iram'     && <IRAMTab iram={{...iram, ...(snap._prevAfm!=null?{0x10:snap._prevAfm}:{}), ...(snap._prevTps!=null?{0x16:snap._prevTps}:{})}} tooltip={tooltip} setTooltip={setTooltip} edit={memEdit} />}
    <CursorContext.Provider value={v.follow ? feed.t : snap.t}>
      {t==='diag'     && <DiagTab iram={iram} snap={snap} snapshots={feed.data.snapshots}
          onSeek={seekTo} range={zoom} setRange={setZoom} live={liveUrl ? live : null}
          logRom={liveUrl ? null : feed.data.rom?.dme} />}
      {t==='charts'   && <ChartsTab chartData={feed.chartData} expect={feed.data.expect}
          onSeek={seekTo} range={zoom} setRange={setZoom} noKlr={noKlr} />}
      {t==='rpm_charts' && <ChartsTab chartData={feed.chartData} expect={feed.data.expect}
          xRpm range={rpmZoom} setRange={setRpmZoom} noKlr={noKlr} />}
      {t==='timeline' && <TimelineTab chartData={feed.chartData} dmeSnapshots={feed.data.snapshots}
          dmePhases={feed.data.phases} klrData={feed.klrData} onSeek={seekTo} noKlr={noKlr}
          range={zoom} setRange={setZoom}
          lookups={feed.data.lookups} lookupsVer={feed.data.lookupsVer}
          klrLookups={feed.data.klrLookups} klrLookupsVer={feed.data.klrLookupsVer}
          injSeries={liveUrl ? feed.liveSer : null} />}
      {t==='maps' && <MapsTab lookups={feed.data.lookups} ver={feed.data.lookupsVer} onSeek={seekTo}
          range={zoom} setRange={setZoom} bridge={liveUrl ?? DEFAULT_LIVE_URL}
          logRom={liveUrl ? null : (feed.data.rom?.dme ?? false)} />}
      {t==='rpm_maps' && <MapsTab lookups={feed.data.lookups} ver={feed.data.lookupsVer} byRpm
          range={rpmMapZoom} setRange={setRpmMapZoom} bridge={liveUrl ?? DEFAULT_LIVE_URL}
          logRom={liveUrl ? null : (feed.data.rom?.dme ?? false)} />}
      {t==='klr_maps' && <MapsTab cpu="klr" lookups={feed.data.klrLookups} ver={feed.data.klrLookupsVer} onSeek={seekTo}
          range={zoom} setRange={setZoom} bridge={liveUrl ?? DEFAULT_LIVE_URL}
          logRom={liveUrl ? null : (feed.data.rom?.klr ?? false)} />}
      {t==='klr_rpm_maps' && <MapsTab cpu="klr" lookups={feed.data.klrLookups} ver={feed.data.klrLookupsVer} byRpm
          rpmRows={dmeRpmRows} range={klrRpmMapZoom} setRange={setKlrRpmMapZoom} bridge={liveUrl ?? DEFAULT_LIVE_URL}
          logRom={liveUrl ? null : (feed.data.rom?.klr ?? false)} />}
    </CursorContext.Provider>
    {t==='phase'    && <PhaseTab phases={data.phases} currentT={snap.t} />}
    {(t==='perf_dme' || t==='perf_klr') && <PerfPanel cpu={t.slice(5)} prof={data.prof?.[t.slice(5)]} logRom={data.rom?.[t.slice(5)] ?? null}
        bridge={DEFAULT_LIVE_URL} />}
    {t==='klr'        && <KLRTab klrData={klrData} currentT={klrData.phases?.[klrIdx]?.t}
                                   boost={{ klrIdx, dmeSnapshots: data.snapshots }} />}
    {t==='klr_ports'  && <KLRPortsTab klrData={klrData} klrIdx={klrIdx}
        logHasPorts={klrData.snapshots?.some(s=>s.p1!==undefined||s.p2!==undefined)}
        logLoaded={(klrData.snapshots?.length||0)+(klrData.status?.length||0)>0} />}
    {t==='klr_iram'   && <KLRIRAMTab  klrData={klrData} klrIdx={klrIdx} edit={memEdit} />}
    {t==='klr_charts' && <KLRChartsTab klrData={feed.klrData} dmeSnaps={feed.data.snapshots} expect={feed.data.expect}
        range={zoom} setRange={setZoom}
        currentT={v.follow ? feed.klrT : klrData.phases?.[klrIdx]?.t} />}
    {t==='klr_rpm_charts' && <KLRChartsTab klrData={feed.klrData} dmeSnaps={feed.data.snapshots} expect={feed.data.expect}
        xRpm range={rpmZoom} setRange={setRpmZoom}
        currentT={v.follow ? feed.klrT : klrData.phases?.[klrIdx]?.t} />}
    {t==='klr_phase'  && <KLRPhaseTab klrData={klrData} klrIdx={klrIdx} />}
    {t==='klr_diag'   && <KLRDiagTab  klrData={klrData} klrIdx={klrIdx} />}
    </>
    );
  };
  // The playback scrubber for a tab: KLR tabs step the KLR phases
  // p: the cursor it moves (the log's, or a live window's own)
  const dmeScrubber = ({ idx, setIdx, playing, setPlaying, playSpeed, setPlaySpeed, t }) => data.snapshots.length > 0 && (
      <div style={S.scrubber}>
        {/* Play / Pause */}
        <button onClick={()=>setPlaying(p=>!p)}
          style={{...S.btn(playing?'p':'s'),minWidth:'60px',letterSpacing:'.05em',
                  boxShadow:playing?`0 0 8px ${C.textBright}44`:'none'}}>
          {playing ? '⏸ PAUSE' : '▶ PLAY'}
        </button>

        {/* Step back */}
        <button onClick={()=>{setPlaying(false);setIdx(i=>Math.max(0,i-1));}}
          style={{...S.btn('s'),padding:'5px 8px'}} title="Step back">◀</button>

        {/* Step forward */}
        <button onClick={()=>{setPlaying(false);setIdx(i=>Math.min(data.snapshots.length-1,i+1));}}
          style={{...S.btn('s'),padding:'5px 8px'}} title="Step forward">▶</button>

        {/* Rewind to start */}
        <button onClick={()=>{setPlaying(false);setIdx(0);}}
          style={{...S.btn('s'),padding:'5px 8px'}} title="Rewind">⏮</button>

        {/* Speed selector */}
        <select value={playSpeed} onChange={e=>{setPlaySpeed(+e.target.value);}}
          style={{background:C.panelBg,border:`1px solid ${C.border}`,color:C.textDim,
                  fontFamily:'inherit',fontSize:'9px',padding:'3px 4px',cursor:'pointer'}}>
          <option value={500}>0.2×</option>
          <option value={200}>0.5×</option>
          <option value={100}>1×</option>
          <option value={50}>2×</option>
          <option value={20}>5×</option>
          <option value={10}>10×</option>
          <option value={1}>MAX</option>
        </select>

        {/* Scrub slider */}
        <input type="range" min={0} max={data.snapshots.length-1} value={idx}
          onChange={e=>{setPlaying(false);setIdx(+e.target.value);}}
          style={{flex:1,accentColor:'#00cc66',cursor:'pointer'}} />

        {/* Time display */}
        <span style={{color:C.textBright,fontFamily:"'Orbitron',monospace",
                      fontSize:'14px',whiteSpace:'nowrap',minWidth:'90px',textAlign:'right',
                      textShadow:`0 0 8px ${C.textBright}66`}}>
          t={t ?? '---'} ms
        </span>

        {/* Snapshot counter */}
        <span style={{color:C.textDim,fontSize:'9px',whiteSpace:'nowrap'}}>
          {idx+1}/{data.snapshots.length}
        </span>
      </div>
  );
  const klrScrubber = ({ klrIdx, setKlrIdx, klrPlaying, setKlrPlaying, klrPlaySpeed, setKlrPlaySpeed }) => klrData.phases?.length > 0 && (
      <div style={{...S.scrubber, borderTop:`1px solid #004433`, background:'#030c08'}}>
        <span style={{color:'#44aaff',fontSize:'9px',whiteSpace:'nowrap',letterSpacing:'.05em'}}>KLR</span>
        <button onClick={()=>setKlrPlaying(p=>!p)}
          style={{...S.btn(klrPlaying?'p':'s'), minWidth:'60px', fontSize:'9px',
                  borderColor: klrPlaying ? '#44aaff' : C.border,
                  color: klrPlaying ? '#44aaff' : C.textDim,
                  boxShadow: klrPlaying ? `0 0 8px #44aaff44` : 'none'}}>
          {klrPlaying ? '⏸ PAUSE' : '▶ PLAY'}
        </button>
        <button onClick={()=>{setKlrPlaying(false);setKlrIdx(i=>Math.max(0,i-1));}}
          style={{...S.btn('s'),padding:'5px 8px'}} title="Step back">◀</button>
        <button onClick={()=>{setKlrPlaying(false);setKlrIdx(i=>Math.min(klrData.phases.length-1,i+1));}}
          style={{...S.btn('s'),padding:'5px 8px'}} title="Step forward">▶</button>
        <button onClick={()=>{setKlrPlaying(false);setKlrIdx(0);}}
          style={{...S.btn('s'),padding:'5px 8px'}} title="Rewind">⏮</button>
        <select value={klrPlaySpeed} onChange={e=>setKlrPlaySpeed(+e.target.value)}
          style={{background:'#030c08',border:`1px solid #004433`,color:C.textDim,
                  fontFamily:'inherit',fontSize:'9px',padding:'3px 4px',cursor:'pointer'}}>
          <option value={500}>0.2×</option>
          <option value={200}>0.5×</option>
          <option value={100}>1×</option>
          <option value={50}>2×</option>
          <option value={20}>5×</option>
          <option value={10}>10×</option>
          <option value={1}>MAX</option>
        </select>
        <input type="range" min={0} max={klrData.phases.length-1} value={klrIdx}
          onChange={e=>{setKlrPlaying(false);setKlrIdx(+e.target.value);}}
          style={{flex:1, accentColor:'#44aaff', cursor:'pointer'}}/>
        <span style={{color:'#44aaff',fontSize:'12px',whiteSpace:'nowrap',minWidth:'90px',
                      textAlign:'right',textShadow:`0 0 8px #44aaff66`}}>
          t={klrData.phases[klrIdx]?.t ?? '---'} ms
        </span>
        <span style={{color:C.textDim,fontSize:'9px',whiteSpace:'nowrap'}}>
          {klrIdx+1}/{klrData.phases.length}
        </span>
      </div>
  );
  const scrubber = (t, p) => KLR_TABS.includes(t) ? klrScrubber(p) : dmeScrubber(p);
  const version = versionLabel(simVersion);
  // Log review: one scrubber for whichever tab is shown
  const logCursor = { idx, setIdx, playing, setPlaying, playSpeed, setPlaySpeed, t: snap.t,
                      klrIdx, setKlrIdx, klrPlaying, setKlrPlaying, klrPlaySpeed, setKlrPlaySpeed };
  const logTabView = { ...logView, klrIdx, seekTo, follow: false };

  return (
    <div style={S.root}>
      {/* ── HEADER ─────────────────────────────────────────── */}
      <div style={S.hdr}>
        <div>
          <div style={S.title}><CarPicker car={e30 ? 'e30' : v911 ? '911' : noKlr ? 'na' : '951'} liveUrl={liveUrl} /> SIMULATION DEBUG CONSOLE
            <span style={S.version} title={version.tip}>{version.label}</span></div>
          <div style={S.sub}>{e30 ? 'BOSCH MOTRONIC · INTEL 8051 · BMW E30 325i M20 (NO KLR)'
                            : v911 ? 'BOSCH MOTRONIC · INTEL 8051 · PORSCHE 911 CARRERA 3.2 (NO KLR)'
                            : noKlr ? 'BOSCH MOTRONIC · INTEL 8051 · PORSCHE 944 NA (NO KLR)'
                                    : 'BOSCH MOTRONIC · INTEL 8051 + 8048 · PORSCHE 944 TURBO'}</div>
          {logFileName && (
            <div style={{color:'#66ddaa',fontSize:'10px',marginTop:'3px',
                         fontFamily:"'Courier New',monospace",letterSpacing:'0.05em'}}>
              📄 {logFileName}
              {!liveUrl && data.rom && <span style={{color:C.textDim,marginLeft:'10px'}}
                title={Object.entries(data.rom).map(([c, r]) => `${c.toUpperCase()} ${r.file} sha=${r.sha}`).join('\n')}>
                ROM: {['dme', 'klr'].filter(c => data.rom[c]).map((c, i) => <span key={c}>{i ? ' · ' : ''}{c.toUpperCase()}{' '}
                  <RomName path={data.rom[c].file} cpu={c} bridge={DEFAULT_LIVE_URL} title={`${data.rom[c].file} sha=${data.rom[c].sha}`} /></span>)}
              </span>}
              {!liveUrl && (() => {
                // The log's header (software, simulator), and a warning for
                // an older log format (or none) than this dashboard reads
                const hl = headerLabel(data.header), fw = formatWarning(data.header);
                return <>
                  {hl && <span style={{color:C.textDim,marginLeft:'10px'}} title={hl.tip}>SW: {hl.label}</span>}
                  {fw && <span style={{color:'#ffaa33',marginLeft:'10px',fontWeight:'bold'}} title={fw.tip}>⚠ {fw.label}</span>}
                </>;
              })()}
            </div>
          )}
        </div>
        <div style={{marginLeft:'auto',display:'flex',gap:'8px',alignItems:'center'}}>
          {(data.snapshots.length>0||data.phases.length>0) && (
            <span style={{color:C.textDim,fontSize:'10px'}}>
              {data.snapshots.length} STATUS · {data.phases.length} PHASE
            </span>
          )}
          <button style={S.btn(liveUrl ? 'p' : 's')}
            onClick={()=>{ if (liveUrl) setLiveParam(false); setLiveUrl(u => u ? null : (lastLiveUrl.current || DEFAULT_LIVE_URL)); }}
            title="Drive the simulator through dme_klr/live/bridge.mjs">
            {liveUrl ? '● LIVE' : 'LIVE ○'}
          </button>
          <button style={S.btn(runAllRun?.running ? 'p' : 's')} onClick={()=>setShowRunAll(true)}
            title="Run the regression suite (run_all.sh, or run_tests.py in the lite package) on the bridge, with progress">
            {runAllLabel}
          </button>
          <button style={S.btn('s')} onClick={()=>setShowLog(true)}>LOAD LOG ▲</button>
          <a style={{...S.btn('s'),textDecoration:'none',display:'inline-block',lineHeight:'normal'}} href={MANUAL_URL} target="_blank" rel="noopener noreferrer"
            title="Open the user manual (log review, live mode, code debugger, snapshots) in a new tab">MANUAL ↗</a>
          <a style={{...S.btn('s'),textDecoration:'none',display:'inline-block',lineHeight:'normal'}} href="?tutorials" target="_blank" rel="noopener noreferrer"
            title="Open the tutorial videos in a new tab">TUTORIAL VIDEOS ↗</a>
        </div>
      </div>

      {/* ── TABS — three rows ────────────────────────────────── */}
      {/* (live: each row's code debugger button follows its OVERVIEW;
           LivePanel renders the debuggers into their windows) */}
      <div style={S.tabBar}>
        {/* Row 1 — DME tabs */}
        <div style={S.tabRow}>
          {DME_TABS.map((t, i)=>[
            <button key={t} style={S.tab(tabOn(t))} onClick={()=>openTab(t)}
              title={liveUrl ? `Open ${TAB_LABEL[t]} in its own window` : TAB_TITLE[t]}>
              {TAB_LABEL[t]}{liveUrl && ' ↗'}
            </button>,
            i === 0 && codeButton('dme'),
            i === 0 && perfButton('dme'),
          ])}
        </div>
        {/* Row 2 — KLR tabs (none on the 944 NA, which has no KLR) */}
        {!noKlr && <div style={S.tabRowKlr}>
          {KLR_ROW.map((t, i)=>[
            <button key={t} style={S.tabKlr(tabOn(t))} onClick={()=>openTab(t)}
              title={liveUrl ? `Open ${TAB_LABEL[t]} in its own window` : TAB_TITLE[t]}>
              {TAB_LABEL[t]}{liveUrl && ' ↗'}
            </button>,
            i === 0 && codeButton('klr'),
            i === 0 && perfButton('klr'),
          ])}
        </div>}
        {/* Row 3 — DME + KLR together */}
        <div style={S.tabRowKlr}>
          <button style={S.tab(tabOn('timeline'))} onClick={()=>openTab('timeline')}
            title={liveUrl ? 'Open TIMELINE in its own window' : undefined}>TIMELINE{liveUrl && ' ↗'}</button>
        </div>
      </div>

      {/* ── TIME SCRUBBER + PLAYBACK (log): just under the tabs, and it
             stays at the top of the window as the page scrolls ── */}
      {!liveUrl && <div style={{position:'sticky',top:0,zIndex:20}}>{scrubber(tab, logCursor)}</div>}

      {/* ── TAB CONTENT ────────────────────────────────────── */}
      <div style={S.content}>
        {liveUrl && <LivePanel live={live} url={liveUrl}
                               series={liveSer} mem={liveMem} popouts={popouts}
                               onClose={()=>setLiveUrl(null)} />}
        {!liveUrl && <Rendered render={renderTab} args={[tab, logTabView]} />}
      </div>
      <Footer />


      {/* ── LIVE: each open tab in its own window ───────────── */}
      {/* (each with its own FOLLOW and scrubber: see LiveTabWindow) */}
      {liveTabs.map(t => (
        <LiveTabWindow key={t} entry={popouts.wins[t]} title={TAB_LABEL[t]} klr={KLR_TABS.includes(t)}
                       snapshots={data.snapshots} phases={klrData.phases}
                       renderTab={v => renderTab(t, v)} scrubber={p => scrubber(t, p)}>
          {t === 'iram' && tooltip && <IRAMTooltip tip={tooltip} />}
        </LiveTabWindow>
      ))}

      {/* ── LOG INPUT MODAL ─────────────────────────────────── */}
      {showLog && (
        <div style={S.logOverlay}>
          <div style={{...S.logBox,...(logDragOver ? {borderColor:C.textBright} : {})}}
            onDragOver={e => { e.preventDefault(); setLogDragOver(true); }}
            onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setLogDragOver(false); }}
            onDrop={handleDrop}>
            <div style={{color:C.textBright,fontSize:'13px',fontFamily:"'Orbitron',monospace",
                         letterSpacing:'0.08em',borderBottom:`1px solid #0d4a0d`,
                         paddingBottom:'10px',marginBottom:'12px'}}>
              ▶ LOAD SIMULATION LOG
            </div>
            <div style={{color:C.textDim,fontSize:'10px',marginBottom:'5px'}}>
              Click a regression log, pick a .dash.log with BROWSE…, or drag one into the box below:
            </div>
            <LogList bridge={liveUrl ?? DEFAULT_LIVE_URL} onOpen={loadLogUrl} />
            <input ref={logFileRef} type="file" accept=".log"
              style={{display:'none'}} onChange={handlePick} />
            {logFileErr && (
              <div style={{color:'#ff5050',fontSize:'10px',marginBottom:'5px'}}>
                ⚠ {logFileErr}. Only simulator .dash.log files can be loaded.
              </div>
            )}
            <div style={{border:`2px dashed ${logDragOver ? C.textBright : '#1a4a1a'}`,borderRadius:'4px',
                         background:logDragOver ? '#0d2e0d' : '#030803',
                         color:logDragOver ? C.textBright : C.textDim,
                         textAlign:'center',padding:'26px 8px',marginBottom:'14px'}}>
              <div style={{fontSize:'12px',letterSpacing:'0.12em',marginBottom:'4px'}}>
                {logDragOver ? 'DROP TO OPEN' : 'DRAG AND DROP'}
              </div>
              <div style={{fontSize:'10px',color:'#7a8a7a'}}>.dash.log files</div>
            </div>
            <div style={{display:'flex',gap:'8px',justifyContent:'flex-end',flexWrap:'wrap'}}>
              {(data.snapshots.length > 0 || data.phases.length > 0 ||
                klrData.snapshots.length > 0) && (
                <button style={S.btn('s')} onClick={()=>setShowLog(false)}>CANCEL</button>
              )}
              {!liveUrl && (
                <button style={S.btn('s')} title="Connect to the simulator (dme_klr/live/bridge.mjs)"
                  onClick={()=>setLiveUrl(lastLiveUrl.current || DEFAULT_LIVE_URL)}>LIVE SIM</button>
              )}
              <button style={S.btn(runAllRun?.running ? 'p' : 's')} onClick={()=>setShowRunAll(true)}
                title="Run the regression suite (run_all.sh, or run_tests.py in the lite package) on the bridge, with progress">
                {runAllLabel}
              </button>
              <button style={S.btn('s')} onClick={()=>setShowCompare(true)}
                title="Compare two of the regression logs (compare_sim_logs.py on the bridge) and plot where they differ">
                COMPARE LOGS</button>
              <button style={S.btn('p')} title="Open a .dash.log file from disk"
                onClick={()=>logFileRef.current?.click()}>BROWSE…</button>
            </div>
          </div>
        </div>
      )}

      {/* RUN REGRESSIONS: after the LOAD LOG window so it opens on top of it
          (from the start page too); closing it returns to that window */}
      {showRunAll && <RunAllPanel url={runAllUrl} state={runAll} onClose={()=>setShowRunAll(false)}
                                  onAllCars={()=>{ setShowRunAll(false); setShowAllCars(true); }} />}
      {showAllCars && <AllCarsPanel queue={allCars} onOpenCar={setCarPage}
                                    onBack={()=>{ setShowAllCars(false); setShowRunAll(true); }}
                                    onClose={()=>setShowAllCars(false)} />}
      {carPage && <RunAllPanel url={carPage} state={carRunAll} onClose={()=>setCarPage(null)} closeLabel="◂ ALL CARS" />}
      {/* COMPARE LOGS: on top of the LOAD LOG window; closing it returns there */}
      {showCompare && <CompareLogsPanel bridge={liveUrl ?? DEFAULT_LIVE_URL} onClose={()=>setShowCompare(false)}
                        onOpen={(...args)=>{ setShowCompare(false); loadLogUrl(...args); }} />}

      {/* ── IRAM TOOLTIP ────────────────────────────────────── */}
      {!liveUrl && tooltip && <IRAMTooltip tip={tooltip} />}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
//  LIVE TAB WINDOW
//  A tab in a pop-out window of its own, with its own FOLLOW checkbox:
//  on, the window shows the newest data; off (or once its scrubber,
//  playback or a click on a chart moves it), it stays where it is while
//  the sim runs on, apart from the other windows. Its position is held
//  as the snapshot (and KLR phase) itself, so it stays on the same entry
//  as new ones arrive and old ones are trimmed.
// ─────────────────────────────────────────────────────────────────
// Draws render(...args) (a render function of the dashboard's, handed
// callbacks that read refs in their handlers only)
function Rendered({ render, args }) { return render(...args); }

function LiveTabWindow({ entry, title, klr, snapshots, phases = NO_ROWS, renderTab, scrubber, children }) {
  const [follow, setFollow] = useState(true);
  const [pin, setPin] = useState(null);         // DME snapshot shown with FOLLOW off
  const [klrPin, setKlrPin] = useState(null);   // KLR phase shown with FOLLOW off
  const [playing, setPlaying] = useState(false);
  const [playSpeed, setPlaySpeed] = useState(100);
  const [klrPlaying, setKlrPlaying] = useState(false);
  const [klrPlaySpeed, setKlrPlaySpeed] = useState(100);
  // (a pinned entry trimmed off the front: the oldest one kept)
  const idx = follow ? Math.max(0, snapshots.length - 1) : Math.max(0, snapshots.indexOf(pin));
  const klrIdx = follow ? Math.max(0, phases.length - 1) : Math.max(0, phases.indexOf(klrPin));
  // (for the handlers and the playback timers)
  const ref = useRef(null);
  useLayoutEffect(() => { ref.current = { snapshots, phases, idx, klrIdx, follow }; });

  // Leaving FOLLOW keeps both cursors where they are
  const unfollow = useCallback(() => {
    const c = ref.current;
    if (!c.follow) return;
    setPin(c.snapshots[c.idx] ?? null);
    setKlrPin(c.phases[c.klrIdx] ?? null);
    setFollow(false);
  }, []);
  const setFollowOn = on => {
    if (!on) { unfollow(); return; }
    setPlaying(false); setKlrPlaying(false); setFollow(true);
  };
  // Scrubber moves (a value or an updater, as with useState)
  const setIdx = useCallback(v => {
    const c = ref.current, n = typeof v === 'function' ? v(c.idx) : v;
    unfollow();
    setPin(c.snapshots[n] ?? null);
  }, [unfollow]);
  const setKlrIdx = useCallback(v => {
    const c = ref.current, n = typeof v === 'function' ? v(c.klrIdx) : v;
    unfollow();
    setKlrPin(c.phases[n] ?? null);
  }, [unfollow]);
  const play = useCallback(p => { unfollow(); setPlaying(p); }, [unfollow]);
  const klrPlay = useCallback(p => { unfollow(); setKlrPlaying(p); }, [unfollow]);
  // Clicks on the charts and the timeline (stable for the memoized ones)
  const seekTo = useCallback(t => {
    const sn = ref.current.snapshots;
    if (!sn.length) return;
    setPlaying(false);
    setIdx(nearestIdx(sn, t));
  }, [setIdx]);

  // Playback: steps this window's own cursor, to the newest entry at most
  useEffect(() => {
    if (!playing) return;
    const id = setInterval(() => {
      const c = ref.current;
      if (c.idx >= c.snapshots.length - 1) setPlaying(false);
      else setPin(c.snapshots[c.idx + 1]);
    }, playSpeed);
    return () => clearInterval(id);
  }, [playing, playSpeed]);
  useEffect(() => {
    if (!klrPlaying) return;
    const id = setInterval(() => {
      const c = ref.current;
      if (c.klrIdx >= c.phases.length - 1) setKlrPlaying(false);
      else setKlrPin(c.phases[c.klrIdx + 1]);
    }, klrPlaySpeed);
    return () => clearInterval(id);
  }, [klrPlaying, klrPlaySpeed]);

  const view = useMemo(() => dmeAt(snapshots, idx), [snapshots, idx]);
  const cursor = { idx, setIdx, playing, setPlaying: play, playSpeed, setPlaySpeed, t: view.snap.t,
                   klrIdx, setKlrIdx, klrPlaying, setKlrPlaying: klrPlay, klrPlaySpeed, setKlrPlaySpeed };
  const tools = (
    <label style={{color: follow ? C.textBright : C.amber,fontSize:'10px',cursor:'pointer',whiteSpace:'nowrap'}}
           title={follow ? 'Showing the newest data. Uncheck (or move the scrubber) to hold this window where it is'
                         : 'Held where it is while the sim runs on. Check to jump to the newest data and follow it'}>
      <input type="checkbox" checked={follow} onChange={e => setFollowOn(e.target.checked)} /> FOLLOW
    </label>
  );
  return (
    <Popout entry={entry} title={title} sub={`live simulation${follow ? '' : ` · held at t=${(klr ? phases[klrIdx]?.t : view.snap.t) ?? '---'} ms`}`}
            tools={tools} header={<Rendered render={scrubber} args={[cursor]} />}>
      <Rendered render={renderTab} args={[{ ...view, klrIdx, seekTo, follow }]} />
      {children}
    </Popout>
  );
}

// ─────────────────────────────────────────────────────────────────
//  OVERVIEW TAB
// ─────────────────────────────────────────────────────────────────
function OverviewTab({ snap, iram, isLive, noKlr, v911, p3, fuelMsV, fuelNext, load16, wu16, lmbd16, minmax, clEverActive }) {
  const f20=iram[0x20]??0, f21=iram[0x21]??0, f22=iram[0x22]??0, f23=iram[0x23]??0,
        f24=iram[0x24]??0, f25=iram[0x25]??0;

  const rpm     = snapRpm(snap);
  // Carry forward last valid temperature — raw ADC (0x20) briefly appears
  // in iram[0x12/13] mid-scan before linearisation; ignore those readings.
  // Prefer explicit ground-truth degC from STATUS lines (e.g. "80 degC") over
  // the NTC-curve estimate, which is only an approximation of the real curve.
  const coolC   = snap.explicitCoolantC ?? snap._prevCoolantC ?? ntcToC(iram[0x13]) ?? ntcToC(snap._prevCoolant);
  const airC    = snap.explicitAirC     ?? snap._prevAirC     ?? ntcToC(iram[0x12]) ?? ntcToC(snap._prevAir);
  const dwHt    = iram[0x2F] ?? null;
  const htRev   = v911 ? 258 : HT_PER_REV;   // the 911: 129 teeth (its dwell is 36h, shown as 2Fh)
  const dwDeg   = dwellHtToDeg(dwHt, htRev);
  const dwMs    = dwellHtToMs(dwHt, rpm, htRev);
  const mm      = minmax || {};

  // FuelOffCoast (bit1Dh = iram[23h].5) — fuel injection physically cut
  // Rev limiter (ROM 0166h): fire_inj is skipped too while 37h > 1171h
  const revCut  = !(((iram[0x23] ?? 0) >> 5) & 1) && (iram[0x37] ?? 0) > REV_LIMIT_RAW;
  const fuelCut = (((iram[0x23] ?? 0) >> 5) & 1) || revCut;
  // Show computed value in parens when cut, 0.000 as primary
  const fuelDisplay = fuelCut
    ? `0.000`
    : fuelMsV.toFixed(3);
  const fuelUnit = fuelCut
    ? `ms  (${revCut ? 'REV LIMIT' : 'CUT'} — computed: ${fuelMsV.toFixed(3)}ms)`
    : 'ms';

  const battRaw = iram[0x11] ?? null;
  // Battery ADC calibration derived from dwell table behaviour:
  // 0xD8 = 13.5V (normal), 0x8C = 9.5V (low — firmware dwell matches ~10V TunerPro column)
  // Formula: V = raw × 0.05263 + 2.132  (offset divider, ~2.1V floor)
  const battV   = battRaw != null ? battRawToV(battRaw).toFixed(1) : '--';
  const battCol = battRaw != null
    ? (battRaw < 0x98 ? C.red : battRaw < 0xB0 ? C.amber : C.textBright)
    : C.textDim;

  // Estimated lambda / AFR from the closed-loop lambda integrator
  // (Lmbd Int 1B:1C, 1Bh the high byte), centred at 0x8000 = stoich, the
  // same value and sign as the LAMBDA CORR tile: positive = lean-side trim
  // trim = (integrator − 0x8000) / 0x8000
  // estimated AFR ≈ 14.7 × (1 + trim)
  // NOTE: narrowband sensor — this is the firmware's CL correction, not a real wideband reading
  const lmbHi  = iram[0x1B] ?? null;
  const lmbLo  = iram[0x1C] ?? null;
  const lmb16  = (lmbLo != null && lmbHi != null) ? (lmbHi << 8) | lmbLo : null;
  const o2Lean = ((iram[0x24] ?? 0) >> 3) & 1;
  const engSync   = ((iram[0x21] ?? 0) & 1) || (rpm != null && rpm > 100);
  const lmbTmrVal = iram[0x3E] ?? 255;
  const clBit     = ((iram[0x21] ?? 0) >> 1) & 1;
  // Use clEverActive (latched across all snapshots) to avoid flickering from
  // the crank interrupt transiently clearing FLAGS21.bit1 at snapshot time.
  const clActive  = clBit || (clEverActive && engSync && rpm != null && rpm > 100);
  let estLambda = null, estAFR = null, afrCol = C.textDim, afrLabel = '--';
  if (lmb16 != null && clActive) {
    const trim = (lmb16 - 0x8000) / 0x8000;
    estLambda = (1 + trim).toFixed(3);
    estAFR    = (14.7 * (1 + trim)).toFixed(2);
    afrCol    = lmb16 > 0x9000 ? '#44aaff'   // lean (trim over +12.5 %) — blue
              : lmb16 < 0x7000 ? '#ff6644'   // rich (trim under −12.5 %) — orange-red
              : '#66ffaa';                  // stoich — green
    afrLabel  = `λ${estLambda}`;
  } else if (fuelCut) {
    afrLabel = revCut ? 'REV LIMIT' : 'FUEL CUT';
    afrCol   = C.red;
  } else if (!clActive) {
    // Determine why open-loop: high load, warmup, or sensor fault
    const loadIdx = iram[0x49] ?? 0;
    if (!engSync)              { afrLabel = 'PRE-SYNC';   afrCol = C.textDim; }
    else if (lmbTmrVal > 0)    { afrLabel = 'WARMUP';     afrCol = C.amber;   }
    else if (loadIdx > 0x30)   { afrLabel = 'HIGH LOAD';  afrCol = C.amber;   }
    else                       { afrLabel = 'OPEN LOOP';  afrCol = C.textDim; }
  }

  // Lambda correction — 16-bit lambda integrator (Lmbd Int 1B:1C) offset from
  // its 0x8000 centre. Positive = correction added (lean-side trim), negative
  // = correction removed (rich-side trim).
  const lmbdCorrRaw = lmbd16 - 0x8000;
  const lmbdCorrSign = lmbdCorrRaw >= 0 ? '+' : '−';
  const lmbdCorrAbs  = Math.abs(lmbdCorrRaw);
  const lmbdCorrHex  = (lmbdCorrRaw < 0 ? '-' : '') + '0x' + lmbdCorrAbs.toString(16).toUpperCase().padStart(4,'0');
  const lmbdCorrCol  = lmbdCorrRaw > 0 ? '#44aaff' : lmbdCorrRaw < 0 ? '#ff6644' : '#66ffaa';

  // Hover text for metric cards, sourced from IRAM_MAP (disassembly data)
  const iramDesc = addr => {
    const e = IRAM_MAP.find(x => x.a === addr);
    return e ? `0x${addr.toString(16).toUpperCase().padStart(2,'0')} ${e.n} — ${e.d}` : undefined;
  };

  const metricsRow1 = [
    { lbl:'ENGINE SPEED',  val:rpm != null ? rpm : '---',              unit:'RPM',         col:C.textBright, mmk:'rpm', addr:0x37 },
    { lbl:'FUEL PULSE',    val:fuelDisplay,                              unit:fuelUnit,      col:fuelCut?C.red:'#66ff66', mmk:'fuel', addr:0x4B    },
    { lbl:'DWELL',         val:`${dwMs}ms`,   unit:`${dwDeg??'--'}° / ${dwHt??'--'} ht`, col:'#ff8844', mmk:'dwell', addr:0x2F   },
    { lbl:'LAMBDA CORR',   val:`${lmbdCorrSign}${lmbdCorrAbs}`,
                           unit:`${lmbdCorrHex}  (1B:1C−8000h)`,       col:lmbdCorrCol, mmk:null, addr:0x1B },
    { lbl:'Accel Enrich (4C)',val:h2(iram[0x4C]),                       unit:'hex',         col:'#ff9944', mmk:null, addr:0x4C      },
  ];

  const tpsRaw = snap._prevTps ?? iram[0x16];
  const tpsSt  = tpsState(tpsRaw);
  const metricsRow2 = [
    { lbl:'AFM RAW (10h)',    val:h2(snap._prevAfm ?? iram[0x10]),                       unit:'hex',         col:'#44cccc', mmk:'afm', addr:0x10     },
    { lbl:'TPS',           val:tpsSt ? tpsSt.lbl : '--',
                           unit:`0x${h2(tpsRaw)}  code ${tpsSt?.code ?? '-'}`,
                           col:[C.amber, C.red, '#44cccc', C.red][tpsSt?.code] ?? C.textDim,
                           mmk:'tps', addr:0x16 },
    { lbl:'COOLANT',       val:coolC!==null?`${coolC}°C`:'--',       unit:`0x${h2(iram[0x13])}`, col:C.blue, mmk:'coolant', addr:0x13 },
    { lbl:'AIR TEMP',      val:airC !==null?`${airC}°C` :'--',       unit:`0x${h2(iram[0x12])}`, col:C.blue, mmk:'airtemp', addr:0x12 },
    { lbl:'BATTERY',       val:`${battV}V`,                            unit:`0x${h2(iram[0x11])}`, col:battCol, mmk:'batt', addr:0x11   },
  ];

  const metricsRow3 = [
    { lbl:'LOAD (49h)',    val:h2(iram[0x49]),                       unit:`map row ${iram[0x49]??'--'}`, col:'#88ccff', mmk:'load', addr:0x49 },
    { lbl:'ISV STEP',      val:h2(iram[0x7F]),                       unit:'hex',         col:'#ff44aa', mmk:'isv', addr:0x7F     },
    { lbl:'EST. AFR',      val:estAFR ?? afrLabel,
                           unit:clActive ? `${afrLabel}  O2:${o2Lean?'LEAN':'RICH'}` : 'narrowband NB',
                           col:afrCol, mmk:null, addr:null },
    (() => {
      const p = icvPwm(iram);
      return { lbl:'ICV PWM', val: p ? `${p.pct.toFixed(1)}%` : '--',
               unit: p ? `P1.4 high · ${p.hz.toFixed(0)} Hz` : '41:40 / 45:44',
               col:'#ff44aa', mmk:'icv', addr:0x41,
               tip:'Idle control valve PWM duty: the share of each period that P1.4 (IDLE_SPD) is high. ' +
                   'From the timer 1 reloads in RAM: 41h:40h (P1.4 high phase) and 45h:44h (low phase), 2 us per count.' };
    })(),
    // Live: on the main page's LIVE STATS tiles instead; the NA: no
    // overboost cut (58h and 21h.0/.1 mean something else there)
    ...(isLive || noKlr ? [] : [(() => {
      // 21h.0: the ~3 s pre-timer is running; 21h.1: overload confirmed, ~60 s lockout
      const f = iram[0x21] ?? 0, pre = f & 1, lock = (f >> 1) & 1;
      return { lbl:'OVERLOAD TIMER (58h)', val:h2(iram[0x58]),
               unit: lock ? 'LOCKOUT · fuel cut' : pre ? 'pre-timer running' : 'idle',
               col: lock ? C.red : pre ? C.amber : '#ff5577', mmk:'ovl', addr:0x58,
               tip:'Overload / fuel cutoff timer, counted down via the 59h prescaler. ' +
                   '21h.0 = pre-timer running, 21h.1 = overload confirmed (lockout, fuel cut).' };
    })()]),
  ];


  // Control flags — from disassemble3.xlsx bit_mem sheet (all 48 documented bits, 0x20-0x25),
  // after CODE_PLUG, which has no IRAM copy: the firmware reads the T0 pin
  // (P3.4, the region code plug) directly each time (live: 1D1A, 1FF3; the
  // dead copies 0639, 0A60, 0CD2, 0CED). Unknown (no port byte logged yet)
  // shows as off.
  const t0Known = p3 != null;
  const t0 = t0Known ? (p3 >> 4) & 1 : 0;
  const regionName = ((f25 >> 6) & 1) ? (t0 ? 'CH/Sweden' : 'RoW') : (t0 ? 'CA/Japan' : 'US');
  const flags = [
    { name:'CODE_PLUG', val:t0, col:'#66ffaa', addr:t0Known ? 'P3.4' : 'P3.4 ?',
      desc:'region code plug: the T0 pin (P3.4), 1 = closed. With REGION_CODE (25h.6) it picks the region: ' +
           'US (0,0), CA/Japan (0,1), RoW (1,0), CH/Sweden (1,1)' + (t0Known ? `, now ${regionName}` : '') +
           '. Not a cat switch: closed-loop lambda follows 25h.6 alone. With 25h.6 = 0 it picks lambda maps 65-67 for 62-64 (1D15); ' +
           'with 25h.6 = 1 the +3 maps for +1 (1FF2). Read directly by the firmware, not latched in IRAM' +
           (t0Known ? '' : '. No port byte logged yet, so unknown') },
    { name:'ISV_FLARE_VARIANT', val:(f20>>0)&1, col:'#66ffaa', addr:'20h.0', desc:'ISV flare variant: 0 = return to idle, 1 = startup' },
    { name:'init_flag', val:(f20>>1)&1, col:'#cc66ff', addr:'20h.1', desc:'at startup phase, a locally used init flag' },
    { name:'ISV_RPM_ERR_SIGN_LAMBDA_COND_CURRENT', val:(f20>>2)&1, col:'#66ffaa', addr:'20h.2', desc:'ISV idle rpm error sign: 1 = rpm too high, 0 = rpm too low. *reused for lambda:* current condition, 0 = lean, 1 = not lean' },
    { name:'ISV_INT_BLOCK_POS', val:(f20>>3)&1, col:'#66ffaa', addr:'20h.3', desc:'blocks integration when a positive ISV correction is clamped' },
    { name:'ISV_INT_BLOCK_NEG', val:(f20>>4)&1, col:'#66ffaa', addr:'20h.4', desc:'blocks integration when a negative ISV correction is clamped, or when load is below the Map 87 value' },
    { name:'ISV_PWM_OVF_SIGN', val:(f20>>5)&1, col:'#66ffaa', addr:'20h.5', desc:'ISV PWM correction overflow sign (which way to clamp)' },
    { name:'ISV_FLARE_NEEDED', val:(f20>>6)&1, col:'#66ffaa', addr:'20h.6', desc:'an idle flare is needed on return to idle' },
    { name:'LAMBDA_ENABLE', val:(f20>>7)&1, col:'#44cccc', addr:'20h.7', desc:'master enable for closed loop lambda control: the inverse of REGION_CODE (25h.6), set for US and CA/Japan cars' },
    { name:'OVERLOAD_PRETIMER_RUN', val:(f21>>0)&1, col:'#ff88cc', addr:'21h.0', desc:'the ~3 second overload pre-timer is running' },
    { name:'OVERLOAD_LOCKOUT_RUN', val:(f21>>1)&1, col:'#ff88cc', addr:'21h.1', desc:'overload confirmed; the ~60 second lockout is running' },
    { name:'INJECTORS_ON', val:(f21>>2)&1, col:'#ff6644', addr:'21h.2', desc:'injectors are currently on' },
    { name:'RESERVED_21H_3', val:(f21>>3)&1, col:'#cc66ff', addr:'21h.3', desc:'undefined/unknown' },
    { name:'CRANK_ENR_PHASEOUT_LATCH', val:(f21>>4)&1, col:'#ffcc44', addr:'21h.4', desc:'latch marking that the cranking enrichment phase-out has started' },
    { name:'FUEL_REACT_TRANS_ACTIVE', val:(f21>>5)&1, col:'#ff88cc', addr:'21h.5', desc:'transient fuel correction after reactivation is active' },
    { name:'FUELCUT_REACT_MODE', val:(f21>>6)&1, col:'#ff88cc', addr:'21h.6', desc:'selects return-to-idle (Map 1140) vs return-to-throttle (Map 1150)' },
    { name:'ACCEL_PUMP_SHOT_LATCH', val:(f21>>7)&1, col:'#88ccff', addr:'21h.7', desc:'latch for a pending 4Ch acceleration enrichment pump shot' },
    { name:'IGN_HALFTOOTH_CORR', val:(f22>>0)&1, col:'#ff8844', addr:'22h.0', desc:'half-tooth correction applied to the next ignition event' },
    { name:'IGN_HALFTOOTH_ROUND_ERR', val:(f22>>1)&1, col:'#ff8844', addr:'22h.1', desc:'half-tooth rounding error left over from the 021D calculation' },
    { name:'Unreferenced', val:(f22>>2)&1, col:'#cc66ff', addr:'22h.2', desc:'bit 2 - unreferenced' },
    { name:'COIL_STATE_REF', val:(f22>>3)&1, col:'#ff8844', addr:'22h.3', desc:'coil state to apply in the ref sensor routine (set = dwell off)' },
    { name:'TIMING_RATE_SEL_LOW', val:(f22>>4)&1, col:'#ff6644', addr:'22h.4', desc:'timing change rate select, lowest priority of the three' },
    { name:'TIMING_RATE_SEL_MED', val:(f22>>5)&1, col:'#ff6644', addr:'22h.5', desc:'timing change rate select, medium priority' },
    { name:'TIMING_RATE_SEL_HIGH', val:(f22>>6)&1, col:'#ff6644', addr:'22h.6', desc:'timing change rate select, highest priority' },
    { name:'Time1FlagLowIdle', val:(f22>>7)&1, col:'#cc66ff', addr:'22h.7', desc:'set at start of low idle speed positioner pulse' },
    { name:'TPS_AT_IDLE', val:(f23>>0)&1, col:'#66ffaa', addr:'23h.0', desc:'TPS at idle (1 = at idle)' },
    { name:'WOT_FLAG', val:(f23>>1)&1, col:'#66ffaa', addr:'23h.1', desc:'WOT (1 = WOT). Controlled by the KLR, which calls > 65 deg. WOT' },
    { name:'CRANKING_FLAG', val:(f23>>2)&1, col:'#cc66ff', addr:'23h.2', desc:'cranking (1 = rpm below 160). Cleared at a temperature-dependent threshold from Map 3' },
    { name:'ISV_ALT_PATH', val:(f23>>3)&1, col:'#66ffaa', addr:'23h.3', desc:'ISV alternate code path, set via ADC channel 5 (DME pin 28)' },
    { name:'STARTUP_FLAG', val:(f23>>4)&1, col:'#44cccc', addr:'23h.4', desc:'startup' },
    { name:'FUEL_CUT_FLAG', val:(f23>>5)&1, col:'#ff88cc', addr:'23h.5', desc:'fuel cut, for coasting or overload' },
    { name:'TRG_IDLE_FLARE', val:(f23>>6)&1, col:'#ffcc44', addr:'23h.6', desc:'trigger the idle flare (rpm increase above normal target)' },
    { name:'TXDLambdaDiag', val:(f23>>7)&1, col:'#cc66ff', addr:'23h.7', desc:'used for lambda diag' },
    { name:'LAMBDA_WATCHDOG_EN', val:(f24>>0)&1, col:'#44cccc', addr:'24h.0', desc:'lambda watchdog enable; always set in the production code' },
    { name:'LAMBDA_LOAD_TIMER_RUN', val:(f24>>1)&1, col:'#44cccc', addr:'24h.1', desc:'the load threshold timer (3Fh) is running' },
    { name:'LAMBDA_WATCHDOG_ACTIVE', val:(f24>>2)&1, col:'#44cccc', addr:'24h.2', desc:'watchdog countdown active; never set by reachable code' },
    { name:'LAMBDA_NEUTRAL_PHASE', val:(f24>>3)&1, col:'#44cccc', addr:'24h.3', desc:'the lambda-neutral timer phase is running' },
    { name:'LAMBDA_RICHLEAN_PHASE', val:(f24>>4)&1, col:'#44cccc', addr:'24h.4', desc:'the rich/lean timer phase is running' },
    { name:'LAMBDA_COND_MET', val:(f24>>5)&1, col:'#44cccc', addr:'24h.5', desc:'all lambda threshold conditions are met (1 = correction permitted)' },
    { name:'LAMBDA_COND_PREV', val:(f24>>6)&1, col:'#44cccc', addr:'24h.6', desc:'previous value of 20h.2: 0 = previously lean, 1 = previously not lean' },
    { name:'LAMBDA_COND_PERSISTED', val:(f24>>7)&1, col:'#44cccc', addr:'24h.7', desc:'the current condition has persisted long enough to act on' },
    { name:'Unused', val:(f25>>0)&1, col:'#cc66ff', addr:'25h.0', desc:'bit 0-1 - only has purpose in unused functions' },
    { name:'Unused', val:(f25>>1)&1, col:'#cc66ff', addr:'25h.1', desc:'bit 0-1 - only has purpose in unused functions' },
    { name:'MapLookFail', val:(f25>>2)&1, col:'#cc66ff', addr:'25h.2', desc:'map lookup failed' },
    { name:'DiagNotSet', val:(f25>>3)&1, col:'#cc66ff', addr:'25h.3', desc:'bit 3 - 1= diagnostics mode not set, =0 when mode has been selected' },
    { name:'COLD_CRANK_LAMBDA_SEL', val:(f25>>4)&1, col:'#44cccc', addr:'25h.4', desc:'NTC II was below ~14.7C while cranking; selects the lambda enable temperature' },
    { name:'COLD_CRANK_WARMUP_SEL', val:(f25>>5)&1, col:'#ffcc44', addr:'25h.5', desc:'NTC II was below ~14.7C while cranking; selects between warmup maps 43 and 45' },
    { name:'REGION_CODE', val:(f25>>6)&1, col:'#cc66ff', addr:'25h.6', desc:'region coding from ch4 (14h via the 1296h table): 0 = US or CA/Japan, 1 = RoW or CH/Sweden (the 1.8k RoW plug); T0 (CODE_PLUG) picks between each pair' },
    { name:'ALTITUDE_HIGH_FLAG', val:(f25>>7)&1, col:'#ffcc44', addr:'25h.7', desc:'altitude sensor: 1 = above 1000M' },
  ];

  // Altitude / region coding plug: ADC channel 4, scanned into 14h.
  // 0x1BD8 looks 14h up in the 0x1296 table and sets 25h.7 (high
  // altitude) and 25h.6 (RoW region coding), so decode from those.
  const altPlugLbl = iram[0x14] == null ? '--'
    : `${(f25>>6)&1 ? 'RoW' : 'US'} · ${(f25>>7)&1 ? 'HIGH ALT' : 'LOW ALT'}`;
  const regs = [
    ['PRPM raw (37)',      h2(iram[0x37]),  `${rpm} RPM`],
    ['TPS (16)',          h2(iram[0x16]),  tpsState(iram[0x16])?.lbl ?? '--'],
    ['FQS (17)',          h2(iram[0x17]),  (iram[0x17]??0)>=0x80?'PREMIUM FUEL':'REGULAR FUEL'],
    ['Batt V (11)',       h2(iram[0x11]),  iram[0x11] != null ? `${battRawToV(iram[0x11]).toFixed(1)}V` : '--'],
    ['Alt Plug (14)',     h2(iram[0x14]),  altPlugLbl],
    ['Coolant (13)',      h2(iram[0x13]),  coolC !== null ? `${coolC}°C` : '--'],
    ['Air Temp (12)',     h2(iram[0x12]),  airC  !== null ? `${airC}°C`  : '--'],
    ['Dwell (2F)',        h2(iram[0x2F]),  `${dwMs}ms  (${dwDeg ?? '--'}° / ${dwHt??'--'}ht)`],
    ['IGN Next (32)',     h2(iram[0x32]),  `${iram[0x32]??'--'} ½-teeth`],
    ['AFM Peak (3D)',     h2(iram[0x3D]),  `${iram[0x3D]??'--'}d`],
    ['Subtask0 (3C)',     h2(iram[0x3C]),  'prescaler cdown'],
    ['Load 46:47',        '0x'+h4(load16), `${load16}d`],
    ['Load Idx (49)',     h2(iram[0x49]),  `map row ${iram[0x49]??'--'}`],
    ['Fuel HB:LB 4B:4A', `${h2(iram[0x4B])}:${h2(iram[0x4A])}`, `${fuelMsV.toFixed(3)} ms`],
    ['Fuel Next 4F:4E',  `${h2(iram[0x4F])}:${h2(iram[0x4E])}`, `${fuelNext.toFixed(3)} ms`],
    ['Accel Enrich (4C)',h2(iram[0x4C]),  `${iram[0x4C]??'--'}d`],
    ['Map1140 Idx (4D)', h2(iram[0x4D]),  `${iram[0x4D]??'--'}d`],
    ['WU Counter 58:59', '0x'+h4(wu16),   `${wu16}d`],
    ['Lmbd Unc (18)',     h2(iram[0x18]),  `${iram[0x18]??'--'}d`],
    ['Lmbd Lean (19)',    h2(iram[0x19]),  `${iram[0x19]??'--'}d`],
    ['Lmbd !Lean (1A)',   h2(iram[0x1A]),  `${iram[0x1A]??'--'}d`],
    ['Lmbd Int 1B:1C',   '0x'+h4(lmbd16), `${lmbd16}d`],
    ['Lmbd Timer (3E)',   h2(iram[0x3E]),  `${iram[0x3E]??'--'}d`],
    ['Flags (20)',        h2(iram[0x20]),  b8(iram[0x20])],
    ['Flags (21)',        h2(iram[0x21]),  b8(iram[0x21])],
    ['Flags (23)',        h2(iram[0x23]),  b8(iram[0x23])],
    ['Flags (24)',        h2(iram[0x24]),  b8(iram[0x24])],
    ['Flags (25)',        h2(iram[0x25]),  b8(iram[0x25])],
  ];

  return (
    <div>
      {/* Big metrics — row 1 */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(6,1fr)',gap:'6px',marginBottom:'6px'}}>
        {metricsRow1.map(m=>{
          const mmv = mm[m.mmk] || {};
          return (
            <div key={m.lbl} style={S.metric} title={m.addr!=null ? iramDesc(m.addr) : undefined}>
              <div style={S.metricLbl}>{m.lbl}</div>
              <div style={{...S.metricVal,color:m.col,fontSize:'15px',lineHeight:'1.2',margin:'3px 0'}}>
                {m.val}
              </div>
              <div style={S.metricUnit}>{m.unit}</div>
              {(mmv.mn !== '--' || mmv.mx !== '--') && (
                <div style={{
                  display:'flex',justifyContent:'space-between',
                  marginTop:'5px',paddingTop:'4px',borderTop:`1px solid ${C.border}`,
                  fontSize:'9px',
                }}>
                  <span style={{color:'#33aaff'}}>▼{mmv.mn??'--'}</span>
                  <span style={{color:C.textDim,fontSize:'8px'}}>min/max</span>
                  <span style={{color:'#ff8844'}}>▲{mmv.mx??'--'}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Big metrics — row 2 */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(6,1fr)',gap:'6px',marginBottom:'6px'}}>
        {metricsRow2.map(m=>{
          const mmv = mm[m.mmk] || {};
          return (
            <div key={m.lbl} style={S.metric} title={m.addr!=null ? iramDesc(m.addr) : undefined}>
              <div style={S.metricLbl}>{m.lbl}</div>
              <div style={{...S.metricVal,color:m.col,fontSize:'15px',lineHeight:'1.2',margin:'3px 0'}}>
                {m.val}
              </div>
              <div style={S.metricUnit}>{m.unit}</div>
              {(mmv.mn !== '--' || mmv.mx !== '--') && (
                <div style={{
                  display:'flex',justifyContent:'space-between',
                  marginTop:'5px',paddingTop:'4px',borderTop:`1px solid ${C.border}`,
                  fontSize:'9px',
                }}>
                  <span style={{color:'#33aaff'}}>▼{mmv.mn??'--'}</span>
                  <span style={{color:C.textDim,fontSize:'8px'}}>min/max</span>
                  <span style={{color:'#ff8844'}}>▲{mmv.mx??'--'}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Big metrics — row 3 */}
      <div style={{display:'grid',gridTemplateColumns:'repeat(6,1fr)',gap:'6px',marginBottom:'10px'}}>
        {metricsRow3.map(m=>{
          const mmv = mm[m.mmk] || {};
          return (
            <div key={m.lbl} style={S.metric} title={m.tip ?? (m.addr!=null ? iramDesc(m.addr) : undefined)}>
              <div style={S.metricLbl}>{m.lbl}</div>
              <div style={{...S.metricVal,color:m.col,fontSize:'15px',lineHeight:'1.2',margin:'3px 0'}}>
                {m.val}
              </div>
              <div style={S.metricUnit}>{m.unit}</div>
              {(mmv.mn !== '--' || mmv.mx !== '--') && (
                <div style={{
                  display:'flex',justifyContent:'space-between',
                  marginTop:'5px',paddingTop:'4px',borderTop:`1px solid ${C.border}`,
                  fontSize:'9px',
                }}>
                  <span style={{color:'#33aaff'}}>▼{mmv.mn??'--'}</span>
                  <span style={{color:C.textDim,fontSize:'8px'}}>min/max</span>
                  <span style={{color:'#ff8844'}}>▲{mmv.mx??'--'}</span>
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div style={{display:'grid',gridTemplateColumns:'1fr 240px',gap:'10px'}}>
        {/* Key registers table */}
        <div style={S.panel}>
          <div style={S.panelTitle}>ALL KEY REGISTERS</div>
          <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'1px'}}>
            {regs.map(([lbl,val,det])=>(
              <div key={lbl} style={{display:'flex',justifyContent:'space-between',
                                     padding:'3px 6px',borderBottom:`1px solid ${C.border}`}}>
                <span style={{color:C.textDim,fontSize:'10px'}}>{lbl}</span>
                <span style={{color:C.textBright}}>
                  {val} <span style={{color:C.textDim,fontWeight:'normal',fontSize:'10px'}}>({det})</span>
                </span>
              </div>
            ))}
          </div>
        </div>

        {/* Control flags */}
        <div style={S.panel}>
          <div style={S.panelTitle}>CONTROL FLAGS &nbsp;
            <span style={{color:C.textDim,fontSize:'8px'}}>hover any flag for full description</span>
          </div>
          <div style={{maxHeight:'420px',overflow:'auto'}}>
            {flags.map(f=>(
              <div key={f.name+f.addr} title={f.desc}
                style={{
                display:'flex',alignItems:'center',gap:'8px',
                padding:'4px 6px',marginBottom:'2px',
                borderLeft:`3px solid ${f.val?f.col:'#1a2e1a'}`,
                background:f.val?'#0a1f0a':'#070e07',
              }}>
                <span style={{
                  width:'10px',height:'10px',borderRadius:'50%',flexShrink:0,
                  background:f.val?f.col:'transparent',
                  border:`1px solid ${f.val?f.col:'#1a3a1a'}`,
                  boxShadow:f.val?`0 0 6px ${f.col}`:'none',
                  display:'inline-block',
                }}/>
                <span style={{color:f.val?f.col:'#335533',fontSize:'10px',flex:1,
                              overflow:'hidden',whiteSpace:'nowrap',textOverflow:'ellipsis'}}>{f.name}</span>
                <span style={{color:C.textDim,fontSize:'9px',flexShrink:0}}>{f.addr}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
//  PORTS TAB
// ─────────────────────────────────────────────────────────────────
// Hover tooltip for a port pin row: the pin's description lives here
// rather than inline, so the PORTS grid stays compact.
function PortPinTooltip({ tip }) {
  const { pName, b, dirCol, bitVal, x, y } = tip;
  const W = 340;
  const vw = document.documentElement.clientWidth || window.innerWidth;
  const left = Math.max(8, Math.min(x + 14, vw - W - 8));
  const below = y + 18;
  const top = below + 110 > window.innerHeight ? Math.max(8, y - 110) : below;
  return (
    <div style={{
      position:'fixed',left,top,width:W,zIndex:60,pointerEvents:'none',textAlign:'left',boxSizing:'border-box',
      background:'#060e06',border:`1px solid ${dirCol}`,borderRadius:'4px',
      padding:'8px 12px',boxShadow:`0 0 14px ${dirCol}33`,
    }}>
      <div style={{display:'flex',gap:'8px',alignItems:'baseline',marginBottom:'4px'}}>
        <span style={{color:C.textDim,fontSize:'10px'}}>{pName}.{b.bit}</span>
        <span style={{color:dirCol,fontSize:'12px',fontWeight:'bold'}}>{b.name}</span>
        <span style={{color:dirCol,fontSize:'9px'}}>{b.dir}</span>
        {bitVal !== null && (
          <span style={{marginLeft:'auto',color:C.textBright,fontSize:'11px'}}>= {bitVal}</span>
        )}
      </div>
      <div style={{color:C.textDim,fontSize:'11px',lineHeight:'1.5'}}>{b.desc}</div>
    </div>
  );
}

function PortsTab({ ports, logHasPorts, logLoaded, noKlr }) {
  const [pinTip, setPinTip] = useState(null);
  const portVals = { P1: ports?.p1, P2: ports?.p2, P3: ports?.p3 };
  const portDescs = {
    P1: 'ANALOG I/O — injector, ignition, O2 sensor',
    P2: 'ADDRESS BUS / ADC CHANNEL SELECT',
    P3: 'CRANK SENSORS · SERIAL · /RD /WR STROBES',
  };
  return (
    <div>
      {logLoaded && !logHasPorts && (
        <div style={{color:C.amber,fontSize:'10px',marginBottom:'8px',
                     padding:'6px 10px',border:`1px solid ${C.amber}44`,
                     background:'#1a1000'}}>
          ⚠ Live port values require the new [DS] log format from i8051_dashboard_tb.v
          — legacy [STATUS] logs show pin definitions only.
        </div>
      )}
      <div style={{display:'grid',gridTemplateColumns:'repeat(3,minmax(0,1fr))',gap:'10px',alignItems:'start'}}>
        {Object.entries(noKlr ? NA_PORT_DEFS : PORT_DEFS).map(([pName,bits])=>{
          const portByte = portVals[pName];
          const hasVal   = portByte !== undefined;
          return (
            <div key={pName} style={S.panel}>
              {/* One fixed-height line in every panel, so the three boxes'
                  pin rows line up whether or not a value is shown or the
                  description is long. */}
              <div style={{...S.panelTitle,display:'flex',alignItems:'center',
                           gap:'10px',height:'16px',whiteSpace:'nowrap'}}>
                <span title={`${pName} — ${portDescs[pName]}`}
                      style={{flex:1,minWidth:0,overflow:'hidden',textOverflow:'ellipsis',
                             textAlign:'left',paddingLeft:'6px'}}>
                  {pName} — {portDescs[pName]}
                </span>
                <span style={{flexShrink:0,color:hasVal?C.textBright:C.textDim,
                              fontFamily:"'Orbitron',monospace",fontSize:'11px'}}>
                  {hasVal ? <>0x{h2(portByte)} &nbsp; {b8(portByte)}</> : '0x-- --------'}
                </span>
              </div>
              {bits.map(b=>{
                const bitVal = hasVal ? ((portByte >> b.bit) & 1) : null;
                const isSet  = bitVal === 1;
                const dirCol = b.dir==='IN' ? C.blue : b.dir==='OUT' ? '#66ffaa' : C.amber;
                const showTip = e => setPinTip({pName,b,dirCol,bitVal,x:e.clientX,y:e.clientY});
                return (
                  <div key={b.bit}
                    onMouseEnter={showTip} onMouseMove={showTip}
                    onMouseLeave={()=>setPinTip(null)}
                    style={{
                    display:'grid',
                    gridTemplateColumns:'30px 22px 36px 1fr',
                    gap:'6px',alignItems:'center',cursor:'help',
                    padding:'4px 6px',borderBottom:`1px solid ${C.border}`,
                    background: isSet ? '#0a1a0a' : 'transparent',
                  }}>
                    <span style={{color:C.textDim,fontSize:'9px',textAlign:'left'}}>
                      {pName}.{b.bit}
                    </span>
                    {/* Live bit indicator */}
                    <span style={{
                      width:'18px',height:'18px',lineHeight:'18px',
                      textAlign:'center',borderRadius:'2px',
                      fontSize:'12px',fontWeight:'bold',display:'inline-block',
                      background: bitVal===null ? 'transparent'
                                : isSet ? `${dirCol}33` : '#080f08',
                      color:       bitVal===null ? C.textDim
                                : isSet ? dirCol : '#335533',
                      border:`1px solid ${bitVal===null ? C.border
                                        : isSet ? dirCol : '#1a3a1a'}`,
                      boxShadow: isSet ? `0 0 5px ${dirCol}66` : 'none',
                    }}>
                      {bitVal === null ? '?' : bitVal}
                    </span>
                    <span style={{
                      padding:'1px 4px',fontSize:'8px',borderRadius:'2px',
                      background: b.dir==='IN'?'#0a1a2a':b.dir==='OUT'?'#0a1f0a':'#1a1a0a',
                      color: dirCol, textAlign:'center',whiteSpace:'nowrap',
                    }}>{b.dir}</span>
                    <span style={{color:isSet?dirCol:'#00cc66',fontSize:'10px',
                                  fontWeight:'bold',textAlign:'left'}}>{b.name}</span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {pinTip && <PortPinTooltip tip={pinTip} />}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
//  IRAM MAP TAB  — sub-tabs per category
// ─────────────────────────────────────────────────────────────────
const IRAM_SUBTABS = [
  { key:'all',     label:'ALL',        groups: null }, // null = show all
  { key:'adc',     label:'ADC INPUTS', groups: ['adc'] },
  { key:'fuel',    label:'FUEL/LOAD',  groups: ['fuel'] },
  { key:'ign',     label:'IGNITION',   groups: ['ign'] },
  { key:'lambda',  label:'LAMBDA',     groups: ['lambda'] },
  { key:'flags',   label:'FLAGS',      groups: ['flags'] },
  { key:'rpm',     label:'RPM/CRANK',  groups: ['rpm','timer'] },
  { key:'enrich',  label:'ENRICH/ISV', groups: ['enrich','isv'], pair16: true },
];

// Merge each NAME_HI / NAME_LO byte pair in `entries` into one 16-bit row
// (named NAME, at the lower of the two addresses). Bytes without a partner
// in the list are kept as they are.
function pairHiLo(entries) {
  const re = /^(.*)_(HI|LO)$/;
  const byName = new Map(entries.map(e => [e.n, e]));
  const done = new Set(), out = [];
  for (const e of entries) {
    if (done.has(e.a)) continue;
    const m = re.exec(e.n);
    const mate = m && byName.get(`${m[1]}_${m[2] === 'HI' ? 'LO' : 'HI'}`);
    if (!mate) { out.push(e); continue; }
    const hi = m[2] === 'HI' ? e : mate, lo = m[2] === 'HI' ? mate : e;
    done.add(mate.a);
    const what = hi.d.replace(/,?\s*high byte\.?$/i, '');
    const hx = a => a.toString(16).toUpperCase().padStart(2, '0');
    out.push({ a: Math.min(hi.a, lo.a), a2: Math.max(hi.a, lo.a), hi: hi.a, lo: lo.a,
      n: m[1], g: hi.g, bits: 16,
      d: `${what} (16-bit: ${hx(hi.a)}h high byte, ${hx(lo.a)}h low byte)` });
  }
  return out;
}
// Value of an IRAM_MAP row: one byte, or a merged 16-bit pair from pairHiLo
const rowVal = (iram, e) => e.bits !== 16 ? iram[e.a]
  : (iram[e.hi] === undefined || iram[e.lo] === undefined) ? undefined : (iram[e.hi] << 8) | iram[e.lo];
const rowHex = e => e.bits === 16
  ? `${e.hi.toString(16).toUpperCase().padStart(2,'0')}h:${e.lo.toString(16).toUpperCase().padStart(2,'0')}h`
  : `${e.a.toString(16).toUpperCase().padStart(2,'0')}h`;

function IRAMTab({ iram, tooltip, setTooltip, edit }) {
  const [sub, setSub] = useState('all');
  // live: the byte / 16-bit pair / flag bit being edited (MemEditor)
  const [editing, setEditing] = useState(null);
  const openEdit = t => { if (edit) { setTooltip(null); setEditing({ cpu: 'dme', ...t }); } };
  const editCursor = edit ? 'pointer' : 'default';
  const subDef  = IRAM_SUBTABS.find(t=>t.key===sub) || IRAM_SUBTABS[0];
  // FLAGS: only the bit-flag bytes 20h-25h; 26h-29h are reserved/diag
  // bytes, not flags, so their bits are left out
  const filtered = subDef.groups
    ? IRAM_MAP.filter(e => subDef.groups.includes(e.g) && !(sub === 'flags' && e.a >= 0x26))
    : IRAM_MAP;
  const entries = subDef.pair16 ? pairHiLo(filtered) : filtered;

  const isAll = sub === 'all';

  return (
    <div>
      {/* Sub-tab bar */}
      <div style={{display:'flex',gap:'2px',flexWrap:'wrap',marginBottom:'8px'}}>
        {IRAM_SUBTABS.map(t => {
          const groupCol = t.groups ? (GROUPS[t.groups[0]]?.color || C.textDim) : C.textBright;
          const active   = sub === t.key;
          return (
            <button key={t.key} onClick={()=>setSub(t.key)} style={{
              padding:'3px 10px',cursor:'pointer',fontFamily:'inherit',
              fontSize:'10px',letterSpacing:'0.08em',border:'none',outline:'none',
              background: active ? `${groupCol}22` : 'transparent',
              color: active ? groupCol : C.textDim,
              borderBottom: active ? `2px solid ${groupCol}` : '2px solid transparent',
              transition:'all .12s',
            }}>{t.label}</button>
          );
        })}
      </div>

      {/* ALL view — compact hex grid */}
      {isAll && (
        <div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(16,1fr)',gap:'3px',marginBottom:'3px'}}>
            {Array.from({length:16},(_,i)=>(
              <div key={i} style={{textAlign:'center',color:C.textDim,fontSize:'8px'}}>+{i.toString(16).toUpperCase()}</div>
            ))}
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(16,1fr)',gap:'3px'}}>
            {IRAM_MAP.map(entry=>{
              const val    = iram[entry.a];
              const hasVal = val !== undefined;
              const hot    = tooltip?.a === entry.a;
              const col    = GROUPS[entry.g]?.color || C.textDim;
              return (
                <div key={entry.a} style={{...S.memCell(hasVal,hot),cursor:editCursor}}
                  onMouseEnter={()=>setTooltip({...entry,val})}
                  onMouseLeave={()=>setTooltip(null)}
                  onClick={()=>openEdit({a:entry.a,bits:8,n:entry.n,d:entry.d})}>
                  <span style={{color:C.textDim,fontSize:'8px',display:'block'}}>
                    {entry.a.toString(16).toUpperCase().padStart(2,'0')}h
                  </span>
                  <span style={{color:hasVal?C.textBright:'#335533',fontSize:'11px',
                                display:'block',fontWeight:'bold',lineHeight:'1.2'}}>
                    {hasVal?h2(val):'--'}
                  </span>
                  <span style={{color:col,fontSize:'7px',display:'block',overflow:'hidden',
                                whiteSpace:'nowrap',textOverflow:'ellipsis'}}>
                    {entry.n}
                  </span>
                </div>
              );
            })}
          </div>
          <div style={{color:C.textDim,fontSize:'9px',marginTop:'8px',textAlign:'right'}}>
            hover any cell for full description{edit ? ' · click one to change its value' : ''}
          </div>
        </div>
      )}

      {/* DETAIL view — table per category */}
      {!isAll && (
        <div style={S.panel}>
          <div style={S.panelTitle}>
            {subDef.label} — {entries.length} locations
            {subDef.groups && (
              <span style={{marginLeft:'8px'}}>
                {subDef.groups.map(g=>(
                  <span key={g} style={{color:GROUPS[g]?.color,marginRight:'8px',fontSize:'9px'}}>
                    ● {GROUPS[g]?.label}
                  </span>
                ))}
              </span>
            )}
          </div>
          <div style={{overflowX:'auto'}}>
            {/* FLAGS sub-tab: expand each byte into 8 individual bit rows */}
            {sub === 'flags' ? (
              <table style={{width:'100%',borderCollapse:'collapse',fontSize:'11px'}}>
                <thead>
                  <tr style={{borderBottom:`1px solid ${C.border2}`}}>
                    {['BIT ADDR','BYTE','BIT','NAME','VAL','DESCRIPTION'].map(h=>(
                      <th key={h} style={{color:C.textDim,fontSize:'9px',letterSpacing:'0.15em',
                        padding:'4px 8px',textAlign:'left',fontWeight:'normal',whiteSpace:'nowrap'}}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {entries.flatMap(entry => {
                    const val    = iram[entry.a];
                    const hasVal = val !== undefined;
                    const col    = GROUPS[entry.g]?.color || C.textDim;
                    // 8051 bit address for RAM byte B, bit N = B*8 + N (for bytes 0x20-0x2F)
                    const byteAddr = entry.a;
                    return Array.from({length:8}, (_,n) => {
                      const bitN    = 7 - n;             // show bit7 at top
                      const bitAddr = (byteAddr - 0x20) * 8 + bitN; // 8051 bit address
                      const bitVal  = hasVal ? ((val >> bitN) & 1) : null;
                      const isSet   = bitVal === 1;
                      const rowBg   = isSet ? '#0a1f0a' : (n%2===0 ? C.panelBg : C.panelBg2);
                      // Named bit labels from known firmware definitions
                      const bitLabel = BIT_LABELS[bitAddr] || '';
                      return (
                        <tr key={`${entry.a}-${bitN}`}
                          style={{background:rowBg,borderBottom:`1px solid ${C.border}`,cursor:editCursor}}
                          title={edit ? 'Click to change this flag' : undefined}
                          onClick={()=>openEdit({a:entry.a,bit:bitN,bits:1,n:bitLabel,d:BIT_DESC[bitAddr]})}>
                          <td style={{padding:'3px 8px',color:C.textDim,whiteSpace:'nowrap',fontSize:'10px'}}>
                            {bitAddr >= 0 ? `bit${bitAddr.toString(16).toUpperCase().padStart(2,'0')}h` : '--'}
                          </td>
                          <td style={{padding:'3px 8px',color:col,whiteSpace:'nowrap',fontSize:'10px'}}>
                            {entry.a.toString(16).toUpperCase().padStart(2,'0')}h.{bitN}
                          </td>
                          <td style={{padding:'3px 8px',color:C.textDim,whiteSpace:'nowrap',fontSize:'10px'}}>
                            bit {bitN}
                          </td>
                          <td style={{padding:'3px 8px',color:isSet?col:C.textDim,
                                      fontWeight:isSet?'bold':'normal',whiteSpace:'nowrap'}}>
                            {bitLabel || '—'}
                          </td>
                          <td style={{padding:'3px 8px',whiteSpace:'nowrap'}}>
                            <span style={{
                              display:'inline-block',width:'20px',height:'20px',lineHeight:'20px',
                              textAlign:'center',borderRadius:'2px',fontWeight:'bold',fontSize:'13px',
                              background: bitVal===null?'transparent': isSet?`${col}33`:'#0a0f0a',
                              color:       bitVal===null?C.textDim   : isSet?col       :'#335533',
                              border:`1px solid ${bitVal===null?C.border:isSet?col:'#1a3a1a'}`,
                              boxShadow:   isSet?`0 0 6px ${col}55`:'none',
                            }}>{bitVal === null ? '?' : bitVal}</span>
                          </td>
                          <td style={{padding:'3px 8px',color:C.textDim,fontSize:'10px',lineHeight:'1.4'}}>
                            {BIT_DESC[bitAddr] || <span style={{color:'#224422'}}>—</span>}
                          </td>
                        </tr>
                      );
                    });
                  })}
                </tbody>
              </table>
            ) : (
            <table style={{width:'100%',borderCollapse:'collapse',fontSize:'11px'}}>
              <thead>
                <tr style={{borderBottom:`1px solid ${C.border2}`}}>
                  {['ADDR','NAME','HEX','DEC','BIN','DESCRIPTION'].map(h=>(
                    <th key={h} style={{
                      color:C.textDim,fontSize:'9px',letterSpacing:'0.15em',
                      padding:'4px 8px',textAlign:'left',fontWeight:'normal',
                      whiteSpace:'nowrap',
                    }}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {entries.map((entry,i)=>{
                  const val    = rowVal(iram, entry);
                  const hasVal = val !== undefined;
                  const w16    = entry.bits === 16;
                  const col    = GROUPS[entry.g]?.color || C.textDim;
                  const rowBg  = i%2===0 ? C.panelBg : C.panelBg2;
                  let derived = '';
                  if (entry.a === 0x12 || entry.a === 0x13) {
                    if (hasVal) derived = ` (${ntcLinToC(val)}°C)`;
                  }
                  if (entry.a === 0x16 && hasVal) {
                    derived = val>=0xD1?' (CLOSED/IDLE)':val>=0x77?' (WOT)':' (PART LOAD)';
                  }
                  if (entry.a === 0x2F && hasVal) {
                    derived = ` (${val}°)`;
                  }
                  if (entry.a === 0x4A || entry.a === 0x4B) {
                    const hb = iram[0x4B]??0, lb = iram[0x4A]??0;
                    const ms = ((hb<<8)|lb)*2/1000;
                    derived = ` → ${ms.toFixed(3)}ms pulse`;
                  }
                  return (
                    <tr key={entry.a}
                      style={{background:rowBg,borderBottom:`1px solid ${C.border}`,cursor:editCursor}}
                      onMouseEnter={()=>setTooltip({...entry,val})}
                      onMouseLeave={()=>setTooltip(null)}
                      onClick={()=>openEdit(w16 ? {a:entry.a,hi:entry.hi,lo:entry.lo,bits:16,n:entry.n,d:entry.d}
                                                : {a:entry.a,bits:8,n:entry.n,d:entry.d})}>
                      <td style={{padding:'4px 8px',color:C.textDim,whiteSpace:'nowrap'}}>
                        <span style={{color:col}}>{w16
                          ? `0x${entry.hi.toString(16).toUpperCase().padStart(2,'0')}:${entry.lo.toString(16).toUpperCase().padStart(2,'0')}`
                          : `0x${entry.a.toString(16).toUpperCase().padStart(2,'0')}`}</span>
                      </td>
                      <td style={{padding:'4px 8px',color:col,fontWeight:'bold',whiteSpace:'nowrap'}}>
                        {entry.n}
                      </td>
                      <td style={{padding:'4px 8px',color:hasVal?C.textBright:'#335533',
                                  fontWeight:'bold',whiteSpace:'nowrap'}}>
                        {hasVal ? `0x${w16 ? h4(val) : h2(val)}` : '--'}
                        <span style={{color:C.textDim,fontWeight:'normal',fontSize:'10px'}}>{derived}</span>
                      </td>
                      <td style={{padding:'4px 8px',color:hasVal?C.textDim:'#224422',whiteSpace:'nowrap'}}>
                        {hasVal ? val : '--'}
                      </td>
                      <td style={{padding:'4px 8px',color:hasVal?'#336633':'#1a2e1a',
                                  fontSize:'10px',whiteSpace:'nowrap',letterSpacing:'0.05em'}}>
                        {w16 ? (hasVal ? b16(val) : '-------- --------')
                             : (hasVal ? b8(val) : '--------')}
                      </td>
                      <td style={{padding:'4px 8px',color:C.textDim,fontSize:'10px',lineHeight:'1.4'}}>
                        {entry.d}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            )}
          </div>
        </div>
      )}

      {editing && <MemEditor target={editing} edit={edit} onClose={()=>setEditing(null)} />}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
//  IRAM TOOLTIP OVERLAY
// ─────────────────────────────────────────────────────────────────
function IRAMTooltip({ tip }) {
  const col = GROUPS[tip.g]?.color || C.textDim;
  return (
    <div style={{
      position:'fixed',bottom:'70px',left:'50%',transform:'translateX(-50%)',
      background:'#060e06',border:`1px solid ${col}`,borderRadius:'4px',
      padding:'10px 16px',zIndex:50,maxWidth:'480px',pointerEvents:'none',
      boxShadow:`0 0 16px ${col}33`,
    }}>
      <div style={{color:col,fontSize:'9px',letterSpacing:'0.2em',marginBottom:'2px'}}>
        {GROUPS[tip.g]?.label?.toUpperCase()} — {tip.g.toUpperCase()}
      </div>
      <div style={{color:C.textBright,fontSize:'14px',fontWeight:'bold',marginBottom:'4px'}}>
        [{rowHex(tip)}]&nbsp;&nbsp;{tip.n}
      </div>
      <div style={{color:C.textDim,fontSize:'11px',lineHeight:'1.5'}}>{tip.d}</div>
      {tip.val !== undefined && (
        <div style={{color:C.textBright,fontSize:'12px',marginTop:'6px',
                     borderTop:`1px solid ${C.border}`,paddingTop:'6px',
                     display:'flex',gap:'16px'}}>
          <span>hex: 0x{tip.bits === 16 ? h4(tip.val) : h2(tip.val)}</span>
          <span>dec: {tip.val}</span>
          <span>bin: {tip.bits === 16 ? b16(tip.val) : b8(tip.val)}</span>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────
//  CHARTS TAB
// ─────────────────────────────────────────────────────────────────
// ChartsTab charts (each also overlays rpm on the right axis)
const DME_CHARTS = [
  {title:'ENGINE SPEED (RPM)',     k:'rpm',     col:C.textBright,unit:'RPM',   dom:[0,'auto']},
  {title:'LOAD INDEX (49h)',        k:'loadIdx',      col:'#88ccff', unit:'hex',      dom:[0,255],         cn:true},
  {title:'AFM RAW (10h)',          k:'afm',     col:'#44cccc', unit:'hex',     dom:[0,255],    cn:true},
  {title:'TPS RAW (16h)',          k:'tps',     col:'#ffcc44', unit:'hex',     dom:[0,255],    cn:true},
  {title:'INJECTION PULSE WIDTH',  k:'fuel',    col:'#66ff66', unit:'ms',      dom:[0,'auto']},
  {title:'LAMBDA ADJ — CORRECTION (1B:1C)', k:'lmbdCorr', col:'#cc66ff', unit:'d', dom:['auto','auto'], cn:true},
  // Advance and its target side by side (one row of the two-column grid)
  {title:'IGNITION ADVANCE (31h+57h)', k:'timingAdv',  col:'#ff4444', unit:'°BTDC',    dom:[0,'auto'],      cn:true},
  {title:'ADVANCE TARGET 32h − APPLIED (°)', k:'timingRetard', col:'#ff8800', unit:'°retard', dom:['auto','auto'], cn:true},
  {title:'ISV STEP POSITION',      k:'isv',     col:'#ff44aa', unit:'hex',     dom:[0,255],    cn:true},
  {title:'ICV DUTY CYCLE (41:40 / 45:44)', k:'icv', col:'#ff77cc', unit:'% on',  dom:[0,100],    cn:true},
  {title:'DWELL TIME (2F)',         k:'dwell',      col:'#ff8844', unit:'ms',  dom:[0,'auto'],    cn:true},
  {title:'COOLANT TEMP (13)',       k:'coolant',    col:C.blue,    unit:'°C',  dom:[-20,120],     cn:true},
  {title:'FQS ADC RAW (17h)',       k:'fqsAdv',       col:'#aaffaa', unit:'hex',      dom:[0,255],         cn:true},
  {title:'OVERLOAD / FUEL CUTOFF TIMER (58h)', k:'ovlTimer', col:'#ff5577', unit:'hex', dom:[0,0x30], cn:true},
];
const DME_RPM_CHARTS = DME_CHARTS.filter(c => c.k !== 'rpm');

// Replay logs' expected (recorded) values, drawn dashed over the sim traces
const EXP_COL = '#e8e8e8';
const EXP_NAME = 'LOG (expected)';
// The REPLAY: [EXPECT] field each DME chart overlays
const DME_EXPECT = { fuel: 'inj_ms', rpm: 'rpm', dwell: 'dwell_ms', timingAdv: 'ign_adv' };

// [{t, v}] for one expected field (or a function of the row); thin() it to draw
function expectSeries(expect, f, T = null) {
  if (!expect?.length) return [];
  const get = typeof f === 'function' ? f : e => e[f];
  const rows = [];
  for (const e of expect) {
    if (T != null && e.t > T) break;
    const v = get(e);
    if (v != null && !Number.isNaN(v)) rows.push({ t: e.t, v, rpm: e.rpm ?? null });
  }
  return rows;
}

// The latest row at or before time t (the logged value as the logger held
// it), unless there's a gap there or the series hasn't started
const EXP_HOLD_MS = 1000;
function rowAt(series, t) {
  if (!series?.length || t == null || Number.isNaN(+t)) return null;
  let lo = 0, hi = series.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (series[mid].t <= t) lo = mid + 1; else hi = mid; }
  const row = series[lo - 1];
  return row && t - row.t <= EXP_HOLD_MS ? row : null;
}

// ── RPM-axis charts (DME RPM CHARTS, KLR RPM CHARTS) ──
// The rows that have an engine speed, sorted by it (ties stay in time order)
const byRpm = rows => (rows ?? []).filter(r => r.rpm > 0).sort((a, b) => a.rpm - b.rpm);

// Each row of a time-sorted series with the engine speed at its time: its
// own rpm if it has one, else the latest rpmRows entry at or before it
// (none past a gap of EXP_HOLD_MS)
function withRpm(rows, rpmRows) {
  let j = -1;
  return rows.map(r => {
    while (j + 1 < rpmRows.length && rpmRows[j + 1].t <= r.t) j++;
    if (r.rpm != null) return r;
    const rpm = j >= 0 && r.t - rpmRows[j].t <= EXP_HOLD_MS ? rpmRows[j].rpm : null;
    return { ...r, rpm };
  });
}

// [lo, hi] rpm over several rpm-sorted series, or null with none
function rpmSpan(lists) {
  let lo = Infinity, hi = -Infinity;
  for (const rows of lists)
    if (rows?.length) { lo = Math.min(lo, rows[0].rpm); hi = Math.max(hi, rows[rows.length - 1].rpm); }
  return hi > lo ? [lo, hi] : null;
}

// RPM charts are scatter plots: each sample a dot, no line through them
const rpmDot = col => ({ r: 1.5, fill: col, stroke: 'none' });

// The expected line's tooltip entry is picked by index, not by rpm, so the
// RPM charts leave it out (the dots still show the logged values)
const RpmTooltip = props =>
  <DefaultTooltipContent {...props} payload={(props.payload ?? []).filter(p => p.name !== EXP_NAME)}/>;

// The playback cursor on an RPM chart: a line at the engine speed at the
// cursor time (rows: time-sorted, with rpm)
function RpmCursorLine({ rows, t, ...props }) {
  const ctxT = useContext(CursorContext);
  const r = rowAt(rows, t ?? ctxT);
  return r?.rpm > 0 ? <ReferenceLine x={r.rpm} {...props}/> : null;
}

// Tooltip content: the logged value at the hovered time next to the sim's.
// The expected line's own tooltip entry is dropped: Recharts picks it by
// index into its data, not by time, so it isn't the value at the cursor.
// Hovering one of the expected line's points leaves out the sim lines, which
// have no point there, so each sim line in `sim` ({rows, key, name, color}) missing
// from the payload gets its row at that time.
const ExpectTooltip = ({ series, sim = [], ...props }) => {
  const rows = (props.payload ?? []).filter(p => p.name !== EXP_NAME);
  for (const { rows: simRows, key, name = key, color } of sim) {
    if (rows.some(p => p.dataKey === key)) continue;
    const r = rowAt(simRows, props.label);
    if (r?.[key] != null) rows.push({ name, value: r[key], dataKey: key, color, payload: r });
  }
  const e = rowAt(series, props.label);
  return <DefaultTooltipContent {...props}
    payload={e ? [...rows, { name: EXP_NAME, value: e.v, dataKey: 'v', color: EXP_COL, payload: e }] : rows}/>;
};

// RESET ZOOM / ZOOM OUT buttons on the chart tabs
const zoomBtn = {padding:'3px 10px',background:C.panelBg2,border:`1px solid ${C.border}`,color:C.textDim,
                 fontFamily:'inherit',fontSize:'10px',cursor:'pointer'};

const ExpectKey = () => (
  <span style={{color:EXP_COL, float:'right', fontWeight:'normal'}}>┄ {EXP_NAME}</span>
);

// Memoized: live mode re-renders the page on every sim tick, and the charts
// only need redrawing when their data changes (the cursor is a CursorLine)
// range/setRange: the zoom shared with the other chart tabs; onSeek: a click
const ChartsTab = memo(function ChartsTab({ chartData, expect, onSeek, range, setRange, xRpm = false, noKlr = false }) {
  // xRpm: DME RPM CHARTS — the same charts against engine speed (no RPM chart)
  const X = xRpm ? 'rpm' : 't';
  // (the NA: no overboost timer)
  const charts = (xRpm ? DME_RPM_CHARTS : DME_CHARTS).filter(c => !noKlr || c.k !== 'ovlTimer');
  const rows = useMemo(() => xRpm ? byRpm(chartData) : chartData, [chartData, xRpm]);
  const lo = rows[0]?.[X] ?? 0, hi = rows[rows.length - 1]?.[X] ?? 0;
  const full = useMemo(() => [lo, hi], [lo, hi]);
  // A click with no drag seeks to that time, which an rpm isn't
  const zoom = useZoom(range, setRange, full, xRpm ? undefined : onSeek);
  // The zoomed rows, thinned per chart (keeping each series' peaks)
  const thinned = useMemo(() => {
    const vis = inRange(rows, range, X);
    return Object.fromEntries(charts.map(c => [c.k, thin(vis, xRpm ? c.k : [c.k, 'rpm'])]));
  }, [rows, range, X, charts, xRpm]);
  const expected = useMemo(() => Object.fromEntries(Object.entries(DME_EXPECT).map(([k, f]) => {
    const e = expectSeries(expect, f);
    return [k, xRpm ? byRpm(e) : e];
  })), [expect, xRpm]);
  const expectedLine = useMemo(() => Object.fromEntries(Object.entries(expected).map(([k, rows]) => [k, thin(inRange(rows, range, X), 'v')])), [expected, range, X]);
  if (!rows.length) return (
    <div style={{textAlign:'center',color:C.textDim,padding:'60px',fontSize:'14px'}}>
      {chartData.length ? 'No engine speed in this log yet — the RPM charts need rpm samples'
                        : 'No snapshot data loaded — use LOAD LOG to parse a log file'}
    </div>
  );

  const ax = {fill:C.textDim,fontSize:10,fontFamily:"'Share Tech Mono',monospace"};

  return (
    <div>
    <div style={{...S.panel,padding:'6px 10px'}}>
      <ZoomBar zoom={zoom} range={range} full={full} btn={zoomBtn} color={C.textBright} dim={C.textDim} unit={xRpm ? 'rpm' : 'ms'} />
    </div>
    <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'10px'}}>
      {charts.map(c=>(
        <div key={c.k} style={S.panel}>
          <div style={S.panelTitle}>{c.title}{xRpm && ' vs RPM'}{expected[c.k]?.length > 0 && <ExpectKey/>}</div>
          <ZoomBox zoom={zoom}><ResponsiveContainer width="100%" height={150}>
            <ComposedChart data={thinned[c.k]} margin={{top:2,right:xRpm ? 10 : 36,bottom:0,left:0}} {...zoomHandlers(zoom)}>
              <CartesianGrid strokeDasharray="2 4" stroke="#0d2e0d" />
              <XAxis dataKey={X} type="number" domain={range ?? full} allowDataOverflow tick={ax} tickFormatter={v=>xRpm ? `${v}` : `${v}ms`} stroke={C.textDim} />
              <YAxis yAxisId="left"  tick={ax} domain={c.dom} stroke={C.textDim} />
              {!xRpm && <YAxis yAxisId="right" tick={ax} domain={[0,7000]} stroke="#888855"
                     orientation="right" tickFormatter={v=>`${v}`} width={36}/>}
              <Tooltip
                contentStyle={{background:'#060e06',border:`1px solid ${c.col}55`,
                               color:c.col,fontSize:'11px',fontFamily:'inherit'}}
                formatter={(v,n)=>n==='rpm'?[`${v} RPM`,'RPM']:c.unit==='hex'?[`0x${v.toString(16).toUpperCase().padStart(2,'0')} (${v}d)`,n]:c.unit==='°BTDC'?[`${v}°BTDC`,n]:c.unit==='°retard'?[`${v}° retard`,n]:[v,n]}
                labelFormatter={v=>xRpm ? `${v} rpm` : `t=${v} ms`}
                content={xRpm ? RpmTooltip : expected[c.k]?.length ? p => <ExpectTooltip {...p} series={expected[c.k]}
                  sim={[{ rows: thinned[c.k], key: c.k, color: c.col }, ...(c.k !== 'rpm' ? [{ rows: thinned[c.k], key: 'rpm', color: '#888855' }] : [])]}/> : undefined}
              />
              {xRpm ? <RpmCursorLine rows={chartData} yAxisId="left" stroke={C.textDim} strokeDasharray="3 3" />
                    : <CursorLine stroke={C.textDim} strokeDasharray="3 3" />}
              <DragArea zoom={zoom} fill={C.textBright} />
              {xRpm
                ? <Line yAxisId="left" dataKey={c.k} stroke="none" dot={rpmDot(c.col)} activeDot={{r:3}}
                        isAnimationActive={false} />
                : <Line yAxisId="left"  type="monotone" dataKey={c.k}    stroke={c.col}
                    dot={false} strokeWidth={1.5} connectNulls={c.cn??false} isAnimationActive={false} />}
              {expected[c.k]?.length > 0 && (xRpm
                ? <Line yAxisId="left" data={expectedLine[c.k]} dataKey="v" name={EXP_NAME}
                        stroke="none" dot={{...rpmDot(EXP_COL), fillOpacity:0.6}} activeDot={false} isAnimationActive={false} />
                : <Line yAxisId="left" type="linear" data={expectedLine[c.k]} dataKey="v" name={EXP_NAME}
                      stroke={EXP_COL} strokeOpacity={0.8} dot={false} strokeWidth={1}
                      strokeDasharray="3 2" isAnimationActive={false} />)}
              {c.k !== 'rpm' && !xRpm &&
                <Line yAxisId="right" type="monotone" dataKey="rpm" stroke="#888855"
                      dot={false} strokeWidth={1} connectNulls={false} strokeDasharray="4 2" isAnimationActive={false} />}
            </ComposedChart>
          </ResponsiveContainer></ZoomBox>
        </div>
      ))}
    </div>
    </div>
  );
});

// ─────────────────────────────────────────────────────────────────
//  PHASE EVENTS TAB
// ─────────────────────────────────────────────────────────────────
function PhaseTab({ phases, currentT }) {
  if (!phases.length) return (
    <div style={{textAlign:'center',color:C.textDim,padding:'60px',fontSize:'14px'}}>
      No PHASE data loaded — paste a _phase.log or full .log file
    </div>
  );

  const maxT = phases[phases.length-1]?.t || 1;
  const pctT = currentT !== undefined ? (currentT / maxT) * 100 : null;

  return (
    <div>
      {/* Timeline bar */}
      <div style={{...S.panel,padding:'10px'}}>
        <div style={S.panelTitle}>EVENT TIMELINE — {phases.length} events  (hover for label)</div>
        <div style={{position:'relative',height:'36px',background:'#040904',
                     borderRadius:'2px',overflow:'hidden',border:`1px solid ${C.border}`}}>
          {phases.map((p,i)=>(
            <div key={i} title={`${p.t}ms — ${p.msg}`} style={{
              position:'absolute',
              left:`${(p.t/maxT)*100}%`,
              top:0,width:'2px',height:'100%',
              background: PHASE_COLORS[p.category]||'#888',
              opacity:0.85,cursor:'pointer',
            }}/>
          ))}
          {pctT !== null && (
            <div style={{
              position:'absolute',left:`${pctT}%`,top:0,
              width:'1px',height:'100%',
              background:C.textBright,boxShadow:`0 0 5px ${C.textBright}`,
            }}/>
          )}
        </div>
        {/* Category legend */}
        <div style={{display:'flex',gap:'10px',flexWrap:'wrap',marginTop:'8px'}}>
          {Object.entries(PHASE_COLORS).map(([k,col])=>(
            <span key={k} style={{fontSize:'9px',color:col,letterSpacing:'0.05em'}}>
              ▌ {k.toUpperCase()}
            </span>
          ))}
        </div>
      </div>

      {/* Event list */}
      <div style={S.panel}>
        <div style={S.panelTitle}>ALL EVENTS</div>
        <div style={{maxHeight:'420px',overflow:'auto'}}>
          {phases.map((p,i)=>{
            const past = currentT === undefined || p.t <= currentT;
            const col  = PHASE_COLORS[p.category]||'#888';
            return (
              <div key={i} style={{
                display:'flex',alignItems:'baseline',gap:'10px',
                padding:'4px 8px',marginBottom:'1px',
                borderLeft:`3px solid ${past?col:'#1a2e1a'}`,
                background: past?C.panelBg:'#050c05',
              }}>
                <span style={{
                  color: past?col:C.textDim,
                  fontFamily:"'Orbitron',monospace",fontSize:'10px',
                  minWidth:'72px',whiteSpace:'nowrap',
                }}>{p.t} ms</span>
                <span style={{color:past?col:C.textDim,fontSize:'11px'}}>{p.msg}</span>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── DiagTab ───────────────────────────────────────────────────────
// Reconstructs the bytes the diag routine at 0x1E00 writes with MOVX @R0
// (P2 = page, R0 = low address, data on the external bus at /WR) from
// current iram values. Which part of it runs depends on the ROM, through
// the ljmp at 0x105F:
//   89 / performance (ljmp 1E00): the cjne at 1E07 always falls through,
//     so it writes the lambda byte (1E3B-1E4C) on page 19h, then
//     P2=1Bh (iram[31h]+0Ah)<<1 advance, 1Ch iram[37h] RPM,
//     1Dh iram[49h] load, 1Eh iram[10h] AFM, 1Fh iram[13h] coolant
//     (R0 = 31h for these five).
//   86 (ljmp 1E36): P2=98h, F0 clear, the lambda byte only, then return.
// The paths at 1E0E (raw iram[1Bh]) and 1E1E never run.
//
// Lambda byte, 1E3B-1E4C, from the integrator 1Bh:1Ch (1Bh high):
//   A = iram[1Bh] - 60h; rl; rl; R0 = A       (also the low address)
//   A = iram[1Ch]; rlc x3; anl #3              (iram[1Ch] >> 6, C = 1Ch.5)
//   addc A,R0                                  (byte sent)
// For integrators 6000h..9FFFh that is (1B:1C - 6000h) / 64, rounded,
// so 80h = 8000h = no correction.
function diagLambda(ir) {
  const hi = ir[0x1B] ?? 0, lo = ir[0x1C] ?? 0;
  const a = (hi + 0xA0) & 0xFF;
  const r0 = ((a << 2) | (a >> 6)) & 0xFF;
  return { r0, tx: (r0 + (lo >> 6) + ((lo >> 5) & 1)) & 0xFF };
}
// Where 0x105F jumps: 0x1E00 (89, performance), 0x1E36 (86), null if unknown.
// Live: from the loaded image's listing. Log: from the DME ROM file name.
function diagEntry(live, logRom) {
  const j = live?.asm?.dme?.find?.(r => r.a === 0x105F)?.bytes;
  const m = j && /^02\s*1e\s*([0-9a-f]{2})/i.exec(j);
  if (m) return parseInt(m[1], 16) === 0x36 ? 0x1E36 : 0x1E00;
  const f = logRom?.file ? shownName(logRom.file) : '';
  if (!f) return null;
  return /86/.test(f) ? 0x1E36 : 0x1E00;
}
// The bytes the routine writes for one iram image (see above)
function diagTx(ir) {
  return {
    lmb: diagLambda(ir).tx,
    ignAdv: ((( ir[0x31] ?? 0) + 0x0A) << 1) & 0xFF,
    prpm: ir[0x37] ?? 0,
    loadIdx: ir[0x49] ?? 0,
    afmRaw: ir[0x10] ?? 0,
    coolant: ir[0x13] ?? 0,
  };
}
// One distinct colour per channel, shared by the table and the chart
const DIAG_SERIES_ALL = [
  { k:'lmb',      p2:'0x19', name:'LAMBDA CORRECTION', col:'#cc66ff' },
  { k:'ignAdv',   p2:'0x1B', name:'IGNITION ADVANCE',  col:'#ff8844' },
  { k:'prpm',     p2:'0x1C', name:'ENGINE SPEED',      col:'#66ff66' },
  { k:'loadIdx',  p2:'0x1D', name:'LOAD INDEX',        col:'#ffee44' },
  { k:'afmRaw',   p2:'0x1E', name:'AFM RAW',           col:'#44dddd' },
  { k:'coolant',  p2:'0x1F', name:'COOLANT',           col:'#4488ff' },
  { k:'lmb98',    p2:'0x98', name:'LAMBDA CORRECTION', col:'#ff4488' },
];
const DIAG_COL = Object.fromEntries(DIAG_SERIES_ALL.map(d => [d.p2, d.col]));
// The pages a ROM writes: 86 only 98h, 89 / performance the other six,
// unknown ROM all seven
const diagPages = entry => entry === 0x1E36 ? ['0x98']
  : entry === 0x1E00 ? ['0x19','0x1B','0x1C','0x1D','0x1E','0x1F'] : DIAG_SERIES_ALL.map(d => d.p2);

// The transmitted diag bytes over the log, one row per snapshot time.
// Snapshots at the same time (DS + STATUS) are overlaid, and each one
// starts from the previous image, so a partial dump keeps earlier values.
const DiagChart = memo(function DiagChart({ snapshots, onSeek, range, setRange, entry }) {
  const series = useMemo(() => DIAG_SERIES_ALL.filter(d => diagPages(entry).includes(d.p2)), [entry]);
  const rows = useMemo(() => {
    const out = [];
    let ir = {};
    for (const s of snapshots ?? []) {
      if (!s.iram) continue;
      ir = { ...ir, ...s.iram };
      const tx = diagTx(ir);
      const row = { t: s.t, ...tx, lmb98: tx.lmb };
      if (out.length && out[out.length - 1].t === s.t) out[out.length - 1] = row;
      else out.push(row);
    }
    return out;
  }, [snapshots]);
  const lo = rows[0]?.t ?? 0, hi = rows[rows.length - 1]?.t ?? 0;
  const full = useMemo(() => [lo, hi], [lo, hi]);
  const zoom = useZoom(range, setRange, full, onSeek);
  const [hidden, setHidden] = useState(() => new Set());
  // Few enough points that each one gets a dot
  const shown = useMemo(() => thin(inRange(rows, range, 't'), series.map(d => d.k), 400), [rows, range, series]);
  if (!rows.length) return (
    <div style={{...S.panel, color:C.textDim, textAlign:'center', padding:'24px', fontSize:'11px', marginBottom:'8px'}}>
      No snapshot data loaded — load a log (or go live) to chart the diagnostic stream over time
    </div>
  );
  const ax = {fill:C.textDim,fontSize:10,fontFamily:"'Share Tech Mono',monospace"};
  const toggle = k => setHidden(h => { const n = new Set(h); n.has(k) ? n.delete(k) : n.add(k); return n; });
  return (
    <div style={{...S.panel, marginBottom:'8px'}}>
      <div style={S.panelTitle}>DIAG STREAM OVER TIME — TX BYTES</div>
      <div style={{display:'flex', flexWrap:'wrap', gap:'6px 14px', justifyContent:'center', marginBottom:'6px', fontSize:'10px'}}>
        {series.map(d => (
          <button key={d.k} onClick={() => toggle(d.k)} title="show / hide"
            style={{background:'none', border:'none', cursor:'pointer', fontFamily:'inherit', fontSize:'10px',
                    color: hidden.has(d.k) ? C.textDim : d.col, opacity: hidden.has(d.k) ? 0.5 : 1,
                    textDecoration: hidden.has(d.k) ? 'line-through' : 'none'}}>
            <span style={{display:'inline-block', width:'8px', height:'8px', borderRadius:'50%', background:d.col, marginRight:'5px'}}/>
            {d.p2} {d.name}
          </button>
        ))}
      </div>
      <ZoomBar zoom={zoom} range={range} full={full} btn={zoomBtn} color={C.textBright} dim={C.textDim} unit="ms" />
      <ZoomBox zoom={zoom}><ResponsiveContainer width="100%" height={300}>
        <ComposedChart data={shown} margin={{top:6,right:10,bottom:0,left:0}} {...zoomHandlers(zoom)}>
          <CartesianGrid strokeDasharray="2 4" stroke="#0d2e0d" />
          <XAxis dataKey="t" type="number" domain={range ?? full} allowDataOverflow tick={ax} tickFormatter={v=>`${v}ms`} stroke={C.textDim} />
          <YAxis yAxisId="left" tick={ax} domain={[0,255]} ticks={[0,64,128,192,255]} stroke={C.textDim} />
          <Tooltip contentStyle={{background:'#060e06',border:`1px solid ${C.border}`,fontSize:'11px',fontFamily:'inherit'}}
            labelFormatter={v=>`t=${v} ms`}
            formatter={(v,n)=>[`0x${h2(v)} (${v}d)`, n]} />
          <CursorLine stroke={C.textDim} strokeDasharray="3 3" />
          <DragArea zoom={zoom} fill={C.textBright} />
          {series.filter(d => !hidden.has(d.k)).map(d => (
            <Line key={d.k} yAxisId="left" type="linear" dataKey={d.k} name={`${d.p2} ${d.name}`}
                  stroke={d.col} strokeWidth={1.2} dot={{ r:2, fill:d.col, stroke:'none' }} activeDot={{ r:4 }}
                  isAnimationActive={false} />
          ))}
        </ComposedChart>
      </ResponsiveContainer></ZoomBox>
    </div>
  );
});

function DiagTab({ iram, snap, snapshots, onSeek, range, setRange, live, logRom }) {
  const ir = iram || {};
  const entry = diagEntry(live, logRom);

  // Use the authoritative RPM from the DS header (refRpm) rather than
  // iram[0x37] raw — PRPM gets updated mid-crank-cycle so the 100ms
  // snapshot often catches a stale or intermediate value.
  const refRpm   = snap?.refRpm ?? snap?.explicitRpm ?? null;
  const prpm     = ir[0x37] ?? 0;
  // For the transmitted byte the firmware sends iram[0x37] directly
  const prpmTx   = prpm;

  // Compute transmitted byte for each channel exactly as firmware does
  // Lambda integrator 1Bh:1Ch (1Bh the high byte), 8000h = no correction
  const lmbHi   = ir[0x1B] ?? 0;
  const lmbLo   = ir[0x1C] ?? 0;
  const lmb16   = (lmbHi << 8) | lmbLo;
  const lmb     = diagLambda(ir);
  const ignAdv  = ir[0x31] ?? 0;
  const loadIdx = ir[0x49] ?? 0;
  const afmRaw  = ir[0x10] ?? 0;
  const coolant = ir[0x13] ?? 0;

  // P2=0x1B: ADD A,#0x0A then RL A (rotate left = ×2, wrapping 8-bit)
  const ignAdvTx = ((ignAdv + 0x0A) << 1) & 0xFF;

  // Coolant decode (linearised → °C approx)
  const coolC = ntcLinToC(coolant);

  // Lambda correction, the same value and sign as the LAMBDA CORR tile
  const lmbPct = ((lmb16 - 0x8000) / 0x8000 * 100).toFixed(1);
  const lmbOut = lmb16 < 0x6000 || lmb16 > 0x9FFF;
  const lmbChannel = p2 => ({
    p2, name: 'LAMBDA CORRECTION', src: 'f(iram[0x1B:0x1C])  1E3B-1E4C',
    raw: lmbHi, tx: lmb.tx,
    decode: `${lmb.tx === 0x80 ? 'No correction' : lmb.tx > 0x80 ? `+${lmb.tx - 0x80}` : `${lmb.tx - 0x80}`}  (0x80 = integrator 8000h)  |  correction: ${lmbPct}%`
      + (lmbOut ? '  |  integrator outside 6000h-9FFFh: the byte wraps' : ''),
    col: DIAG_COL[p2],
    detail: `integrator 0x${h2(lmbHi)}${h2(lmbLo)}  →  (0x${h2(lmbHi)}${h2(lmbLo)} − 6000h) / 64, rounded  |  low address R0 = 0x${h2(lmb.r0)}`,
  });

  const CHANNELS = [
    lmbChannel('0x19'),
    {
      p2: '0x1B', name: 'IGNITION ADVANCE', src: 'iram[0x31]  IGN_ADV',
      raw: ignAdv, tx: ignAdvTx,
      decode: `${ignAdv} half-teeth = ${(ignAdv * 360 / 264).toFixed(1)}° BTDC  →  tx=(${ignAdv}+10)×2=${ignAdvTx}  |  KLR may retard further`,
      col: DIAG_COL['0x1B'],
      detail: `Ignition duration: iram[0x30]=0x${h2(ir[0x30]??0)} (${ir[0x30]??0} half-teeth)`,
    },
    {
      p2: '0x1C', name: 'ENGINE SPEED (PRPM)', src: 'iram[0x37]  PRPM',
      raw: prpm, tx: prpmTx,
      decode: refRpm != null
        ? `${refRpm} RPM  (from DS header)  |  iram[0x37]=0x${h2(prpm)} raw`
        : prpm >= 3 ? `${prpmToRpm(prpm)} RPM  (${prpm} × 40)` : 'Engine not running',
      col: DIAG_COL['0x1C'],
      detail: `Previous PRPM: iram[0x3B]=0x${h2(ir[0x3B]??0)}`,
    },
    {
      p2: '0x1D', name: 'LOAD INDEX', src: 'iram[0x49]  LOAD_IX',
      raw: loadIdx, tx: loadIdx,
      decode: `Row ${loadIdx} (0x${h2(loadIdx)}) in fuel map  |  load acc: 0x${h2(ir[0x46]??0)}${h2(ir[0x47]??0)}`,
      col: DIAG_COL['0x1D'],
      detail: `Fuel pulse: 0x${h2(ir[0x4B]??0)}:${h2(ir[0x4A]??0)} = ${(((ir[0x4B]||0)<<8|(ir[0x4A]||0))*2/1000).toFixed(3)}ms`,
    },
    {
      p2: '0x1E', name: 'AFM RAW', src: 'iram[0x10]  AFM_RAW',
      raw: afmRaw, tx: afmRaw,
      decode: `0x${h2(afmRaw)} = ${afmRaw}d  |  prev: iram[0x53]=0x${h2(ir[0x53]??0)}  delta: ${afmRaw-(ir[0x53]??afmRaw)>=0?'+':''}${afmRaw-(ir[0x53]??afmRaw)}`,
      col: DIAG_COL['0x1E'],
      detail: `TPS: iram[0x16]=0x${h2(ir[0x16]??0)}  ${tpsState(ir[0x16])?.lbl ?? '--'}`,
    },
    {
      p2: '0x1F', name: 'COOLANT TEMP', src: 'iram[0x13]  COOLANT',
      raw: coolant, tx: coolant,
      decode: `0x${h2(coolant)} → ${coolC}°C  |  air temp: iram[0x12]=0x${h2(ir[0x12]??0)} → ${ntcLinToC(ir[0x12]??0)}°C`,
      col: DIAG_COL['0x1F'],
      detail: `Cold start enrich: ${(ir[0x25]??0)>>5&1?'ACTIVE':'off'}  cold timing: ${(ir[0x25]??0)>>4&1?'ACTIVE':'off'}`,
    },
    lmbChannel('0x98'),
  ].filter(ch => diagPages(entry).includes(ch.p2));

  return (
    <div>
      <DiagChart snapshots={snapshots} onSeek={onSeek} range={range} setRange={setRange} entry={entry} />
      <div style={{...S.panel, marginBottom:'8px'}}>
        <div style={S.panelTitle}>SEND_DIAG_P2 — DIAGNOSTIC STREAM  ({entry === 0x1E36 ? 'ENTRY 0x1E36, 86 ROM' : entry === 0x1E00 ? 'ENTRY 0x1E00' : 'ROM UNKNOWN'})</div>
        <div style={{color:C.textDim, fontSize:'9px', marginBottom:'8px', lineHeight:'1.5'}}>
          Reconstructed from current iram values. Each byte is written with MOVX @R0: P2 is the page, R0 the low
          address, and the data is on the external bus only during /WR (in the sim: xaddr / xdata / xwr_n; the P0
          latch stays FFh). The ljmp at 0x105F picks the entry: 0x1E00 (89, performance) writes pages 19h and
          1Bh–1Fh; 0x1E36 (86) writes only 98h.
          {entry == null && <span style={{color:C.amber}}> The ROM isn't known here, so all seven pages are shown.</span>}
        </div>
        <div style={{display:'flex', flexDirection:'column', gap:'4px'}}>
          {CHANNELS.map(ch => (
            <div key={ch.p2} style={{
              background: C.panelBg2,
              border: `1px solid ${C.border2}`,
              borderLeft: `3px solid ${ch.col}`,
              borderRadius: '2px',
              padding: '6px 10px',
              display: 'grid',
              gridTemplateColumns: '60px 180px 60px 60px 1fr',
              alignItems: 'start',
              gap: '8px',
            }}>
              {/* P2 page */}
              <div>
                <div style={{color: C.textDim, fontSize:'8px', letterSpacing:'.1em'}}>P2 PAGE</div>
                <div style={{color: ch.col, fontSize:'13px', fontWeight:'bold', letterSpacing:'.05em'}}>{ch.p2}</div>
              </div>
              {/* Channel name */}
              <div>
                <div style={{color: C.textDim, fontSize:'8px', letterSpacing:'.1em'}}>CHANNEL</div>
                <div style={{color: ch.col, fontSize:'10px', fontWeight:'bold'}}>{ch.name}</div>
                <div style={{color: C.textDim, fontSize:'9px', marginTop:'1px'}}>{ch.src}</div>
              </div>
              {/* Raw iram value */}
              <div>
                <div style={{color: C.textDim, fontSize:'8px', letterSpacing:'.1em'}}>IRAM</div>
                <div style={{color: C.textBright, fontSize:'12px'}}>0x{h2(ch.raw & 0xFF)}</div>
                <div style={{color: C.textDim, fontSize:'9px'}}>{ch.raw & 0xFF}d</div>
              </div>
              {/* Transmitted byte */}
              <div>
                <div style={{color: C.textDim, fontSize:'8px', letterSpacing:'.1em'}}>TX BYTE</div>
                <div style={{color: ch.col, fontSize:'12px', textShadow:`0 0 6px ${ch.col}66`}}>
                  0x{h2(ch.tx & 0xFF)}
                </div>
                <div style={{color: C.textDim, fontSize:'9px'}}>{ch.tx & 0xFF}d</div>
              </div>
              {/* Decoded meaning */}
              <div>
                <div style={{color: C.textDim, fontSize:'8px', letterSpacing:'.1em'}}>DECODED</div>
                <div style={{color: C.text, fontSize:'10px', marginTop:'1px'}}>{ch.decode}</div>
                <div style={{color: C.textDim, fontSize:'9px', marginTop:'2px'}}>{ch.detail}</div>
              </div>
            </div>
          ))}
        </div>
      </div>
      {/* Raw iram values used by diag routine */}
      <div style={S.panel}>
        <div style={S.panelTitle}>SUPPORTING IRAM VALUES</div>
        <div style={{display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:'4px'}}>
          {[
            [0x10,'AFM_RAW'], [0x13,'COOLANT'], [0x16,'TPS'],
            [0x1B,'LMB_HI'],  [0x1C,'LMB_LO'], [0x19,'LMB_ADJ_LN'],
            [0x31,'IGN_ADV'], [0x30,'IGN_DUR'], [0x37,'PRPM'],
            [0x49,'LOAD_IX'], [0x4B,'FUEL_HB'], [0x4A,'FUEL_LB'],
          ].map(([a,n])=>(
            <div key={a} style={{display:'flex',justifyContent:'space-between',
                                 padding:'2px 6px',borderBottom:`1px solid ${C.border}`,fontSize:'10px'}}>
              <span style={{color:C.textDim}}>{n} ({h2(a)}h)</span>
              <span style={{color:C.textBright}}>0x{h2(ir[a]??0)}</span>
            </div>
          ))}
        </div>
      </div>
      <SerialDiagPane ir={ir} snap={snap} snapshots={snapshots} live={live} />
    </div>
  );
}

// ── SerialDiagPane ────────────────────────────────────────────────
// The DME's polled serial diagnostics (0x1E6D, from the main loop via
// 0x101A), as the testbench's tester model decodes them from TXD
// (DME: [SER] lines). init_serial sends FF with the 9th bit set; a tester
// that answers FF before the first poll gets streaming mode, else 23h.7 is
// set and TXD carries the lambda bit. Each poll sends RPM, advance, fuel,
// RAM[7Ah] and one slot byte (9th bit set); a byte sent back after slot k
// is stored at 11DAh[k] on the next poll (0x1EA7). The tester answers
// slots 0 and 3 with the peek address, so 7Ah picks the fourth byte.
const SER_SLOTS = [
  { src:0x13, name:'COOLANT',     store:0x7A },
  { src:0x12, name:'AIR TEMP',    store:0x26 },
  { src:0x11, name:'SYS VOLTAGE', store:0x28 },
  { src:0x49, name:'LOAD INDEX',  store:0x7A },
  { src:0x2F, name:'DWELL',       store:0x26 },
  { src:0x10, name:'AFM RAW',     store:0x28 },
];
function serSlotDecode(i, v) {
  if (v == null) return '';
  switch (SER_SLOTS[i].src) {
    case 0x13: case 0x12: return `${ntcLinToC(v)}°C`;
    case 0x11: return `${battRawToV(v).toFixed(1)} V`;
    case 0x2F: return `${v} half-teeth = ${(v * 360 / 264).toFixed(1)}°`;
    default:   return `${v}d`;
  }
}
function SerialDiagPane({ ir, snap, snapshots, live }) {
  const ser = useMemo(() => {
    const t = snap?.t ?? Infinity;
    return (snapshots ?? []).findLast(s => s.ser && s.t <= t)?.ser ?? null;
  }, [snapshots, snap?.t]);
  const [draft, setDraft] = useState('');
  const [draftW, setDraftW] = useState({ 0x26: '', 0x28: '' });
  const b23 = ir[0x23] ?? 0, b25 = ir[0x25] ?? 0;
  const mode = ir[0x23] == null ? { l:'--', col:C.textDim, d:'No RAM snapshot yet.' }
             : (b23 & 0x80) ? { l:'LAMBDA ON TXD', col:C.amber,
                                d:'No tester answered the boot hello, so 23h.7 is set: serial diagnostics are off until reset and TXD (P3.1) carries the O2 bit (0x0BA5).' }
             : (b23 & 0x40) ? { l:'PEEK MODE (EE)', col:'#cc66ff',
                                d:'The tester answered EE: 23h.6 is set and the serial interrupt (0x0023) returns RAM at each address it receives.' }
             : (b25 & 0x08) ? { l:'WAITING FOR FIRST POLL', col:C.textDim,
                                d:'25h.3 set by init_serial: the first poll checks for an answer to the hello.' }
             : { l:'STREAMING', col:C.textBright,
                 d:'Each poll sends a frame; replies after slots 0..5 are stored at 11DAh[slot] (0x1EA7).' };
  // ser_tester: bit 0 = connected, bit 1 = also write 26h / 28h
  const testerBits = live?.inputs?.ser_tester ?? 0;
  const tester = live ? (testerBits & 1) === 1 : !!ser?.tester;
  const wrOn = (testerBits & 2) !== 0;
  const peekReq = live?.inputs?.ser_peek ?? ser?.peekReq ?? 0x37;
  const canSet = live && live.connected !== false && typeof live.inputs?.ser_peek === 'number';
  // Why the controls are off, when they are: no bridge, or a sim built before
  // the ser_tester / ser_peek inputs existed (the bridge doesn't rebuild it)
  const whyOff = !live || canSet ? ''
    : live.connected === false ? 'Not connected to the live bridge.'
    : 'This live sim has no ser_tester / ser_peek inputs: it was built before they were added. Rebuild it (dme_klr/live/build_live.sh) and restart the bridge.';
  // 26h / 28h writes: inputs ser_w26 / ser_w28, only in a sim built with them
  const canW = canSet && typeof live.inputs?.ser_w26 === 'number';
  const whyOffW = !live || canW ? '' : whyOff ||
    'This live sim has no ser_w26 / ser_w28 inputs: it was built before they were added. Rebuild it (dme_klr/live/build_live.sh) and restart the bridge.';
  const setW = a => {
    const v = parseInt(draftW[a].replace(/^0x/i, '').replace(/h$/i, ''), 16);
    if (isNaN(v) || v < 0 || v > 0xFF) return;
    live.send(`set ser_w${a.toString(16)} 0x${h2(v)}`);
    setDraftW(d => ({ ...d, [a]: '' }));
  };
  const setPeek = () => {
    const v = parseInt(draft.replace(/^0x/i, '').replace(/h$/i, ''), 16);
    if (isNaN(v) || v < 0 || v > 0x7F) return;
    live.send(`set ser_peek 0x${h2(v)}`);
    setDraft('');
  };
  const peekReady = ser && ser.frames > 0 && ser.peekAddr === peekReq;
  const memName = a => { const n = IRAM_MAP.find(m => m.a === a)?.n; return n && !/^r[0-9a-f]{2}$/i.test(n) ? n : ''; };
  const cell = { padding:'2px 6px', borderBottom:`1px solid ${C.border}`, fontSize:'10px', textAlign:'left' };
  const lbl = { color:C.textDim, fontSize:'8px', letterSpacing:'.1em' };
  const btnS = on => ({ padding:'3px 10px', background: on ? '#0d4a0d' : C.panelBg2, border:`1px solid ${on ? C.textBright : C.border}`,
                        color: on ? C.textBright : C.textDim, fontFamily:'inherit', fontSize:'10px', cursor:'pointer' });
  return (
    <div style={{...S.panel, marginTop:'8px'}}>
      <div style={S.panelTitle}>SERIAL DIAGNOSTICS — RXD / TXD  (ROM 0x1E6D, store at 0x1EA7)</div>
      <div style={{display:'flex', flexWrap:'wrap', gap:'8px 18px', alignItems:'center', marginBottom:'8px', fontSize:'10px'}}>
        <div>
          <div style={lbl}>TESTER ON RXD</div>
          {live
            ? <button style={btnS(tester)} disabled={!canSet}
                      title={whyOff || "Connect the testbench's diagnostic tester to the DME's RXD. The stock ROM only listens for it at boot, so restart after turning it on."}
                      onClick={() => live.send(`set ser_tester ${tester ? testerBits & ~1 : testerBits | 1}`)}>{tester ? '● CONNECTED' : '○ OFF'}</button>
            : <span style={{color: tester ? C.textBright : C.textDim}}>{ser ? (tester ? 'connected' : 'off') : '--'}</span>}
        </div>
        <div>
          <div style={lbl}>FIRMWARE MODE  (23h.7 / 23h.6 / 25h.3)</div>
          <span style={{color:mode.col, fontWeight:'bold'}}>{mode.l}</span>
        </div>
        <div>
          <div style={lbl}>SLOT  (29h)</div>
          <span style={{color:C.textBright}}>{ir[0x29] == null ? '--' : ir[0x29] === 0xFF ? 'FF (end)' : ir[0x29]}</span>
        </div>
        <div>
          <div style={lbl}>FRAMES · HELLOS · REPLIES</div>
          <span style={{color:C.textBright}}>{ser ? `${ser.frames} · ${ser.hellos} · ${ser.replies}` : '--'}</span>
        </div>
      </div>
      <div style={{color:C.textDim, fontSize:'9px', marginBottom:'8px', lineHeight:'1.5'}}>
        {mode.d}
        {tester && (b23 & 0x80) ? <span style={{color:C.amber}}> The tester is on but the DME stopped listening at boot: press ↺ RESTART (it stays on).</span> : null}
        {!ser && <span> No serial frames in {live ? 'this run' : 'this log'} yet{live ? ': connect the tester and restart' : ''}.</span>}
        {whyOff && <div style={{color:C.amber}}>{whyOff}</div>}
      </div>

      {/* Peek: the tester writes the address to 7Ah (slots 0 and 3), the 4th byte of each frame is RAM[7Ah] */}
      <div style={{background:C.panelBg2, border:`1px solid ${C.border2}`, borderLeft:`3px solid #44dddd`, padding:'6px 10px',
                   display:'flex', flexWrap:'wrap', gap:'8px 18px', alignItems:'center', marginBottom:'8px', fontSize:'10px'}}>
        <div>
          <div style={lbl}>PEEK ADDRESS → 7Ah</div>
          {live
            ? <span style={{display:'inline-flex', gap:'4px', alignItems:'center'}}>
                <span style={{color:C.textBright}}>{h2(peekReq)}h</span>
                <input value={draft} onChange={e => setDraft(e.target.value)} placeholder="00-7F"
                       onKeyDown={e => e.key === 'Enter' && setPeek()} disabled={!canSet} title={whyOff || 'Hex address, 00-7F; Enter or SET'}
                       style={{width:'48px', background:'#030803', border:`1px solid ${C.border}`, color:C.textBright,
                               fontFamily:'inherit', fontSize:'10px', padding:'2px 4px'}} />
                <button style={btnS(false)} onClick={setPeek} disabled={!canSet || !draft}>SET</button>
              </span>
            : <span style={{color:C.textBright}}>{ser ? `${h2(peekReq)}h` : '--'}</span>}
        </div>
        <div>
          <div style={lbl}>RETURNED  (frame byte 4 = RAM[7Ah])</div>
          {ser && ser.frames > 0
            ? <span style={{color: peekReady ? '#44dddd' : C.amber, fontSize:'12px'}}>
                RAM[{h2(ser.peekAddr)}h] = 0x{h2(ser.peek)} ({ser.peek}d){memName(ser.peekAddr) ? `  ${memName(ser.peekAddr)}` : ''}
                {!peekReady && <span style={{fontSize:'9px'}}>  — waiting for 7Ah = {h2(peekReq)}h (the tester sends it after slots 0 and 3)</span>}
              </span>
            : <span style={{color:C.textDim}}>--</span>}
        </div>
        <div>
          <div style={lbl}>RAM NOW (snapshot)</div>
          <span style={{color:C.textDim}}>[{h2(peekReq)}h] = 0x{h2(ir[peekReq])}</span>
        </div>
      </div>

      {/* 26h / 28h: the tester's replies after slots 1/4 and 2/5 (11DAh). Nothing in the 86/89 ROMs reads them */}
      <div style={{background:C.panelBg2, border:`1px solid ${C.border2}`, borderLeft:`3px solid ${C.textDim}`, padding:'6px 10px',
                   marginBottom:'8px', fontSize:'10px'}}>
        <div style={{display:'flex', flexWrap:'wrap', gap:'8px 18px', alignItems:'center'}}>
          <div>
            <div style={lbl}>WRITE 26h / 28h  (slots 1,4 / 2,5)</div>
            {live
              ? <button style={btnS(wrOn)} disabled={!canW}
                        title={whyOffW || 'Also answer slots 1/4 with the 26h byte and 2/5 with the 28h byte; the DME stores them on its next poll (0x1EAE).'}
                        onClick={() => live.send(`set ser_tester ${wrOn ? testerBits & ~2 : testerBits | 2}`)}>{wrOn ? '● ON' : '○ OFF'}</button>
              : <span style={{color:C.textDim}}>--</span>}
          </div>
          {[[0x26, 'ADVANCE TRIM → 26h', 'ser_w26'], [0x28, 'FUEL TRIM → 28h', 'ser_w28']].map(([a, name, key]) => (
            <div key={a}>
              <div style={lbl}>{name}</div>
              <span style={{display:'inline-flex', gap:'4px', alignItems:'center'}}>
                {live && <>
                  <span style={{color:C.textBright}}>{live.inputs?.[key] == null ? '--' : `${h2(live.inputs[key])}h`}</span>
                  <input value={draftW[a]} onChange={e => setDraftW(d => ({ ...d, [a]: e.target.value }))} placeholder="00-FF"
                         onKeyDown={e => e.key === 'Enter' && setW(a)} disabled={!canW} title={whyOffW || 'Hex byte, 00-FF; Enter or SET'}
                         style={{width:'48px', background:'#030803', border:`1px solid ${C.border}`, color:C.textBright,
                                 fontFamily:'inherit', fontSize:'10px', padding:'2px 4px'}} />
                  <button style={btnS(false)} onClick={() => setW(a)} disabled={!canW || !draftW[a]}>SET</button>
                </>}
                <span style={{color:C.textDim}}>RAM 0x{ir[a] == null ? '--' : h2(ir[a])}</span>
              </span>
            </div>
          ))}
        </div>
        <div style={{color:C.amber, fontSize:'9px', marginTop:'4px', lineHeight:'1.5'}}>
          Probably ignored: in the 86 and 89 ROMs nothing reads 26h or 28h. The code that would add 26h to the advance (0x1F21)
          and scale the fuel time by 28h (0x1F2D) is bypassed by the hooks at 0x104A / 0x1050, so the DME just stores them
          (init_serial sets 26h = 00h, 28h = 80h).
        </div>
        {whyOffW && whyOffW !== whyOff && <div style={{color:C.amber, fontSize:'9px'}}>{whyOffW}</div>}
      </div>

      <div style={{display:'grid', gridTemplateColumns:'minmax(0,1fr) minmax(0,1.4fr)', gap:'10px'}}>
        <table style={{borderCollapse:'collapse', width:'100%'}}>
          <thead><tr>{['FRAME BYTE','SOURCE','VALUE','DECODED'].map(h => <th key={h} style={{...cell, ...lbl}}>{h}</th>)}</tr></thead>
          <tbody>
            {[
              ['1 RPM',     '37h',             ser?.rpm,  v => `${prpmToRpm(v)} rpm`],
              ['2 ADVANCE', '31h',             ser?.adv,  v => `${v} half-teeth = ${(v * 360 / 264).toFixed(1)}° BTDC`],
              ['3 FUEL',    '4B:4A >> 5',      ser?.fuel, v => v === 0 ? '0 (fuel cut or none)' : `${(v * 0.064).toFixed(2)} ms`],
              ['4 PEEK',    ser ? `[7Ah] = ${h2(ser.peekAddr)}h` : '[7Ah]', ser?.peek, v => `${v}d`],
            ].map(([n, src, v, dec]) => (
              <tr key={n}>
                <td style={{...cell, color:C.textDim}}>{n}</td>
                <td style={{...cell, color:C.textDim}}>{src}</td>
                <td style={{...cell, color:C.textBright}}>{v == null || !ser?.frames ? '--' : `0x${h2(v)}`}</td>
                <td style={{...cell, color:C.text}}>{v == null || !ser?.frames ? '' : dec(v)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <table style={{borderCollapse:'collapse', width:'100%'}}>
          <thead><tr>{['SLOT','SENDS (11D4h)','LAST','DECODED','REPLY STORED AT (11DAh)'].map(h => <th key={h} style={{...cell, ...lbl}}>{h}</th>)}</tr></thead>
          <tbody>
            {SER_SLOTS.map((sl, i) => {
              const v = ser?.slots?.[i];
              const answered = sl.store === 0x7A;
              return (
                <tr key={i} style={{background: ser && ser.slot === i ? '#0d2e0d' : undefined}}>
                  <td style={{...cell, color:C.textBright}}>{i}</td>
                  <td style={{...cell, color:C.textDim}}>{h2(sl.src)}h {sl.name}</td>
                  <td style={{...cell, color:C.textBright}}>{ser?.frames ? `0x${h2(v)}` : '--'}</td>
                  <td style={{...cell, color:C.text}}>{ser?.frames ? serSlotDecode(i, v) : ''}</td>
                  <td style={{...cell, color: answered || (tester && wrOn) ? '#44dddd' : C.textDim}}>
                    {h2(sl.store)}h{answered ? ' ← peek address'
                      : tester && wrOn ? ` ← 0x${h2((sl.store === 0x26 ? live?.inputs?.ser_w26 : live?.inputs?.ser_w28) ?? 0)} written`
                      : ' (tester stays quiet)'}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div style={{color:C.textDim, fontSize:'9px', marginTop:'6px', lineHeight:'1.5'}}>
        A real-data FF in a slot is sent as FE so FF stays the end marker. Slots 1, 2, 4 and 5 store into 26h and 28h, which only unused code
        (0x1F21 / 0x1F2D) reads as trims, so the tester never answers them.
      </div>
    </div>
  );
}

// ── KLRTab ────────────────────────────────────────────────────────
function KLRTab({ klrData, currentT, boost }) {
  if (!klrData || (klrData.snapshots.length === 0 && klrData.phases.length === 0 && (!klrData.status || klrData.status.length === 0))) {
    return (
      <div style={{textAlign:'center',color:C.textDim,padding:'60px',fontSize:'11px'}}>
        No KLR data loaded — use <strong style={{color:C.textBright}}>PARSE &amp; LOAD</strong> with a combined log containing{' '}
        <code style={{color:'#44aaff'}}>[KLR]</code> or <code style={{color:'#44aaff'}}>KLR: [STATUS]</code> lines
      </div>
    );
  }

  // ── Latest status snapshot ──────────────────────────────────
  const latestStatus = klrData.status?.filter(s => s.t <= (currentT ?? Infinity)).slice(-1)[0];

  // ── IGN events up to currentT ──────────────────────────────
  const ignEvents = klrData.phases?.filter(p => p.cat === 'klr' && p.t <= (currentT ?? Infinity)) ?? [];

  // ── Counts ─────────────────────────────────────────────────
  const totalFires = ignEvents.filter(p => p.asserted).length;
  const delays     = ignEvents.filter(p => p.delay_us != null).map(p => p.delay_us);
  const pulses     = ignEvents.filter(p => p.pulse_ms != null).map(p => p.pulse_ms);
  const avgDelay   = delays.length ? (delays.reduce((a,b)=>a+b,0)/delays.length).toFixed(2) : '--';
  const avgPulse   = pulses.length ? (pulses.reduce((a,b)=>a+b,0)/pulses.length).toFixed(3) : '--';

  const sig = [
    { l:'AVG PULSE',  v: `${avgPulse}ms`, col: '#44cccc' },
    { l:'AVG DELAY',  v: `${avgDelay}μs`, col: '#44cccc' },
    { l:'KNOCK COUNT', v: latestStatus?.knock_count != null ? `${latestStatus.knock_count}` : 'N/A',
      col: (latestStatus?.knock_count ?? 0) > 0 ? C.red : '#cc66ff' },
    { l:'FULL LOAD',  v: latestStatus?.full_load != null ? (latestStatus.full_load?'YES':'NO') : '--',
      col: latestStatus?.full_load ? C.amber : C.textBright },
    { l:'CV PWM',     v: latestStatus?.CV_PWM != null ? (latestStatus.CV_PWM?'ON':'OFF') : '--',
      col: '#66ffaa' },
    { l:'TIMER',      v: latestStatus?.timer_val != null ? `0x${h2(latestStatus.timer_val)}` : '--',
      col: C.textBright },
    { l:'IGN FIRES',  v: totalFires, col: '#ff8844' },
  ];
  const tile = Object.fromEntries(sig.map(s => [s.l, (
    <div key={s.l} style={S.metric}
         title={s.addr != null ? `0x${s.addr.toString(16).toUpperCase().padStart(2,'0')} ${KLR_KNOWN[s.addr]?.n ?? ''} — ${KLR_KNOWN[s.addr]?.d ?? ''}` : undefined}>
      <div style={S.metricLbl}>{s.l}</div>
      <div style={{...S.metricVal, color:s.col, fontSize:'20px', margin:'4px 0'}}>{s.v}</div>
    </div>
  )]));
  // Signal tiles and boost control's cards (was its own tab) in one grid,
  // four across
  const arrange = c => [
    tile['AVG PULSE'], tile['AVG DELAY'], tile['KNOCK COUNT'], tile['FULL LOAD'],
    c.cvDuty,          tile['IGN FIRES'], c.throttle,          tile['TIMER'],
    c.boostInput,      c.boostTarget,     c.deviation,
  ];

  return (
    <div>
      {boost ? <BoostControlTab klrData={klrData} {...boost} arrange={arrange} />
             : <div style={{display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:'8px', marginBottom:'8px'}}>{Object.values(tile)}</div>}
      <KLRKeyRegisters klrData={klrData} currentT={currentT} />
    </div>
  );
}

// KLR RAM at time t: the nearest [DS] hex snapshot at or before t, with any
// later ram[n] values from STATUS lines laid over it (whichever source
// updated an address more recently wins), plus the latest STATUS line.
function klrRamAt(klrData, t = Infinity) {
  const snap = (klrData?.snapshots ?? []).filter(s => s.t <= t).slice(-1)[0];
  const status = (klrData?.status ?? []).filter(s => s.t <= t);
  const ram = { ...(snap?.ram ?? {}) };
  const snapT = snap?.t ?? -Infinity;
  for (const s of status)
    if (s.ramVals && s.t >= snapT) Object.assign(ram, s.ramVals);
  return { ram, latestStatus: status[status.length - 1] ?? null };
}

const s8 = v => v == null ? null : (v << 24) >> 24;
const sgn = v => v == null ? '--' : `${v >= 0 ? '+' : ''}${v}`;

// Key registers + control flags under the KLR OVERVIEW tiles, laid out as on
// the DME OVERVIEW. Addresses and names are the KLR byte map (KLR_KNOWN,
// from 89KLR951.xlsx byte_mem), picked for boost and knock control.
function KLRKeyRegisters({ klrData, currentT }) {
  const { ram, latestStatus: st } = klrRamAt(klrData, currentT ?? Infinity);
  const r = a => ram[a];
  const dec = a => r(a) != null ? `${r(a)}d` : '--';
  const psi = a => r(a) != null ? fmtBoost(gaugePsi(r(a))) : '--';
  const deg = a => r(a) != null ? `${(r(a) * KLR_DEG_PER_COUNT).toFixed(1)}° retard` : '--';
  const thr = ram43ToThrottlePct(r(0x43));

  // [label, value, detail, address (for the hover description)]
  const regs = [
    // engine speed and throttle
    ['Eng Speed (24)',     h2(r(0x24)), r(0x24) != null ? `${r(0x24)} ticks` : '--', 0x24],
    ['Timer Period R7 (07)', h2(r(0x07)), dec(0x07), 0x07],
    ['RPM Map Axis (44)',  h2(r(0x44)), dec(0x44), 0x44],
    ['TPS Map Axis (43)',  h2(r(0x43)), thr != null ? `${thr.toFixed(1)}% throttle` : '--', 0x43],
    ['TPS Raw (3C)',       h2(r(0x3C)), dec(0x3C), 0x3C],
    ['TPS Degrees (3A)',   h2(r(0x3A)), dec(0x3A), 0x3A],
    ['WOT Angle (3E)',     h2(r(0x3E)), dec(0x3E), 0x3E],
    ['Battery (2E)',       h2(r(0x2E)), dec(0x2E), 0x2E],
    // boost control
    ['MAP Pressure (52)',  h2(r(0x52)), r(0x52) != null ? `${mapKpa(r(0x52)).toFixed(1)}kPa  ${psi(0x52)}` : '--', 0x52],
    ['MAP Compare (51)',   h2(r(0x51)), psi(0x51), 0x51],
    ['Boost Thresh (4C)',  h2(r(0x4C)), dec(0x4C), 0x4C],
    ['Boost Knock Red (57)', h2(r(0x57)), dec(0x57), 0x57],
    ['Cyc Pull Boost (4E)', h2(r(0x4E)), dec(0x4E), 0x4E],
    ['Cyc Restore Boost (50)', h2(r(0x50)), dec(0x50), 0x50],
    ['PID Error (60)',     h2(r(0x60)), `${sgn(s8(r(0x60)))} signed`, 0x60],
    ['PID I Term (61)',    h2(r(0x61)), `${sgn(s8(r(0x61)))} signed`, 0x61],
    ['PID D Term (62)',    h2(r(0x62)), `${sgn(s8(r(0x62)))} signed`, 0x62],
    ['Feedfwd CV (68)',    h2(r(0x68)), r(0x68) != null ? `${(r(0x68) * 100 / 255).toFixed(1)}%` : '--', 0x68],
    ['CV Duty Final (41)', h2(r(0x41)), r(0x41) != null ? `${(r(0x41) * 100 / 255).toFixed(1)}%` : '--', 0x41],
    // knock control
    ['Knock Integ (46)',   h2(r(0x46)), dec(0x46), 0x46],
    ['Knock Sensor (2F)',  h2(r(0x2F)), dec(0x2F), 0x2F],
    ['Knock Thr 7A:7B',    `${h2(r(0x7A))}:${h2(r(0x7B))}`, r(0x7A) != null && r(0x7B) != null ? `${(r(0x7A) << 8) | r(0x7B)}d` : '--', 0x7A],
    ['Max Knock Thr (45)', h2(r(0x45)), dec(0x45), 0x45],
    ['Knock Coeff (47)',   h2(r(0x47)), dec(0x47), 0x47],
    ['Knock TPS Thr (48)', h2(r(0x48)), dec(0x48), 0x48],
    ['Max Retard (4B)',    h2(r(0x4B)), deg(0x4B), 0x4B],
    ['Cyc Restore (4A)',   h2(r(0x4A)), dec(0x4A), 0x4A],
    ['Restore Ctr (49)',   h2(r(0x49)), dec(0x49), 0x49],
    ...[1, 2, 3, 4].map(c => [`Retard Cyl ${c} (7${c - 1})`, h2(r(0x6F + c)), deg(0x6F + c), 0x6F + c]),
    ...[1, 2, 3, 4].map(c => [`Knock Thr Cyl ${c} (7${c + 3})`, h2(r(0x73 + c)), dec(0x73 + c), 0x73 + c]),
    // diagnostics
    ['Blink Code (33)',    h2(r(0x33)), dec(0x33), 0x33],
    ['Err Knock/MAP (30)', h2(r(0x30)), dec(0x30), 0x30],
    ['Err Boost Hi/Lo (35)', h2(r(0x35)), dec(0x35), 0x35],
    ['Err TPS (36)',       h2(r(0x36)), dec(0x36), 0x36],
  ];
  const tip = a => {
    const k = KLR_KNOWN[a];
    const d = { 0x49: 'counter, initialised from 4Ah, that times restoring 0.3° of timing' }[a];
    return `ram[0x${h2(a)}] ${k?.n ?? ''}${(k?.d || d) ? ' — ' + (k?.d || d) : ''}`;
  };

  const retarding = [0x70, 0x71, 0x72, 0x73].some(a => r(a) > 0);
  const flags = [
    { name:'FULL_LOAD', val:st?.full_load, col:C.amber, addr:'STATUS', desc:'full-load (WOT) input to the KLR is active' },
    { name:'CV_PWM', val:st?.CV_PWM, col:'#66ffaa', addr:'STATUS', desc:'control valve (wastegate) output pin is on' },
    { name:'IGN_OUT', val:st?.ign_out, col:'#ff8844', addr:'STATUS', desc:'ignition output to the coil driver is asserted' },
    { name:'IRQ', val:st?.irq, col:'#44aaff', addr:'STATUS', desc:'external interrupt (ignition trigger) input is active' },
    { name:'KNOCK_RETARD', val:retarding ? 1 : 0, col:C.red, addr:'70h-73h', desc:'at least one cylinder has timing pulled for knock (per-cylinder timing delay is non-zero)' },
    { name:'BOOST_PULLED', val:r(0x57) > 0 ? 1 : 0, col:C.red, addr:'57h', desc:'boost is being reduced for knock control (57h is non-zero)' },
    { name:'BLINK_CODE', val:r(0x33) > 0 ? 1 : 0, col:C.amber, addr:'33h', desc:'a blink (fault) code is currently set' },
  ].map(f => ({ ...f, val: f.val ? 1 : 0 }));

  return (
    <div style={{display:'grid',gridTemplateColumns:'1fr 240px',gap:'10px'}}>
      <div style={S.panel}>
        <div style={S.panelTitle}>ALL KEY REGISTERS &nbsp;
          <span style={{color:C.textDim,fontSize:'8px'}}>hover a register for its description</span>
        </div>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'1px'}}>
          {regs.map(([lbl,val,det,a])=>(
            <div key={lbl} title={tip(a)} style={{display:'flex',justifyContent:'space-between',
                                   padding:'3px 6px',borderBottom:`1px solid ${C.border}`}}>
              <span style={{color:C.textDim,fontSize:'10px'}}>{lbl}</span>
              <span style={{color:C.textBright}}>
                {val} <span style={{color:C.textDim,fontWeight:'normal',fontSize:'10px'}}>({det})</span>
              </span>
            </div>
          ))}
        </div>
      </div>

      <div style={S.panel}>
        <div style={S.panelTitle}>CONTROL FLAGS &nbsp;
          <span style={{color:C.textDim,fontSize:'8px'}}>hover any flag for full description</span>
        </div>
        <div style={{maxHeight:'420px',overflow:'auto'}}>
          {flags.map(f=>(
            <div key={f.name} title={f.desc}
              style={{
              display:'flex',alignItems:'center',gap:'8px',
              padding:'4px 6px',marginBottom:'2px',
              borderLeft:`3px solid ${f.val?f.col:'#1a2e1a'}`,
              background:f.val?'#0a1f0a':'#070e07',
            }}>
              <span style={{
                width:'10px',height:'10px',borderRadius:'50%',flexShrink:0,
                background:f.val?f.col:'transparent',
                border:`1px solid ${f.val?f.col:'#1a3a1a'}`,
                boxShadow:f.val?`0 0 6px ${f.col}`:'none',
                display:'inline-block',
              }}/>
              <span style={{color:f.val?f.col:'#335533',fontSize:'10px',flex:1,
                            overflow:'hidden',whiteSpace:'nowrap',textOverflow:'ellipsis'}}>{f.name}</span>
              <span style={{color:C.textDim,fontSize:'9px',flexShrink:0}}>{f.addr}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

// Older logs (no [SPARK] lines): their retard is the raw delay, which is
// noisy until the engine is up, so it starts after this much of the log
// (at most a quarter of it, so a short log still shows something)
const IGN_IGNORE_MS = 5000;
// KLR knock/tip-in retard per count of 73h + 3Fh. The timing delay
// calculation (0x1B2) multiplies the count by the measured spark period,
// so it is an angle, not a time; fitted from the ramp_to_6000_knock
// [SPARK] lines at 6007 rpm (0.2835°/count, rms error 0.17°).
const KLR_DEG_PER_COUNT = 0.2835;
// Commanded-value overlays, drawn over the measured line they sit on
const CMD_COL = '#ffffff', CMD_DASH = '4 3';

// KLR chart series over the whole log; KLRChartsTab cuts them at the cursor
function klrChartSeries(klrData, dmeSnaps) {
  // Filter to KLR-only phases (exclude DME phase entries tagged cat:'dme')
  const klrPhases = (klrData?.phases ?? []).filter(p => p.cat === 'klr');
  const klrStatus = klrData?.status ?? [];
  const firstKlrT = klrPhases[0]?.t ?? klrStatus[0]?.t;
  const lastKlrT  = klrPhases[klrPhases.length-1]?.t ?? klrStatus[klrStatus.length-1]?.t;

  // ── Build chart datasets ──────────────────────────────────
  // Older logs: the first IGN_IGNORE_MS (capped) is noisy cranking/sync
  // data; those points stay (so all 4 cylinder charts share one time
  // axis) but have no degrees.
  const ignoreMs = firstKlrT != null ? Math.min(IGN_IGNORE_MS, firstKlrT + (lastKlrT - firstKlrT) / 4) : IGN_IGNORE_MS;
  const snaps = (dmeSnaps ?? []).filter(s => s.t != null);

  // Spark retard: ign_in fall to ign_out fall (spark), in crank degrees at
  // the RPM of the latest DME snapshot: deg = us * rpm * 6e-6
  let sj = -1;
  const sparkData = klrPhases
    .filter(p => p.deasserted && p.spark_us != null)
    .map(p => {
      while (sj + 1 < snaps.length && snaps[sj + 1].t <= p.t) sj++;
      const rpm = sj >= 0 ? snapRpm(snaps[sj]) : null;
      const us  = +p.spark_us.toFixed(2);
      const deg = p.t >= ignoreMs && rpm ? +(us * rpm * 6e-6).toFixed(2) : null;
      return { t: p.t, deg, us, rpm };
    });

  // ── Measured sparks (KLR: [SPARK]; logs from before it have none) ──
  // Cylinders: there is no cylinder-1 signal, but each spark is measured
  // against a known TDC: side A = the TDC after the ref mark (cyl 1 or 4),
  // B = the other one (3 or 2). With firing order 1-3-4-2 the A sparks
  // alternate 1/4 and the B sparks 3/2; the first A spark is called 1, so
  // 1<->4 and 3<->2 may be swapped but stay consistent through a run. A
  // missed spark shows as a side mismatch and re-syncs the count.
  const sparks = klrData?.sparks ?? [];
  const ORDER = [1, 3, 4, 2], SIDE = ['A', 'B', 'A', 'B'];
  let k = -1;
  // Newer logs give the sim's own number (the one the live panel's knock
  // cylinder boxes use), counted the same way from its first revolution.
  const cylOf = sparks.map(s => {
    if (s.cyl >= 1 && s.cyl <= 4) return s.cyl;
    k = k < 0 ? (s.side === 'A' ? 0 : 1) : k + 1;
    if (SIDE[k % 4] !== s.side) k++;
    return ORDER[k % 4];
  });
  // KLR processing latency: the delay of the sparks it wasn't asked to
  // retard (73h + 3Fh = 0). It steps with rpm (~150 μs above ~1500 rpm,
  // ~250 μs below, ~440 μs cranking), so each spark gets the median of
  // the LAT_SIDE nearest such sparks on each side of it (not itself): a
  // trailing window would lag each step and read as retard for a while.
  const LAT_SIDE = 4;
  const zero = [];                       // [index, delay] of unretarded sparks
  sparks.forEach((s, i) => { if (s.klr73 === 0 && s.klr3F === 0) zero.push([i, s.delay_us]); });
  let zp = 0;                            // first zero entry with index >= i
  const latOf = sparks.map((s, i) => {
    while (zp < zero.length && zero[zp][0] < i) zp++;
    const hi = zp < zero.length && zero[zp][0] === i ? zp + 1 : zp;
    const v = zero.slice(Math.max(0, zp - LAT_SIDE), zp)
      .concat(zero.slice(hi, hi + LAT_SIDE)).map(z => z[1]).sort((x, y) => x - y);
    return v.length ? (v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2 : null;
  });
  const s8 = v => (v << 24) >> 24;
  let rj = -1;
  const measured = sparks.map((s, i) => {
    const lat = latOf[i];
    const ok = lat != null && s.delay_us > 0;
    // RPM from the latest DME snapshot (the [SPARK] line doesn't carry it)
    while (rj + 1 < snaps.length && snaps[rj + 1].t <= s.t) rj++;
    const rpm = rj >= 0 ? snapRpm(snaps[rj]) : null;
    const cmd = s.klr73 != null ? s.klr73 + (s.klr3F ?? 0) : null;
    return {
      t: s.t, cyl: cylOf[i], side: s.side, rpm,
      dme_btdc: s.dme_btdc, klr_btdc: s.klr_btdc,
      // what the DME firmware commanded for this spark: 31h + 57h half-teeth
      // (31h is FFh before the firmware first sets it; > 180 isn't an angle)
      dme_cmd: s.dme31 != null && s.dme31 <= 180 ? +((s.dme31 + s8(s.dme57 ?? 0)) * 360 / 264).toFixed(2) : null,
      // latency removed in proportion: the retard angle scales with the delay
      deg: ok ? +(s.retard * (1 - lat / s.delay_us)).toFixed(2) : null,
      us:  ok ? +(s.delay_us - lat).toFixed(1) : null,
      // what the KLR commanded: (73h + 3Fh) counts, a fixed angle each
      cmd_deg: cmd != null ? +(cmd * KLR_DEG_PER_COUNT).toFixed(2) : null,
      lat_us: s.klr73 === 0 && s.klr3F === 0 ? s.delay_us : null,
      lat,
      klr73: s.klr73, klr3F: s.klr3F,
    };
  });
  // A real pulse is a deassert right after an assert. Older logs also have
  // deasserts with no assert before them: IGN_OUT floated high while the
  // DME trigger held the KLR in reset, which isn't a dwell, so skip those.
  let lastIgn = null;
  const ignPulseData = klrPhases
    .filter(p => {
      if (!/IGN_OUT (asserted|deasserted)/.test(p.msg)) return false;
      const prev = lastIgn; lastIgn = p.deasserted ? 'off' : 'on';
      return p.deasserted && prev === 'on';
    })
    .filter(p => p.pulse_ms != null)
    .map(p => ({ t: p.t, pulse: +p.pulse_ms.toFixed(3) }));

  // CV_PWM and knock from STATUS lines
  const statusData = klrStatus.map(s => ({
    t: s.t,
    knock:  s.knock  ?? null,
    knock_count: s.knock_count ?? null,
  }));

  // Boost / MAP pressure (ram[0x52]) — merged from periodic [DS] hex
  // snapshots (always has it) and any explicit STATUS ram[52]= lines,
  // sorted chronologically. Converted to gauge PSI (relative to 1 bar)
  // with the KLR memory map's scaling (boost.js).
  const boostData = [
    ...(klrData.snapshots ?? [])
      .filter(s => s.ram?.[0x52] != null)
      .map(s => ({ t: s.t, raw: s.ram[0x52] })),
    ...klrStatus
      .filter(s => s.ramVals?.[0x52] != null)
      .map(s => ({ t: s.t, raw: s.ramVals[0x52] })),
  ]
    .sort((a, b) => a.t - b.t)
    .map(d => {
      return { t: d.t, boost_psi: +gaugePsi(d.raw).toFixed(1) };
    });

  // Control valve (boost) duty cycle, ram[0x41] CV_DUTY_FINAL, from the
  // same two sources, as % (the KLR OVERVIEW tile's scaling)
  const cvDutyData = [
    ...(klrData.snapshots ?? [])
      .filter(s => s.ram?.[0x41] != null)
      .map(s => ({ t: s.t, raw: s.ram[0x41] })),
    ...klrStatus
      .filter(s => s.ramVals?.[0x41] != null)
      .map(s => ({ t: s.t, raw: s.ramVals[0x41] })),
  ]
    .sort((a, b) => a.t - b.t)
    .map(d => ({ t: d.t, cv_duty: +(d.raw / 255 * 100).toFixed(1) }));

  // KLR knock output (P1.6), from the KNOCK_OUT [PHASE] edges — the same
  // signal as knock_out in the FST. STATUS is too infrequent to catch it,
  // and the "Knock pulse: dropping/restoring" lines are the replay's
  // injected knock_sensor input, not the KLR's output. The KLR is reset
  // every ignition cycle and its ports float high during reset, so the
  // rise back to idle is not logged as "KNOCK_OUT asserted"; a low output
  // is taken back high at the next cycle (next IGN_OUT assert / reset line).
  const knockPulseEvents = [];
  let knockLow = false;
  for (const p of klrPhases) {
    if (/KNOCK_OUT cleared/i.test(p.msg)) {
      if (!knockLow) knockPulseEvents.push({ t: p.t, knock_out: 0 });
      knockLow = true;
    } else if (knockLow && /KNOCK_OUT asserted|IGN_OUT asserted|after KLR reset/i.test(p.msg)) {
      knockPulseEvents.push({ t: p.t, knock_out: 1 });
      knockLow = false;
    }
  }

  // TPS (raw ADC + scaled degrees) from STATUS lines
  const tpsData = klrStatus.map(s => ({
    t: s.t,
    tps_raw: s.tps_raw ?? null,
    tps_deg: s.tps_deg ?? null,
  }));

  // ign_out state from [KLR] snapshots or status
  const ignOutData = [
    ...(klrData.snapshots ?? []).map(s => ({
      t: s.t,
      ign_out: s.p2 != null ? ((s.p2 >> 7) & 1) : null,
      full_load: s.p1 != null ? ((s.p1 >> 5) & 1) : null,
    })),
    ...klrStatus.map(s => ({
      t: s.t,
      ign_out:   s.ign_out   ?? null,
      full_load: s.full_load ?? null,
    })),
  ].sort((a,b) => a.t - b.t);

  // Engine speed from the DME snapshots (the KLR doesn't log it)
  const rpmData = (dmeSnaps ?? [])
    .map(s => ({ t: s.t, rpm: snapRpm(s) }))
    .filter(d => d.rpm != null);

  return { firstKlrT, lastKlrT, ignoreMs, sparkData, measured, ignPulseData, statusData, boostData, cvDutyData, knockPulseEvents, tpsData, ignOutData, rpmData };
}

// Entries with t <= T (series are time-sorted); all of them when T is null
const upTo = (arr, T) => {
  if (T == null || !arr.length || arr[arr.length - 1].t <= T) return arr;
  let lo = 0, hi = arr.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (arr[mid].t <= T) lo = mid + 1; else hi = mid; }
  return arr.slice(0, lo);
};

// ── KLRChartsTab ──────────────────────────────────────────────────
// Charts for KLR knock controller signals over simulation time.
//
// Data sources:
//   klrData.phases (KLR: [PHASE]) → IGN delay, IGN pulse width
//   klrData.status (KLR: [STATUS]) → CV_PWM, knock
//   klrData.snapshots ([KLR]) → p1/p2 port state
//
// Each chart uses Recharts ResponsiveContainer with the same
// green-on-black theme as the DME charts tab. Series are built once per
// log update (klrChartSeries); playback only cuts them at the cursor.
// range/setRange: the zoom shared with the other chart tabs
// xRpm: KLR RPM CHARTS — the same charts against engine speed (no RPM chart)
const KLRChartsTab = memo(function KLRChartsTab({ klrData, dmeSnaps, currentT, expect, range, setRange, xRpm = false }) {
  const all = useMemo(() => {
    const a = klrChartSeries(klrData, dmeSnaps);
    if (!xRpm) return a;
    // Every series gets the engine speed at each sample's time
    const w = rows => withRpm(rows, a.rpmData);
    return { ...a, sparkData: w(a.sparkData), measured: w(a.measured), ignPulseData: w(a.ignPulseData),
             statusData: w(a.statusData), boostData: w(a.boostData), cvDutyData: w(a.cvDutyData), knockPulseEvents: w(a.knockPulseEvents),
             tpsData: w(a.tpsData), ignOutData: w(a.ignOutData) };
  }, [klrData, dmeSnaps, xRpm]);
  const { firstKlrT, lastKlrT } = all;
  // Zoom limits: the whole log's KLR time span (or rpm span), not cut at the cursor
  const rpmFull = useMemo(() => xRpm ? rpmSpan([byRpm(all.rpmData)]) : null, [all, xRpm]);
  const fullLo = xRpm ? rpmFull?.[0] : firstKlrT ?? all.rpmData[0]?.t;
  const fullHi = xRpm ? rpmFull?.[1] : lastKlrT ?? all.rpmData[all.rpmData.length - 1]?.t;
  const full = useMemo(() => fullLo != null && fullHi != null && fullHi > fullLo ? [fullLo, fullHi] : null, [fullLo, fullHi]);
  const zoom = useZoom(range, setRange, full);
  // If currentT predates KLR data (e.g. from a DME phase entry at t=2ms),
  // default to showing all data up to the last KLR timestamp.
  const effectiveT = (currentT == null || (firstKlrT != null && currentT < firstKlrT))
    ? lastKlrT
    : currentT;

  const empty = !klrData ||
    (klrData.phases?.length === 0 && klrData.status?.length === 0 && klrData.snapshots?.length === 0);

  if (empty) return (
    <div style={{textAlign:'center',color:C.textDim,padding:'60px',fontSize:'11px'}}>
      No KLR data — use <strong style={{color:C.textBright}}>PARSE &amp; LOAD</strong> with a combined log
    </div>
  );

  const sparkData     = upTo(all.sparkData, effectiveT);
  const ignPulseData  = upTo(all.ignPulseData, effectiveT);
  const statusData    = upTo(all.statusData, effectiveT);
  const boostData     = upTo(all.boostData, effectiveT);
  const cvDutyData    = upTo(all.cvDutyData, effectiveT);
  const rpmData       = upTo(all.rpmData, effectiveT);
  const tpsData       = upTo(all.tpsData, effectiveT);
  const ignOutData    = upTo(all.ignOutData, effectiveT);
  const knockPulseEvents = upTo(all.knockPulseEvents, effectiveT);

  // The replay log's own KLR outputs, cut at the cursor like the sim series.
  // Knock: the log's "knocking" is the KLR's decision; P1.6 is active low.
  // Knock count: the car's counter is cumulative, so it starts from 0 here
  // like the sim's. Boost: the log's MAP is absolute, the chart is gauge.
  const knockCnt0 = expect?.find(e => e.knock_cnt != null)?.knock_cnt;
  const exp = {
    retard:    expectSeries(expect, 'klr_retard', effectiveT),
    pulse:     expectSeries(expect, 'dwell_ms', effectiveT),
    knock_out: expectSeries(expect, e => e.knocking == null ? null : 1 - e.knocking, effectiveT),
    knock_cnt: expectSeries(expect, e => e.knock_cnt == null ? null : e.knock_cnt - knockCnt0, effectiveT),
    boost:     expectSeries(expect, e => e.map_psi == null ? null : +(e.map_psi - ATM_KPA * 0.145038).toFixed(1), effectiveT),
    full_load: expectSeries(expect, 'full_load', effectiveT),
    rpm:       expectSeries(expect, 'rpm', effectiveT),
  };

  // Firing order 1st→cyl1, 2nd→cyl2, 3rd→cyl3, 4th→cyl4, 5th→cyl1, ...
  // (counted from the first logged spark; there's no cylinder-1 reference)
  const sparkByCyl = [1, 2, 3, 4].map(cyl =>
    sparkData.filter((_, i) => (i % 4) + 1 === cyl)
  );

  // Shared y-axis max across all 4 cylinder charts, so they're directly
  // comparable at a glance instead of each auto-scaling independently.
  const sparkMax = Math.max(1, extent(sparkData.map(d => d.deg ?? 0))[1], extent(exp.retard.map(d => d.v))[1]);

  // High (idle) from the start of the log, low from each KNOCK_OUT
  // cleared edge until the KLR is reset, high again to the cursor; with
  // no knock (yet) it is high throughout. All of it is known, so solid.
  const knockEnd = effectiveT ?? lastKlrT ?? knockPulseEvents[knockPulseEvents.length-1]?.t;
  const knockStart = { t: firstKlrT ?? 0, knock_out: 1 };
  let knockPulseData, knockPulseSegments;
  if (knockPulseEvents.length) {
    const first = knockPulseEvents[0], last = knockPulseEvents[knockPulseEvents.length-1];
    knockPulseData = [knockStart, ...knockPulseEvents, { t: knockEnd, knock_out: 1 }];
    knockPulseSegments = [
      { dashed: false, data: [knockStart, first] },
      { dashed: false, data: knockPulseEvents },
      { dashed: false, data: [last, { t: knockEnd, knock_out: 1 }] },
    ];
  } else {
    knockPulseData = firstKlrT != null && knockEnd != null ? [knockStart, { t: knockEnd, knock_out: 1 }] : [];
    knockPulseSegments = knockPulseData.length ? [{ dashed: false, data: knockPulseData }] : [];
  }

  const ax = { fill: C.textDim, fontSize: 9, fontFamily: "'Courier New',monospace" };
  const tt = { contentStyle: { background:'#060e06', border:'1px solid #0d2e0d',
               color: C.text, fontSize:'10px', fontFamily:'inherit' },
               labelFormatter: t => `t=${t}ms` };

  const CYL_COLORS = ['#ff8844', '#ffcc44', '#88ccff', '#ff66aa'];

  const measured = upTo(all.measured, effectiveT);
  const lat = measured.length ? measured[measured.length - 1].lat : null;
  const sparkCharts = (measured.length ? [
    {
      title: 'SPARK ANGLE — MEASURED (°BTDC)',
      data:  measured, key: 'dme_btdc', unit: '°', dom: ['auto', 'auto'],
      lines: [{ key: 'dme_btdc', name: 'DME spark', col: '#ff4444' },
              { key: 'klr_btdc', name: 'KLR spark', col: '#ff8844' },
              { key: 'dme_cmd', name: 'DME Computed Spark', col: CMD_COL, dash: CMD_DASH }],
      note:  'Spark angles measured against the crank model\'s TDC (half-teeth from the ref mark). Red: DME spark, orange: KLR spark (what fires the coil), white dashed: DME Computed Spark, the firmware\'s 31h + 57h for that spark.',
    },
    {
      title: 'KLR PROCESSING LATENCY (μs)',
      data:  measured, key: 'lat_us', col: '#44aaff', unit: 'μs', dom: [0, 'auto'],
      note:  'DME spark to KLR spark for sparks with no commanded retard (73h + 3Fh = 0): the KLR\'s own delay, which steps with rpm (~150 μs above ~1500 rpm, ~250 μs below, ~440 μs cranking). Removed from the retard charts.',
    },
    ...[1, 2, 3, 4].map(cyl => ({
      title: `KLR RETARD — CYL ${cyl} (° crank, latency removed)`,
      data:  measured.filter(d => d.cyl === cyl),
      key:   'deg',
      col:   CYL_COLORS[cyl-1],
      unit:  '°',
      dom:   [0, 'auto'],
      lines: [{ key: 'deg', name: 'measured', col: CYL_COLORS[cyl-1] },
              { key: 'cmd_deg', name: 'Firmware Computed Retard', col: CMD_COL, dash: CMD_DASH }],
      note:  `Measured: DME spark minus KLR spark, less the KLR's processing latency (median delay of the nearest sparks with no commanded retard${lat != null ? `, ${lat.toFixed(0)} μs at the cursor` : ''}). White dashed: Firmware Computed Retard, knock slot 73h (rotated through 70h-73h once per spark) + tip-in 3Fh, as the KLR's timing delay calculation read them for this spark, × ${KLR_DEG_PER_COUNT}°/count (scaled by the spark period, so a fixed angle at any rpm; max 4Bh ≈ 21° per slot). Cylinder from the measured TDC side and firing order 1-3-4-2, counted from the sim's first revolution (the live panel's knock CYL boxes use the same numbers); 1/4 and 3/2 can't be told apart from the real engine's (no cylinder-1 signal) but stay consistent`,
      exp:   exp.retard,
    })),
  ].map(c => ({ ...c,
                // No data when none of its lines has a value (yet)
                empty: !c.data.some(d => (c.lines ?? [c]).some(l => d[l.key] != null)) })) : [1, 2, 3, 4].map(cyl => ({
      title: `SPARK RETARD — CYL ${cyl} (° crank)`,
      data:  sparkByCyl[cyl-1],
      key:   'deg',
      col:   CYL_COLORS[cyl-1],
      unit:  '°',
      dom:   [0, Math.ceil(sparkMax)],
      note:  `Older log without KLR: [SPARK] lines: ign_in fall (DME spark) to IGN_OUT fall (KLR spark), deg = us × rpm × 6e-6, including the KLR's own processing latency. Every 4th spark (#${cyl}, ${cyl + 4}, ...), not tied to a cylinder — first ${(all.ignoreMs/1000).toFixed(1)}s omitted`,
      empty: sparkByCyl[cyl-1].length === 0,
      exp:   exp.retard,
    })));

  const charts = [
    {
      title: 'ENGINE SPEED (RPM)',
      data:  rpmData,
      key:   'rpm',
      col:   C.textBright,
      unit:  'RPM',
      dom:   [0, 'auto'],
      note:  'Engine speed from the DME snapshots',
      empty: rpmData.length === 0,
      exp:   exp.rpm,
    },
    {
      title: 'BOOST (psi)',
      data:  boostData,
      key:   'boost_psi',
      col:   '#88ccff',
      unit:  'psi',
      dom:   ['auto', 'auto'],
      note:  'ram[0x52] — gauge boost pressure (0psi ≈ atmospheric, no boost)',
      empty: boostData.length === 0,
      exp:   exp.boost,
    },
    {
      title: 'KNOCK OUTPUT (KLR P1.6)',
      data:  knockPulseData,
      segments: knockPulseSegments,
      key:   'knock_out',
      col:   '#cc66ff',
      unit:  '',
      dom:   [-0.1, 1.1],
      type:  'stepAfter',
      note:  'KLR knock_out (P1.6), same as the FST: low from each KNOCK_OUT cleared [PHASE] edge until the next ignition cycle resets the KLR. Not the injected knock_sensor drops. High (idle) whenever it is not knocking, including the whole log when there has been no knock.',
      empty: knockPulseData.length === 0,
      exp:   exp.knock_out,
    },
    {
      title: 'KNOCK COUNT',
      data:  statusData,
      key:   'knock_count',
      col:   C.red,
      unit:  '',
      dom:   [0, 'auto'],
      note:  'Cumulative knock event counter',
      empty: statusData.every(d => d.knock_count == null),
      exp:   exp.knock_cnt,
    },
    ...sparkCharts,
    {
      title: 'IGN PULSE WIDTH (ms)',
      data:  ignPulseData,
      key:   'pulse',
      col:   '#44cccc',
      unit:  'ms',
      dom:   [0, 'auto'],
      note:  'KLR ignition coil dwell / spark duration (IGN_OUT asserted to deasserted)',
      empty: ignPulseData.length === 0,
      exp:   exp.pulse,
    },
    {
      title: 'CV DUTY CYCLE (%)',
      data:  cvDutyData,
      key:   'cv_duty',
      col:   '#cc66ff',
      unit:  '%',
      dom:   [0, 100],
      type:  'stepAfter',
      note:  'Boost control valve duty cycle, ram[0x41] CV_DUTY_FINAL (0xFF = 100%)',
      empty: cvDutyData.length === 0,
    },
    {
      title: 'TPS ANGLE (deg)',
      data:  tpsData,
      key:   'tps_deg',
      col:   '#ffaa22',
      unit:  '°',
      dom:   [0, 'auto'],
      tip:   (v, row) => [`${v}°  (raw 0x${row?.tps_raw != null ? h2(row.tps_raw) : '--'})`, 'TPS'],
      note:  'Scaled throttle angle; the tooltip also gives the raw ADC reading (0x77≈idle, higher=more open; see BOOST CONTROL on KLR OVERVIEW for %)',
      empty: tpsData.every(d => d.tps_deg == null && d.tps_raw == null),
    },
    {
      title: 'FULL LOAD STATE',
      data:  ignOutData,
      key:   'full_load',
      col:   C.amber,
      unit:  '',
      dom:   [-0.1, 1.1],
      ticks: [0, 1],
      type:  'stepAfter',
      note:  'KLR full-load output (P1.5), which reaches the DME throttle switch input (ch6)',
      empty: !ignOutData.some(d => d.full_load != null),
      exp:   exp.full_load,
    },
  ];

  // RPM charts: each series' samples sorted by engine speed, as dots. The
  // knock output is its edges (the rpm where knock started and ended).
  const X = xRpm ? 'rpm' : 't';
  const shown = !xRpm ? charts : charts.filter(c => c.key !== 'rpm').map(c => {
    const data = byRpm(c.segments ? knockPulseEvents : c.data);
    return { ...c, title: `${c.title} vs RPM`, data, segments: undefined, exp: c.exp && byRpm(c.exp),
             empty: c.empty || !data.length,
             ...(c.segments && { note: 'KLR knock_out (P1.6) edges: a dot at 0 where each knock started, at 1 where the next ignition cycle reset it. No knock, no dots.' }) };
  });
  const cursorRpm = xRpm ? rowAt(all.rpmData, effectiveT)?.rpm : null;

  // Every chart on the page spans the same time range (first to last
  // sample of any of them), so they line up however sparse each one is
  let x0 = Infinity, x1 = -Infinity;
  for (const rows of [...shown.map(c => c.data), ...(xRpm ? [] : [ignOutData])])
    if (rows?.length) { x0 = Math.min(x0, rows[0][X]); x1 = Math.max(x1, rows[rows.length - 1][X]); }
  const xdom = range ?? (x0 <= x1 ? [x0, x1] : ['dataMin', 'dataMax']);

  return (
    <div>
      {/* Info banner when limited data */}
      {(sparkData.length === 0 && ignPulseData.length === 0) && (
        <div style={{...S.panel, color:C.amber, fontSize:'10px', marginBottom:'8px'}}>
          ⚠ Spark retard and pulse width require <code>KLR: [PHASE]</code> lines in the log.
          CV_PWM and knock require <code>KLR: [STATUS]</code> lines.
        </div>
      )}

      <div style={{...S.panel, padding:'6px 10px'}}>
        <ZoomBar zoom={zoom} range={range} full={full} btn={zoomBtn} color={C.textBright} dim={C.textDim} unit={xRpm ? 'rpm' : 'ms'} />
      </div>

      <div style={{display:'grid', gridTemplateColumns:'1fr 1fr', gap:'8px'}}>
        {shown.map(c => (
          <div key={c.title} style={S.panel}>
            <div style={S.panelTitle}>{c.title}{c.exp?.length > 0 && <ExpectKey/>}
              {c.lines && c.lines.map(l => (
                <span key={l.key} style={{marginLeft:'10px', color:C.textDim, fontSize:'8px', whiteSpace:'nowrap'}}>
                  <span style={{display:'inline-block', width:'14px', verticalAlign:'middle', marginRight:'3px',
                                borderTop:`2px ${l.dash ? 'dashed' : 'solid'} ${l.col}`}}/>{l.name}
                </span>
              ))}
            </div>
            {c.empty && !c.exp?.length ? (
              <div style={{height:'130px', display:'flex', alignItems:'center',
                           justifyContent:'center', color:C.textDim, fontSize:'10px'}}>
                No data
              </div>
            ) : (
              <>
                <ZoomBox zoom={zoom}><ResponsiveContainer width="100%" height={130}>
                  <LineChart data={c.segments ? c.data : thin(inRange(c.data, range, X), c.lines ? c.lines.map(l => l.key) : c.key)}
                             margin={{top:2,right:6,bottom:0,left:0}} {...zoomHandlers(zoom)}>
                    <CartesianGrid strokeDasharray="2 4" stroke="#0d2e0d"/>
                    <XAxis dataKey={X} type="number" domain={xdom} allowDataOverflow tick={ax} tickFormatter={v=>xRpm ? `${v}` : `${v}ms`} stroke={C.textDim}/>
                    <YAxis tick={ax} domain={c.dom} ticks={c.ticks} stroke={C.textDim}/>
                    <Tooltip {...tt} formatter={(v, n, item) => n === EXP_NAME ? [`${v}${c.unit === 'hex' ? '' : c.unit}`, EXP_NAME]
                      : c.key === 'deg' && n !== 'Firmware Computed Retard' && item?.payload?.us != null
                      ? [`${v}° crank  =  ${item.payload.us} μs @ ${item.payload.rpm} rpm`, c.lines ? n : 'retard']
                      : c.tip ? c.tip(v, item?.payload)
                      : c.lines ? [`${v}${c.unit}`, n] : [v, c.unit]}
                      labelFormatter={v => xRpm ? `${v} rpm` : `t=${v}ms`}
                      content={xRpm ? RpmTooltip : c.exp?.length ? p => <ExpectTooltip {...p} series={c.exp}
                        sim={[{ rows: c.data, key: c.key, color: c.col }]}/> : undefined}/>
                    {(xRpm ? cursorRpm : currentT) != null &&
                      <ReferenceLine x={xRpm ? cursorRpm : currentT} stroke={C.textDim} strokeDasharray="3 3"/>}
                    <DragArea zoom={zoom} fill={C.textBright}/>
                    {c.segments ? (
                      c.segments.map((seg, i) => (
                        <Line key={i} type={c.type || 'monotone'} dataKey={c.key} data={seg.data}
                              stroke={c.col} strokeDasharray={seg.dashed ? '4 3' : undefined}
                              dot={seg.data.length < 100}
                              strokeWidth={c.data.length < 50 ? 1.5 : 1}
                              connectNulls={false} isAnimationActive={false}/>
                      ))
                    ) : xRpm ? (
                      (c.lines ?? [{ key: c.key, col: c.col }]).map(l => (
                        <Line key={l.key} dataKey={l.key} name={l.name ?? l.key} stroke="none"
                              dot={l.dash ? { ...rpmDot(l.col), fillOpacity: 0.6 } : rpmDot(l.col)} activeDot={{ r: 3 }}
                              isAnimationActive={false}/>
                      ))
                    ) : c.lines ? (
                      c.lines.map(l => (
                        <Line key={l.key} type={c.type || 'monotone'} dataKey={l.key} name={l.name} stroke={l.col}
                              strokeDasharray={l.dash} dot={false} strokeWidth={l.dash ? 1.5 : 1}
                              connectNulls isAnimationActive={false}/>
                      ))
                    ) : (
                      <Line type={c.type || 'monotone'} dataKey={c.key} stroke={c.col}
                            dot={c.data.length < 100}
                            strokeWidth={c.data.length < 50 ? 1.5 : 1}
                            connectNulls={false} isAnimationActive={false}/>
                    )}
                    {c.exp?.length > 0 && xRpm &&
                      <Line data={thin(inRange(c.exp, range, X), 'v')} dataKey="v" name={EXP_NAME} stroke="none"
                            dot={{ ...rpmDot(EXP_COL), fillOpacity: 0.6 }} activeDot={false} isAnimationActive={false}/>}
                    {c.exp?.length > 0 && !xRpm &&
                      <Line type={c.type === 'stepAfter' ? 'stepAfter' : 'linear'} data={thin(inRange(c.exp, range), 'v')} dataKey="v"
                            name={EXP_NAME} stroke={EXP_COL} strokeOpacity={0.8} dot={false} strokeWidth={1}
                            strokeDasharray="3 2" isAnimationActive={false}/>}
                  </LineChart>
                </ResponsiveContainer></ZoomBox>
                <div style={{color:C.textDim, fontSize:'8px', marginTop:'2px'}}>{c.note}</div>
              </>
            )}
          </div>
        ))}
      </div>

    </div>
  );
});

// ── KLRPhaseTab ───────────────────────────────────────────────────
function KLRPhaseTab({ klrData, klrIdx }) {
  const allPhases  = klrData?.phases ?? [];
  const klrPhases  = allPhases.filter(p => p.cat === 'klr');
  // Filter out IGN_OUT asserted/deasserted events — too noisy for this view,
  // covered in detail on KLR Overview / Charts instead.
  const visPhases  = klrPhases.filter(p => !p.asserted && !p.deasserted);

  if (klrPhases.length === 0) return (
    <div style={{textAlign:'center',color:C.textDim,padding:'60px',fontSize:'14px'}}>
      No KLR phase data — log needs <code style={{color:'#44aaff'}}>KLR: [PHASE]</code> lines
    </div>
  );

  const currentT = allPhases[klrIdx]?.t ?? 0;
  const maxT     = klrPhases[klrPhases.length-1]?.t || 1;
  const pctT     = (currentT / maxT) * 100;

  const klrColor = p => p.asserted ? '#ff8844' : p.deasserted ? '#44aaff' : '#44cccc';

  return (
    <div>
      {/* ── Timeline bar ──────────────────────────────────────── */}
      <div style={{...S.panel, padding:'10px'}}>
        <div style={S.panelTitle}>KLR EVENT TIMELINE — {visPhases.length} events</div>
        <div style={{position:'relative',height:'36px',background:'#040904',
                     borderRadius:'2px',overflow:'hidden',border:`1px solid ${C.border}`}}>
          {visPhases.map((p,i)=>(
            <div key={i} title={`${p.t}ms — ${p.msg}`} style={{
              position:'absolute', left:`${(p.t/maxT)*100}%`,
              top:0, width:'2px', height:'100%',
              background: klrColor(p), opacity:0.85, cursor:'pointer',
            }}/>
          ))}
          <div style={{
            position:'absolute', left:`${pctT}%`, top:0,
            width:'1px', height:'100%',
            background:C.textBright, boxShadow:`0 0 5px ${C.textBright}`,
          }}/>
        </div>
        <div style={{display:'flex',gap:'10px',flexWrap:'wrap',marginTop:'8px'}}>
          <span style={{fontSize:'9px',color:'#44cccc',letterSpacing:'0.05em'}}>▌ EVENTS</span>
          <span style={{fontSize:'9px',color:C.textDim,letterSpacing:'0.05em'}}>
            (IGN_OUT asserted/deasserted events hidden — see KLR Overview)
          </span>
        </div>
      </div>

      {/* ── Event list ────────────────────────────────────────── */}
      <div style={S.panel}>
        <div style={S.panelTitle}>ALL KLR EVENTS</div>
        <div style={{maxHeight:'420px',overflow:'auto'}}>
          {visPhases.map((p,i)=>{
            const past  = p.t <= currentT;
            const col   = klrColor(p);
            const isCur = allPhases.indexOf(p) === klrIdx;
            return (
              <div key={i} style={{
                display:'flex', alignItems:'baseline', gap:'10px',
                padding:'4px 8px', marginBottom:'1px',
                borderLeft:`3px solid ${past?col:'#1a2e1a'}`,
                background: isCur ? '#0a1a0a' : (past ? C.panelBg : '#050c05'),
                outline: isCur ? `1px solid ${col}` : 'none',
              }}>
                <span style={{
                  color: past?col:C.textDim,
                  fontFamily:"'Orbitron',monospace", fontSize:'10px',
                  minWidth:'72px', whiteSpace:'nowrap',
                }}>{p.t} ms</span>
                <span style={{color:past?col:C.textDim, fontSize:'11px', flex:1}}>{p.msg}</span>
                {p.delay_us != null && (
                  <span style={{color:'#44cccc',fontSize:'9px',whiteSpace:'nowrap'}}>
                    {p.delay_us.toFixed(2)} μs
                  </span>
                )}
                {p.pulse_ms != null && (
                  <span style={{color:'#cc66ff',fontSize:'9px',whiteSpace:'nowrap'}}>
                    {p.pulse_ms.toFixed(3)} ms
                  </span>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

// ── KLRPortsTab ───────────────────────────────────────────────────
function KLRPortsTab({ klrData, klrIdx, logHasPorts, logLoaded }) {
  const [pinTip, setPinTip] = useState(null);
  // Port values from the latest [KLR] snapshot at or before klrIdx that
  // logged each port, so a snapshot without one doesn't blink it to '?'
  const phases   = klrData?.phases ?? [];
  const currentT = phases[klrIdx]?.t ?? Infinity;
  const snaps    = klrData?.snapshots ?? [];
  let snap = null, p1Snap = null, p2Snap = null;
  for (let i = snaps.length - 1; i >= 0 && !(p1Snap && p2Snap); i--) {
    const s = snaps[i];
    if (s.t > currentT) continue;
    if (!snap) snap = s;
    if (!p1Snap && s.p1 != null) p1Snap = s;
    if (!p2Snap && s.p2 != null) p2Snap = s;
  }

  // Also check status lines
  const status   = klrData?.status ?? [];
  const stat     = status.filter(s => s.t <= currentT).slice(-1)[0];

  // Prefer [KLR] hex snapshot ports; fall back to STATUS ign_out/full_load
  const p1val = p1Snap?.p1 ?? null;
  const p2val = p2Snap?.p2 ?? null;

  const hasPartial = p1Snap?.p1partial || p2Snap?.p2partial;
  const portVals   = { P1: p1val, P2: p2val };

  const portDescs = {
    P1: 'ADC MUX CONTROL · FULL LOAD FLAG',
    P2: 'IGNITION OUTPUT · KNOCK · CV PWM',
  };

  return (
    <div>
      {logLoaded && !logHasPorts && (
        <div style={{color:C.amber,fontSize:'10px',marginBottom:'8px',
                     padding:'6px 10px',border:`1px solid ${C.amber}44`,background:'#1a1000'}}>
          ⚠ No live port values — requires [KLR] hex snapshot lines in the log.
          KLR: [STATUS] lines show signal names only.
        </div>
      )}
      {logLoaded && logHasPorts && hasPartial && (
        <div style={{color:C.textDim,fontSize:'10px',marginBottom:'8px',
                     padding:'4px 10px',border:`1px solid ${C.border}`,background:C.panelBg2}}>
          ⚠ Some port nibbles are unknown (X) in this snapshot — affected bits shown as ?
        </div>
      )}

      {/* Status-derived signal banner */}
      {stat && (
        <div style={{display:'flex',gap:'8px',marginBottom:'8px',flexWrap:'wrap'}}>
          {[
            ['IGN OUT',   stat.ign_out,   '#ff8844'],
            ['FULL LOAD', stat.full_load,  C.amber],
            ['CV PWM',    stat.CV_PWM,    '#66ffaa'],
            ['KNOCK',     stat.knock,     '#cc66ff'],
          ].filter(([,v])=>v!=null).map(([l,v,col])=>(
            <div key={l} style={{...S.metric, flex:'0 0 auto', minWidth:'90px'}}>
              <div style={S.metricLbl}>{l}</div>
              <div style={{...S.metricVal,color: v?col:C.textDim,fontSize:'12px'}}>
                {typeof v==='number'?`0x${h2(v)}`:v?'HIGH':'LOW'}
              </div>
            </div>
          ))}
          <div style={{...S.metric,flex:'0 0 auto',minWidth:'80px'}}>
            <div style={S.metricLbl}>t</div>
            <div style={{...S.metricVal,fontSize:'12px'}}>{stat.t} ms</div>
          </div>
        </div>
      )}

      <div style={{display:'grid',gridTemplateColumns:'repeat(2,minmax(0,1fr))',gap:'10px',alignItems:'start'}}>
        {Object.entries(KLR_PORT_DEFS).map(([pName,bits])=>{
          const portByte = portVals[pName];
          const hasVal   = portByte !== null && portByte !== undefined;
          return (
            <div key={pName} style={S.panel}>
              {/* One fixed-height header line, so both boxes' pin rows line up */}
              <div style={{...S.panelTitle,display:'flex',alignItems:'center',
                           gap:'10px',height:'16px',whiteSpace:'nowrap'}}>
                <span title={`${pName} — ${portDescs[pName]}`}
                      style={{flex:1,minWidth:0,overflow:'hidden',textOverflow:'ellipsis',
                             textAlign:'left',paddingLeft:'6px'}}>
                  {pName} — {portDescs[pName]}
                </span>
                <span style={{flexShrink:0,color:hasVal?'#44aaff':C.textDim,
                              fontFamily:"'Orbitron',monospace",fontSize:'11px'}}>
                  {hasVal ? <>0x{h2(portByte)} &nbsp; {b8(portByte)}</> : '0x-- --------'}
                </span>
              </div>
              {bits.map(b=>{
                const bitVal = hasVal ? ((portByte >> b.bit) & 1) : null;
                const isSet  = bitVal === 1;
                const dirCol = b.dir==='IN'  ? C.blue
                             : b.dir==='OUT' ? '#66ffaa'
                             : C.amber;
                const showTip = e => setPinTip({pName,b,dirCol,bitVal,x:e.clientX,y:e.clientY});
                return (
                  <div key={b.bit}
                    onMouseEnter={showTip} onMouseMove={showTip}
                    onMouseLeave={()=>setPinTip(null)}
                    style={{
                    display:'grid',
                    gridTemplateColumns:'30px 22px 36px 1fr',
                    gap:'6px', alignItems:'center', cursor:'help',
                    padding:'4px 6px', borderBottom:`1px solid ${C.border}`,
                    background: isSet ? '#0a1a22' : 'transparent',
                  }}>
                    <span style={{color:C.textDim,fontSize:'9px',textAlign:'left'}}>{pName}.{b.bit}</span>
                    <span style={{
                      width:'18px',height:'18px',lineHeight:'18px',
                      textAlign:'center',borderRadius:'2px',
                      fontSize:'12px',fontWeight:'bold',display:'inline-block',
                      background: bitVal===null ? 'transparent'
                                : isSet ? `${dirCol}33` : '#080f08',
                      color:       bitVal===null ? C.textDim
                                : isSet ? dirCol : '#335533',
                      border:`1px solid ${bitVal===null?C.border:isSet?dirCol:'#1a3a1a'}`,
                      boxShadow: isSet ? `0 0 5px ${dirCol}66` : 'none',
                    }}>
                      {bitVal===null ? '?' : bitVal}
                    </span>
                    <span style={{
                      padding:'1px 4px',fontSize:'8px',borderRadius:'2px',
                      background: b.dir==='IN'?'#0a1a2a':b.dir==='OUT'?'#0a1f0a':'#1a1a0a',
                      color:dirCol,textAlign:'center',whiteSpace:'nowrap',
                    }}>{b.dir}</span>
                    <span style={{color:isSet?dirCol:'#44aaff',fontSize:'10px',
                                  fontWeight:'bold',textAlign:'left'}}>{b.name}</span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      {pinTip && <PortPinTooltip tip={pinTip} />}
    </div>
  );
}

// ── KLRIRAMTab ────────────────────────────────────────────────────
// Displays the full 128-byte 8048 RAM dump from the KLR: [DS] snapshot
// nearest to the current KLR scrubber position, plus any named
// locations available from KLR: [STATUS] ramVals.
function KLRIRAMTab({ klrData, klrIdx, edit }) {
  const [sub, setSub] = useState('grid');
  // live: the byte being edited (MemEditor)
  const [editing, setEditing] = useState(null);
  const openEdit = a => { if (edit) setEditing({ cpu: 'klr', a, bits: 8, n: KLR_KNOWN[a]?.n, d: KLR_KNOWN[a]?.d }); };
  const editCursor = edit ? 'pointer' : 'default';

  const phases   = klrData?.phases ?? [];
  const currentT = phases[klrIdx]?.t ?? Infinity;

  // Nearest [KLR] hex snapshot at or before currentT
  const snaps = klrData?.snapshots ?? [];
  const snap  = snaps.filter(s => s.t <= currentT).slice(-1)[0];
  const ram   = snap?.ram ?? {};

  // Accumulate ALL ramVals from STATUS lines up to currentT, tracking the
  // time each address was last updated (multiple lines may touch different
  // addresses, and later status lines should win over earlier ones).
  const allStatus = (klrData?.status ?? []).filter(s => s.t <= currentT);
  const ramFromStatus = {}; // addr -> { v, t }
  for (const s of allStatus)
    if (s.ramVals)
      for (const [a, v] of Object.entries(s.ramVals))
        ramFromStatus[a] = { v, t: s.t };

  // Merge: for each address, use whichever source (hex snapshot at snap.t,
  // or the latest STATUS-line update) is more recent — NOT a blind priority
  // for one source, since hex snapshots and STATUS lines are sampled at
  // different rates and can disagree about which is "current" at a given t.
  const snapT = snap?.t ?? -Infinity;
  const ramMerged = { ...ram };
  for (const [a, {v, t}] of Object.entries(ramFromStatus))
    if (t >= snapT) ramMerged[a] = v;


  const hasHex    = Object.keys(ram).length > 0;
  const hasStatus = Object.keys(ramFromStatus).length > 0;

  const SUBTABS = [
    { key:'grid',      label:'RAM GRID' },
    { key:'known',     label:'KNOWN' },
    { key:'adc',       label:'ADC INPUTS' },
    { key:'status',    label:'STATUS VALUES' },
  ];

  const logLoaded = (klrData?.snapshots?.length > 0) || (klrData?.status?.length > 0);
  if (!logLoaded) return (
    <div style={{textAlign:'center',color:C.textDim,padding:'60px',fontSize:'14px'}}>
      No KLR RAM data — load a log with <code style={{color:'#44aaff'}}>KLR: [DS]</code> or{' '}
      <code style={{color:'#44aaff'}}>KLR: [STATUS]</code> lines
    </div>
  );

  return (
    <div>
      {/* Source banner */}
      <div style={{display:'flex',gap:'6px',marginBottom:'6px',fontSize:'9px',color:C.textDim}}>
        {hasHex    && <span style={{color:'#66ffaa'}}>● HEX SNAPSHOT  {Object.keys(ram).length} bytes</span>}
        {hasStatus && <span style={{color:'#44aaff'}}>● STATUS LINES  {Object.keys(ramFromStatus).length} addresses</span>}
        <span style={{marginLeft:'auto'}}>t≤{currentT===Infinity?'---':currentT}ms</span>
      </div>

      {/* Subtabs */}
      <div style={{display:'flex',gap:'2px',marginBottom:'6px',borderBottom:`1px solid ${C.border}`,paddingBottom:'0'}}>
        {SUBTABS.map(t=>(
          <button key={t.key} style={S.tabKlr(sub===t.key)} onClick={()=>setSub(t.key)}>
            {t.label}
          </button>
        ))}
      </div>

      {/* ── RAM GRID (all 64 bytes) ─────────────────────────── */}
      {sub==='grid' && (
        <div style={S.panel}>
          <div style={S.panelTitle}>
            8048 RAM — 128 BYTES &nbsp;
            <span style={{color:C.textDim,fontSize:'8px'}}>hover for details · blue = known location{edit ? ' · click a byte to change it' : ''}</span>
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(16,1fr)',gap:'2px',marginBottom:'2px'}}>
            {Array.from({length:16},(_,i)=>(
              <div key={i} style={{textAlign:'center',color:C.textDim,fontSize:'8px'}}>+{i.toString(16).toUpperCase()}</div>
            ))}
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(16,1fr)',gap:'2px'}}>
            {Array.from({length:128},(_,addr)=>{
              const val   = ramMerged[addr];
              const hasV  = val !== undefined;
              const known = KLR_KNOWN[addr];
              const fromSnap   = ram[addr] !== undefined;
              const fromStat   = ramFromStatus[addr] !== undefined && !fromSnap;
              return (
                <div key={addr}
                  title={`ram[${addr}] (0x${addr.toString(16).toUpperCase().padStart(2,'0')}) = ${hasV?'0x'+h2(val)+' ('+val+'d)':'unknown'}${known?' — '+known.n+(known.d?': '+known.d:''):''}${fromStat?' [STATUS]':fromSnap?' [HEX]':''}`}
                  style={{
                    background: hasV ? (known?'#001a22':'#0a150a') : '#060d06',
                    border:`1px solid ${hasV?(known?'#44aaff':'#1a3a1a'):C.border}`,
                    borderRadius:'2px',padding:'3px 2px',textAlign:'center',cursor:editCursor,
                  }}
                  onClick={()=>openEdit(addr)}>
                  <div style={{color:C.textDim,fontSize:'7px'}}>{addr.toString(16).toUpperCase().padStart(2,'0')}h</div>
                  <div style={{color:hasV?(known?'#44aaff':C.textBright):'#335533',fontSize:'10px',fontWeight:'bold'}}>
                    {hasV?h2(val):'--'}
                  </div>
                  {known && (
                    <div style={{color:'#44aaff',fontSize:'6px',overflow:'hidden',whiteSpace:'nowrap',textOverflow:'ellipsis'}}>
                      {known.n}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── KNOWN LOCATIONS ─────────────────────────────────── */}
      {sub==='known' && (
        <div style={S.panel}>
          <div style={S.panelTitle}>KNOWN KLR RAM LOCATIONS &nbsp;
            <span style={{color:C.textDim,fontSize:'8px'}}>blue border = has value · dim = no data yet{edit ? ' · click one to change it' : ''}</span>
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(140px,1fr))',gap:'4px',marginTop:'6px'}}>
            {Object.entries(KLR_KNOWN).map(([addr,info])=>{
              const a   = +addr;
              const val = ramMerged[a];
              const hasV = val !== undefined;
              const addrHex = a.toString(16).toUpperCase().padStart(2,'0');
              return (
                <div key={addr}
                  title={`ram[${a}] (0x${addrHex}h) = ${hasV?'0x'+h2(val)+' ('+val+'d)':'no data'}${info.d?' — '+info.d:''}`}
                  style={{
                    background: hasV ? '#001a22' : '#060d06',
                    border:`1px solid ${hasV?'#44aaff':C.border}`,
                    borderRadius:'4px',padding:'5px 6px',cursor:editCursor,
                  }}
                  onClick={()=>openEdit(a)}>
                  <div style={{color:'#44aaff',fontSize:'9px',fontWeight:'bold',
                               overflow:'hidden',whiteSpace:'nowrap',textOverflow:'ellipsis'}}>
                    {info.n}
                  </div>
                  <div style={{color:C.textDim,fontSize:'7px',marginBottom:'3px'}}>
                    0x{addrHex}h
                  </div>
                  <div style={{color:hasV?C.textBright:'#335533',fontSize:'13px',fontWeight:'bold'}}>
                    {hasV ? h2(val) : '--'}
                  </div>
                  {hasV && (
                    <div style={{color:C.textDim,fontSize:'7px',marginTop:'1px'}}>
                      {val}d &nbsp; {val.toString(2).padStart(8,'0')}b
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── ADC INPUTS ─────────────────────────────────────────── */}
      {sub==='adc' && (
        <div style={S.panel}>
          <div style={S.panelTitle}>KLR ADC INPUTS &nbsp;
            <span style={{color:C.textDim,fontSize:'8px'}}>from KLR: [DS] snapshot + [STATUS] (whichever is freshest)</span>
          </div>
          <div style={{display:'grid',gridTemplateColumns:'repeat(auto-fill,minmax(160px,1fr))',gap:'4px',marginTop:'6px'}}>
            {[
              { ch:3,  label:'TPS Supply',   addr:0x39, desc:'5V regulated supply (ch3)' },
              { ch:7,  label:'TPS Angle',    addr:0x3C, desc:'Throttle wiper raw (ch7)' },
              { ch:7,  label:'Throttle °',   addr:0x3A, desc:'Processed degrees (3A)' },
              { ch:7,  label:'TPS Scaling',  addr:0x3B, desc:'3B scaling numerator' },
              { ch:7,  label:'TPS Cycling',  addr:0x43, desc:'Cycling valve map input (43h)' },
              { ch:7,  label:'WOT Threshold',addr:0x3E, desc:'WOT angle threshold (3E)' },
              { ch:0,  label:'Knock ch0',    addr:0x2F,  desc:'knock sensor 1 amplified' },
              { ch:1,  label:'Battery',      addr:0x2E,  desc:'battery voltage (ch1)' },
              { ch:5,  label:'Comparator',   addr:null,  desc:'LM2902 comparator output (ch5)' },
              { ch:null, label:'Knock Integrator', addr:0x46, desc:'Integrated knock value (46h)' },
              { ch:4,  label:'Boost',        addr:0x52, desc:'MAP pressure — post +10-offset ADC read (52h), see BOOST CONTROL on KLR OVERVIEW' },
            ].map(({ch, label, addr, desc}) => {
              const val = addr !== null ? ramMerged[addr] : undefined;
              const hasV = val !== undefined && val !== null;
              return (
                <div key={label} title={desc}
                  style={{background: hasV?'#001a22':'#060d06',
                          border:`1px solid ${hasV?'#44aaff':C.border}`,
                          borderRadius:'4px',padding:'5px 6px'}}>
                  <div style={{color:'#44aaff',fontSize:'9px',fontWeight:'bold'}}>{label}</div>
                  <div style={{color:C.textDim,fontSize:'7px',marginBottom:'3px'}}>
                    {ch!==null ? `ch${ch}` : ''}{addr!==null ? `${ch!==null?' · ':''}ram[0x${addr.toString(16).toUpperCase()}]` : ''}
                  </div>
                  <div style={{color:hasV?C.textBright:'#335533',fontSize:'13px',fontWeight:'bold'}}>
                    {hasV ? h2(val) : '--'}
                  </div>
                  {hasV && (
                    <div style={{color:C.textDim,fontSize:'7px',marginTop:'1px'}}>
                      {val}d &nbsp; {(val*100/255).toFixed(0)}%
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── STATUS VALUES ────────────────────────────────────── */}
      {sub==='status' && (
        <div style={S.panel}>
          <div style={S.panelTitle}>RAM VALUES FROM KLR: [STATUS] LINES</div>
          {hasStatus ? (
            <div style={{display:'grid',gridTemplateColumns:'repeat(4,1fr)',gap:'4px'}}>
              {Object.entries(ramFromStatus).sort((a,b)=>+a[0]-+b[0]).map(([addr,{v,t}])=>(
                <div key={addr} style={{display:'flex',justifyContent:'space-between',
                                        padding:'3px 6px',borderBottom:`1px solid ${C.border}`,fontSize:'10px'}}>
                  <span style={{color:C.textDim}} title={KLR_KNOWN[+addr]?.d}>ram[{addr}] {KLR_KNOWN[+addr]?<span style={{color:'#44aaff',fontSize:'9px'}}>{KLR_KNOWN[+addr].n}</span>:''}</span>
                  <span style={{color:C.textBright}}>0x{h2(v)} ({v}d) <span style={{color:C.textDim,fontSize:'9px'}}>@{t}ms</span></span>
                </div>
              ))}
            </div>
          ) : (
            <div style={{color:C.textDim,fontSize:'10px',padding:'12px 8px'}}>
              No ram[n] values found in KLR: [STATUS] lines at t≤{currentT===Infinity?'---':currentT}ms
            </div>
          )}
        </div>
      )}
      {editing && <MemEditor target={editing} edit={edit} onClose={()=>setEditing(null)} />}
    </div>
  );
}

// ── KLRDiagTab ───────────────────────────────────────────────────
function KLRDiagTab({ klrData, klrIdx }) {
  const phases   = klrData?.phases ?? [];
  const currentT = phases[klrIdx]?.t ?? Infinity;

  // Nearest [KLR] hex snapshot at or before currentT
  const snaps = klrData?.snapshots ?? [];
  const snap  = snaps.filter(s => s.t <= currentT).slice(-1)[0];
  const ram   = snap?.ram ?? {};

  // Accumulate ALL ramVals from STATUS lines up to currentT, tracking the
  // time each address was last updated.
  const allStatus = (klrData?.status ?? []).filter(s => s.t <= currentT);
  const ramFromStatus = {}; // addr -> { v, t }
  for (const s of allStatus)
    if (s.ramVals)
      for (const [a, v] of Object.entries(s.ramVals))
        ramFromStatus[a] = { v, t: s.t };

  // Merge: for each address, use whichever source (hex snapshot at snap.t,
  // or the latest STATUS-line update) is more recent.
  const snapT = snap?.t ?? -Infinity;
  const ramMerged = { ...ram };
  for (const [a, {v, t}] of Object.entries(ramFromStatus))
    if (t >= snapT) ramMerged[a] = v;

  const logLoaded = (klrData?.snapshots?.length > 0) || (klrData?.status?.length > 0);
  if (!logLoaded) return (
    <div style={{textAlign:'center',color:C.textDim,padding:'60px',fontSize:'11px'}}>
      No KLR data loaded — use <strong style={{color:C.textBright}}>PARSE &amp; LOAD</strong> with a combined log containing{' '}
      <code style={{color:'#44aaff'}}>[KLR]</code> or <code style={{color:'#44aaff'}}>KLR: [STATUS]</code> lines
    </div>
  );

  // ram[0x33] diagnostic code
  const code     = ramMerged[0x33];
  const hasCode  = code != null;

  const DTC = {
    0x11: { label: 'Max KLR Timing Retard Exceeded' },
    0x12: { label: 'Voltage Under 10.2V',
            detail: 'Check alternator, battery, regulator, relays or wiring' },
    0x21: { label: 'Engine Damage' },
    0x22: { label: 'Knock Sensor Disconnected' },
    0x23: { label: 'KLR Defective' },
    0x31: { label: 'Boost Pressure Low' },
    0x32: { label: 'Boost Pressure Too High' },
    0x33: { label: 'Pressure Sensor In KLR Defective' },
    0x41: { label: 'Throttle Position Sensor Power Wires',
            detail: 'Power wire to TPS, ground contact or connection dirty' },
    0x42: { label: 'Throttle Position Sensor Bad' },
  };

  // "X-Y" style code label, e.g. 0x31 → "3-1", matching the KLR tester's own notation
  const codeStr = c => `${(c >> 4) & 0xF}-${c & 0xF}`;

  const entry = hasCode ? DTC[code] : null;
  const isKnownFault = entry != null;
  const label  = hasCode ? (entry?.label ?? 'No Fault / Unknown Code') : '--';
  const detail = entry?.detail;
  const col    = isKnownFault ? C.red : hasCode ? '#66ffaa' : C.textDim;

  return (
    <div>
      <div style={S.panel}>
        <div style={S.panelTitle}>KLR DIAGNOSTIC CODE — RAM[0x33]</div>
        <div style={{display:'flex',alignItems:'center',gap:'28px',padding:'14px 8px',flexWrap:'wrap'}}>
          <div>
            <div style={{fontSize:'10px',color:C.textDim,letterSpacing:'0.15em'}}>RAW CODE</div>
            <div style={{fontSize:'30px',fontWeight:'bold',color:col,margin:'2px 0'}}>
              {hasCode ? `0x${h2(code)}` : '--'}
            </div>
            <div style={{fontSize:'10px',color:C.textDim}}>{hasCode ? `${codeStr(code)}  (${code}d)` : ''}</div>
          </div>
          <div style={{borderLeft:`1px solid ${C.border}`,paddingLeft:'28px'}}>
            <div style={{fontSize:'10px',color:C.textDim,letterSpacing:'0.15em'}}>DIAGNOSIS</div>
            <div style={{fontSize:'22px',fontWeight:'bold',color:col,margin:'2px 0'}}>
              {label}
            </div>
            {detail && (
              <div style={{fontSize:'11px',color:C.textDim,maxWidth:'480px'}}>{detail}</div>
            )}
          </div>
        </div>
      </div>

      <div style={{...S.panel, marginTop:'8px'}}>
        <div style={S.panelTitle}>KNOWN DTC CODES</div>
        <div style={{display:'grid',gridTemplateColumns:'1fr 1fr',gap:'4px',padding:'6px 4px'}}>
          {Object.entries(DTC).map(([c,d]) => {
            const cNum = Number(c);
            const active = hasCode && code === cNum;
            return (
              <div key={c} style={{
                display:'flex',flexDirection:'column',gap:'2px',padding:'6px 10px',
                background: active ? 'rgba(255,68,68,0.12)' : 'transparent',
                border:`1px solid ${active ? C.red : C.border}`,
                borderRadius:'2px',
              }}>
                <div style={{display:'flex',justifyContent:'space-between'}}>
                  <span style={{color: active ? C.red : C.textBright}}>
                    {codeStr(cNum)} <span style={{color:C.textDim,fontSize:'9px'}}>0x{h2(cNum)}</span>
                  </span>
                  <span style={{color: active ? C.red : C.textDim}}>{d.label}</span>
                </div>
                {d.detail && (
                  <div style={{fontSize:'9px',color:C.textDim,textAlign:'right'}}>{d.detail}</div>
                )}
              </div>
            );
          })}
        </div>
        {hasCode && !isKnownFault && (
          <div style={{color:C.textDim,fontSize:'10px',padding:'6px 8px'}}>
            Current code {codeStr(code)} (0x{h2(code)}) does not match a known DTC — treated as no fault present.
          </div>
        )}
      </div>
    </div>
  );
}

// Boost/overview card: label, big value + unit, small sub-line
function Card({ label, value, unit, sub, col }) {
  return (
    <div style={S.metric}>
      <div style={S.metricLbl}>{label}</div>
      <div style={{...S.metricVal, color: col || C.textBright, fontSize:'20px', margin:'4px 0'}}>
        {value}{unit && <span style={{fontSize:'12px', color:C.textDim, marginLeft:'4px'}}>{unit}</span>}
      </div>
      {sub && <div style={S.metricUnit}>{sub}</div>}
    </div>
  );
}

// ── BoostControlTab ─────────────────────────────────────────────
function BoostControlTab({ klrData, klrIdx, dmeSnapshots, arrange }) {
  const phases   = klrData?.phases ?? [];
  const currentT = phases[klrIdx]?.t ?? Infinity;

  // RPM comes from the DME side, but this tab's timeline is driven by the
  // KLR cursor (klrIdx) — NOT the DME tab's own independently-scrubbed
  // position. Find the DME snapshot actually time-aligned with currentT
  // (nearest at-or-before), rather than reading whatever the DME scrubber
  // happens to be sitting on, which could be at a completely different
  // point in the log and produce a stale/mismatched RPM reading.
  const dmeSnaps = dmeSnapshots ?? [];
  const dmeSnapAtCurrentT = dmeSnaps.filter(s => s.t <= currentT).slice(-1)[0] ?? { iram:{} };
  const rpm = snapRpm(dmeSnapAtCurrentT);

  // Nearest [KLR] hex snapshot at or before currentT
  const snaps = klrData?.snapshots ?? [];
  const snap  = snaps.filter(s => s.t <= currentT).slice(-1)[0];
  const ram   = snap?.ram ?? {};

  // Accumulate ALL ramVals from STATUS lines up to currentT, tracking the
  // time each address was last updated (same merge pattern as KLR Diag).
  const allStatus = (klrData?.status ?? []).filter(s => s.t <= currentT);
  const ramFromStatus = {}; // addr -> { v, t }
  for (const s of allStatus)
    if (s.ramVals)
      for (const [a, v] of Object.entries(s.ramVals))
        ramFromStatus[a] = { v, t: s.t };

  const snapT = snap?.t ?? -Infinity;
  const ramMerged = { ...ram };
  for (const [a, {v, t}] of Object.entries(ramFromStatus))
    if (t >= snapT) ramMerged[a] = v;

  // Latest tps_raw and CV_PWM directly from STATUS lines (not in ramVals —
  // these are named fields the parser pulls out separately).
  const latestStatus = allStatus.length ? allStatus[allStatus.length - 1] : null;

  const logLoaded = (klrData?.snapshots?.length > 0) || (klrData?.status?.length > 0);
  if (!logLoaded) return (
    <div style={{textAlign:'center',color:C.textDim,padding:'60px',fontSize:'11px'}}>
      No KLR data loaded — use <strong style={{color:C.textBright}}>PARSE &amp; LOAD</strong> with a combined log containing{' '}
      <code style={{color:'#44aaff'}}>[KLR]</code> or <code style={{color:'#44aaff'}}>KLR: [STATUS]</code> lines
    </div>
  );

  // ── Boost Input — actual observed reading, ram[0x52] ──────────
  const boostInputRaw = ramMerged[0x52];
  const boostInputKpa = boostInputRaw != null ? mapKpa(boostInputRaw) : null;
  const boostInputPsi = boostInputRaw != null ? gaugePsi(boostInputRaw) : null;

  // ── Throttle % — from ram[0x43], the same source klr_tb.v's boost
  // model now reads directly (see ram43ToThrottlePct above) ─────────
  const ram43 = ramMerged[0x43];
  const throttlePct = ram43ToThrottlePct(ram43);

  // ── Boost Target — bilinear MAP-table lookup at current RPM/throttle ──
  // Gated at 400rpm (matching var_interrupt_gen_cl.v's own CL_RPM_MIN stall
  // threshold) — below that the engine is cranking/stalled, and a turbo
  // boost target is physically meaningless (no exhaust flow to spool
  // anything), so showing a computed table value there would be misleading
  // rather than informative.
  // Gate 1: cranking/stall (see above). Gate 2: the real boost table only
  // has documented data from 57.0% to 87.1% throttle — outside that band,
  // any "target" would just be silently clamped to the table's nearest
  // edge row, which isn't a real measured target and is misleading to
  // present as one (this is exactly what was producing bogus low-throttle
  // "targets" like 3.7psi at near-idle, clamped to the 57% row instead of
  // reflecting anything real about closed-throttle boost behavior).
  // ── Boost Target — prefer the real value klr_tb.v itself computed
  // (logged directly as boost_target=XX in newer logs) over the
  // dashboard's own independent MAP-table reconstruction. The
  // reconstruction uses tps_raw-derived throttle%, which is NOT the same
  // signal path klr_tb.v actually uses internally (tps_wiper) — this was
  // producing real, confirmed mismatches (e.g. input 0xC2 vs "target"
  // 0xB0 on a plain, unmodified BOOST test, where they should be
  // identical). The logged value is authoritative; only fall back to the
  // approximation for older logs that don't have this field yet.
  const boostTargetLogged = latestStatus?.boost_target;
  const usingLoggedTarget = boostTargetLogged !== undefined;

  const rpmValidForBoost = rpm != null && rpm >= 400;
  const throttleInTableRange = throttlePct != null && throttlePct >= BOOST_THR_BP[0] && throttlePct <= BOOST_THR_BP[BOOST_THR_BP.length-1];
  const boostTargetApprox = (rpmValidForBoost && throttleInTableRange) ? boostTargetSoftwareUnits(rpm, throttlePct) : null;

  const boostTargetRaw = usingLoggedTarget ? boostTargetLogged : boostTargetApprox;
  const boostTargetPsi = boostTargetRaw != null ? gaugePsi(boostTargetRaw) : null;

  const boostDeltaPsi = (boostInputPsi != null && boostTargetPsi != null)
    ? boostInputPsi - boostTargetPsi : null;

  // ── CV Duty Cycle — ram[0x41] (CV_DUTY_FINAL) ──────────────────
  const cvDutyRaw = ramMerged[0x41];
  const cvDutyPct = cvDutyRaw != null ? (cvDutyRaw / 255) * 100 : null;

  const fmt1 = v => v != null ? v.toFixed(1) : '--';


  const cards = {
    throttle: <Card key="throttle" label="THROTTLE %" value={fmt1(throttlePct)} unit="%"
                    sub={ram43 != null ? `ram[0x43]=0x${h2(ram43)}` : 'no data'}
                    col="#ffcc44" />,
    boostInput: <Card key="boostInput" label="BOOST INPUT" value={boostParts(boostInputPsi)[0]} unit={boostParts(boostInputPsi)[1]}
                      sub={boostInputRaw != null ? `ram[0x52]=0x${h2(boostInputRaw)} (${fmt1(boostInputKpa)}kPa)` : 'no data'}
                      col={boostInputPsi != null && boostInputPsi > 0 ? C.amber : '#88ccff'} />,
    boostTarget: <Card key="boostTarget" label="BOOST TARGET" value={boostParts(boostTargetPsi)[0]} unit={boostParts(boostTargetPsi)[1]}
                       sub={boostTargetRaw != null
                            ? `hex=0x${h2(Math.round(boostTargetRaw))}${usingLoggedTarget ? ' [sim]' : ` [approx @ ${rpm}rpm, ${fmt1(throttlePct)}%]`}`
                            : rpm != null && rpm < 400 ? `cranking (${rpm}rpm) — not meaningful below 400rpm`
                            : throttlePct != null && !throttleInTableRange ? `${fmt1(throttlePct)}% throttle outside table's 57-87% range`
                            : 'no RPM/throttle'}
                       col="#66ffaa" />,
    deviation: <Card key="deviation" label="DEVIATION" value={boostDeltaPsi != null ? `${boostDeltaPsi >= 0 ? '+' : ''}${fmt1(boostDeltaPsi)}` : '--'}
                     unit={boostDeltaPsi != null ? 'psi' : undefined}
                     sub="input − target"
                     col={boostDeltaPsi == null ? C.textDim : Math.abs(boostDeltaPsi) < 1 ? '#66ffaa' : Math.abs(boostDeltaPsi) < 5 ? C.amber : C.red} />,
    cvDuty: <Card key="cvDuty" label="CV DUTY CYCLE" value={fmt1(cvDutyPct)} unit="%"
                  sub={`${cvDutyRaw != null ? `ram[0x41]=0x${h2(cvDutyRaw)}` : 'no data'}${latestStatus?.CV_PWM != null ? ` · pin ${latestStatus.CV_PWM ? 'ON' : 'OFF'}` : ''}`}
                  col="#cc66ff" />,
  };

  return (
    <div style={{display:'grid', gridTemplateColumns:'repeat(4,1fr)', gap:'8px', marginBottom:'10px'}}>
      {arrange ? arrange(cards)
               : [cards.boostInput, cards.boostTarget, cards.deviation, cards.cvDuty, cards.throttle]}
    </div>
  );
}

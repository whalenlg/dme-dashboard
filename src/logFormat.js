// ─────────────────────────────────────────────────────────────────
//  logFormat.js — the LOG: [HEADER] line every simulation log starts with
//
//    LOG: [HEADER] format=2 version=<v> commit=<hash> sim=<verilator|iverilog> dme=<rom> klr=<rom>
//
//  Written by the simulator repo's dme_klr/log_format.py (the run scripts,
//  run_tests.py, the bridge's CAPTURE LOG). LOG_FORMAT is the log format
//  this dashboard reads: keep it equal to log_format.py's LOG_FORMAT, and
//  bump both when a line the dashboard reads changes shape. A log with no
//  header is format 1.
// ─────────────────────────────────────────────────────────────────

export const LOG_FORMAT = 2;

// {format, version, commit, sim, dme, klr, upgraded?} from a header line, or null
export function parseHeaderLine(line) {
  const m = /^LOG: \[HEADER\]\s*(.*?)\s*$/.exec(line);
  if (!m) return null;
  const h = {};
  for (const [, k, v] of m[1].matchAll(/(\w+)=(\S*)/g))
    h[k] = v.replace(/%20/g, ' ').replace(/%25/g, '%');
  h.format = Number.parseInt(h.format, 10) || 0;
  return h;
}

// A short warning when a loaded log's format isn't LOG_FORMAT (header null:
// a log from before the header, format 1), else null
export function formatWarning(header) {
  const fmt = header ? header.format : 1;
  if (fmt === LOG_FORMAT) return null;
  if (fmt < LOG_FORMAT)
    return {
      label: 'OLD LOG FORMAT',
      tip: `${header ? `This log is format ${fmt}` : 'This log has no LOG: [HEADER] line (format 1, from before the header)'}; `
        + `this dashboard reads format ${LOG_FORMAT}. Some values may show wrongly: run the test again for a current log, `
        + 'or bring it up to date with python3 dme_klr/log_format.py upgrade <log> (the bridge does this for its logs folder when it starts).',
    };
  return {
    label: 'NEWER LOG FORMAT',
    tip: `This log is format ${fmt}, made by ${header.version ?? 'a newer version'}; this dashboard reads format ${LOG_FORMAT}. `
      + 'Update the dashboard to read it correctly.',
  };
}

// The header as the main window shows it: software and simulator
export function headerLabel(header) {
  if (!header) return null;
  const known = v => v && v !== 'unknown';
  const sim = header.sim === 'verilator' ? 'Verilator' : header.sim === 'iverilog' ? 'iverilog' : header.sim ?? 'unknown';
  const sw = known(header.version) ? header.version : 'not recorded';
  return {
    label: known(header.sim) ? `${sw} · ${sim}` : sw,
    tip: [`Log format ${header.format}`,
          `Software ${header.version ?? 'unknown'}${header.commit && header.commit !== 'unknown' ? `\ncommit ${header.commit}` : ''}`,
          `Simulator ${sim}`,
          ...['dme', 'klr'].filter(c => header[c]).map(c => `${c.toUpperCase()} ROM ${header[c]}`),
          ...(header.upgraded ? [`Header added by ${header.upgraded} (log_format.py upgrade): the log didn't record its software`] : []),
    ].join('\n'),
  };
}

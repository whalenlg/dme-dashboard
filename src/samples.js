// ─────────────────────────────────────────────────────────────────
//  samples.js — the published page's sample logs, and which car a log is
// ─────────────────────────────────────────────────────────────────

// Sample logs the deployed build opens when the page is loaded without
// ?log= or ?live: one per car (?car=na, e30 or 911; the 951's by default),
// the same closed-loop ramp (cl_ramp_to_4500) on each car's stock image, so the published
// page can show every car's view without a bridge. The title's car picker
// lists them (CarPicker.jsx). import.meta.glob (rather than a plain import)
// keeps the build working if a file is ever removed: its URL is then
// undefined and the picker leaves that car out.
// The files are stored as .txt because the gh-pages branch's .gitignore has
// *.log, so `npm run deploy` would silently leave a .log asset out.
const SAMPLE_FILES = import.meta.env.PROD
  ? import.meta.glob('./assets/sample_logs/*.dash.txt', { query: '?url', import: 'default', eager: true })
  : {};
export const SAMPLE_LOGS = Object.fromEntries(Object.entries({
  '951': '951_cl_ramp_to_4500',
  na:    'na_cl_ramp_to_4500',
  e30:   'e30_cl_ramp_to_4500',
  '911': '911_cl_ramp_to_4500',
}).map(([car, test]) => [car, { name: `${test}.dash.log`, url: SAMPLE_FILES[`./assets/sample_logs/${test}.dash.txt`] }])
  .filter(([, s]) => s.url));

// The car a log is from: the 951 (KLR: lines), else the DME image in its
// LOG: [HEADER] (dme=) or DME: [ROM] line decides between the 944 NA, the
// E30 and the 911, which all log as NA: (the bridge's variant isn't in a log)
export function logCarOf(text, na) {
  if (!na) return '951';
  const head = text.slice(0, 4096);
  const rom = /^LOG: \[HEADER\].*?\sdme=(\S+)/m.exec(head)?.[1] ?? /^DME: \[ROM\]\s+(\S+)/m.exec(head)?.[1] ?? '';
  if (/e30|bmw/i.test(rom)) return 'e30';
  if (/^911/i.test(rom)) return '911';
  return 'na';
}

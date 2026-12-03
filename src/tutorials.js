// ─────────────────────────────────────────────────────────────────
//  TUTORIAL VIDEOS — the list the TUTORIAL VIDEOS page shows
//
//  The videos themselves are not in this repository (tens of MB each):
//  they are assets of one GitHub release of the public release repo,
//  whalenlg/dmeklr-lite, tagged "tutorials", the way a version's
//  regression logs ride on its release. The page plays them straight from
//  there, so they need an internet connection, and a new or re-recorded
//  video needs no rebuild of the dashboard, only an upload:
//
//      scripts/upload_tutorials.sh <file.mp4> ...
//
//  Add a video: add an entry here, then upload it. Upload the final cuts
//  of them all with: scripts/upload_tutorials.sh --from <voiceover folder>
//  An entry whose file isn't uploaded yet shows as "not available yet".
// ─────────────────────────────────────────────────────────────────

export const TUTORIAL_REPO = 'whalenlg/dmeklr-lite';
export const TUTORIAL_TAG = 'tutorials';
export const TUTORIAL_BASE = `https://github.com/${TUTORIAL_REPO}/releases/download/${TUTORIAL_TAG}`;

// id: the page's ?tutorials=<id> link; file: the release asset's name;
// source: the final cut that is uploaded as file (upload_tutorials.sh --from)
export const TUTORIALS = [
  // In the order the page lists them
  { id: 'overview', file: 'overview.mp4', source: 'overview_voiceover_v2.mp4',
    title: '951 Debugger Overview',
    about: 'What the simulator and debug console are, how the Verilog models run them, and what you can do with them.',
    // Getting started: shown as links beside the video (href 'debugger': this
    // dashboard when it's served locally, else the local bridge)
    links: [
      { label: 'Install', href: 'https://github.com/whalenlg/944turbo_dme_klr/blob/main/docs/USER_MANUAL.md#1-install' },
      { label: 'ROM images', href: 'https://github.com/whalenlg/944turbo_dme_klr/blob/main/docs/USER_MANUAL.md#10-rom-images' },
      { label: 'Load the debugger', href: 'debugger' },
      { label: 'Tutorial videos', href: '?tutorials' },
    ] },
  { id: 'install-macos', file: 'install-macos.mp4', source: 'install_macos_voiceover_v3.mp4',
    title: '951 Debugger Installation (MacOS)',
    about: 'Installing the lite package on a Mac with the commands from the user manual.' },
  { id: 'rom-installation', file: 'rom-installation.mp4', source: 'rom_installation_voiceover_v3.mp4',
    title: 'ROM Installation',
    about: 'Getting the factory and modified DME and KLR ROM images and installing them in the simulator.' },
  { id: 'intro-1', file: 'intro-1-live-sim-log.mp4', source: 'intro1_voiceover.mp4',
    title: 'Intro 1: Run a Live Simulation and Capture a Log File',
    about: 'Loading the DME and KLR ROMs, running the live simulator and capturing a log of the run.' },
  { id: 'intro-2', file: 'intro-2-dme-tabs.mp4', source: 'intro2_voiceover.mp4',
    title: 'Intro 2: Live Simulation DME Dashboard Tabs',
    about: 'Running the live simulator and the DME tabs: overview, key registers and flags, and ports.' },
  { id: 'intro-3', file: 'intro-3-debugging-dme.mp4', source: 'intro3_voiceover_v2.mp4',
    title: 'Intro 3: Debugging DME ROMs',
    about: 'The DME code window: jumping to a label, breakpoints, the stack, and stepping one instruction at a time.' },
  { id: 'intro-4', file: 'intro-4-klr-tabs.mp4', source: 'intro4_voiceover_v2.mp4',
    title: 'Intro 4: KLR Dashboard Tabs and Knock Input Control',
    about: 'The KLR tabs (overview, key registers, knock thresholds and retard), the KLR code debugger and the knock inputs.' },
  { id: 'intro-5', file: 'intro-5-load-log.mp4', source: 'intro5_voiceover.mp4',
    title: 'Intro 5: Load and Review a Log File',
    about: 'Opening a saved log with LOAD LOG and stepping through the run on every tab.' },
  { id: 'timeline', file: 'timeline.mp4', source: 'timeline_voiceover.mp4',
    title: 'Using Timeline Graphs to Customize Charts',
    about: 'The TIMELINE graphs of a whole run, and choosing the memory values the memory picker graph shows.' },
  { id: 'label-names', file: 'label-names.mp4', source: 'label_names_voiceover_v3.mp4',
    title: 'How Do We Get Meaningful Label and Variable Names?',
    about: 'Where the code window\'s routine and RAM names come from: the disassembly workbook kept for each ROM.' },
  { id: 'regression-snapshot', file: 'regression-snapshot.mp4', source: 'regression_load_voiceover.mp4',
    title: 'Loading a Regression Test and Creating a Snapshot for Debug',
    about: 'Reviewing a regression log with LOAD LOG, then rerunning that test live and stopping it at a chosen moment.' },
  { id: 'regressions-modified-rom', file: 'regressions-modified-rom.mp4', source: 'regressions_voiceover_v2.mp4',
    title: 'How to Run Regression Tests on a Modified ROM',
    about: 'Running the regression suite on an edited ROM and comparing the results with the stock one.' },
  { id: 'rom-compare', file: 'rom-compare.mp4', source: 'rom_compare_voiceover_v5.mp4',
    title: 'Comparing ROM Images',
    about: 'COMPARE IMAGES: what differs between two DME or KLR ROM images.' },
  { id: 'snapshots', file: 'snapshots.mp4', source: 'snapshots_voiceover_v2.mp4',
    title: 'Create and Reload Snapshots of Live Simulations',
    about: 'Saving the whole simulator at one moment of a live run, and starting again from there later.' },
];

// The debugger itself: this site when it's the local bridge (or a dev
// server), else the bridge's usual address
export const debuggerUrl = () =>
  /^(localhost|127\.0\.0\.1|\[::1\])$/.test(window.location.hostname) ? import.meta.env.BASE_URL : 'http://localhost:8951/';
export const linkHref = h => h === 'debugger' ? debuggerUrl() : h;

export const tutorialUrl = t => `${TUTORIAL_BASE}/${encodeURIComponent(t.file)}`;

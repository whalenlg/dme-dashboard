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
//  Add a video: upload it, then add an entry here (file: its asset name).
//  An entry whose file isn't uploaded yet shows as "not uploaded yet".
// ─────────────────────────────────────────────────────────────────

export const TUTORIAL_REPO = 'whalenlg/dmeklr-lite';
export const TUTORIAL_TAG = 'tutorials';
export const TUTORIAL_BASE = `https://github.com/${TUTORIAL_REPO}/releases/download/${TUTORIAL_TAG}`;

// id: the page's ?tutorials=<id> link; file: the release asset's name
export const TUTORIALS = [
  // The intros first, by number (Intro 1 to 3 to come)
  { id: 'intro-4', file: 'intro-4-klr-tabs.mp4', title: 'Intro 4: KLR Dashboard Tabs and Knock Input Control',
    about: 'The KLR tabs (overview, key registers, knock thresholds and retard), the KLR code debugger and the knock inputs.' },
  { id: 'intro-5', file: 'intro-5-load-log.mp4', title: 'Intro 5: Load and Review a Log File',
    about: 'Opening a saved log with LOAD LOG and stepping through the run on every tab.' },
  { id: 'rom-compare', file: 'rom-compare.mp4', title: 'Comparing ROM Images',
    about: 'COMPARE IMAGES: what differs between two DME or KLR ROM images.' },
  { id: 'rom-installation', file: 'rom-installation.mp4', title: 'ROM Installation',
    about: 'Getting the factory and modified DME and KLR ROM images and installing them in the simulator.' },
  { id: 'snapshots', file: 'snapshots.mp4', title: 'Create and Reload Snapshots of Live Simulations',
    about: 'Saving the whole simulator at one moment of a live run, and starting again from there later.' },
  { id: 'regressions-modified-rom', file: 'regressions-modified-rom.mp4', title: 'How to Run Regression Tests on a Modified ROM',
    about: 'Running the regression suite on an edited ROM and comparing the results with the stock one.' },
  { id: 'regression-snapshot', file: 'regression-snapshot.mp4', title: 'Loading a Regression Test and Creating a Snapshot for Debug',
    about: 'Reviewing a regression log with LOAD LOG, then rerunning that test live and stopping it at a chosen moment.' },
  { id: 'timeline', file: 'timeline.mp4', title: 'Using Timeline Graphs to Customize Charts',
    about: 'The TIMELINE graphs of a whole run, and choosing the memory values the memory picker graph shows.' },
];

export const tutorialUrl = t => `${TUTORIAL_BASE}/${encodeURIComponent(t.file)}`;

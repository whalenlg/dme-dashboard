import { Component, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { WinContext, POPOUT_BG } from "./popouts.js";

// (usePopouts and the window context are in popouts.js)

// A crash while drawing one window shows its error there, instead of a
// blank window (and without taking the main page down with it)
class WindowErrors extends Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error, info) { console.error('[pop-out]', error, info?.componentStack); }
  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div style={{color:'#ff4444',textAlign:'left',padding:'16px',fontSize:'12px',whiteSpace:'pre-wrap'}}>
        This window hit an error while drawing:{'\n\n'}{String(error?.stack || error)}{'\n\n'}
        <button onClick={() => this.setState({ error: null })}>TRY AGAIN</button>
      </div>
    );
  }
}
// Widen the popup it is in until no table in it scrolls sideways: as the
// content loads or changes, the widest sideways overflow (the window's own
// or a scrolling box's) is added to the window's width, up to the screen.
// Only grows, and only past the widest it has fitted: a window the user
// makes narrower stays narrower until something wider shows.
function FitWidth({ children }) {
  const ref = useRef(null);
  useEffect(() => {
    const el = ref.current;
    const win = el?.ownerDocument.defaultView;
    if (!el || !win || win === window) return;
    let fitted = win.innerWidth, t = null;
    const fit = () => {
      t = null;
      let over = 0;
      for (const n of [el, ...el.querySelectorAll('*')]) {
        const d = n.scrollWidth - n.clientWidth;
        if (d > 1 && (n === el || /auto|scroll/.test(win.getComputedStyle(n).overflowX))) over = Math.max(over, d);
      }
      const box = el.parentElement;   // the popup's scrolling area
      if (box) over = Math.max(over, box.scrollWidth - box.clientWidth);
      const want = win.innerWidth + over + 4;
      if (over <= 1 || want <= fitted) return;
      const frame = Math.max(0, win.outerWidth - win.innerWidth);
      const room = (win.screen?.availWidth ?? want + frame) - frame - Math.max(0, win.screenX - (win.screen?.availLeft ?? 0));
      const to = Math.min(want, room);
      fitted = want;
      if (to > win.innerWidth) try { win.resizeBy(Math.ceil(to - win.innerWidth), 0); } catch { /* the browser may refuse */ }
      // no room to the right: move the window left to make it
      if (want > room && win.screenX > (win.screen?.availLeft ?? 0)) {
        const left = Math.max(win.screen?.availLeft ?? 0, win.screenX - (want - room));
        try { win.moveTo(left, win.screenY); win.resizeBy(Math.ceil(Math.min(want, (win.screen?.availWidth ?? want) - frame) - win.innerWidth), 0); } catch { /* refused */ }
      }
    };
    const kick = () => { if (!t) t = win.setTimeout(fit, 150); };
    const mo = new win.MutationObserver(kick);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    (el.ownerDocument.fonts?.ready ?? Promise.resolve()).then(kick);
    return () => { mo.disconnect(); if (t) win.clearTimeout(t); };
  }, []);
  return <div ref={ref}>{children}</div>;
}

// Render children into an open popup (an entry of usePopouts().wins):
// the main page's font and colours, a title bar, the children in a
// scrolling area, with an optional header (a scrubber) pinned above it
// and optional tools (a FOLLOW checkbox) at the right of the title bar.
// fitWidth: widen the window to its content (FitWidth).
export function Popout({ entry, title, sub, tools, header, fitWidth, children }) {
  if (!entry) return null;
  return createPortal(
    <WinContext.Provider value={entry.win}>
      <div style={{background:POPOUT_BG,color:'#00e060',fontFamily:"'Share Tech Mono','Courier New',monospace",fontSize:'12px',
                   height:'100vh',display:'flex',flexDirection:'column',textAlign:'center'}}>
        <div style={{background:'#060e06',borderBottom:'2px solid #0d2e0d',padding:'6px 14px',flexShrink:0,
                     display:'flex',alignItems:'baseline',gap:'12px'}}>
          <div style={{fontFamily:"'Orbitron','Courier New',monospace",fontSize:'13px',fontWeight:900,color:'#00ff80',
                       letterSpacing:'0.08em',textShadow:'0 0 12px #00ff8066'}}>▶ {title}</div>
          {sub && <span style={{color:'#66ddaa',fontSize:'10px'}}>{sub}</span>}
          {tools && <span style={{marginLeft:'auto'}}>{tools}</span>}
        </div>
        <WindowErrors>
          {header && <div style={{flexShrink:0}}>{header}</div>}
          <div style={{flex:1,overflow:'auto',display:'flex',flexDirection:'column'}}>
            <div style={{padding:'10px',flex:1}}>{fitWidth ? <FitWidth>{children}</FitWidth> : children}</div>
          </div>
        </WindowErrors>
      </div>
    </WinContext.Provider>,
    entry.el);
}

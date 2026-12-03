import { useEffect, useState } from "react";
import { TUTORIALS, TUTORIAL_REPO, TUTORIAL_TAG, tutorialUrl, linkHref } from "./tutorials.js";
import { Footer } from "./footer.jsx";

// ─────────────────────────────────────────────────────────────────
//  TUTORIAL VIDEOS — a page of its own (?tutorials, or ?tutorials=<id>
//  for one video), opened in a new tab by the main page's TUTORIAL
//  VIDEOS button. The list is tutorials.js; the videos play from the
//  "tutorials" release of the public release repo.
// ─────────────────────────────────────────────────────────────────

const C = { bg:'#040a04', panelBg:'#060e06', panelBg2:'#0a150a', border:'#0d2e0d',
            text:'#00e060', textDim:'#ccddcc', textBright:'#00ff80', amber:'#ffaa00' };

function selectedId() {
  const v = new URLSearchParams(window.location.search).get('tutorials');
  return TUTORIALS.some(t => t.id === v) ? v : TUTORIALS[0]?.id;
}

export default function TutorialsPage() {
  const [id, setId] = useState(selectedId);
  // files that failed to load (not uploaded yet, or offline)
  const [failed, setFailed] = useState({});
  const cur = TUTORIALS.find(t => t.id === id);

  useEffect(() => { document.title = cur ? `${cur.title} · Tutorial Videos` : 'Tutorial Videos'; }, [cur]);
  // Back/forward between videos
  useEffect(() => {
    const onPop = () => setId(selectedId());
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, []);

  const pick = t => {
    if (t.id === id) return;
    window.history.pushState(null, '', `?tutorials=${encodeURIComponent(t.id)}`);
    setId(t.id);
  };

  return (
    <div style={{background:C.bg,color:C.text,fontFamily:"'Share Tech Mono','Courier New',monospace",fontSize:'12px',
                 minHeight:'100vh',display:'flex',flexDirection:'column'}}>
      <div style={{background:C.panelBg,borderBottom:`2px solid ${C.border}`,padding:'8px 14px'}}>
        <div style={{fontFamily:"'Orbitron','Courier New',monospace",fontSize:'15px',fontWeight:900,color:C.textBright,
                     letterSpacing:'0.08em',textShadow:`0 0 12px ${C.textBright}66`}}>▶ TUTORIAL VIDEOS</div>
        <div style={{color:'#88bb88',fontSize:'9px',letterSpacing:'0.2em',marginTop:'1px'}}>
          PORSCHE 951 DME AND KLR — SIMULATION DEBUG CONSOLE</div>
      </div>

      <div style={{flex:1,display:'flex',gap:'12px',padding:'12px',flexWrap:'wrap',alignItems:'flex-start'}}>
        {/* ── The list ── */}
        <div style={{flex:'0 0 300px',maxWidth:'100%',display:'flex',flexDirection:'column',gap:'6px'}}>
          {TUTORIALS.map((t, i) => {
            const on = t.id === id;
            return (
              <button key={t.id} onClick={() => pick(t)}
                style={{textAlign:'left',padding:'8px 10px',cursor:'pointer',fontFamily:'inherit',
                        background:on ? '#0d2e0d' : C.panelBg,border:`1px solid ${on ? C.textBright : C.border}`,
                        color:on ? C.textBright : C.textDim}}>
                <div style={{fontSize:'12px'}}>{i + 1}. {t.title}</div>
                <div style={{fontSize:'10px',color:'#88bb88',marginTop:'3px',lineHeight:1.4}}>{t.about}</div>
                {failed[t.id] && <div style={{fontSize:'10px',color:C.amber,marginTop:'3px'}}>not available yet</div>}
              </button>
            );
          })}
        </div>

        {/* ── The player ── */}
        {cur && (
          <div style={{flex:'1 1 560px',minWidth:0,background:C.panelBg,border:`1px solid ${C.border}`,padding:'10px'}}>
            <div style={{color:C.textBright,fontSize:'14px',marginBottom:'8px'}}>{cur.title}</div>
            {failed[cur.id] ? (
              <div style={{aspectRatio:'16 / 9',background:'#000',display:'flex',alignItems:'center',justifyContent:'center',
                           color:C.amber,padding:'20px',textAlign:'center',lineHeight:1.6}}>
                This video couldn't be loaded. It may not be uploaded yet, or this computer is offline<br/>
                (the videos play from GitHub: {TUTORIAL_REPO}, release "{TUTORIAL_TAG}").
              </div>
            ) : (
              // key: a new element per video, so it starts from the beginning
              <video key={cur.id} src={tutorialUrl(cur)} controls preload="metadata" playsInline
                style={{width:'100%',maxHeight:'75vh',background:'#000',display:'block'}}
                onError={() => setFailed(f => ({ ...f, [cur.id]: true }))} />
            )}
            <div style={{display:'flex',gap:'12px',alignItems:'baseline',marginTop:'8px',color:C.textDim,fontSize:'11px'}}>
              <span style={{flex:1}}>{cur.about}</span>
              <a href={tutorialUrl(cur)} style={{color:'#66ddaa',textDecoration:'none'}}
                title="Download the video (MP4)">DOWNLOAD ↓</a>
            </div>
            {cur.links && (
              <div style={{display:'flex',gap:'18px',flexWrap:'wrap',justifyContent:'center',marginTop:'10px',fontSize:'12px'}}>
                <span style={{color:C.textDim}}>Getting started:</span>
                {cur.links.map(l => {
                  const href = linkHref(l.href);
                  const external = /^https?:/.test(href) && !href.startsWith(window.location.origin);
                  return <a key={l.label} href={href} style={{color:'#66ddaa'}}
                    {...(external ? { target:'_blank', rel:'noopener noreferrer' } : {})}>{l.label}</a>;
                })}
              </div>
            )}
          </div>
        )}
      </div>
      <Footer />
    </div>
  );
}

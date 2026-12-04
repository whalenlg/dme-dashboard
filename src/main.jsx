import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './assets/fonts/fonts.css'
import './index.css'
import App from './App.jsx'
import TutorialsPage from './TutorialsPage.jsx'

// ?tutorials: the TUTORIAL VIDEOS page (the main page's button opens it in a new tab)
const tutorials = new URLSearchParams(window.location.search).has('tutorials')

// Development build only (npm run dev, localhost:5173): React 19.2 records
// its Performance Tracks with performance.measure(), and the browser keeps
// every entry until it is cleared. A live run re-renders the charts several
// times a second, which adds ~2000 entries a second; over a long run with
// pop-out windows open they filled the tab's memory until Chrome killed it
// ("Aw, Snap!", error code 5). Clearing them often keeps that flat; the
// DevTools Performance panel records from its own trace, so it still shows
// the tracks. The production build (npm run build) has none of this.
if (import.meta.env.DEV && typeof performance?.clearMeasures === 'function')
  setInterval(() => performance.clearMeasures(), 2000)

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {tutorials ? <TutorialsPage /> : <App />}
  </StrictMode>,
)

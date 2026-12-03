import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './assets/fonts/fonts.css'
import './index.css'
import App from './App.jsx'
import TutorialsPage from './TutorialsPage.jsx'

// ?tutorials: the TUTORIAL VIDEOS page (the main page's button opens it in a new tab)
const tutorials = new URLSearchParams(window.location.search).has('tutorials')

createRoot(document.getElementById('root')).render(
  <StrictMode>
    {tutorials ? <TutorialsPage /> : <App />}
  </StrictMode>,
)

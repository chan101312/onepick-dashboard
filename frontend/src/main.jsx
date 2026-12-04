import './apiAuth.js' // 🔐 /api 요청에 X-API-Key 자동 첨부 — 다른 모듈보다 먼저 fetch를 감싸야 해서 맨 위
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { ThemeProvider } from './ThemeContext.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <ThemeProvider>
      <App />
    </ThemeProvider>
  </StrictMode>,
)

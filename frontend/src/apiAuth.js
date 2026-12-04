// 🔐 백엔드 API 키 — /api/* 요청에 X-API-Key 헤더를 자동으로 붙인다 (server.py require_api_key).
//
// 키를 번들(코드)에 넣지 않는 이유: onepickfood.vercel.app은 로그인 없이 열리는 공개 사이트라
// 번들에 넣으면 누구나 JS에서 키를 읽을 수 있다. 그래서 처음 한 번 직접 입력받아 이 브라우저
// (localStorage)에만 저장한다. 키가 틀리거나 바뀌어 서버가 401을 주면 다시 입력받는다.
//
// fetch 호출이 26개 파일에 80여 곳이라 하나하나 고치지 않고, API_BASE로 가는 fetch만 여기서 감싼다.
import { API_BASE } from './apiBase';

const STORAGE_KEY = 'onepick_api_key';
let prompting = false;

function readKey() {
  try { return localStorage.getItem(STORAGE_KEY) || ''; } catch { return ''; }
}

function askForKey(message) {
  if (prompting) return;
  prompting = true;
  const entered = window.prompt(message, '');
  if (entered && entered.trim()) {
    try { localStorage.setItem(STORAGE_KEY, entered.trim()); } catch { /* 저장 불가(시크릿 창 등) */ }
    window.location.reload();
    return;
  }
  prompting = false;
}

function isApiRequest(input) {
  const url = typeof input === 'string' ? input : (input && input.url) || String(input);
  return url.startsWith(API_BASE);
}

const originalFetch = window.fetch.bind(window);

window.fetch = async (input, init = {}) => {
  if (!isApiRequest(input)) return originalFetch(input, init);

  const headers = new Headers(init.headers || (input instanceof Request ? input.headers : undefined));
  const key = readKey();
  if (key) headers.set('X-API-Key', key);

  const res = await originalFetch(input, { ...init, headers });
  if (res.status === 401) {
    askForKey(key
      ? 'API 키가 올바르지 않습니다. 새 키를 입력하세요.'
      : '대시보드 API 키를 입력하세요. (처음 한 번만 — 이 브라우저에 저장됩니다)');
  }
  return res;
};

// Loop 习惯门户: Cognito login (authorization code + PKCE), sync with POST /sync, hash routing.
import { Store } from './store.js';
import { app, loadPrefs, rebuildModels } from './state.js';
import { h, icon, colorOf, relTime } from './util.js';
import { renderList, addHabit, setReorder } from './list.js';
import { renderEdit } from './edit.js';
import { renderDetail } from './detail.js';
import { renderSummary } from './summary.js';
import { renderAi } from './ai.js';
import { renderDevices } from './devices.js';
import { renderSettings, sortFilterMenu } from './settings.js';

const $ = (id) => document.getElementById(id);
const REDIRECT = `${location.origin}/`;
const TOKENS = 'loop.tokens';
const SYNC_EVERY_MS = 30000;

let cfg;
let tokens = JSON.parse(localStorage.getItem(TOKENS) || 'null');

// ---------------------------------------------------------------- login (same pattern as my-portals)
const b64url = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const randomString = () => b64url(crypto.getRandomValues(new Uint8Array(32)));

async function login() {
  const verifier = randomString();
  const state = randomString();
  sessionStorage.setItem('loop.pkce', JSON.stringify({ verifier, state, hash: location.hash }));
  const challenge = b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const q = new URLSearchParams({
    response_type: 'code', client_id: cfg.clientId, redirect_uri: REDIRECT,
    scope: 'openid email', state, code_challenge: challenge, code_challenge_method: 'S256',
  });
  location.assign(`${cfg.cognitoDomain}/oauth2/authorize?${q}`);
}

function logout() {
  localStorage.removeItem(TOKENS);
  const q = new URLSearchParams({ client_id: cfg.clientId, logout_uri: REDIRECT });
  location.assign(`${cfg.cognitoDomain}/logout?${q}`);
}

async function tokenRequest(params) {
  const r = await fetch(`${cfg.cognitoDomain}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: cfg.clientId, ...params }),
  });
  if (!r.ok) throw new Error('登录已失效');
  const t = await r.json();
  return { access: t.access_token, refresh: t.refresh_token || (tokens && tokens.refresh), exp: Date.now() + (t.expires_in - 60) * 1000 };
}

function saveTokens(t) {
  tokens = t;
  localStorage.setItem(TOKENS, JSON.stringify(t));
}

async function handleCallback() {
  const q = new URLSearchParams(location.search);
  if (!q.has('code')) return;
  const saved = JSON.parse(sessionStorage.getItem('loop.pkce') || 'null');
  sessionStorage.removeItem('loop.pkce');
  history.replaceState(null, '', `/${saved && saved.hash ? saved.hash : ''}`);
  if (!saved || saved.state !== q.get('state')) return;
  saveTokens(await tokenRequest({ grant_type: 'authorization_code', code: q.get('code'), redirect_uri: REDIRECT, code_verifier: saved.verifier }));
}

let refreshing = null;
async function accessToken() {
  if (!tokens) return null;
  if (Date.now() < tokens.exp) return tokens.access;
  if (!refreshing) {
    refreshing = tokenRequest({ grant_type: 'refresh_token', refresh_token: tokens.refresh })
      .then((t) => { saveTokens(t); return t.access; })
      .catch(() => { if (navigator.onLine) { localStorage.removeItem(TOKENS); tokens = null; } return null; })
      .finally(() => { refreshing = null; });
  }
  return refreshing;
}

function userOf(token) {
  try {
    const p = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return p.username || p['cognito:username'] || p.sub;
  } catch { return null; }
}

class AuthError extends Error {}

async function api(method, path, body) {
  const token = await accessToken();
  if (!token) throw new AuthError('请重新登录');
  const r = await fetch(cfg.apiUrl + path, {
    method,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401) { localStorage.removeItem(TOKENS); tokens = null; throw new AuthError('请重新登录'); }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || data.message || `请求失败（${r.status}）`);
  return data;
}

// ---------------------------------------------------------------- sync
let syncState = 'idle';   // idle | syncing | error | offline
let syncError = '';
let syncDebounce = null;

async function syncNow() {
  if (!app.store) return;
  syncState = 'syncing';
  renderStatus();
  try {
    await app.store.sync();
    syncState = 'idle';
    syncError = '';
  } catch (e) {
    if (e instanceof AuthError) { showLogin(); return; }
    syncState = navigator.onLine ? 'error' : 'offline';
    syncError = e.message;
  }
  renderStatus();
}

function scheduleSync(delay = 600) {
  clearTimeout(syncDebounce);
  syncDebounce = setTimeout(syncNow, delay);
}

function renderStatus() {
  const el = $('sync-status');
  if (!el || !app.store) return;
  const pending = app.store.pending.size;
  let text;
  let cls = 'ok';
  if (syncState === 'syncing') { text = '同步中…'; cls = 'busy'; }
  else if (syncState === 'offline') { text = `离线${pending ? `，${pending} 条待上传` : ''}`; cls = 'warn'; }
  else if (syncState === 'error') { text = `同步失败${pending ? `，${pending} 条待上传` : ''}`; cls = 'warn'; }
  else if (pending) { text = `${pending} 条待上传`; cls = 'busy'; }
  else text = `已同步 · ${relTime(app.store.lastSync)}`;
  el.textContent = text;
  el.className = `sync-status ${cls}`;
  el.title = syncError || '点击立即同步';
}

// ---------------------------------------------------------------- app bar
function setTitle(text, color, tools = [], menu = []) {
  const bar = $('appbar');
  bar.style.background = color || '';
  bar.classList.toggle('colored', !!color);
  $('title').textContent = text;
  document.title = text === '习惯' ? 'Loop 习惯' : `${text} · Loop 习惯`;
  const t = $('tools');
  t.replaceChildren(...tools);
  if (menu.length) t.append(menuButton(menu));
}

function menuButton(items) {
  const btn = h('button', { type: 'button', class: 'icon-btn', 'aria-label': '更多', 'aria-haspopup': 'menu', title: '更多' }, icon('more'));
  btn.addEventListener('click', () => {
    const dlg = h('dialog', { class: 'dlg menu-dlg' }, items.map(([label, fn]) => h('button', {
      type: 'button', class: 'menu-item', text: label, onclick: () => { dlg.close(); fn(); },
    })));
    dlg.addEventListener('close', () => dlg.remove());
    dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });
    document.body.append(dlg);
    dlg.showModal();
  });
  return btn;
}

// ---------------------------------------------------------------- routing
let currentUser = null;

function route() {
  if (!app.store) return;
  const root = $('main');
  const hash = location.hash || '#/';
  const parts = hash.slice(2).split('/');
  $('back').hidden = hash === '#/' || hash === '#';
  document.body.dataset.view = parts[0] || 'list';
  // Don't re-render a form the user is typing in when background sync lands.
  const rerender = () => route();
  switch (parts[0]) {
    case 'habit':
      renderDetail(root, parts[1], setTitle, rerender);
      break;
    case 'edit':
      renderEdit(root, parts[1], 0, setTitle);
      break;
    case 'new':
      renderEdit(root, null, Number(parts[1]) === 1 ? 1 : 0, setTitle);
      break;
    case 'ai':
      renderAi(root, setTitle, api);
      break;
    case 'summary':
      renderSummary(root, setTitle, rerender);
      break;
    case 'devices':
      setTitle('连接手机', null);
      renderDevices(root, api);
      break;
    case 'settings':
      setTitle('设置', null);
      renderSettings(root, { logout, resetCache, user: currentUser });
      break;
    default:
      setTitle('习惯', null, [
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '每周总览', title: '每周总览', onclick: () => { location.hash = '#/summary'; } }, icon('chart')),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '添加新习惯', title: '添加新习惯', onclick: addHabit }, icon('plus')),
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': '排序和筛选', title: '排序和筛选', onclick: () => sortFilterMenu(rerender, () => { setReorder(true); rerender(); }) }, icon('filter')),
      ], [
        ['每周总览', () => { location.hash = '#/summary'; }],
        ['连接手机', () => { location.hash = '#/devices'; }],
        ['设置', () => { location.hash = '#/settings'; }],
        ['立即同步', () => syncNow()],
      ]);
      renderList(root, rerender);
      root.append(h('a', { class: 'ai-fab', href: '#/ai', 'aria-label': 'AI 记录' }, icon('mic'), h('span', { text: 'AI 记录' })));
  }
  renderStatus();
}

const FORM_VIEWS = ['edit', 'new', 'devices', 'settings', 'ai'];

/** Re-render after data changed, unless the user is filling in a form. */
function refresh() {
  if (FORM_VIEWS.includes(document.body.dataset.view)) { renderStatus(); return; }
  const sx = window.scrollX;
  const sy = window.scrollY;
  route();
  window.scrollTo(sx, sy);
}

function onStoreChange(info) {
  if (info.remote) { rebuildModels(); refresh(); }
  renderStatus();
}

function resetCache() {
  localStorage.removeItem(app.store.storageKey);
  location.reload();
}

// ---------------------------------------------------------------- start
function showLogin() {
  $('loading-view').hidden = true;
  $('app-view').hidden = true;
  $('login-view').hidden = false;
}

async function start() {
  try {
    cfg = await (await fetch('/config.json', { cache: 'no-store' })).json();
  } catch {
    $('loading-view').textContent = '加载配置失败，请刷新重试。';
    return;
  }
  $('login').addEventListener('click', login);
  try { await handleCallback(); } catch { /* fall through to login */ }
  const token = await accessToken();
  if (!token) { showLogin(); return; }
  currentUser = userOf(token);
  loadPrefs();
  app.store = new Store({
    post: (body) => api('POST', '/sync', body),
    storage: localStorage,
    storageKey: `loop.store.${currentUser}`,
    client: 'web',
  });
  app.onSyncNeeded = () => { refresh(); scheduleSync(); };
  app.store.onChange(onStoreChange);
  rebuildModels();
  $('loading-view').hidden = true;
  $('login-view').hidden = true;
  $('app-view').hidden = false;
  $('back').addEventListener('click', () => {
    const [view, id] = location.hash.slice(2).split('/');
    location.hash = view === 'edit' && id ? `#/habit/${id}` : '#/';
  });
  $('sync-status').addEventListener('click', () => syncNow());
  window.addEventListener('hashchange', () => { window.scrollTo(0, 0); route(); });
  let lastWidth = window.innerWidth;
  window.addEventListener('resize', () => {
    if (Math.abs(window.innerWidth - lastWidth) < 30) return;
    lastWidth = window.innerWidth;
    if (document.body.dataset.view === 'list') route();
  });
  window.addEventListener('focus', () => syncNow());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      const before = app.today;
      rebuildModels();
      if (app.today !== before && !['edit', 'new'].includes(document.body.dataset.view)) route();
      syncNow();
    }
  });
  window.addEventListener('online', () => syncNow());
  setInterval(() => { if (document.visibilityState === 'visible') syncNow(); }, SYNC_EVERY_MS);
  setInterval(renderStatus, 20000);
  route();
  await syncNow();
}

start();

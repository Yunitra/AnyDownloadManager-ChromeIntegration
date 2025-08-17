// background.js - AnyDownloadManager Chrome Integration

const STATE = { auto: false };
const STORAGE_KEY = 'adm_auto_capture';

function admUrlFor(link) {
  try {
    const u = new URL(link);
    // Pass through; the app validates https only
    return `adm://add?url=${encodeURIComponent(u.toString())}`;
  } catch {
    return null;
  }
}

async function getAutoCapture() {
  const { [STORAGE_KEY]: v } = await chrome.storage.local.get(STORAGE_KEY);
  return Boolean(v);
}

async function setAutoCapture(v) {
  await chrome.storage.local.set({ [STORAGE_KEY]: Boolean(v) });
  STATE.auto = Boolean(v);
  await updateAction();
}

async function updateAction() {
  const on = STATE.auto;
  await chrome.action.setBadgeText({ text: on ? 'ON' : 'OFF' });
  await chrome.action.setBadgeBackgroundColor({ color: on ? '#22c55e' : '#9ca3af' });
  await chrome.action.setTitle({ title: on ? 'ADM: Auto-capture ON' : 'ADM: Auto-capture OFF' });
}

async function resolveFinalUrl(link) {
  // Try HEAD first; if not allowed, fall back to GET with Range 0-0 to minimize data
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const r = await fetch(link, {
      method: 'HEAD',
      redirect: 'follow',
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (r && r.url) return r.url;
  } catch {}
  // Fallback: GET 1 byte
  try {
    const controller2 = new AbortController();
    const timeout2 = setTimeout(() => controller2.abort(), 12000);
    const r2 = await fetch(link, {
      method: 'GET',
      headers: { 'Range': 'bytes=0-0' },
      redirect: 'follow',
      credentials: 'include',
      cache: 'no-store',
      signal: controller2.signal,
    });
    clearTimeout(timeout2);
    if (r2 && r2.url) return r2.url;
  } catch {}
  return link;
}

async function sendToApp(link) {
  const finalUrl = await resolveFinalUrl(link);
  // Prefer localhost bridge (no Chrome prompt). Fallback to custom scheme.
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 2500);
    const res = await fetch('http://127.0.0.1:47891/add', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: finalUrl }),
      signal: controller.signal,
    });
    clearTimeout(timeout);
    if (res && res.ok) return;
  } catch {}

  const url = admUrlFor(finalUrl);
  if (!url) return;
  try {
    await chrome.tabs.create({ url, active: false });
  } catch (e) {
    console.warn('Failed to signal ADM (both bridge and scheme)', e);
  }
}

chrome.runtime.onInstalled.addListener(async () => {
  // Restore state
  STATE.auto = await getAutoCapture();
  await updateAction();

  // Context menus
  try {
    chrome.contextMenus.removeAll(() => {
      chrome.contextMenus.create({ id: 'adm-send-link', title: '使用 Any Download Manager 下载此链接', contexts: ['link'] });
      chrome.contextMenus.create({ id: 'adm-toggle-auto', title: STATE.auto ? '关闭自动捕获下载' : '开启自动捕获下载', contexts: ['action'] });
    });
  } catch {}
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId === 'adm-send-link' && info.linkUrl) {
    await sendToApp(info.linkUrl);
  } else if (info.menuItemId === 'adm-toggle-auto') {
    await setAutoCapture(!(await getAutoCapture()));
  }
});

chrome.action.onClicked.addListener(async () => {
  await setAutoCapture(!(await getAutoCapture()));
});

// Auto-capture: cancel browser downloads and send to ADM instead
chrome.downloads.onCreated.addListener(async (item) => {
  try {
    const auto = await getAutoCapture();
    if (!auto) return;
    const url = item && item.url;
    if (!url) return;
    // Ignore blob/data URLs
    if (url.startsWith('blob:') || url.startsWith('data:')) return;
    // Only http/https
    if (!url.startsWith('http://') && !url.startsWith('https://')) return;

    // Cancel browser download and forward
    await chrome.downloads.cancel(item.id);
    await sendToApp(url);
  } catch (e) {
    console.warn('ADM auto-capture failed', e);
  }
});

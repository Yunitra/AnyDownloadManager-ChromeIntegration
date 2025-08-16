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

// Local HTTP bridge settings
const BRIDGE_ORIGIN = 'http://127.0.0.1:21234';
const BRIDGE_PATH = '/add?url=';
const REDIRECT_TTL_MS = 7000; // consider redirects seen in last 7s

// Track recent redirect targets (per tab) with TTL to resolve real file URLs
const recentRedirectByTab = new Map(); // tabId -> { url, at }

function trackRedirect(tabId, url) {
  if (!url) return;
  const at = Date.now();
  if (Number.isInteger(tabId) && tabId >= 0) {
    recentRedirectByTab.set(tabId, { url, at });
  }
}

try {
  chrome.webRequest.onBeforeRedirect.addListener(
    (details) => {
      trackRedirect(details.tabId, details.redirectUrl);
    },
    { urls: ['<all_urls>'] },
    []
  );
} catch (e) {
  console.warn('webRequest redirect tracking unavailable', e);
}

async function sendToBridge(link) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 1200);
  try {
    await fetch(`${BRIDGE_ORIGIN}${BRIDGE_PATH}${encodeURIComponent(link)}`, {
      method: 'GET',
      mode: 'no-cors',
      cache: 'no-store',
      signal: controller.signal,
    });
    clearTimeout(timer);
    return true;
  } catch {
    clearTimeout(timer);
    return false;
  }
}

async function openAdm(link, contextTabId) {
  let candidate = link;
  // Prefer a very recent redirect for the same tab
  if (Number.isInteger(contextTabId)) {
    const entry = recentRedirectByTab.get(contextTabId);
    if (entry && Date.now() - entry.at <= REDIRECT_TTL_MS) {
      candidate = entry.url;
    }
  }

  // First try the localhost bridge (no blank tab, no prompt)
  const ok = await sendToBridge(candidate);
  if (ok) return;

  // Fallback to deep link (may show external protocol prompt)
  const url = admUrlFor(candidate);
  if (!url) return;
  try {
    await chrome.tabs.create({ url, active: false });
  } catch (e) {
    console.warn('Failed to open ADM deep link', e);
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
    await openAdm(info.linkUrl, tab?.id);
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
    // Try to use the tab that initiated the download
    const tabId = typeof item.tabId === 'number' ? item.tabId : undefined;
    await openAdm(url, tabId);
  } catch (e) {
    console.warn('ADM auto-capture failed', e);
  }
});

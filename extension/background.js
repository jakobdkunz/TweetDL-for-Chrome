// ---- Add to Photos ----
// With "Add to Photos" on, every file this extension downloads is handed to the TweetDL
// Photos helper (photos-helper/) once Chrome has finished writing it. The helper adds it to
// Photos and only then moves the download to the Trash. Done here rather than in the page
// that started the download, so it still happens if the popup closes first.

import { loadDefaults } from './settings.js';
import { waitForDownload } from './util.js';

const HOST = 'com.tweetgif.photos';
const handled = new Map(); // download id -> Promise<result>

async function photosOn() {
  return !!(await loadDefaults()).toPhotos;
}

async function sendToPhotos(id) {
  const item = await waitForDownload(id);
  if (!item || item.byExtensionId !== chrome.runtime.id) return { skipped: true };
  if (!(await photosOn())) return { skipped: true };
  if (item.state !== 'complete' || !item.exists) return { ok: false, error: "The download didn't finish, so nothing went to Photos." };
  try {
    return await chrome.runtime.sendNativeMessage(HOST, { action: 'import', path: item.filename });
  } catch (e) {
    // No helper installed (not a Mac, or not set up): the setting just does nothing.
    if (/not found/i.test(e.message)) return { skipped: true, missing: true };
    return { ok: false, error: `The Photos helper didn't answer (${e.message}). The file is in Downloads.` };
  }
}

function toPhotos(id) {
  if (!handled.has(id)) {
    handled.set(id, sendToPhotos(id));
    setTimeout(() => handled.delete(id), 30 * 60 * 1000);
  }
  return handled.get(id);
}

// Every download this extension makes, including ones whose page is already gone.
chrome.downloads.onChanged.addListener((d) => {
  if (d.state && d.state.current === 'complete') toPhotos(d.id);
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id) return false;
  if (msg.type === 'whoami') {
    sendResponse({ tabId: sender.tab && sender.tab.id });
    return false;
  }
  if (msg.type === 'openPopup') {
    // Chrome only lets extensions open their own popup in some situations; the
    // content script falls back to an in-page panel when this fails.
    if (!chrome.action.openPopup) { sendResponse({ ok: false }); return false; }
    chrome.action.openPopup({ windowId: sender.tab.windowId })
      .then(() => sendResponse({ ok: true }), (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type === 'toPhotos') {
    // Result of the Photos step for a download (waits for it to finish first).
    toPhotos(msg.id).then(sendResponse, (e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  if (msg.type === 'photosHelper') {
    chrome.runtime.sendNativeMessage(HOST, { action: 'ping' })
      .then(sendResponse, (e) => sendResponse({ ok: false, missing: /not found/i.test(e.message), error: e.message }));
    return true;
  }
  return false;
});

// Screenshots a tweet (scrolling and stitching if it's taller than the window).

import { pagePrepare, pageScrollTo, pageRestore } from './page-scripts.js';
import { closeSegments } from './util.js';

export async function exec(tabId, func, args = []) {
  const [res] = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  const out = res && res.result;
  if (!out) throw new Error('No response from the page. Try reloading the tab.');
  if (out.error) throw new Error(out.error);
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// preferTarget: use the tweet whose share menu was clicked. plain: leave the media
// alone (a normal screenshot) instead of cutting it out for compositing.
export async function captureTweet(tab, { preferTarget = false, plain = false } = {}) {
  const info = await exec(tab.id, pagePrepare, [{ preferTarget, plain }]);
  const segments = [];
  try {
    const H = info.height;
    let covered = 0, lastShot = 0;
    while (covered < H - 0.5) {
      const view = await exec(tab.id, pageScrollTo, [covered]);
      const visTop = Math.max(0, view.top), visBot = Math.min(view.vh, view.top + view.height);
      const to = Math.min(H, visBot - view.top);
      if (visBot <= visTop || to <= covered + 0.5) throw new Error("Couldn't get the whole tweet on screen.");
      // Chrome allows ~2 captureVisibleTab calls per second.
      const wait = 600 - (Date.now() - lastShot);
      if (wait > 0) await sleep(wait);
      // captureVisibleTab grabs whatever tab is showing, so make sure it's still ours.
      if (!(await chrome.tabs.get(tab.id)).active) throw new Error('Switched tabs mid-capture. Try again.');
      const url = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
      lastShot = Date.now();
      const bitmap = await createImageBitmap(await (await fetch(url)).blob());
      segments.push({ bitmap, view, from: covered, to });
      covered = to;
    }
  } catch (e) {
    closeSegments(segments);
    throw e;
  } finally {
    await exec(tab.id, pageRestore).catch(() => {});
  }
  const s = segments[0];
  return { info, segments, maxScale: s.bitmap.width / s.view.vw };
}

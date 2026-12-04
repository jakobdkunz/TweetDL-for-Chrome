// Small helpers shared by the popup, the share-menu jobs and the background page.

export const formatBytes = (n) => (n > 1e6 ? `${(n / 1e6).toFixed(2)} MB` : `${Math.round(n / 1e3)} KB`);

export const abortError = () => new DOMException('Cancelled', 'AbortError');
export const isAbort = (e) => e && e.name === 'AbortError';

// Download name for a post's file: tweet-<id>[-n].<ext>. The Photos helper only accepts
// names of this shape (photos-helper/main.swift), and reads the post ID back out of them for
// the caption, so every download goes through here.
export const tweetFilename = (tweetId, ext, n = 0) => `tweet-${tweetId || `unknown-${Date.now()}`}${n ? `-${n}` : ''}.${ext}`;

// The download item once Chrome is done with it (complete or interrupted), or null if
// it was removed from the list first.
export function waitForDownload(id) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (item) => {
      if (settled) return;
      settled = true;
      chrome.downloads.onChanged.removeListener(onChange);
      chrome.downloads.onErased.removeListener(onErased);
      resolve(item);
    };
    const check = async () => {
      const [item] = await chrome.downloads.search({ id });
      if (!item || item.state !== 'in_progress') finish(item || null);
    };
    const onChange = (d) => { if (d.id === id && d.state) check(); };
    const onErased = (erased) => { if (erased === id) finish(null); };
    chrome.downloads.onChanged.addListener(onChange);
    chrome.downloads.onErased.addListener(onErased);
    check();
  });
}

// Waits for the background page to send these downloads to Photos (when that's on) and
// sums it up: { note, warn }. Gives up after 11 minutes (the helper's own limit is 10).
export async function photosOutcome(ids) {
  const timeout = new Promise((r) => setTimeout(() => r({ ok: false, error: 'Photos took too long. The file is in Downloads.' }), 11 * 60 * 1000));
  const results = await Promise.all(ids.map((id) =>
    Promise.race([chrome.runtime.sendMessage({ type: 'toPhotos', id }), timeout])));
  const bad = results.find((r) => !r || (!r.skipped && (!r.ok || !r.trashed)));
  if (bad) return { note: (bad && bad.error) || 'Photos step failed. The file is in Downloads.', warn: true };
  if (!results.some((r) => r.imported)) return { note: '', warn: false };
  // The caption is a nice-to-have: mention it if it didn't work, but the save still succeeded.
  const uncaptioned = results.find((r) => r.imported && r.captioned === false);
  return { note: uncaptioned ? `Added to Photos, without the caption: ${uncaptioned.captionError || 'unknown error'}` : 'Added to Photos', warn: false };
}

// Closes the bitmaps of decoded clips ({ frames: [{ bitmap }] }) and screenshot segments.
export function closeClips(clips) {
  for (const c of clips || []) for (const f of c.frames) f.bitmap.close();
}
export function closeSegments(segments) {
  for (const s of segments || []) s.bitmap.close();
}

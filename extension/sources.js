// Finds the actual mp4 files behind a tweet's GIFs and videos.

const isMp4 = (u) => /^https:\/\/video\.twimg\.com\/.+\.mp4(\?|$)/.test(u || '');
const isGifUrl = (u) => /\/tweet_video\//.test(u || '');

// What X's own web app already loaded for this post (see page-hook.js). Works for
// private and age-restricted posts too. Null if the page doesn't have it.
export async function clientMedia(tabId, id) {
  try {
    // Normally already running from document_start; this covers tabs opened before
    // the extension was installed or reloaded (then only X's React props are available).
    await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', files: ['page-hook.js'] });
    const [res] = await chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN', args: [String(id)],
      func: (tweetId) => (window.__tweetgifLookup ? window.__tweetgifLookup(tweetId) : null),
    });
    return (res && res.result) || null;
  } catch {
    return null;
  }
}

// Twitter's public embed endpoint: every video/GIF in the tweet with its mp4 variants.
// Fallback only: it doesn't serve private or age-restricted posts.
export async function syndicationMedia(id) {
  const token = ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '');
  const res = await fetch(`https://cdn.syndication.twimg.com/tweet-result?id=${id}&token=${token}`);
  if (!res.ok) throw new Error(`tweet lookup failed (${res.status})`);
  const json = await res.json();
  const all = [...(json.mediaDetails || []), ...((json.quoted_tweet && json.quoted_tweet.mediaDetails) || [])];
  return all
    .filter((m) => m.video_info)
    .map((m) => ({
      kind: m.type === 'animated_gif' ? 'gif' : 'video',
      url: m.video_info.variants
        .filter((v) => v.content_type === 'video/mp4')
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0]?.url,
    }))
    .filter((m) => m.url);
}

// media: [{ src, gif }] from the page, in order. Returns [{ kind, url }].
// GIFs have one plain mp4 that the page uses directly. Videos play through a blob:
// stream on the page, so their files come from X's own data for the post, or failing
// that the public embed endpoint (best quality first either way).
export async function resolveSources(media, tweetId, tabId) {
  let client, synd = null, syndError = null;
  const fromClient = async () => {
    if (client === undefined) client = tweetId && tabId != null ? await clientMedia(tabId, tweetId) : null;
    return client;
  };
  const fromSyndication = async () => {
    if (synd || syndError) return synd;
    if (!tweetId) { syndError = new Error("couldn't tell which tweet this is"); return null; }
    try { synd = await syndicationMedia(tweetId); } catch (e) { syndError = e; }
    return synd;
  };
  const out = [];
  for (const [i, m] of media.entries()) {
    if (isMp4(m.src) && (m.gif || isGifUrl(m.src))) { out.push({ kind: 'gif', url: m.src }); continue; }
    const mine = await fromClient();
    if (mine && mine[i]) { out.push(mine[i]); continue; }
    const list = await fromSyndication();
    if (list && list[i]) { out.push(list[i]); continue; }
    if (isMp4(m.src)) { out.push({ kind: isGifUrl(m.src) ? 'gif' : 'video', url: m.src }); continue; }
    throw new Error(`Couldn't find the video file${syndError ? ` (${syndError.message})` : ''}.`);
  }
  return out;
}

export async function fetchBuffer(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status})`);
  return res.arrayBuffer();
}

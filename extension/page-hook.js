// Runs in x.com's own page context (world: MAIN) from document_start. X's web app
// already has every post's video files: its API responses list all the mp4 versions,
// including for private and age-restricted posts the public embed API won't show.
// This keeps a copy of that as responses arrive, and can also dig it out of X's
// React props for posts that loaded before we started listening.
(() => {
  if (window.__tweetgifLookup) return;

  const posts = new Map(); // tweet id -> { media: [{ kind, variants }], quoted: id | null }
  const LIMIT = 5000;

  // Remember every post object (legacy shape: id_str + extended_entities) in a parsed
  // API response or props tree.
  function collect(root, maxNodes = 200000) {
    const seen = new Set();
    const stack = [[root, 0]];
    let n = 0;
    while (stack.length && n++ < maxNodes) {
      const [o, depth] = stack.pop();
      if (!o || typeof o !== 'object' || seen.has(o) || depth > 40) continue;
      seen.add(o);
      if (o instanceof Node || o === window) continue;
      const media = o.extended_entities && o.extended_entities.media;
      const id = o.id_str || o.rest_id;
      if (Array.isArray(media) && id) {
        const list = media.filter((m) => m && m.video_info && Array.isArray(m.video_info.variants))
          .map((m) => ({ kind: m.type === 'animated_gif' ? 'gif' : 'video', variants: m.video_info.variants }));
        const quoted = o.quoted_status_id_str || (o.quoted_status && o.quoted_status.id_str) || null;
        posts.delete(id);
        posts.set(String(id), { media: list, quoted });
        if (posts.size > LIMIT) posts.delete(posts.keys().next().value);
      }
      for (const k in o) {
        // React internals that lead everywhere but never to post data.
        if (k === '_owner' || k === 'return' || k === 'child' || k === 'sibling' || k === 'stateNode' || k === 'alternate' || k === '_store') continue;
        let v;
        try { v = o[k]; } catch { continue; }
        if (v && typeof v === 'object') stack.push([v, depth + 1]);
      }
    }
  }

  const scanText = (text) => {
    if (typeof text !== 'string' || !text.includes('"video_info"')) return;
    try { collect(JSON.parse(text)); } catch {}
  };
  const isApi = (url) => /\/i\/api\/|\/graphql\/|api\.(x|twitter)\.com/.test(String(url || ''));

  const open = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    if (isApi(url)) {
      this.addEventListener('load', () => {
        try {
          if (this.responseType === '' || this.responseType === 'text') scanText(this.responseText);
          else if (this.responseType === 'json' && this.response) collect(this.response);
        } catch {}
      });
    }
    return open.call(this, method, url, ...rest);
  };

  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const p = origFetch.apply(this, arguments);
    const url = typeof input === 'string' ? input : input && input.url;
    if (isApi(url)) {
      p.then((res) => { res.clone().text().then(scanText, () => {}); }, () => {});
    }
    return p;
  };

  // For posts we didn't see arrive: X's React components get the post as a prop, so
  // walk up from the post's <article> through the component tree.
  function fromReact(id) {
    const arts = [...document.querySelectorAll('article')].filter((a) =>
      a.hasAttribute('data-tweetgif-target') || a.querySelector(`a[href*="/status/${id}"]`));
    for (const art of arts) {
      const key = Object.keys(art).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      for (let f = key && art[key], i = 0; f && i < 80; f = f.return, i++) {
        if (f.memoizedProps) collect(f.memoizedProps, 20000);
        if (posts.has(id)) return;
      }
    }
  }

  // [{ kind, url }] for each video/GIF in the post (then its quoted post), best mp4 each.
  window.__tweetgifLookup = (id) => {
    id = String(id);
    if (!posts.has(id)) fromReact(id);
    const post = posts.get(id);
    if (!post) return null;
    const quoted = post.quoted && posts.get(post.quoted);
    return [...post.media, ...(quoted ? quoted.media : [])].map((m) => ({
      kind: m.kind,
      url: m.variants
        .filter((v) => v.content_type === 'video/mp4')
        .sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))[0]?.url || null,
    })).filter((m) => m.url);
  };
})();

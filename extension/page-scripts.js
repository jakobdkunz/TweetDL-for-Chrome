// These functions are injected into the x.com tab with chrome.scripting.executeScript,
// so each one has to be self-contained (no references to anything outside itself).

// Finds the tweet, hides the GIF/video (and anything drawn over it) plus sticky headers,
// scrolls the tweet to the top of the viewport and returns its geometry.
// preferTarget: the tweet whose share menu was used (marked by content.js). The embedded
// panel/job modes always use it; the toolbar popup only if it was marked a moment ago.
// plain: a normal screenshot. Any tweet will do and its media stays as it is.
export async function pagePrepare({ preferTarget = false, plain = false } = {}) {
  try {
    const S = (window.__tweetgif ||= {});
    if (S.restore) { try { S.restore(); } catch {} }

    const near = (a, b) =>
      Math.abs(a.left - b.left) < 1.5 && Math.abs(a.top - b.top) < 1.5 &&
      Math.abs(a.width - b.width) < 1.5 && Math.abs(a.height - b.height) < 1.5;

    // Padding box of the rounded element (inside its border) and the matching inner corner radii.
    const innerBox = (el) => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      const bt = parseFloat(cs.borderTopWidth) || 0, br = parseFloat(cs.borderRightWidth) || 0;
      const bb = parseFloat(cs.borderBottomWidth) || 0, bl = parseFloat(cs.borderLeftWidth) || 0;
      return {
        inner: { left: r.left + bl, top: r.top + bt, width: r.width - bl - br, height: r.height - bt - bb },
        radii: [
          parseFloat(cs.borderTopLeftRadius) - Math.max(bl, bt),
          parseFloat(cs.borderTopRightRadius) - Math.max(br, bt),
          parseFloat(cs.borderBottomRightRadius) - Math.max(br, bb),
          parseFloat(cs.borderBottomLeftRadius) - Math.max(bl, bb),
        ].map((v) => Math.max(0, v || 0)),
      };
    };

    // Videos, plus players that haven't created a <video> yet (autoplay off).
    const mediaIn = (art) => {
      const out = [...art.querySelectorAll('video')];
      for (const p of art.querySelectorAll('[data-testid="videoPlayer"],[data-testid="videoComponent"]')) {
        if (!out.some((m) => m.contains(p) || p.contains(m))) out.push(p);
      }
      return out;
    };

    const urlId = (location.pathname.match(/\/status\/(\d+)/) || [])[1] || null;
    const idOf = (art) => {
      const t = art.querySelector('a[href*="/status/"] time');
      const m = t && t.closest('a').getAttribute('href').match(/\/status\/(\d+)/);
      return m ? m[1] : null;
    };
    const usable = (a) => plain || mediaIn(a).length > 0;
    const arts = [...document.querySelectorAll('article')].filter(usable);
    if (!arts.length) return { error: plain ? "Couldn't find a post on this page." : "Couldn't find a post with a GIF or video on this page." };
    const mid = innerHeight / 2;
    const score = (a) => {
      const r = a.getBoundingClientRect();
      let s = Math.abs((r.top + r.bottom) / 2 - mid);
      if (urlId && idOf(a) === urlId) s -= 1e6;
      if (a.getAttribute('tabindex') === '-1') s -= 1e5;
      return s;
    };
    const marked = document.querySelector('article[data-tweetgif-target]');
    const fresh = marked && Date.now() - Number(marked.getAttribute('data-tweetgif-target')) < 15000;
    const art = marked && usable(marked) && (preferTarget || fresh)
      ? marked
      : arts.sort((a, b) => score(a) - score(b))[0];

    S.art = art;
    S.scrollY0 = scrollY;
    S.marked = [];
    const mark = (el, attr) => { el.setAttribute(attr, ''); S.marked.push([el, attr]); };
    const style = document.createElement('style');
    style.textContent = `
      [data-tweetgif-hide], [data-tweetgif-hide] * { visibility: hidden !important; }
      [data-tweetgif-clear] { background: transparent !important; }
      [data-tweetgif-art] { outline: none !important; }
      [data-tweetgif-ui] { visibility: hidden !important; }
      html { scroll-behavior: auto !important; }`;
    document.documentElement.appendChild(style);
    S.restore = () => {
      style.remove();
      for (const [el, a] of S.marked) el.removeAttribute(a);
      window.scrollTo({ top: S.scrollY0, behavior: 'instant' });
      S.restore = null;
    };
    mark(art, 'data-tweetgif-art');

    // Sticky header, bottom bars, floating buttons: anything that could cover the tweet.
    const ar = art.getBoundingClientRect();
    for (const el of document.body.querySelectorAll('*')) {
      if (el.contains(art) || art.contains(el)) continue;
      const pos = getComputedStyle(el).position;
      if (pos !== 'fixed' && pos !== 'sticky') continue;
      const r = el.getBoundingClientRect();
      if (r.width && r.height && r.right > ar.left && r.left < ar.right) mark(el, 'data-tweetgif-hide');
    }

    // For each GIF: find the rounded box that clips it, and hide the GIF and its overlays
    // so the screenshot just has the tweet with an empty rounded hole.
    const found = [];
    for (const el of plain ? [] : mediaIn(art)) {
      let clipEl = null;
      const between = [];
      for (let p = el.parentElement; p && p !== art; p = p.parentElement) {
        const cs = getComputedStyle(p);
        const clips = cs.overflowX !== 'visible' || cs.overflowY !== 'visible';
        if (clips && parseFloat(cs.borderTopLeftRadius) > 0) { clipEl = p; break; }
        if (clips) between.push(p);
      }
      const er = el.getBoundingClientRect();
      let tile = el;
      for (let p = el.parentElement; p && p !== clipEl && p !== art; p = p.parentElement) {
        if (near(p.getBoundingClientRect(), er)) tile = p; else break;
      }

      // GIFs have a "GIF" badge on them; videos have a time label instead.
      const badgeRoot = clipEl || tile;
      const gif = /\/tweet_video\//.test(el.currentSrc || el.src || '') ||
        [...badgeRoot.querySelectorAll('span, div')].some((x) => !x.childElementCount && x.textContent.trim() === 'GIF');
      if (clipEl) {
        if (near(er, innerBox(clipEl).inner)) {
          // The GIF fills the rounded box, so everything else in it is an overlay.
          for (const c of clipEl.children) mark(c, 'data-tweetgif-hide');
          mark(clipEl, 'data-tweetgif-clear');
        } else {
          // GIF is one tile of a grid or card: hide just that tile.
          mark(tile, 'data-tweetgif-hide');
          for (let p = tile.parentElement; p && p !== clipEl.parentElement; p = p.parentElement) mark(p, 'data-tweetgif-clear');
        }
      } else {
        mark(tile, 'data-tweetgif-hide');
      }
      found.push({ el, between, clipEl, gif });
    }

    window.scrollTo({ top: scrollY + art.getBoundingClientRect().top, behavior: 'instant' });
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    await new Promise((r) => setTimeout(r, 80));

    // Geometry in CSS px relative to the tweet's top-left corner.
    const A = art.getBoundingClientRect();
    const rel = (r) => ({ x: r.left - A.left, y: r.top - A.top, w: r.width, h: r.height });
    const isect = (a, b) => {
      const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
      return { x, y, w: Math.max(0, Math.min(a.x + a.w, b.x + b.w) - x), h: Math.max(0, Math.min(a.y + a.h, b.y + b.h) - y) };
    };
    const media = found.map(({ el, between, clipEl, gif }) => {
      const isVideo = el.tagName === 'VIDEO';
      const rect = rel(el.getBoundingClientRect());
      let visible = rect;
      for (const b of between) visible = isect(visible, rel(b.getBoundingClientRect()));
      let round = null;
      if (clipEl) {
        const { inner, radii } = innerBox(clipEl);
        round = { ...rel(inner), radii };
        visible = isect(visible, round);
      }
      const cs = getComputedStyle(el);
      return {
        src: isVideo ? (el.currentSrc || el.src || el.querySelector('source')?.src || '') : '',
        width: isVideo ? el.videoWidth : 0,
        height: isVideo ? el.videoHeight : 0,
        fit: isVideo ? cs.objectFit : 'cover',
        position: isVideo ? cs.objectPosition : '50% 50%',
        rect, visible, round, gif,
      };
    });

    return {
      tweetId: idOf(art) || urlId,
      width: A.width,
      height: A.height,
      dpr: devicePixelRatio,
      media,
    };
  } catch (err) {
    return { error: String((err && err.stack) || err) };
  }
}

// Scrolls so that `offset` CSS px into the tweet is at the top of the viewport,
// and reports where the tweet ended up.
export async function pageScrollTo(offset) {
  const art = window.__tweetgif && window.__tweetgif.art;
  if (!art || !art.isConnected) return { error: 'The tweet disappeared from the page while capturing.' };
  window.scrollTo({ top: scrollY + art.getBoundingClientRect().top + offset, behavior: 'instant' });
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  await new Promise((r) => setTimeout(r, 80));
  const r = art.getBoundingClientRect();
  return { top: r.top, left: r.left, width: r.width, height: r.height, vw: innerWidth, vh: innerHeight };
}

export function pageRestore() {
  const S = window.__tweetgif;
  if (S && S.restore) S.restore();
  return true;
}

// The tweet's id and media sources without touching the page (for Save GIF/Video).
export function pageTweetMedia(preferTarget = false) {
  try {
    const mediaIn = (art) => {
      const out = [...art.querySelectorAll('video')];
      for (const p of art.querySelectorAll('[data-testid="videoPlayer"],[data-testid="videoComponent"]')) {
        if (!out.some((m) => m.contains(p) || p.contains(m))) out.push(p);
      }
      return out;
    };
    const urlId = (location.pathname.match(/\/status\/(\d+)/) || [])[1] || null;
    const idOf = (art) => {
      const t = art.querySelector('a[href*="/status/"] time');
      const m = t && t.closest('a').getAttribute('href').match(/\/status\/(\d+)/);
      return m ? m[1] : null;
    };
    const marked = document.querySelector('article[data-tweetgif-target]');
    let art = marked && (preferTarget || Date.now() - Number(marked.getAttribute('data-tweetgif-target')) < 15000) ? marked : null;
    if (!art) {
      const mid = innerHeight / 2;
      const score = (a) => {
        const r = a.getBoundingClientRect();
        return Math.abs((r.top + r.bottom) / 2 - mid) - (urlId && idOf(a) === urlId ? 1e6 : 0);
      };
      art = [...document.querySelectorAll('article')].filter((a) => mediaIn(a).length).sort((a, b) => score(a) - score(b))[0];
    }
    if (!art) return { error: "Couldn't find a post with a GIF or video on this page." };
    const media = mediaIn(art).map((el) => {
      const v = el.tagName === 'VIDEO' ? el : el.querySelector('video');
      const src = v ? (v.currentSrc || v.src || v.querySelector('source')?.src || '') : '';
      let box = el;
      for (let i = 0; i < 4 && box.parentElement && box.parentElement !== art; i++) box = box.parentElement;
      const gif = /\/tweet_video\//.test(src) ||
        [...box.querySelectorAll('span, div')].some((x) => !x.childElementCount && x.textContent.trim() === 'GIF');
      return { src, gif };
    });
    return { tweetId: idOf(art) || urlId, media };
  } catch (err) {
    return { error: String((err && err.stack) || err) };
  }
}

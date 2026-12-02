// Runs on x.com. Trims X's share menu down to:
//   Copy link · Quick Capture · Save GIF / Save Video · Screenshot · Options
// (posts without a GIF or video just get Copy link · Screenshot).
(() => {
  if (window.__tweetgifContent) return;
  window.__tweetgifContent = true;

  const EXT_ORIGIN = new URL(chrome.runtime.getURL('')).origin;
  const stroke = 'fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  const ICONS = {
    quick: `<path d="M13 2 4.5 13.5H11L10 22l8.5-11.5H12L13 2z" ${stroke}/>`,
    save: `<path d="M12 3v12M7 10l5 5 5-5M4 20h16" ${stroke}/>`,
    screenshot: `<path d="M4 8a2 2 0 0 1 2-2h2l1.5-2h5L16 6h2a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z" ${stroke}/><circle cx="12" cy="13" r="3.5" ${stroke}/>`,
    options: `<path d="M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12" ${stroke}/><circle cx="16" cy="6" r="2" ${stroke}/><circle cx="10" cy="12" r="2" ${stroke}/><circle cx="18" cy="18" r="2" ${stroke}/>`,
  };

  const style = document.createElement('style');
  style.textContent = `
    [role="menu"][data-tweetgif] [role="menuitem"]:not([data-tweetgif-item]):not([data-tweetgif-keep]) { display: none !important; }
    [data-tweetgif-item] { cursor: pointer; }
    [data-tweetgif-item]:hover { background-color: rgba(127, 127, 127, 0.12) !important; }
    .tweetgif-toast { position: fixed; left: 50%; bottom: 28px; transform: translateX(-50%); z-index: 2147483647;
      background: rgb(29, 155, 240); color: #fff; font: 600 15px/1.3 -apple-system, system-ui, sans-serif;
      padding: 10px 16px; border-radius: 999px; box-shadow: 0 4px 16px rgba(0,0,0,.3); pointer-events: none; white-space: nowrap; }
    .tweetgif-toast.error { background: rgb(244, 33, 46); }
    .tweetgif-panel { position: fixed; top: 64px; right: 24px; z-index: 2147483647; width: 364px;
      border-radius: 16px; overflow: hidden; box-shadow: 0 8px 32px rgba(0,0,0,.35); background: #15202b; }
    .tweetgif-panel iframe { display: block; width: 100%; height: 240px; border: 0; }
    .tweetgif-panel button { position: absolute; top: 6px; right: 6px; width: 28px; height: 28px; border: 0;
      border-radius: 50%; background: rgba(0,0,0,.45); color: #fff; font-size: 16px; line-height: 28px; cursor: pointer; }`;
  document.documentElement.appendChild(style);

  // Remember which tweet the user last clicked in, so we know whose share menu opened.
  let lastArticle = null, lastAt = 0;
  const track = (e) => {
    const a = e.target.closest && e.target.closest('article');
    if (a) { lastArticle = a; lastAt = Date.now(); }
  };
  document.addEventListener('pointerdown', track, true);
  document.addEventListener('click', track, true);

  // 'gif', 'video' or 'none'. Only decides the menu label; the real answer comes from
  // the media files when a job runs.
  const leafTexts = (root) => [...root.querySelectorAll('span, div')].filter((e) => !e.childElementCount).map((e) => e.textContent.trim());
  function kindOf(art) {
    const players = [...art.querySelectorAll('video, [data-testid="videoPlayer"], [data-testid="videoComponent"]')];
    if (!players.length) return 'none';
    const srcs = [...art.querySelectorAll('video')].map((v) => v.currentSrc || v.src || '');
    // Videos show a time label like 0:15; GIFs show a "GIF" badge.
    const timeLabel = players.some((p) => leafTexts(p).some((t) => /^\d{1,2}(:\d{2}){1,2}$/.test(t)));
    if (timeLabel || srcs.some((s) => /ext_tw_video|amplify_video/.test(s))) return 'video';
    if (srcs.some((s) => /\/tweet_video\//.test(s)) || leafTexts(art).includes('GIF')) return 'gif';
    return 'video';
  }

  new MutationObserver((muts) => {
    for (const m of muts) {
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        const menu = n.matches('[role="menu"]') ? n : n.querySelector('[role="menu"]');
        if (menu) handleMenu(menu, 0);
      }
    }
  }).observe(document.body, { childList: true, subtree: true });

  const isCopy = (i) => /^copy link$/i.test(i.textContent.trim());

  function handleMenu(menu, tries) {
    if (menu.dataset.tweetgif || !menu.isConnected) return;
    const copy = [...menu.querySelectorAll('[role="menuitem"]')].find(isCopy);
    if (!copy) {
      // Items can render a moment after the menu itself.
      if (tries < 10) setTimeout(() => handleMenu(menu, tries + 1), 50);
      return;
    }
    const art = lastArticle;
    if (!art || !art.isConnected || Date.now() - lastAt > 5000) return;
    const kind = kindOf(art);
    const specs = kind === 'none'
      ? [['Screenshot', ICONS.screenshot, () => runJob(art, 'screenshot', 'Taking screenshot…')]]
      : [
        ['Quick Capture', ICONS.quick, () => runJob(art, 'quick', 'Capturing…')],
        [kind === 'gif' ? 'Save GIF' : 'Save Video', ICONS.save, () => runJob(art, 'save', 'Saving…')],
        ['Screenshot', ICONS.screenshot, () => runJob(art, 'screenshot', 'Taking screenshot…')],
        ['Options', ICONS.options, () => openOptions(art)],
      ];
    // The CSS rule above hides every item except Copy link and ours. X re-renders the
    // menu's items after it opens (new nodes, new order), so keep moving Copy link to
    // the top and our items right after it whenever that happens.
    menu.dataset.tweetgif = '1';
    const ours = specs.map(([label, icon, action]) => makeItem(copy, menu, label, icon, action));
    const enforce = () => {
      const c = [...menu.querySelectorAll('[role="menuitem"]:not([data-tweetgif-item])')].find(isCopy);
      if (!c) return;
      if (!c.hasAttribute('data-tweetgif-keep')) c.setAttribute('data-tweetgif-keep', '');
      const inOrder = ours.every((el, i) => (i === 0 ? c.nextElementSibling : ours[i - 1].nextElementSibling) === el);
      if (!inOrder) c.after(...ours);
    };
    enforce();
    new MutationObserver(enforce).observe(menu, { childList: true, subtree: true });
  }

  // Copy X's own "Copy link" item so ours look native.
  function makeItem(copy, menu, label, icon, action) {
    const item = copy.cloneNode(true);
    item.removeAttribute('data-testid');
    item.removeAttribute('data-tweetgif-keep');
    item.setAttribute('data-tweetgif-item', '');
    const walker = document.createTreeWalker(item, NodeFilter.SHOW_TEXT);
    for (let t = walker.nextNode(); t; t = walker.nextNode()) {
      if (/copy link/i.test(t.nodeValue)) { t.nodeValue = label; break; }
    }
    const svg = item.querySelector('svg');
    if (svg) { svg.setAttribute('viewBox', '0 0 24 24'); svg.innerHTML = icon; }
    item.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      closeMenu(menu);
      action();
    });
    return item;
  }

  function closeMenu(menu) {
    const esc = { key: 'Escape', code: 'Escape', keyCode: 27, which: 27, bubbles: true, cancelable: true };
    menu.dispatchEvent(new KeyboardEvent('keydown', esc));
    document.dispatchEvent(new KeyboardEvent('keydown', esc));
    setTimeout(() => {
      if (!menu.isConnected) return;
      const mask = document.querySelector('[data-testid="mask"]');
      if (mask) mask.click();
      // Last resort: at least get it off the screen.
      if (menu.isConnected) menu.style.visibility = 'hidden';
    }, 120);
  }

  function markTarget(art) {
    for (const a of document.querySelectorAll('[data-tweetgif-target]')) a.removeAttribute('data-tweetgif-target');
    art.setAttribute('data-tweetgif-target', String(Date.now()));
  }

  async function tabId() {
    const res = await chrome.runtime.sendMessage({ type: 'whoami' });
    if (!res || res.tabId == null) throw new Error('no tab id');
    return res.tabId;
  }

  // ---- One-click jobs: a hidden extension frame does the work, a toast shows progress ----
  let busy = false;
  async function runJob(art, job, startText) {
    if (busy) { const t = toast('Still working on the last one…'); t.hideAfter(2500); return; }
    busy = true;
    markTarget(art);
    const t = toast(startText);
    const frame = document.createElement('iframe');
    frame.setAttribute('data-tweetgif-ui', '');
    frame.style.cssText = 'position:fixed;left:0;bottom:0;width:1px;height:1px;opacity:0;border:0;pointer-events:none;z-index:-1';
    let timer = 0;
    const finish = (text, isError) => {
      clearTimeout(timer);
      window.removeEventListener('message', onMsg);
      t.update(text, isError);
      t.hideAfter(isError ? 7000 : 3000);
      frame.remove();
      busy = false;
    };
    // Give up if the job goes quiet for a minute (long videos keep sending progress).
    const quiet = () => { clearTimeout(timer); timer = setTimeout(() => finish('Timed out', true), 60000); };
    const onMsg = (e) => {
      if (e.source !== frame.contentWindow || e.origin !== EXT_ORIGIN || !e.data || !e.data.tweetgif) return;
      const m = e.data;
      quiet();
      if (m.type === 'status') t.update(m.text);
      else if (m.type === 'progress') t.update(`${m.label || 'Working…'} ${Math.round(m.value * 100)}%`);
      else if (m.type === 'done') finish(m.text || 'Saved', !!m.warn);
      else if (m.type === 'error') finish(m.text || 'Something went wrong', true);
    };
    try {
      window.addEventListener('message', onMsg);
      quiet();
      frame.src = chrome.runtime.getURL(`job.html?job=${job}&tab=${await tabId()}`);
      document.documentElement.appendChild(frame);
    } catch (err) {
      finish(`Couldn't start: ${err.message}`, true);
    }
  }

  function toast(text) {
    const el = document.createElement('div');
    el.className = 'tweetgif-toast';
    el.setAttribute('data-tweetgif-ui', '');
    el.textContent = text;
    document.documentElement.appendChild(el);
    let timer = 0;
    return {
      update(s, isError = false) { el.textContent = s; el.classList.toggle('error', isError); },
      hideAfter(ms) { clearTimeout(timer); timer = setTimeout(() => el.remove(), ms); },
    };
  }

  // ---- Options: real popup if Chrome allows it, otherwise the same page in a panel ----
  let panel = null;
  async function openOptions(art) {
    markTarget(art);
    let opened = false;
    try { opened = (await chrome.runtime.sendMessage({ type: 'openPopup' }))?.ok; } catch {}
    if (opened) return;
    let tab;
    try {
      tab = await tabId();
    } catch {
      toast('TweetDL was updated. Reload the page.').hideAfter(4000);
      return;
    }
    if (panel) panel.close();
    const box = document.createElement('div');
    box.className = 'tweetgif-panel';
    box.setAttribute('data-tweetgif-ui', '');
    const frame = document.createElement('iframe');
    const close = document.createElement('button');
    close.textContent = '✕';
    close.title = 'Close';
    box.append(frame, close);
    const onMsg = (e) => {
      if (e.source !== frame.contentWindow || e.origin !== EXT_ORIGIN || !e.data || !e.data.tweetgif) return;
      if (e.data.type === 'resize') frame.style.height = `${Math.min(e.data.height, innerHeight - 96)}px`;
    };
    const onKey = (e) => { if (e.key === 'Escape') panel && panel.close(); };
    panel = {
      close() {
        window.removeEventListener('message', onMsg);
        document.removeEventListener('keydown', onKey, true);
        box.remove();
        panel = null;
      },
    };
    close.addEventListener('click', () => panel && panel.close());
    window.addEventListener('message', onMsg);
    document.addEventListener('keydown', onKey, true);
    frame.src = chrome.runtime.getURL(`popup.html?mode=panel&tab=${tab}`);
    document.documentElement.appendChild(box);
  }
})();

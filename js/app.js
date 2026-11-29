/*!
 * Signal Daily - app logic
 * Fetches RSS feeds through rss2json, renders them as a quiet reader, and keeps
 * all preferences, read marks and the reading list in the browser's localStorage.
 * No build step, no dependencies. Released under the MIT License.
 */
(function () {
  "use strict";

  /* ================================================================
     Configuration
     ================================================================ */
  const API = "https://api.rss2json.com/v1/api.json?rss_url=";
  const FEEDS = [
    { topic: "AI", src: "TechCrunch", url: "https://techcrunch.com/category/artificial-intelligence/feed/" },
    { topic: "AI", src: "The Verge", url: "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml" },
    { topic: "AI", src: "Wired", url: "https://www.wired.com/feed/tag/ai/latest/rss" },
    { topic: "Cybersecurity", src: "The Hacker News", url: "https://feeds.feedburner.com/TheHackersNews" },
    { topic: "Cybersecurity", src: "BleepingComputer", url: "https://www.bleepingcomputer.com/feed/" },
    { topic: "Cybersecurity", src: "Krebs on Security", url: "https://krebsonsecurity.com/feed/" },
    { topic: "Gadgets", src: "Engadget", url: "https://www.engadget.com/rss.xml" },
    { topic: "Gadgets", src: "Ars Technica", url: "https://arstechnica.com/gadgets/feed/" },
    { topic: "Gadgets", src: "Wired", url: "https://www.wired.com/feed/category/gear/latest/rss" },
    { topic: "Software", src: "Ars Technica", url: "https://feeds.arstechnica.com/arstechnica/technology-lab" },
    { topic: "Software", src: "The Verge", url: "https://www.theverge.com/rss/tech/index.xml" },
    { topic: "Software", src: "Hacker News", url: "https://hnrss.org/frontpage", parse: "hn" },
    { topic: "Tweaks", src: "Hackaday", url: "https://hackaday.com/blog/feed/" },
    { topic: "Tweaks", src: "XDA", url: "https://www.xda-developers.com/feed/" },
    { topic: "Tweaks", src: "Lifehacker", url: "https://lifehacker.com/feed/rss" },
    { topic: "Gaming", src: "PC Gamer", url: "https://www.pcgamer.com/rss/" },
    { topic: "Gaming", src: "Kotaku", url: "https://kotaku.com/rss" },
    { topic: "Gaming", src: "Eurogamer", url: "https://www.eurogamer.net/feed" }
  ];
  const TOPICS = ["All", "AI", "Cybersecurity", "Gadgets", "Software", "Tweaks", "Gaming"];
  const SAVED_TAB = "Saved";

  const PER_FEED = 12;          // stories kept from each feed
  const MAX_ROWS = 60;          // stories rendered at once
  const MAX_SAVED = 200;
  const MAX_READ = 500;
  const MAX_FEEDS = 40;
  const SAVED_BODIES = 500000;    // characters of article text kept for the reading list
  const SUMMARY_LEN = 190;
  const FETCH_TIMEOUT = 10000;
  const REFRESH_MS = 10 * 60 * 1000;
  const STALE_MS = 7 * 24 * 60 * 60 * 1000;   // stories from a failing feed are dropped after this long

  const KEYS = { theme: "tn-theme", feeds: "tn-feeds", off: "tn-off", readv: "tn-readv", open: "tn-open", simple: "tn-simple", size: "tn-ts", font: "tn-font", read: "tn-read", saved: "tn-saved", cache: "tn-cache" };
  const SIZES = { s: 0.92, m: 1, l: 1.14 };   // text-size multipliers

  /* ================================================================
     Helpers
     ================================================================ */
  const $ = (id) => document.getElementById(id);
  const isHttps = (u) => typeof u === "string" && /^https:\/\//i.test(u);
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");

  const store = {
    get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; /* storage full or blocked */ } },
    remove(k) { try { localStorage.removeItem(k); } catch (e) { /* ignore */ } },
    getJSON(k, fallback) {
      try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? fallback : v; }
      catch (e) { return fallback; }
    },
    setJSON(k, v) { return this.set(k, JSON.stringify(v)); }
  };

  function el(tag, className, text) {
    const n = document.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  }

  // Feed HTML is untrusted: DOMParser builds an inert document, and we only read its text.
  function plain(html) {
    return new DOMParser().parseFromString(html || "", "text/html").body.textContent || "";
  }
  const squash = (s) => s.replace(/\s+/g, " ").trim();
  const truncate = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);

  function ago(ts) {
    const m = Math.max(1, Math.floor((Date.now() - ts) / 60000));
    if (m < 60) return m + " min ago";
    const h = Math.floor(m / 60);
    return h < 24 ? h + " h ago" : Math.floor(h / 24) + " d ago";
  }
  const clock = (ts) => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

  /* ================================================================
     Story model: parse feed entries, validate stored data
     ================================================================ */
  function parseHackerNews(text) {
    const pts = text.match(/Points:\s*(\d+)/i);
    if (!pts) return { sum: truncate(text, SUMMARY_LEN) };
    const cm = text.match(/#\s*Comments:\s*(\d+)/i);
    const cu = text.match(/Comments URL:\s*(\S+)/i);
    const au = text.match(/Article URL:\s*(\S+)/i);
    let sum = "Discussion on Hacker News";
    if (au) {
      try {
        const u = new URL(au[1]);
        const host = u.hostname.replace(/^www\./, "");
        if (host !== "news.ycombinator.com") sum = host + (/\.pdf$/i.test(u.pathname) ? " · PDF" : "");
      } catch (e) { /* keep default */ }
    }
    return { sum, hn: { pts: +pts[1], cm: cm ? +cm[1] : null, com: cu && isHttps(cu[1]) ? cu[1] : "" } };
  }

  function summarize(feed, description) {
    const text = squash(plain(description));
    if (feed.parse === "hn") return parseHackerNews(text);
    const trimmed = text.replace(/\s*The post\b.*?\bappeared first on\b.*$/i, "");
    return { sum: truncate(trimmed, SUMMARY_LEN) };
  }

  function toItem(feed, x) {
    const title = truncate(squash(plain(x.title)), SUMMARY_LEN);
    const link = absUrl(x.link);                  // http:// links are upgraded to https:// instead of being dropped
    if (!title || !link) return null;
    const t = Date.parse(String(x.pubDate || "").replace(" ", "T") + "Z"); // rss2json dates are UTC
    const prev = items.find((i) => i.link === link);                      // a story with no date keeps the date it first appeared with
    const date = Number.isFinite(t) ? Math.min(t, Date.now()) : (prev ? prev.date : Date.now());
    const item = Object.assign({ topic: feed.topic, src: feed.src, title, link, date, id: idOf(link) }, summarize(feed, x.description));
    if (feed.parse !== "hn") {                    // Hacker News entries only link out, so they have no body or picture
      const d = x.description || "";
      const { body, cut, words } = packBody(x.content && x.content.length > d.length ? x.content : d, link);
      if (body) { item.body = body; if (cut) item.cut = true; }
      if (words >= 200) item.mins = Math.max(1, Math.round(words / 230));   // reading time, only for real articles
      const img = pickImage(x, body, link);
      if (img) item.img = img;
    }
    const by = truncate(squash(plain(x.author || "")), 60);
    if (by && !/@/.test(by)) item.by = by;
    return item;
  }

  // Anything read back from localStorage goes through here before it can reach the DOM.
  function sanitizeItem(x) {
    if (!x || typeof x.title !== "string" || typeof x.src !== "string" || typeof x.topic !== "string") return null;
    if (!isHttps(x.link) || !Number.isFinite(x.date)) return null;
    const item = { topic: x.topic, src: x.src, title: x.title, link: x.link, date: x.date, id: idOf(x.link), sum: typeof x.sum === "string" ? x.sum : "" };
    if (x.hn && Number.isFinite(x.hn.pts)) {
      item.hn = { pts: x.hn.pts, cm: Number.isFinite(x.hn.cm) ? x.hn.cm : null, com: isHttps(x.hn.com) ? x.hn.com : "" };
    }
    if (typeof x.body === "string" && x.body) { item.body = x.body; if (x.cut === true) item.cut = true; }   // re-cleaned before it is shown
    if (x.nb === true && !item.body) item.nb = true;
    if (isHttps(x.img)) item.img = x.img;
    if (Number.isInteger(x.mins) && x.mins > 0 && x.mins < 100) item.mins = x.mins;
    if (typeof x.by === "string" && x.by) item.by = truncate(x.by, 60);
    return item;
  }
  const sanitizeList = (list) => (Array.isArray(list) ? list.map(sanitizeItem).filter(Boolean) : []);

  /* ================================================================
     Article bodies: feed HTML is untrusted, so it is rebuilt from an allow-list
     ================================================================ */
  const INERT = document.implementation.createHTMLDocument("");   // nodes made here never load images or run anything
  const BODY_MAX = 24000;       // characters of cleaned HTML kept per story
  const CACHE_BODIES = 900000;  // characters of bodies kept in localStorage in total
  const DROP = new Set(["script", "style", "noscript", "form", "button", "input", "select", "textarea", "svg", "canvas", "object", "embed", "link", "meta", "template", "audio", "nav", "aside", "footer", "source", "track", "dialog", "head", "title"]);
  const KEEP = {
    p: "p", div: "p", section: "p", article: "p", main: "p", header: "p", dd: "p", dt: "p", tr: "p",
    h1: "h2", h2: "h2", h3: "h3", h4: "h4", h5: "h4", h6: "h4",
    ul: "ul", ol: "ol", li: "li", blockquote: "blockquote", pre: "pre", figure: "figure", figcaption: "figcaption", hr: "hr",
    strong: "strong", b: "strong", em: "em", i: "em", code: "code", br: "br", sub: "sub", sup: "sup", s: "s", del: "s"
  };
  const INLINE = new Set(["a", "strong", "em", "code", "br", "sub", "sup", "s"]);
  const BLOCKS = "p, h2, h3, h4, ul, ol, blockquote, figure, pre, hr";

  function idOf(s) {
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36) + s.length.toString(36);
  }

  function absUrl(v, base) {
    if (!v || typeof v !== "string") return "";
    try {
      const u = new URL(v.trim(), base || undefined);   // an empty base would throw
      if (u.protocol === "http:") u.protocol = "https:";
      return u.protocol === "https:" ? u.href : "";
    } catch (e) { return ""; }
  }
  const firstOfSet = (s) => {                       // the largest image in a srcset (by w or x descriptor)
    if (!s) return "";
    let best = "", bestW = -1;
    s.split(/,\s+|,(?=https?:)/).forEach((part) => {
      const bits = part.trim().split(/\s+/);
      if (!bits[0]) return;
      const w = bits[1] ? parseFloat(bits[1]) || 0 : 0;
      if (w > bestW) { bestW = w; best = bits[0]; }
    });
    return best;
  };

  // Only YouTube and Vimeo players are allowed.
  function videoOf(src, base) {
    const href = absUrl(src, base);
    if (!href) return null;
    const u = new URL(href), host = u.hostname.replace(/^www\./, "");
    let m;
    if ((host === "youtube.com" || host === "youtube-nocookie.com") && (m = /^\/embed\/([\w-]{6,20})\/?$/.exec(u.pathname))) return { k: "yt", id: m[1] };
    if (host === "player.vimeo.com" && (m = /^\/video\/(\d{3,12})\/?$/.exec(u.pathname))) return { k: "vimeo", id: m[1] };
    return null;
  }
  const embedUrl = (v, play) => v.k === "yt"
    ? "https://www.youtube-nocookie.com/embed/" + v.id + (play ? "?autoplay=1&rel=0" : "")
    : "https://player.vimeo.com/video/" + v.id + (play ? "?autoplay=1" : "");
  const watchUrl = (v) => (v.k === "yt" ? "https://www.youtube.com/watch?v=" + v.id : "https://vimeo.com/" + v.id);

  function cleanImg(n, base) {
    const cands = [n.getAttribute("src"), n.getAttribute("data-src"), n.getAttribute("data-lazy-src"), n.getAttribute("data-original"),
      firstOfSet(n.getAttribute("srcset")), firstOfSet(n.getAttribute("data-srcset"))];
    let src = "";
    for (const c of cands) { if (c && !/^data:/i.test(c)) { src = absUrl(c, base); if (src) break; } }
    if (!src) return null;
    const w = parseInt(n.getAttribute("width"), 10), h = parseInt(n.getAttribute("height"), 10);
    if ((w > 0 && w <= 3) || (h > 0 && h <= 3)) return null;                                   // tracking pixels
    if (/feedburner\.com|doubleclick\.net|scorecardresearch\.com|quantserve\.com|\/(pixel|track(ing)?)(\.(gif|png)|[\/?#]|$)/i.test(src)) return null;
    const img = INERT.createElement("img");
    img.setAttribute("src", src);
    const alt = squash(n.getAttribute("alt") || "");
    if (alt) img.setAttribute("alt", truncate(alt, 200));
    return img;
  }

  function walk(node, out, base) {
    for (const n of Array.from(node.childNodes)) {
      if (n.nodeType === 3) { out.append(INERT.createTextNode(n.nodeValue)); continue; }
      if (n.nodeType !== 1) continue;
      const t = n.localName;
      if (DROP.has(t)) continue;
      if (t === "img") { const i = cleanImg(n, base); if (i) out.append(i); continue; }
      if (t === "iframe") {
        const v = videoOf(n.getAttribute("src"), base);
        if (v) { const f = INERT.createElement("iframe"); f.setAttribute("src", embedUrl(v, false)); out.append(f); }
        continue;
      }
      if (t === "video") {
        let src = absUrl(n.getAttribute("src"), base);
        if (!src) { const so = n.querySelector("source[src]"); if (so) src = absUrl(so.getAttribute("src"), base); }
        if (src) { const v = INERT.createElement("video"); v.setAttribute("src", src); out.append(v); }
        continue;
      }
      if (t === "a") {
        const href = absUrl(n.getAttribute("href"), base);
        if (!href) { walk(n, out, base); continue; }
        const a = INERT.createElement("a");
        a.setAttribute("href", href);
        walk(n, a, base);
        out.append(a);
        continue;
      }
      if (t === "td" || t === "th") {                          // keep table cells apart
        walk(n, out, base);
        if (n.nextElementSibling) out.append(INERT.createTextNode(" · "));
        continue;
      }
      const keep = KEEP[t];
      if (!keep) { walk(n, out, base); continue; }            // unknown wrappers (span, font, ...) are unwrapped
      const c = INERT.createElement(keep);
      walk(n, c, base);
      out.append(c);
    }
  }

  function wrapRuns(root) {
    let run = [];
    const flush = () => {
      if (!run.length) return;
      if (run.some((n) => n.textContent.trim())) {
        const p = INERT.createElement("p");
        run[0].before(p);
        run.forEach((n) => p.append(n));
      } else run.forEach((n) => { if (n.nodeType === 3 || n.localName === "br") n.remove(); });
      run = [];
    };
    Array.from(root.childNodes).forEach((n) => { if (n.nodeType === 3 || INLINE.has(n.localName)) run.push(n); else flush(); });
    flush();
  }

  function tidy(root) {
    root.querySelectorAll("p").forEach((p) => {             // "The post ... appeared first on ..." and "Read more" lines
      const t = squash(p.textContent);
      if ((t.length < 300 && /^The post\b.*\bappeared first on\b/i.test(t)) ||
          (t.length < 70 && /^(read|continue reading|view|see)\b.*\b(article|story|more|comments?|full)\b/i.test(t))) p.remove();
    });
    Array.from(root.querySelectorAll("p")).reverse().forEach((p) => {   // a paragraph can't hold other blocks: lift them out
      if (p.querySelector(BLOCKS)) p.replaceWith(...p.childNodes);
    });
    wrapRuns(root);
    for (let k = 0; k < 3; k++) {                           // drop empty shells, a few passes for nested ones
      root.querySelectorAll("p, li, ul, ol, blockquote, figure, figcaption, a, strong, em, h2, h3, h4").forEach((n) => {
        if (!n.textContent.trim() && !n.querySelector("img, iframe, video")) n.remove();
      });
    }
  }

  function clean(html, base) {
    const src = new DOMParser().parseFromString(html || "", "text/html");
    const out = INERT.createElement("div");
    walk(src.body, out, base);
    tidy(out);
    return out;
  }

  function ser(n) {
    if (n.nodeType === 1) return n.outerHTML;
    const d = INERT.createElement("div");
    d.append(n.cloneNode());
    return d.innerHTML;
  }

  // Cleaned HTML kept as a string, cut at a block boundary if it is very long.
  function packBody(raw, base) {
    if (!raw) return { body: "", cut: false, words: 0 };
    const root = clean(raw, base);
    let html = "", cut = false, words = 0;
    for (const n of Array.from(root.childNodes)) {
      const part = ser(n);
      if (html.length + part.length > BODY_MAX) {
        cut = true;
        if (html) break;      // stop at a block boundary
        continue;             // a giant first block is skipped rather than wiping out the whole article
      }
      html += part;
      words += (n.textContent.match(/\S+/g) || []).length;
    }
    return { body: html, cut, words };
  }

  function pickImage(x, body, base) {
    const enc = x.enclosure && /^image\//i.test(x.enclosure.type || "") ? absUrl(x.enclosure.link, base) : "";
    const m = /<img[^>]*\ssrc="([^"]+)"/.exec(body || "");
    return absUrl(x.thumbnail, base) || enc || (m ? m[1].replace(/&amp;/g, "&") : "");
  }

  /* ---- drawing helpers (the real page, not the inert document) ---- */
  const SVGNS = "http://www.w3.org/2000/svg";
  const ICON = {
    bookmark: "M5.5 3h9a1 1 0 0 1 1 1v13l-5.5-3.6L4.5 17V4a1 1 0 0 1 1-1z",
    ext: "M8.5 4.5h-3a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h9a1 1 0 0 0 1-1v-3M11.5 3.5h5v5M16.5 3.5l-7 7",
    page: "M5.5 3h6l3.5 3.5V16a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM11.5 3v3.5H15M7.5 10.5h5M7.5 13.5h5",
    play: "M8 5.5v9l7-4.5z"
  };
  function svgIcon(d, size, solid) {
    const svg = document.createElementNS(SVGNS, "svg"), path = document.createElementNS(SVGNS, "path");
    const attrs = [["viewBox", "0 0 20 20"], ["width", size || 18], ["height", size || 18], ["aria-hidden", "true"]].concat(solid
      ? [["fill", "currentColor"]]
      : [["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "1.5"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"]]);
    attrs.forEach(([k, v]) => svg.setAttribute(k, String(v)));
    path.setAttribute("d", d);
    svg.append(path);
    return svg;
  }

  function imgEl(url) {
    const im = document.createElement("img");
    im.alt = ""; im.loading = "lazy"; im.decoding = "async"; im.referrerPolicy = "no-referrer";
    im.addEventListener("error", () => { const w = im.closest(".thumb, .hero, .hero-doc"); (w || im).remove(); });
    im.src = url;
    return im;
  }

  // A poster with a play button. The video site's player only loads once you press it.
  function videoFacade(v) {
    const wrap = el("figure", "vidwrap"), box = el("div", "vid"), play = el("button", "vid-play");
    play.type = "button";
    play.setAttribute("aria-label", "Play video");
    if (v.k === "yt") {
      const im = document.createElement("img");
      im.alt = ""; im.loading = "lazy"; im.decoding = "async"; im.referrerPolicy = "no-referrer";
      im.addEventListener("error", () => im.remove());
      im.src = "https://i.ytimg.com/vi/" + v.id + "/hqdefault.jpg";
      play.append(im);
    }
    const icon = el("span", "vid-icon");
    icon.append(svgIcon(ICON.play, 22, true));
    play.append(icon);
    box.append(play);
    play.addEventListener("click", () => {
      const f = document.createElement("iframe");
      f.title = "Video player";
      f.allow = "autoplay; encrypted-media; picture-in-picture; fullscreen";
      f.referrerPolicy = "strict-origin-when-cross-origin";
      f.setAttribute("sandbox", "allow-scripts allow-same-origin allow-presentation allow-popups allow-popups-to-escape-sandbox");
      f.src = embedUrl(v, true);
      box.replaceChildren(f);
    });
    const link = el("a", "vid-link", "Watch on " + (v.k === "yt" ? "YouTube" : "Vimeo") + " ↗");
    link.href = watchUrl(v); link.target = "_blank"; link.rel = "noopener noreferrer";
    wrap.append(box, link);
    return wrap;
  }

  // Copies cleaned (inert) nodes into the page, adding the attributes that are safe to show.
  function adopt(n) {
    if (n.nodeType === 3) return document.createTextNode(n.nodeValue);
    const t = n.localName;
    if (t === "iframe") { const v = videoOf(n.getAttribute("src")); return v ? videoFacade(v) : document.createComment(""); }
    if (t === "img") {
      const im = imgEl(n.getAttribute("src"));
      im.alt = n.getAttribute("alt") || "";
      return im;
    }
    const c = document.createElement(t);
    if (t === "video") { c.controls = true; c.preload = "none"; c.playsInline = true; c.src = n.getAttribute("src"); return c; }
    if (t === "a") { c.href = n.getAttribute("href"); c.target = "_blank"; c.rel = "noopener noreferrer"; }
    n.childNodes.forEach((ch) => c.append(adopt(ch)));
    return c;
  }

  function sanitizeFeeds(a) {
    const out = [];
    if (!Array.isArray(a)) return out;
    a.forEach((x) => {
      if (!x || typeof x !== "object" || !TOPICS.includes(x.topic) || x.topic === "All") return;
      if (typeof x.src !== "string" || !squash(x.src) || !isHttps(x.url) || x.url.length > 600) return;
      if (out.some((o) => o.url === x.url) || FEEDS.some((f) => f.url === x.url)) return;
      out.push({ topic: x.topic, src: truncate(squash(x.src), 40), url: x.url, custom: true });
    });
    return out.slice(0, MAX_FEEDS);
  }
  const allFeeds = () => FEEDS.concat(customFeeds);
  const activeFeeds = () => allFeeds().filter((f) => !off.has(f.url));

  /* ================================================================
     State
     ================================================================ */
  const rawCache = store.getJSON(KEYS.cache, null);
  const cached = rawCache && typeof rawCache === "object" && !Array.isArray(rawCache) ? rawCache : {};
  const rawRead = store.getJSON(KEYS.read, []);
  let items = sanitizeList(cached.items);
  let stamp = Number.isFinite(cached.t) ? cached.t : 0;
  let saved = sanitizeList(store.getJSON(KEYS.saved, []));
  let read = new Set(Array.isArray(rawRead) ? rawRead.filter((x) => typeof x === "string").slice(-MAX_READ) : []);
  let customFeeds = sanitizeFeeds(store.getJSON(KEYS.feeds, []));
  const rawOff = store.getJSON(KEYS.off, []);
  const off = new Set(Array.isArray(rawOff) ? rawOff.filter(isHttps) : []);     // feed addresses turned off
  let sourcesDirty = false;  // sources changed since the list was last refreshed
  let pendingReload = false;
  let active = "All";
  let cur = -1;               // keyboard-selected story index
  let loading = false;
  let lastLoad = 0;
  let failed = 0;             // feeds that failed in the last refresh
  let lastMatches = [];       // every story in the current view (topic or search), including ones not drawn yet
  let rowLimit = MAX_ROWS;    // how many of them are drawn

  const list = $("list"), qEl = $("q"), statusEl = $("status"), countEl = $("count");
  const tabsEl = $("tabs"), refreshBtn = $("refresh"), clearBtn = $("clear"), searchEl = $("search"), readingBtn = $("reading");
  const panel = $("panel"), settingsBtn = $("settings"), root = document.documentElement;

  /* ================================================================
     Fetching
     ================================================================ */
  async function fetchFeed(feed) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), FETCH_TIMEOUT);
    try {
      const r = await fetch(API + encodeURIComponent(feed.url), { signal: ctl.signal });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const j = await r.json();
      if (j.status !== "ok" || !Array.isArray(j.items)) throw new Error("Bad feed response");
      return j.items.slice(0, PER_FEED).map((x) => toItem(feed, x)).filter(Boolean);
    } finally {
      clearTimeout(timer);
    }
  }

  // One retry when the feed service says it is busy or broken.
  async function fetchFeedRetry(feed) {
    try { return await fetchFeed(feed); }
    catch (e) {
      if (!/HTTP (429|5\d\d)/.test(String(e && e.message))) throw e;
      await new Promise((r) => setTimeout(r, 1500));
      return fetchFeed(feed);
    }
  }

  // Runs fn over the list a few at a time (instead of all at once); results look like Promise.allSettled.
  async function mapLimit(arr, limit, fn) {
    const out = new Array(arr.length);
    let next = 0;
    async function worker() {
      while (next < arr.length) {
        const n = next++;
        try { out[n] = { status: "fulfilled", value: await fn(arr[n]) }; }
        catch (e) { out[n] = { status: "rejected", reason: e }; }
      }
    }
    await Promise.all(Array.from({ length: Math.min(limit, arr.length) }, worker));
    return out;
  }

  // Covers everything that is displayed, so changed summaries and Hacker News counts also refresh the page.
  const signature = (arr) => JSON.stringify(arr.map((i) => [i.link, i.title, i.sum, i.topic, i.src, i.date, i.img || "", i.hn ? [i.hn.pts, i.hn.cm, i.hn.com] : null]));
  const feedKey = (x) => x.topic + "|" + x.src;
  const noBody = ({ body, cut, ...rest }) => (body ? { ...rest, nb: true } : rest);   // nb: the text was dropped to save space

  // Bodies are big, so only the newest ones are kept in storage; if storage is still full, keep none.
  function persistCache() {
    let budget = CACHE_BODIES;
    const slim = items.map((i) => {
      if (!i.body) return i;
      if (i.body.length > budget) return noBody(i);
      budget -= i.body.length;
      return i;
    });
    if (!store.setJSON(KEYS.cache, { t: stamp, items: slim })) store.setJSON(KEYS.cache, { t: stamp, items: items.map(noBody) });
  }

  async function load() {
    if (loading) return;
    if (navigator.onLine === false) { lastLoad = Date.now(); failed = activeFeeds().length; renderStatus(); return; }   // offline: keep what we have
    const feeds = activeFeeds();
    if (!feeds.length) { items = []; failed = 0; lastLoad = Date.now(); persistCache(); renderStatus(); draw(false); return; }
    loading = true;
    refreshBtn.disabled = true;
    renderStatus();
    try {
      await refreshFeeds(feeds);
    } catch (e) {
      failed = feeds.length;                // never leave the app stuck in "loading"
    } finally {
      loading = false;
      lastLoad = Date.now();
      refreshBtn.disabled = false;
      paintDate();
      renderStatus();
    }
    if (document.body.classList.contains("reading") && !readerItem) route();   // opened a story link before stories had loaded
    if (pendingReload) { pendingReload = false; load(); }
  }

  async function refreshFeeds(feeds) {
    const results = await mapLimit(feeds, 5, fetchFeedRetry);
    const seen = new Set();
    const fresh = [];
    const add = (i) => { if (!seen.has(i.link)) { seen.add(i.link); fresh.push(i); } };
    const failedKeys = new Set();
    results.forEach((r, n) => {
      if (r.status === "fulfilled") r.value.forEach(add);
      else failedKeys.add(feedKey(feeds[n]));
    });
    failed = failedKeys.size;
    // A feed that failed this time keeps the stories we already had for it.
    // (but not for more than a week, so a broken source can't leave old items lingering forever)
    if (fresh.length) items.filter((i) => failedKeys.has(feedKey(i)) && Date.now() - i.date < STALE_MS).forEach(add);

    const hadStories = items.length > 0;
    let redraw = false;
    if (fresh.length) {
      fresh.sort((a, b) => b.date - a.date);
      redraw = signature(fresh) !== signature(items);
      items = fresh;                       // on total failure we keep showing the previous stories
      stamp = Date.now();
      persistCache();
    }

    loading = false;                       // the list is drawn below with loading already off
    if (redraw || !items.length) { if (hadStories) redrawKeepingPlace(); else draw(true); }   // animate only when the list was empty before
  }

  /* ================================================================
     Rendering
     ================================================================ */
  function paintDate() {
    $("date").textContent = new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  }

  function syncMarkAll() {
    const b = $("markall");
    if (!b) return;
    const inSaved = active === SAVED_TAB;
    const searching = !!squash(qEl.value);
    const view = inSaved ? [] : lastMatches;     // exactly what the list shows
    b.textContent = searching ? "Mark results as read" : (inSaved || active === "All" ? "Mark all as read" : "Mark " + active + " as read");
    b.disabled = !view.some((i) => !read.has(i.link));
  }

  function renderStatus() {
    syncMarkAll();
    if (loading) { statusEl.textContent = "Updating…"; return; }
    if (!activeFeeds().length) { statusEl.textContent = "No sources selected"; return; }
    const offline = navigator.onLine === false;
    if (!items.length) { statusEl.textContent = offline ? "You're offline" : (lastLoad ? "Couldn't load stories" : "Loading…"); return; }
    if (failed === activeFeeds().length) { statusEl.textContent = (offline ? "You're offline" : "Couldn't update") + " · showing stories from " + clock(stamp); return; }
    const unread = items.filter((i) => !read.has(i.link)).length;
    let s = (unread ? unread + " unread" : "All caught up") + " · updated " + clock(stamp);
    if (failed) s += " · " + failed + (failed === 1 ? " source" : " sources") + " unavailable";
    statusEl.textContent = s;
  }

  function setText(node, text, q) {
    node.textContent = "";
    const lo = text.toLowerCase();
    if (!q || lo.length !== text.length || !lo.includes(q)) { node.textContent = text; return; }
    let i = 0, k;
    while ((k = lo.indexOf(q, i)) > -1) {
      if (k > i) node.append(text.slice(i, k));
      node.append(el("mark", "", text.slice(k, k + q.length)));
      i = k + q.length;
    }
    node.append(text.slice(i));
  }

  function fillSummary(node, item, q) {
    setText(node, item.sum || "", q);
    const hn = item.hn;
    if (!hn) return;
    node.append((item.sum ? " · " : "") + hn.pts + (hn.pts === 1 ? " point" : " points"));
    if (isHttps(hn.com)) {
      const a = el("a", "disc", hn.cm != null ? hn.cm + (hn.cm === 1 ? " comment" : " comments") : "Discuss");
      a.href = hn.com; a.target = "_blank"; a.rel = "noopener noreferrer";
      node.append(" · ", a);
    }
  }

  const isSaved = (item) => saved.some((x) => x.link === item.link);
  const readHref = (item) => "#/read/" + item.id;

  function paintSaveButton(btn, item) {
    const on = isSaved(item);
    btn.setAttribute("aria-pressed", String(on));
    btn.title = on ? "Remove from reading list" : "Save to reading list";
  }

  function saveButton(item) {
    const b = el("button", "save");
    b.type = "button";
    b.setAttribute("aria-label", "Save for later: " + item.title);
    b.append(svgIcon(ICON.bookmark));
    paintSaveButton(b, item);
    return b;
  }

  function pointTo(node, href, external) {
    node.href = href;
    if (external) { node.target = "_blank"; node.rel = "noopener noreferrer"; }
  }

  // The second way to open a story: the other of "reader" and "original site".
  function altLink(item, toReader) {
    const a = el("a", "alt");
    pointTo(a, toReader ? item.link : readHref(item), toReader);
    a.title = toReader ? "Open original site" : "Read here";
    a.setAttribute("aria-label", (toReader ? "Open original site: " : "Read here: ") + item.title);
    a.append(svgIcon(toReader ? ICON.ext : ICON.page));
    return a;
  }

  function thumbLink(item, cls, href, external) {
    if (!item.img) return null;
    const a = el("a", cls);
    pointTo(a, href, external);
    a.tabIndex = -1;
    a.setAttribute("aria-hidden", "true");
    a.append(imgEl(item.img));
    return a;
  }

  const metaText = (item) => item.src + " · " + item.topic + " · " + ago(item.date) + (item.mins ? " · " + item.mins + (item.cut ? "+" : "") + " min read" : "");
  function refreshAgo() { const q = squash(qEl.value).toLowerCase(); list.querySelectorAll(".meta").forEach((m) => { if (m._item) setText(m, metaText(m._item), q); }); }

  function card(item, opts) {
    const a = el("article", "story" + (opts.lead ? " lead" : "") + (read.has(item.link) ? " read" : ""));
    a._item = item;
    const toReader = openMode === "reader";
    const mainHref = toReader ? readHref(item) : item.link;
    if (opts.lead) a.append(el("p", "tag", active === "All" ? "Latest" : "Latest in " + active));

    const h = el("h2");
    const link = el("a", "story-link");
    pointTo(link, mainHref, !toReader);
    setText(link, item.title, opts.q);
    h.append(link);
    a.append(h, altLink(item, toReader), saveButton(item));

    if (opts.lead) { const hero = thumbLink(item, "hero", mainHref, !toReader); if (hero) a.append(hero); }

    const txt = el("div", "txt");
    const meta = el("div", "meta");
    setText(meta, metaText(item), opts.q);
    meta._item = item;
    txt.append(meta);
    if (item.sum || item.hn) {
      const sum = el("p", "sum");
      fillSummary(sum, item, opts.q);
      txt.append(sum);
    }
    const row = el("div", "row");
    row.append(txt);
    if (!opts.lead) { const th = thumbLink(item, "thumb", mainHref, !toReader); if (th) row.append(th); }
    a.append(row);
    return a;
  }

  function emptyMessage(q, inSaved, caughtUp) {
    if (q) return "No stories match your search.";
    if (inSaved) return "Your reading list is empty. Tap the bookmark on any story to keep it here for later.";
    if (!activeFeeds().length) return "No sources are turned on. Open Settings and choose Manage sources.";
    if (caughtUp) return "You're all caught up. Read stories are hidden; you can change that in Settings.";
    if (!items.length) return lastLoad ? "Couldn't load stories. Check your connection and press Refresh." : "Loading stories…";
    return "No stories in this topic right now.";
  }

  function draw(animate) {
    const q = squash(qEl.value).toLowerCase();
    const inSaved = active === SAVED_TAB;
    qEl.placeholder = items.length ? "Search " + items.length + (items.length === 1 ? " story" : " stories") : "Search stories";

    const pool = inSaved ? saved : (q || active === "All" ? items : items.filter((i) => i.topic === active));
    const hideRead = readView === "hide" && !inSaved && !q;                 // searching always finds read stories too
    const shown = hideRead ? pool.filter((i) => !read.has(i.link)) : pool;
    const caughtUp = hideRead && pool.length > 0 && !shown.length;
    const matches = q ? shown.filter((i) => squash(i.title + " " + i.sum + " " + i.src).toLowerCase().includes(q)) : shown;
    lastMatches = matches;
    const rows = matches.slice(0, rowLimit);
    syncMarkAll();

    if (q && matches.length) {
      countEl.classList.add("on");
      countEl.textContent = matches.length + (matches.length === 1 ? " story" : " stories") +
        (inSaved ? " in your reading list" : " across all topics") +
        (matches.length > rows.length ? " · showing the first " + rows.length : "");
    } else {
      countEl.classList.remove("on");   // text stays while it fades out
    }

    list.textContent = "";
    if (!rows.length) { list.append(el("p", "note", emptyMessage(q, inSaved, caughtUp))); return; }

    const frag = document.createDocumentFragment();
    const useLead = !q && !inSaved;
    rows.forEach((item, idx) => {
      const c = card(item, { q, lead: useLead && idx === 0 });
      if (animate) {                                    // staggered entrance
        c.style.setProperty("--d", Math.min(idx, q ? 6 : 12) * (q ? 20 : 45) + "ms");
        c.classList.add("in");
      }
      frag.append(c);
    });
    if (matches.length > rows.length) {
      const more = el("button", "btn more", "Show " + Math.min(MAX_ROWS, matches.length - rows.length) + " more");
      more.type = "button";
      more.addEventListener("click", () => { rowLimit += MAX_ROWS; draw(false); });
      const wrap = el("div", "more-wrap");
      wrap.append(more);
      frag.append(wrap);
    }
    list.append(frag);
    applyCursor(false);
  }

  /* ================================================================
     Tabs
     ================================================================ */
  // Redraws the list after a background refresh without moving what you are looking at.
  function redrawKeepingPlace() {
    const before = cards();
    const curLink = cur >= 0 && before[cur] ? before[cur]._item.link : null;
    let anchor = null, top = 0;
    if (window.scrollY > 0) {
      for (const c of before) {
        const r = c.getBoundingClientRect();
        if (r.bottom > 0) { anchor = c._item.link; top = r.top; break; }
      }
    }
    draw(false);
    const after = cards();
    if (curLink) { cur = after.findIndex((c) => c._item.link === curLink); applyCursor(false); }
    if (anchor) {
      const c = after.find((x) => x._item.link === anchor);
      if (c) window.scrollBy(0, c.getBoundingClientRect().top - top);
    }
  }

  function buildTabs() {
    TOPICS.forEach((t) => {
      const b = el("button", "", t);
      b.type = "button";
      b.dataset.topic = t;
      tabsEl.append(b);
    });
    updateTabs();
  }

  function updateTabs() {
    tabsEl.querySelectorAll("button").forEach((b) => {
      const t = b.dataset.topic;
      b.setAttribute("aria-pressed", String(t === active));
    });
    readingBtn.setAttribute("aria-pressed", String(active === SAVED_TAB));
    readingBtn.setAttribute("aria-label", "Reading list" + (saved.length ? " (" + saved.length + " saved)" : ""));
    $("readingN").textContent = saved.length || "";
    placeInk();
  }

  // Sliding highlight behind the active tab
  const ink = $("ink");
  let inkReady = false;
  function placeInk() {
    const b = tabsEl.querySelector("button[aria-pressed=true]");
    if (!b) { ink.style.width = "0px"; return; }
    ink.style.width = b.offsetWidth + "px";
    ink.style.height = b.offsetHeight + "px";
    ink.style.transform = "translate(" + b.offsetLeft + "px," + b.offsetTop + "px)";
    if (!inkReady) {   // first placement snaps into position; later ones glide
      inkReady = true;
      requestAnimationFrame(() => requestAnimationFrame(() => ink.classList.add("on")));
    }
  }
  if ("ResizeObserver" in window) new ResizeObserver(placeInk).observe(tabsEl);
  else window.addEventListener("resize", placeInk);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(placeInk);

  // Frosted background once the tab bar sticks to the top
  if ("IntersectionObserver" in window) {
    new IntersectionObserver(([e]) => tabsEl.classList.toggle("stuck", !e.isIntersecting)).observe($("sentinel"));
  }

  function showTopic(t, tabBtn) {
    if (t === active) return;
    active = t;
    cur = -1;
    rowLimit = MAX_ROWS;
    updateTabs();
    draw(true);
    if (tabBtn) tabBtn.scrollIntoView({ block: "nearest", inline: "center" });
    if (window.scrollY > 0) window.scrollTo(0, 0);
  }
  tabsEl.addEventListener("click", (e) => {
    const b = e.target.closest("button[data-topic]");
    if (b) showTopic(b.dataset.topic, b);
  });
  // The reading list lives in the header; pressing it again returns to All.
  readingBtn.addEventListener("click", () => showTopic(active === SAVED_TAB ? "All" : SAVED_TAB));

  /* ================================================================
     Reading list and read state
     ================================================================ */
  // The reading list keeps article text (within a budget) so saved stories open without a connection.
  function persistSaved() {
    let budget = SAVED_BODIES;
    const slim = saved.map((i) => {
      if (!i.body) return i;
      if (i.body.length > budget) return noBody(i);
      budget -= i.body.length;
      return i;
    });
    return store.setJSON(KEYS.saved, slim) || store.setJSON(KEYS.saved, saved.map(noBody));
  }

  function toggleSave(item) {
    if (!isSaved(item) && saved.length >= MAX_SAVED) { toast("Your reading list is full (" + MAX_SAVED + "). Remove a story to save another."); return; }
    saved = isSaved(item) ? saved.filter((x) => x.link !== item.link) : [item].concat(saved);
    if (!persistSaved()) toast("Couldn't keep this change after you close the page. Browser storage may be full or blocked.");
    updateTabs();
    if (active === SAVED_TAB) draw();                       // the story leaves the list
    else cards().forEach((c) => { if (c._item.link === item.link) paintSaveButton(c.querySelector(".save"), c._item); });   // update in place, keep focus
    paintReaderSave();
  }

  function markRead(item, cardEl) {
    if (read.has(item.link)) return;
    read.add(item.link);
    saveRead();
    if (cardEl) cardEl.classList.add("read");
    renderStatus();
  }

  let warnedRead = false;
  function saveRead() {
    if (read.size > MAX_READ) read = new Set([...read].slice(-MAX_READ));
    if (!store.setJSON(KEYS.read, [...read]) && !warnedRead) { warnedRead = true; toast("Read marks can't be kept after you close the page. Browser storage may be full or blocked."); }
  }

  // Another tab changed the read or saved lists: pick up its copy instead of overwriting it later.
  window.addEventListener("storage", (e) => {
    if (e.key === KEYS.read) {
      const v = store.getJSON(KEYS.read, []);
      read = new Set(Array.isArray(v) ? v.filter((x) => typeof x === "string").slice(-MAX_READ) : []);
    } else if (e.key === KEYS.saved) {
      saved = sanitizeList(store.getJSON(KEYS.saved, []));
      updateTabs();
      paintReaderSave();
    } else return;
    if (!document.body.classList.contains("reading") && !document.body.classList.contains("sourcing")) redrawKeepingPlace();
    renderStatus();
  });

  // Marks everything in the current view (All, or one topic), with an Undo.
  function markAllRead() {
    if (active === SAVED_TAB) return;
    const view = lastMatches;                    // what the list shows (topic, or search results)
    const links = view.filter((i) => !read.has(i.link)).map((i) => i.link);
    if (!links.length) return;
    links.forEach((l) => read.add(l));
    saveRead();
    if (readView === "hide") draw(false); else { const done = new Set(links); cards().forEach((c) => { if (done.has(c._item.link)) c.classList.add("read"); }); }
    renderStatus();
    toast("Marked " + links.length + (links.length === 1 ? " story" : " stories") + " as read", "Undo", () => {
      links.forEach((l) => read.delete(l));
      saveRead();
      draw(false);
      renderStatus();
    });
  }

  // One delegated listener per event instead of one per story.
  list.addEventListener("click", (e) => {
    const saveBtn = e.target.closest(".save");
    if (saveBtn) { toggleSave(saveBtn.closest("article")._item); return; }
    const link = e.target.closest("a");
    if (!link || link.classList.contains("disc")) return;           // the Hacker News comments link is not a story link
    const c = link.closest("article");
    if (!c) return;
    markRead(c._item, c);
    openedId = c._item.id;
    const plain = e.button === 0 && !(e.metaKey || e.ctrlKey || e.shiftKey || e.altKey);
    if (plain && (link.getAttribute("href") || "").startsWith("#/read/")) { listY = window.scrollY; fromList = true; }
  });
  list.addEventListener("auxclick", (e) => {
    const link = e.target.closest("a");
    if (link && e.button === 1 && !link.classList.contains("disc")) { const c = link.closest("article"); if (c) markRead(c._item, c); }
  });

  /* ================================================================
     Search
     ================================================================ */
  let searchTimer;
  qEl.addEventListener("input", () => {
    searchEl.classList.toggle("has", !!qEl.value);
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { cur = -1; rowLimit = MAX_ROWS; draw(true); }, 120);
  });
  function clearSearch() {
    qEl.value = "";
    searchEl.classList.remove("has");
    clearTimeout(searchTimer);
    cur = -1;
    rowLimit = MAX_ROWS;
    draw(true);
  }
  clearBtn.addEventListener("click", () => { clearSearch(); qEl.focus(); });

  /* ================================================================
     Keyboard navigation
     ================================================================ */
  const cards = () => [...list.querySelectorAll("article.story")];

  function applyCursor(scroll) {
    const all = cards();
    all.forEach((c) => c.classList.remove("cur"));
    if (cur < 0 || !all.length) return;
    cur = Math.min(cur, all.length - 1);
    const c = all[cur];
    c.classList.add("cur");
    if (scroll) c.scrollIntoView({ block: "center", behavior: reduced.matches ? "auto" : "smooth" });
  }

  document.addEventListener("keydown", (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (e.target === qEl) {
      if (e.key === "Escape") { if (qEl.value) clearSearch(); else qEl.blur(); }
      return;
    }
    if (e.target.closest("input, textarea, select, [contenteditable]")) return;

    if (document.body.classList.contains("sourcing")) {         // keys on the sources page
      if (e.key === "Escape") goList();
      return;
    }

    if (document.body.classList.contains("reading")) {          // keys on the reader page
      if (e.key === "Escape") goList();
      else if (key === "s" && readerItem) toggleSave(readerItem);
      else if (key === "c" && readerItem) copyLink(readerItem);
      else if (key === "v" && readerItem) window.open(readerItem.link, "_blank", "noopener,noreferrer");
      return;
    }

    if (key === "/") { e.preventDefault(); qEl.focus(); return; }
    if (key === ",") {
      e.preventDefault();
      const open = !panel.classList.contains("open");
      setPanel(open);
      if (open && window.scrollY > 0) window.scrollTo({ top: 0, behavior: reduced.matches ? "auto" : "smooth" });
      return;
    }
    const all = cards();
    if (!all.length) return;

    if (key === "j") { cur = Math.min(cur + 1, all.length - 1); applyCursor(true); }
    else if (key === "k") { cur = Math.max(cur - 1, 0); applyCursor(true); }
    else if (cur >= 0 && key === "o") {                       // read here
      const c = all[cur];
      markRead(c._item, c);
      openedId = c._item.id;
      listY = window.scrollY; fromList = true;
      location.hash = readHref(c._item);
    } else if (cur >= 0 && key === "v") {                     // visit the original site
      const c = all[cur];
      window.open(c._item.link, "_blank", "noopener,noreferrer");
      markRead(c._item, c);
    } else if (cur >= 0 && key === "s") {
      toggleSave(all[cur]._item);
    }
  });

  /* ================================================================
     Settings: theme, story density, text size, typeface
     ================================================================ */
  // Every stored value is checked against an allow-list; anything else falls back to the default.
  const pick = (key, allowed, fallback) => { const v = store.get(key); return allowed.includes(v) ? v : fallback; };

  const systemDark = matchMedia("(prefers-color-scheme: dark)");
  let theme = pick(KEYS.theme, ["dark", "light"], null);   // null = follow the system
  if (!theme) store.remove(KEYS.theme);                    // drop an invalid value so system changes keep working
  let simple = store.get(KEYS.simple) === "1";
  let size = pick(KEYS.size, ["s", "m", "l"], "m");
  let font = pick(KEYS.font, ["serif", "sans"], "serif");
  let openMode = pick(KEYS.open, ["reader", "site"], "reader");   // what a headline opens
  let readView = pick(KEYS.readv, ["dim", "hide"], "dim");        // what happens to stories you have read

  const current = { theme: () => theme || "auto", view: () => (simple ? "hide" : "show"), size: () => size, font: () => font, open: () => openMode, readv: () => readView };

  // Underline that slides under the chosen option of each row
  let knobsOn = false;
  function syncPanel() {
    panel.querySelectorAll("[data-k]").forEach((b) => b.setAttribute("aria-pressed", String(current[b.dataset.k]() === b.dataset.v)));
    panel.querySelectorAll(".seg").forEach((g) => {
      const b = g.querySelector("[aria-pressed=true]"), k = g.querySelector(".knob");
      if (!b || !k) return;
      k.style.width = b.offsetWidth + "px";
      k.style.transform = "translate(" + b.offsetLeft + "px," + (b.offsetTop + b.offsetHeight - 1) + "px)";
    });
    if (!knobsOn) {
      knobsOn = true;
      requestAnimationFrame(() => requestAnimationFrame(() => panel.querySelectorAll(".seg").forEach((g) => g.classList.add("on"))));
    }
  }

  function applyMode() { document.body.classList.toggle("simple", simple); syncPanel(); }
  function applyType() {
    root.style.setProperty("--ts", SIZES[size]);
    if (font === "sans") root.dataset.font = "sans"; else delete root.dataset.font;
    syncPanel();
  }
  function applyTheme() {
    root.dataset.theme = theme || (systemDark.matches ? "dark" : "light");
    syncPanel();
  }

  // Theme changes ripple out from the button that was pressed (where the browser supports it).
  function setTheme(next, btn) {
    const go = () => {
      theme = next;
      if (next) store.set(KEYS.theme, next); else store.remove(KEYS.theme);
      applyTheme();
    };
    const willBeDark = next ? next === "dark" : systemDark.matches;
    if (willBeDark === (root.dataset.theme === "dark") || !document.startViewTransition || reduced.matches) { go(); return; }
    const r = btn.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2;
    const end = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    document.startViewTransition(go).ready.then(() => root.animate(
      { clipPath: ["circle(0px at " + x + "px " + y + "px)", "circle(" + end + "px at " + x + "px " + y + "px)"] },
      { duration: 700, easing: "cubic-bezier(.3,.8,.2,1)", pseudoElement: "::view-transition-new(root)" }
    )).catch(() => {});
  }

  panel.addEventListener("click", (e) => {
    const b = e.target.closest("[data-k]");
    if (!b) return;
    const k = b.dataset.k, v = b.dataset.v;
    if (k === "theme") setTheme(v === "auto" ? null : v, b);
    else if (k === "view") { simple = v === "hide"; store.set(KEYS.simple, simple ? "1" : "0"); applyMode(); }
    else if (k === "size") { size = v; store.set(KEYS.size, v); applyType(); }
    else if (k === "font") { font = v; store.set(KEYS.font, v); applyType(); }
    else if (k === "open") { openMode = v; store.set(KEYS.open, v); syncPanel(); draw(false); }
    else if (k === "readv") { readView = v; store.set(KEYS.readv, v); syncPanel(); draw(false); }
  });

  function setPanel(open) {
    panel.classList.toggle("open", open);
    settingsBtn.setAttribute("aria-expanded", String(open));
  }
  settingsBtn.addEventListener("click", () => setPanel(!panel.classList.contains("open")));
  document.addEventListener("click", (e) => {
    if (!$("setwrap").contains(e.target) && !panel.contains(e.target) && !$("toast").contains(e.target)) setPanel(false);
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && panel.classList.contains("open")) { setPanel(false); settingsBtn.focus(); }
  });
  systemDark.addEventListener("change", () => { if (!theme) applyTheme(); });
  window.addEventListener("resize", syncPanel);

  panel.querySelectorAll(".seg").forEach((g) => { const k = document.createElement("i"); k.className = "knob"; g.prepend(k); });
  [...panel.querySelector(".pin").children].forEach((c, i) => c.style.setProperty("--i", i));   // stagger order

  /* ================================================================
     Reader: a story on its own page (#/read/<id>)
     ================================================================ */
  const reader = $("reader"), doc = $("doc"), rSave = $("rSave"), rShare = $("rShare"), rOrig = $("rOrig"), rbar = $("rbar");
  let readerItem = null;
  let listY = 0;            // list scroll position to come back to
  let openedId = "";         // the story opened from the list, so Back can return focus to it
  let fromList = false;     // opened from the list, so Back can simply step back in history
  try { history.scrollRestoration = "manual"; } catch (e) { /* ignore */ }
  if ("IntersectionObserver" in window) new IntersectionObserver(([e]) => rbar.classList.toggle("stuck", !e.isIntersecting)).observe($("rsent"));

  const findItem = (id) => items.find((i) => i.id === id) || saved.find((i) => i.id === id) || null;

  function paintReaderSave() {
    if (!readerItem) return;
    const on = isSaved(readerItem);
    rSave.setAttribute("aria-pressed", String(on));
    rSave.setAttribute("aria-label", on ? "Remove from reading list" : "Save for later");
    rSave.querySelector(".lbl").textContent = on ? "Saved" : "Save";
  }

  function linkBtn(label, href, primary) {
    const a = el("a", "btn" + (primary ? " pri" : ""), label + " ↗");
    a.href = href; a.target = "_blank"; a.rel = "noopener noreferrer";
    return a;
  }

  function renderReader(item) {
    readerItem = item;
    doc.textContent = "";
    rSave.hidden = rShare.hidden = rOrig.hidden = !item;
    document.title = item ? item.title + " · Signal Daily" : "Signal Daily";
    if (!item) {
      doc.append(el("p", "note", !lastLoad ? "Loading story…"
        : navigator.onLine === false ? "You're offline, and this story isn't stored on this device. Try again when you're back online."
        : failed && !items.length ? "Couldn't load stories, so this one can't be shown right now. Check your connection and try again."
        : "This story isn't available any more. It may have dropped out of the feed."));
      return;
    }
    rOrig.href = item.link;
    paintReaderSave();

    const head = el("header", "doc-head");
    const h = el("h1", "doc-title", item.title);
    h.tabIndex = -1;
    head.append(el("p", "tag", item.src + " · " + item.topic), h,
      el("p", "doc-meta", [item.by ? "By " + item.by : "", ago(item.date), item.mins ? item.mins + (item.cut ? "+" : "") + " min read" : ""].filter(Boolean).join(" · ")));
    doc.append(head);

    if (item.hn) { const hs = el("p", "doc-sum"); fillSummary(hs, item, ""); doc.append(hs); }

    const prose = el("div", "prose");
    let textLen = 0;
    if (item.body) {
      const root = clean(item.body, "");        // stored text is cleaned again before it is shown
      textLen = root.textContent.length;
      root.childNodes.forEach((n) => prose.append(adopt(n)));
    } else if (item.sum && !item.hn) {
      prose.append(el("p", "", item.sum));
    }

    // Skip the header picture if the text already shows it: an image in its first blocks, or the same file under another size/address.
    const key = (u) => (String(u).split("?")[0].split("/").pop() || "").replace(/\.[a-z0-9]+$/i, "").replace(/[-_]?\d{2,4}x\d{2,4}$/i, "");
    const early = Array.from(prose.children).slice(0, 2).some((n) => n.tagName === "IMG" || n.querySelector("img"));
    const dup = item.img && (early || Array.from(prose.querySelectorAll("img")).some((i) => key(i.src) === key(item.img)));
    if (item.img && !dup) { const fig = el("figure", "hero-doc"); fig.append(imgEl(item.img)); doc.append(fig); }
    if (prose.childNodes.length) doc.append(prose);

    const end = el("footer", "doc-end");
    if (item.hn) {
      end.append(el("p", "doc-note", "This one links out to another site."), linkBtn("Open the article", item.link, true));
    } else if (item.nb && !item.body) {
      end.append(el("p", "doc-note", "Only a short preview is kept on this device to save space."), linkBtn("Read the full story on " + item.src, item.link, true));
    } else if (item.cut || textLen < 900) {
      end.append(el("p", "doc-note", item.cut ? "This story is long, so this is the first part." : item.src + " only shares a preview in its feed."),
        linkBtn("Read the full story on " + item.src, item.link, true));
    } else {
      end.append(el("p", "doc-note", "Originally published by " + item.src + "."), linkBtn("Open original", item.link, false));
    }
    doc.append(end);
    h.focus({ preventScroll: true });
  }

  function refreshChrome() {      // the header was hidden, so re-measure the sliding highlights
    syncPanel();
    ink.classList.remove("on");
    placeInk();
    requestAnimationFrame(() => requestAnimationFrame(() => ink.classList.add("on")));
  }

  function showReader(id) {
    const item = findItem(id);
    const first = !document.body.classList.contains("reading");
    setPanel(false);
    document.body.classList.remove("sourcing");
    sourcesEl.hidden = true;
    document.body.classList.add("reading");
    reader.hidden = false;
    renderReader(item);
    if (first || item) window.scrollTo(0, 0);
  }

  function showSources() {
    const first = !document.body.classList.contains("sourcing");
    setPanel(false);
    document.body.classList.remove("reading");
    reader.hidden = true;
    readerItem = null;
    document.body.classList.add("sourcing");
    sourcesEl.hidden = false;
    document.title = "Sources · Signal Daily";
    renderSources();
    if (first) window.scrollTo(0, 0);
  }

  function showList() {
    const wasSources = document.body.classList.contains("sourcing");
    const was = wasSources || document.body.classList.contains("reading");
    document.body.classList.remove("reading", "sourcing");
    reader.hidden = true;
    sourcesEl.hidden = true;
    readerItem = null;
    document.title = "Signal Daily";
    if (wasSources && sourcesDirty) applySources();
    if (!was) return;
    fromList = false;
    refreshChrome();
    window.scrollTo(0, listY);
    let target = null;
    if (wasSources) target = $("manage");
    else if (openedId) { const c = cards().find((x) => x._item.id === openedId); target = c && c.querySelector(".story-link"); }
    openedId = "";
    if (target) target.focus({ preventScroll: true });
  }

  function route() {
    if (location.hash === "#/sources") { showSources(); return; }
    const m = /^#\/read\/([a-z0-9]+)$/.exec(location.hash);
    if (m) showReader(m[1]); else showList();
  }

  function goList() {
    if (fromList) { history.back(); return; }
    try { history.replaceState(null, "", location.href.split("#")[0]); } catch (e) { location.hash = ""; return; }
    route();
  }

  window.addEventListener("hashchange", route);
  $("rBack").addEventListener("click", goList);
  rSave.addEventListener("click", () => { if (readerItem) toggleSave(readerItem); });
  rShare.addEventListener("click", () => { if (readerItem) shareStory(readerItem); });

  /* ================================================================
     Toast, copy and share
     ================================================================ */
  const toastEl = $("toast");
  let toastTimer = 0;
  const hideToast = () => toastEl.classList.remove("on");
  function toast(text, actionLabel, action) {
    clearTimeout(toastTimer);
    toastEl.textContent = "";
    toastEl.append(el("span", "", text));
    if (actionLabel) {
      const b = el("button", "", actionLabel);
      b.type = "button";
      b.addEventListener("click", () => { hideToast(); action(); });
      toastEl.append(b);
    }
    toastEl.classList.add("on");
    toastTimer = setTimeout(hideToast, actionLabel ? 7000 : 2600);
  }

  async function copyText(t) {
    try { await navigator.clipboard.writeText(t); return true; } catch (e) { /* fall back below */ }
    try {
      const ta = document.createElement("textarea");
      ta.value = t; ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:-100px;opacity:0";
      document.body.append(ta); ta.select();
      const ok = document.execCommand("copy");
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }
  async function copyLink(item) { toast((await copyText(item.link)) ? "Link copied" : "Couldn't copy the link"); }

  // Phones get the share sheet; computers just copy the link.
  async function shareStory(item) {
    if (navigator.share && matchMedia("(pointer: coarse)").matches) {
      try { await navigator.share({ title: item.title, url: item.link }); } catch (e) { /* cancelled */ }
      return;
    }
    copyLink(item);
  }

  /* ================================================================
     Sources page (#/sources)
     ================================================================ */
  const sourcesEl = $("sources"), srcBody = $("srcBody"), addName = $("addName"), addUrl = $("addUrl"), addMsg = $("addMsg"), addBtn = $("addBtn");
  let addTopic = "AI";
  if ("IntersectionObserver" in window) new IntersectionObserver(([e]) => $("sbar").classList.toggle("stuck", !e.isIntersecting)).observe($("ssent"));

  const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ""); } catch (e) { return u; } };

  function sourceRow(f) {
    const row = el("div", "src-row");
    const nm = el("div", "nm");
    nm.append(el("b", "", f.src), el("small", "", hostOf(f.url)));
    row.append(nm);
    if (f.custom) {
      const rm = el("button", "link-btn rm", "Remove");
      rm.type = "button";
      rm.setAttribute("aria-label", "Remove " + f.src);
      rm.addEventListener("click", () => {
        customFeeds = customFeeds.filter((x) => x.url !== f.url);
        off.delete(f.url);
        store.setJSON(KEYS.feeds, customFeeds); store.setJSON(KEYS.off, [...off]);
        sourcesDirty = true;
        renderSources();
        const next = srcBody.querySelector(".rm") || addName;   // keep keyboard focus on the page
        next.focus({ preventScroll: true });
      });
      row.append(rm);
    }
    const sw = el("button", "switch");
    sw.type = "button";
    sw.setAttribute("role", "switch");
    sw.setAttribute("aria-label", f.src + ", " + f.topic);
    sw.setAttribute("aria-checked", String(!off.has(f.url)));
    sw.addEventListener("click", () => {
      if (off.has(f.url)) off.delete(f.url); else off.add(f.url);
      store.setJSON(KEYS.off, [...off]);
      sw.setAttribute("aria-checked", String(!off.has(f.url)));
      sourcesDirty = true;
    });
    row.append(sw);
    return row;
  }

  function renderSources() {
    srcBody.textContent = "";
    TOPICS.filter((t) => t !== "All").forEach((t) => {
      srcBody.append(el("h2", "src-topic", t));
      allFeeds().filter((f) => f.topic === t).forEach((f) => srcBody.append(sourceRow(f)));
    });
  }

  // Leaving the page: drop stories from sources that were turned off, then fetch the rest.
  function applySources() {
    sourcesDirty = false;
    const keys = new Set(activeFeeds().map(feedKey));
    items = items.filter((i) => keys.has(feedKey(i)));
    persistCache();
    draw(false);
    if (loading) pendingReload = true; else load();
  }

  function paintTopicChips() {
    addTopicEl.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c.dataset.topic === addTopic)));
  }
  const addTopicEl = $("addTopic");
  TOPICS.filter((t) => t !== "All").forEach((t) => {
    const c = el("button", "chip", t);
    c.type = "button"; c.dataset.topic = t;
    c.addEventListener("click", () => { addTopic = t; paintTopicChips(); });
    addTopicEl.append(c);
  });
  paintTopicChips();

  let adding = false;
  async function addSource() {
    if (adding) return;                       // a check is already running
    const say = (t) => { addMsg.textContent = t; };
    const name = truncate(squash(addName.value), 40), raw = addUrl.value.trim();
    if (!name) return say("Give the source a name.");
    let u;
    try { u = new URL(raw); } catch (e) { return say("That doesn't look like a web address."); }
    if (u.protocol !== "https:") return say("The address needs to start with https://");
    if (u.href.length > 600) return say("That address is too long.");
    const feed = { topic: addTopic, src: name, url: u.href, custom: true };
    if (allFeeds().some((f) => f.url === feed.url)) return say("That source is already in your list.");
    if (allFeeds().some((f) => feedKey(f) === feedKey(feed))) return say("You already have a source called " + name + " in " + addTopic + ".");
    if (customFeeds.length >= MAX_FEEDS) return say("That's the most custom sources you can add.");
    adding = true;
    addBtn.disabled = true;
    say("Checking the feed…");
    try {
      const got = await fetchFeed(feed);
      if (!got.length) throw new Error("empty");
    } catch (e) {
      adding = false;
      addBtn.disabled = false;
      return say("Couldn't read stories from that address. Make sure it's an RSS or Atom feed.");
    }
    adding = false;
    if (allFeeds().some((f) => f.url === feed.url)) { addBtn.disabled = false; return say("That source is already in your list."); }
    customFeeds = customFeeds.concat(feed);
    if (!store.setJSON(KEYS.feeds, customFeeds)) toast("Couldn't save this source. Browser storage may be full or blocked.");
    sourcesDirty = true;
    addName.value = ""; addUrl.value = "";
    addBtn.disabled = false;
    renderSources();
    say("Added " + name + ". Its stories appear when you go back.");
  }
  addBtn.addEventListener("click", addSource);
  [addName, addUrl].forEach((i) => i.addEventListener("keydown", (e) => { if (e.key === "Enter") addSource(); }));
  $("sBack").addEventListener("click", goList);
  $("manage").addEventListener("click", () => { setPanel(false); listY = window.scrollY; fromList = true; location.hash = "#/sources"; });
  $("markall").addEventListener("click", markAllRead);

  /* ================================================================
     Start-up and refresh scheduling
     ================================================================ */
  refreshBtn.addEventListener("click", () => {
    load();
    const icon = refreshBtn.querySelector(".spin");
    icon.classList.remove("go"); void icon.offsetWidth; icon.classList.add("go");
  });
  window.addEventListener("online", load);
  window.addEventListener("offline", renderStatus);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) refreshAgo();
    if (!document.hidden && Date.now() - lastLoad > REFRESH_MS) load();
  });
  setInterval(() => { if (!document.hidden) load(); }, REFRESH_MS);
  setInterval(() => { if (!document.hidden) refreshAgo(); }, 60000);

  applyMode(); applyType(); applyTheme();
  buildTabs();
  paintDate();
  renderStatus();
  draw(true);  // cached stories appear instantly while fresh ones load
  route();     // a link straight to a story opens the reader
  load();
})();

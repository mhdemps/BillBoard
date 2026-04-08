const ARENA_API = "https://api.are.na/v2";

/** @param {string} html */
function stripHtml(html) {
  if (!html) return "";
  const d = document.createElement("div");
  d.innerHTML = html;
  return (d.textContent || "").trim();
}

/** @param {Record<string, unknown>} block */
function pickImageUrl(block) {
  const img = block.image;
  if (!img || typeof img !== "object") return "";
  const o = /** @type {Record<string, { url?: string }>} */ (img);
  return (
    o.large?.url ||
    o.display?.url ||
    o.original?.url ||
    o.square?.url ||
    o.thumb?.url ||
    ""
  );
}

/**
 * Turn an Are.na block into slide fields.
 * @param {Record<string, unknown>} b
 */
function blockToSlide(b) {
  const cls = String(b.class || "Block");
  const title = String(b.title || "").trim();
  const content = String(b.content || "").trim();
  const description = String(b.description || "").trim();
  const descHtmlText = stripHtml(String(b.description_html || ""));
  const bodyText = [content, description || descHtmlText].filter(Boolean).join("\n\n") || "";

  const source = b.source && typeof b.source === "object" ? /** @type {{ url?: string }} */ (b.source) : null;
  const href = source?.url || "";

  if (cls === "Image") {
    const url = pickImageUrl(b);
    return {
      kind: "Image",
      headline: title || "Image",
      body: bodyText,
      imageUrl: url,
      href: href || url,
    };
  }

  if (cls === "Text") {
    return {
      kind: "Text",
      headline: title || "Note",
      body: content || stripHtml(String(b.content_html || "")) || descHtmlText,
      imageUrl: pickImageUrl(b),
      href: "",
    };
  }

  if (cls === "Link") {
    return {
      kind: "Link",
      headline: title || source?.url || "Link",
      body: bodyText,
      imageUrl: pickImageUrl(b),
      href,
    };
  }

  if (cls === "Media" && b.embed && typeof b.embed === "object") {
    const emb = /** @type {Record<string, unknown>} */ (b.embed);
    const url = String(emb.url || emb.href || href || "");
    return {
      kind: "Media",
      headline: title || "Media",
      body: bodyText,
      imageUrl: pickImageUrl(b),
      href: url,
    };
  }

  if (cls === "Attachment" && b.attachment && typeof b.attachment === "object") {
    const att = /** @type {Record<string, unknown>} */ (b.attachment);
    const fileUrl = String(att.file_url || att.url || "");
    return {
      kind: "Attachment",
      headline: title || String(att.file_name || "File"),
      body: bodyText,
      imageUrl: pickImageUrl(b),
      href: fileUrl,
    };
  }

  if (cls === "Channel") {
    const ch = /** @type {Record<string, unknown>} */ (b);
    const slug = String(ch.slug || "");
    const owner =
      ch.user && typeof ch.user === "object"
        ? String(/** @type {{ slug?: string }} */ (ch.user).slug || "")
        : "";
    const channelHref = owner && slug ? `https://www.are.na/${owner}/${slug}` : `https://www.are.na`;
    return {
      kind: "Channel",
      headline: title || slug || "Channel",
      body: bodyText || "Nested channel on Are.na",
      imageUrl: "",
      href: channelHref,
    };
  }

  return {
    kind: cls,
    headline: title || content.slice(0, 80) || "Block",
    body: bodyText,
    imageUrl: pickImageUrl(b),
    href,
  };
}

/**
 * @param {string} slug
 * @param {string} [token]
 */
async function fetchChannelMeta(slug, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${ARENA_API}/channels/${encodeURIComponent(slug)}`, { headers });
  if (!res.ok) throw new Error(`Channel “${slug}” (${res.status})`);
  return /** @type {Record<string, unknown>} */ (await res.json());
}

/**
 * @param {string} slug
 * @param {string} [token]
 */
async function fetchAllContents(slug, token) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  const out = [];
  let page = 1;
  const per = 50;
  while (true) {
    const url = `${ARENA_API}/channels/${encodeURIComponent(slug)}/contents?page=${page}&per=${per}`;
    const res = await fetch(url, { headers });
    if (!res.ok) throw new Error(`Contents (${res.status})`);
    const data = /** @type {{ contents?: Record<string, unknown>[] }} */ (await res.json());
    const batch = data.contents || [];
    out.push(...batch);
    if (batch.length < per) break;
    page += 1;
  }
  return out;
}

function getConfig() {
  const q = new URLSearchParams(window.location.search);
  return {
    channel: q.get("channel") || "powered-by-are-na",
    intervalMs: Math.max(4, Number(q.get("interval") || 9)) * 1000,
    token: q.get("token") || "",
  };
}

function $(id) {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing #${id}`);
  return el;
}

const els = {
  channelTitle: $("channel-title"),
  arenaLink: $("arena-link"),
  slideKind: $("slide-kind"),
  headline: $("slide-headline"),
  body: $("slide-body"),
  link: $("slide-link"),
  slideBg: $("slide-bg"),
  stageEmpty: $("stage-empty"),
  slideRoot: $("slide"),
  progressBar: $("progress-bar"),
  slideMeta: $("slide-meta"),
  toastError: $("toast-error"),
  btnPrev: $("btn-prev"),
  btnNext: $("btn-next"),
  btnPause: $("btn-pause"),
  btnRefresh: $("btn-refresh"),
};

/** @type {{ slides: ReturnType<typeof blockToSlide>[]; index: number; intervalMs: number; timer: number | null; progressRaf: number | null; paused: boolean; progressStart: number; channelSlug: string; arenaUrl: string; token: string }} */
const state = {
  slides: [],
  index: 0,
  intervalMs: 9000,
  timer: null,
  progressRaf: null,
  paused: false,
  progressStart: 0,
  channelSlug: "",
  arenaUrl: "https://www.are.na",
  token: "",
};

function showError(msg) {
  els.toastError.textContent = msg;
  els.toastError.hidden = false;
  window.setTimeout(() => {
    els.toastError.hidden = true;
  }, 8000);
}

function clearTimers() {
  if (state.timer != null) window.clearInterval(state.timer);
  state.timer = null;
  if (state.progressRaf != null) window.cancelAnimationFrame(state.progressRaf);
  state.progressRaf = null;
}

function renderSlide() {
  const n = state.slides.length;
  if (n === 0) {
    els.slideRoot.hidden = true;
    els.stageEmpty.hidden = false;
    els.progressBar.style.width = "0%";
    els.slideMeta.textContent = "";
    return;
  }

  els.slideRoot.hidden = false;
  els.stageEmpty.hidden = true;

  const slide = state.slides[state.index];
  els.slideKind.textContent = slide.kind;
  els.headline.textContent = slide.headline;
  els.body.textContent = slide.body || "";

  if (slide.href) {
    els.link.hidden = false;
    els.link.href = slide.href;
    els.link.textContent = "Open source →";
  } else {
    els.link.hidden = true;
    els.link.removeAttribute("href");
  }

  if (slide.imageUrl) {
    els.slideBg.classList.add("is-visible");
    els.slideBg.style.backgroundImage = `url("${slide.imageUrl.replace(/"/g, "%22")}")`;
  } else {
    els.slideBg.classList.remove("is-visible");
    els.slideBg.style.backgroundImage = "";
  }

  els.slideMeta.textContent = `${state.index + 1} / ${n} · auto-advance ${state.paused ? "paused" : "on"}`;
}

function scheduleProgress() {
  if (state.progressRaf != null) window.cancelAnimationFrame(state.progressRaf);
  state.progressStart = performance.now();
  const tick = () => {
    if (state.paused || state.slides.length === 0) {
      state.progressRaf = window.requestAnimationFrame(tick);
      return;
    }
    const elapsed = performance.now() - state.progressStart;
    const p = Math.min(1, elapsed / state.intervalMs);
    els.progressBar.style.width = `${p * 100}%`;
    if (p >= 1) {
      state.progressStart = performance.now();
      state.index = (state.index + 1) % state.slides.length;
      renderSlide();
    }
    state.progressRaf = window.requestAnimationFrame(tick);
  };
  state.progressRaf = window.requestAnimationFrame(tick);
}

function startRotation() {
  clearTimers();
  if (state.slides.length <= 1) {
    els.progressBar.style.width = state.slides.length === 1 ? "100%" : "0%";
    return;
  }
  scheduleProgress();
}

function step(delta) {
  const n = state.slides.length;
  if (n === 0) return;
  state.index = (state.index + delta + n) % n;
  state.progressStart = performance.now();
  renderSlide();
}

function togglePause() {
  state.paused = !state.paused;
  els.btnPause.textContent = state.paused ? "Play" : "Pause";
  els.btnPause.setAttribute("aria-label", state.paused ? "Play rotation" : "Pause rotation");
  renderSlide();
}

async function load() {
  const cfg = getConfig();
  state.channelSlug = cfg.channel;
  state.intervalMs = cfg.intervalMs;
  state.token = cfg.token;

  els.channelTitle.textContent = "Loading…";

  try {
    const meta = await fetchChannelMeta(cfg.channel, cfg.token || undefined);
    const user = meta.user && typeof meta.user === "object" ? /** @type {{ slug?: string }} */ (meta.user) : null;
    const ownerSlug = user?.slug || "";
    const chSlug = String(meta.slug || cfg.channel);
    els.channelTitle.textContent = String(meta.title || chSlug);
    state.arenaUrl =
      ownerSlug && chSlug ? `https://www.are.na/${ownerSlug}/${chSlug}` : `https://www.are.na/${chSlug}`;
    els.arenaLink.href = state.arenaUrl;

    const blocks = await fetchAllContents(cfg.channel, cfg.token || undefined);
    state.slides = blocks.map(blockToSlide).filter((s) => s.headline || s.body || s.imageUrl);
    state.index = 0;
    state.paused = false;
    els.btnPause.textContent = "Pause";
    renderSlide();
    startRotation();
  } catch (e) {
    const msg = e instanceof Error ? e.message : "Could not load Are.na channel.";
    els.channelTitle.textContent = "Billboard";
    showError(msg);
    state.slides = [];
    renderSlide();
  }
}

els.btnPrev.addEventListener("click", () => step(-1));
els.btnNext.addEventListener("click", () => step(1));
els.btnPause.addEventListener("click", () => togglePause());
els.btnRefresh.addEventListener("click", () => load());

window.addEventListener("keydown", (e) => {
  if (e.key === "ArrowLeft") step(-1);
  if (e.key === "ArrowRight") step(1);
  if (e.key === " ") {
    e.preventDefault();
    togglePause();
  }
});

load();

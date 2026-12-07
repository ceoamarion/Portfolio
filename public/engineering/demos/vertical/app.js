/* Vertical AI Editor — front-end. No build step, plain JS. */
"use strict";

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (t) => { t = Math.max(0, t || 0); const m = Math.floor(t / 60); return `${m}:${(t - m * 60).toFixed(1).padStart(4, "0")}`; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

const S = {
  sys: null, projects: [], pid: null, proj: null, an: null,
  plan: null, planDirty: false, trEdits: {}, settingsDirty: false,
  pxPerSec: 12, sel: null, tab: "overview", previewMode: "live",
  stageSig: "", renderStamp: 0,
};

async function api(path, opts = {}) {
  return window.reviewerApi(path, opts);
  /* original HTTP implementation retained below, unreachable in static demo */
  const init = { ...opts };
  if (opts.json !== undefined) { init.body = JSON.stringify(opts.json); init.headers = { "Content-Type": "application/json" }; init.method = opts.method || "POST"; }
  const r = await fetch(path, init);
  if (!r.ok) {
    let msg = r.statusText;
    try { msg = (await r.json()).detail || msg; } catch { }
    throw new Error(msg);
  }
  return r.json();
}

function toast(msg, isErr = false) {
  const t = $("#toast");
  t.textContent = msg; t.className = "toast" + (isErr ? " error" : "");
  clearTimeout(t._h); t._h = setTimeout(() => t.classList.add("hidden"), isErr ? 6000 : 2500);
}
const media = (p) => window.reviewerMedia(p);

/* ------------------------------------------------------------------ system + projects */

/* The editor doctor's automatic checks (app/doctor.py quick): a red bar for what would break or quietly change a
   video (projects drive, FFmpeg, motion graphics), a quiet note for the rest (Ollama, low disk). */
async function loadHealth() {
  const bar = $("#healthBar");
  let fails;
  try { fails = await api("/api/health"); } catch { return; }
  const crit = fails.filter((c) => c.level === "critical"), warn = fails.filter((c) => c.level !== "critical");
  bar.className = `health-bar ${crit.length ? "bad" : warn.length ? "warn" : "hidden"}`;
  bar.innerHTML = [...crit, ...warn].map((c) => `<div><b>${c.level === "critical" ? "✖" : "⚠"} ${esc(c.name)}:</b> ${esc(c.detail)}${c.fix ? ` <span class="health-fix">→ ${esc(c.fix)}</span>` : ""}</div>`).join("")
    + (fails.length ? `<button class="mini ghost" id="healthRecheck">Re-check</button>` : "");
  $("#healthRecheck")?.addEventListener("click", loadHealth);
}

async function loadSystem() {
  S.sys = await api("/api/system");
  const p = [];
  const s = S.sys;
  p.push(s.ffmpeg ? `<span class="pill ${s.nvenc ? "ok" : "warn"}" title="${esc(s.ffmpeg)}">FFmpeg · ${s.nvenc ? "NVENC GPU" : "CPU x264"}</span>`
    : `<span class="pill bad" title="${esc(s.ffmpeg_error)}">FFmpeg missing</span>`);
  if (s.ollama) {
    const has = (m) => s.ollama_models.includes(m) || s.ollama_models.includes(m + ":latest");
    const vm = S.proj?.settings.vision_model || s.defaults.vision_model, tm = S.proj?.settings.text_model || s.defaults.text_model;
    p.push(`<span class="pill ${has(vm) ? "ok" : "warn"}" title="${has(vm) ? "installed" : "will auto-download on first use"}">👁 ${esc(vm)}</span>`);
    p.push(`<span class="pill ${has(tm) ? "ok" : "warn"}" title="${has(tm) ? "installed" : "will auto-download on first use"}">🧠 ${esc(tm)}</span>`);
  } else p.push(`<span class="pill bad" title="${esc(s.ollama_error)}">Ollama offline</span>`);
  const eng = S.proj?.settings.ai_engine || s.defaults.ai_engine;
  const gs = s.gemini_spend || { month: 0, budget: 0 };
  const over = gs.month >= gs.budget, near = gs.month >= 0.8 * gs.budget;
  if (s.gemini && eng !== "local") p.push(`<span class="pill ${over ? "bad" : near ? "warn" : "gem"}" title="Gemini spend this month / monthly budget${over ? " — budget reached: using the local models" : ""}. Change the budget in Settings.">✦ ${esc(S.proj?.settings.gemini_model || s.defaults.gemini_model)} · $${gs.month.toFixed(2)} / $${gs.budget.toFixed(0)}</span>`);
  else if (!s.gemini) p.push(`<span class="pill warn" title="Set GEMINI_API_KEY and restart to enable AI review & polish">✦ Gemini off</span>`);
  if (s.worker.current) p.push(`<span class="pill warn">GPU busy</span>`);
  $("#sysPills").innerHTML = p.join("");
}

async function loadProjects(selectId) {
  S.projects = await api("/api/projects");
  const sel = $("#projectSelect");
  sel.innerHTML = S.projects.map((p) => {
    const st = Object.values(p.stages);
    const badge = st.includes("running") ? "● " : st.includes("error") ? "✖ " : st.every((x) => x === "done") ? "✔ " : "";
    return `<option value="${p.id}">${badge}${esc(p.name)} — ${new Date(p.created * 1000).toLocaleString()}</option>`;
  }).join("");
  const known = (x) => x && S.projects.some((p) => p.id === x);
  const id = [selectId, S.pid, S.projects[0]?.id].find(known);
  $("#empty").classList.toggle("hidden", !!S.projects.length);
  $("#workspace").classList.toggle("hidden", !S.projects.length);
  if (id) { sel.value = id; if (id !== S.pid) await openProject(id); }
}

async function openProject(pid) {
  if ((S.planDirty || S.polDirty) && S.pid && S.pid !== pid) await saveAll(false);  // never drop edits when switching
  S.pid = pid; S.proj = null; S.an = null; S.plan = null; S.planDirty = false; S.polDirty = false; S.trEdits = {}; S.sel = null; S.stageSig = "";
  pv.stop();
  $("#srcVideo").removeAttribute("src"); $("#pvVideo").removeAttribute("src"); $("#outVideo").removeAttribute("src");
  try { localStorage.setItem("ve.pid", pid); } catch { }
  await poll(true);
}

/* ------------------------------------------------------------------ polling */

async function poll(force = false) {
  if (!S.pid) return;
  let proj;
  try { proj = await api(`/api/projects/${S.pid}`); } catch (e) { return; }
  const prev = S.proj;
  S.proj = proj;
  renderPipeline();
  const sig = Object.entries(proj.stages).map(([k, v]) => k + v.status).join("|");
  const annotating = proj.stages.annotate.status === "running";
  if (force || sig !== S.stageSig || (annotating && Date.now() - (S._lastAn || 0) > 4000)) {
    S.stageSig = sig; S._lastAn = Date.now();
    await loadAnalysis();
  }
  if (S.tab === "log") renderTab();
  if (!prev || prev.id !== proj.id) renderTab();
  $("#srcInfo").textContent = proj.meta.width ? `${proj.meta.width}×${proj.meta.height} · ${proj.meta.fps}fps · ${fmt(proj.meta.duration)}` : "";
}

async function loadAnalysis() {
  const an = await api(`/api/projects/${S.pid}/analysis`);
  if (S.polDirty && S.an?.polish) an.polish = S.an.polish; // keep unsaved polish edits across polls
  S.an = an;
  if (!S.planDirty) S.plan = an.plan ? JSON.parse(JSON.stringify(an.plan)) : null;
  const src = $("#srcVideo");
  if (S.proj.stages.ingest.status === "done" && !src.getAttribute("src")) {
    src.src = media("proxy.mp4"); $("#pvVideo").src = media("proxy.mp4");
  }
  if (an.render && an.render.rendered !== S.renderStamp) {
    S.renderStamp = an.render.rendered;
    $("#outVideo").src = media("output.mp4");
  }
  buildTimeline(); pv.rebuild(); renderTab(); renderRenderActions();
  updateNowCard(src.currentTime || 0);
}

/* ------------------------------------------------------------------ pipeline */

function renderPipeline() {
  const p = S.proj;
  const html = S.sys.stages.map(([key, name, desc], i) => {
    const st = p.stages[key];
    const pct = st.status === "done" ? 100 : Math.round((st.progress || 0) * 100);
    let time = "";
    if (st.started) {
      const end = st.finished || Date.now() / 1000;
      if (st.status !== "pending") time = `${(end - st.started).toFixed(0)}s`;
    }
    const msg = st.status === "error" ? st.error : st.message || (st.status === "pending" ? desc : st.status === "queued" ? "Queued" : "");
    return `<div class="stage ${st.status}" title="${esc(desc)}${st.error ? "\n\n" + esc(st.error) : ""}">
      <div class="top"><span class="num">${i + 1}</span><span class="name">${esc(name)}</span>
        <button class="rerun ghost" data-from="${key}" title="Re-run from this stage">↻</button></div>
      <div class="msg">${esc(msg)}</div>
      <div class="time">${st.status === "running" ? pct + "% · " : ""}${time}</div>
      <div class="bar" style="width:${st.status === "pending" ? 0 : pct}%"></div></div>`;
  }).join("");
  const busy = p.running || p.queued;
  $("#pipeline").innerHTML = html + `<div class="pipe-actions">
    ${busy ? `<button id="cancelBtn" class="danger">■ Cancel</button>` : `<button id="runAllBtn" class="primary">▶ Run all</button>`}</div>`;
  $$("#pipeline .rerun").forEach((b) => b.onclick = () => runFrom(b.dataset.from));
  $("#runAllBtn")?.addEventListener("click", () => runFrom("ingest"));
  $("#cancelBtn")?.addEventListener("click", async () => { await api(`/api/projects/${S.pid}/cancel`, { method: "POST" }); toast("Cancelling…"); });
}

async function runFrom(stage, to = "qc") {
  try {
    if (S.settingsDirty) await saveSettings(true);
    if (S.planDirty && ["reframe", "render"].includes(stage)) await savePlan(true);
    if (S.polDirty && ["reframe", "render"].includes(stage)) await savePolish(true);
    if (Object.keys(S.trEdits).length && stage === "render") await saveTranscript(true);
    await api(`/api/projects/${S.pid}/run`, { json: { from: stage, to } });
    toast(`Running ${stage} → ${to}`);
    poll();
  } catch (e) { toast(e.message, true); }
}

/* ------------------------------------------------------------------ helpers shared by preview + timeline */

function trackAt(runs, t) {
  let best = null, bestD = 1e9;
  for (const r of runs || []) {
    const p = r.points;
    if (t >= r.start && t <= r.end) {
      if (t <= p[0][0]) return [p[0][1], p[0][2]];
      for (let i = 0; i < p.length - 1; i++) {
        if (t >= p[i][0] && t <= p[i + 1][0]) {
          const f = (t - p[i][0]) / ((p[i + 1][0] - p[i][0]) || 1e-9);
          return [p[i][1] + (p[i + 1][1] - p[i][1]) * f, p[i][2] + (p[i + 1][2] - p[i][2]) * f];
        }
      }
      return [p[p.length - 1][1], p[p.length - 1][2]];
    }
    const d = Math.min(Math.abs(t - r.start), Math.abs(t - r.end));
    if (d < bestD) { best = r; bestD = d; }
  }
  if (best && bestD < 1.5) { const p = t < best.start ? best.points[0] : best.points[best.points.length - 1]; return [p[1], p[2]]; }
  return [0.5, 0.45];
}

function activeSegments() { return (S.plan?.segments || []).filter((s) => !s.disabled && s.end - s.start >= 0.2); }

function outTimeline(segs) {
  let cur = 0;
  return segs.map((s, i) => {
    const dur = s.end - s.start;
    let d = 0, type = "cut";
    if (i > 0 && s.transition.type !== "cut") {
      d = Math.min(s.transition.duration, (segs[i - 1].end - segs[i - 1].start) * 0.45, dur * 0.45);
      if (d >= 0.1) type = s.transition.type; else d = 0;
    }
    const o = cur - d; cur = o + dur;
    return { seg: s, o, dur, d, type };
  });
}

function outputWords(tl) {
  const fixes = S.plan?.caption_fixes || {}; // script spellings for misheard sound-alikes (SR -> XR)
  const st = S.proj?.settings || {}, emph = S.an?.polish?.emphasis || [];
  const words = (S.an?.transcript?.segments || []).flatMap((s) => s.words).map((w) => ({ ...w, w: fixes[w.s.toFixed(3)] ?? w.w })).filter((w) => w.w.trim());
  const out = [];
  for (const w of words) { // mirrors captions.output_words: best-overlap clip per word
    let best = -1, bestOv = 0;
    tl.forEach((x, k) => { if (x.seg.mute) return; const ov =Math.min(x.seg.start + x.dur, w.e) - Math.max(x.seg.start, w.s); if (ov > bestOv) { best = k; bestOv = ov; } });
    if (best < 0 || !(bestOv >= 0.12 || bestOv >= 0.4 * (w.e - w.s))) continue;
    const x = tl[best], s = x.seg.start, e = s + x.dur;
    const o = { w: w.w, s: x.o + Math.max(0, w.s - s), e: x.o + Math.min(e - s, w.e - s), seg: best };
    o.src = s + (o.s - x.o);
    o.emph = st.emphasis !== false && emph.some((t) => Math.abs(t - o.src) < 0.08); // mirrors render.py
    out.push(o);
  }
  return out.sort((a, b) => a.s - b.s);
}

function chunkWords(words, maxWords = 3, maxChars = 18) {
  const chunks = []; let cur = [];
  for (const w of words) {
    if (cur.length) {
      const last = cur[cur.length - 1];
      const chars = cur.reduce((a, x) => a + x.w.length + 1, 0) + w.w.length;
      if (cur.length >= maxWords || chars > maxChars || w.s - last.e > 0.5 || w.seg !== last.seg || /[.?!,;:]$/.test(last.w)) { chunks.push(cur); cur = []; }
    }
    cur.push(w);
  }
  if (cur.length) chunks.push(cur);
  chunks.forEach((c, i) => {
    const nxt = chunks[i + 1];
    c.start = c[0].s;
    c.end = nxt && nxt[0].s - c[c.length - 1].e < 0.45 ? nxt[0].s : c[c.length - 1].e + 0.25;
  });
  return chunks;
}

/* ------------------------------------------------------------------ live 9:16 preview (canvas) */

const CAP_STYLES = {
  bold_pop: { font: "900 {s}px 'Arial Black', Arial", size: 80, fill: "#fff", stroke: "#000", sw: 14, hl: "#FFE500", upper: true },
  clean_box: { font: "600 {s}px 'Segoe UI Semibold', 'Segoe UI', sans-serif", size: 62, fill: "#fff", box: "rgba(0,0,0,.65)", hl: "#7AFF40", upper: false },
  neon: { font: "900 {s}px 'Arial Black', Arial", size: 76, fill: "#fff", stroke: "#FF3CF0", sw: 8, glow: "#FF3CF0", hl: "#00FFFF", upper: true },
  minimal: { font: "700 {s}px 'Segoe UI', sans-serif", size: 60, fill: "#fff", stroke: "#000", sw: 6, hl: null, upper: false },
};

const pv = {
  tl: [], words: [], chunks: [], total: 0, t: 0, k: 0, playing: false, raf: 0,
  rebuild() {
    const segs = activeSegments();
    this.tl = outTimeline(segs);
    this.total = this.tl.length ? this.tl[this.tl.length - 1].o + this.tl[this.tl.length - 1].dur : 0;
    const st = S.proj?.settings || {};
    this.words = outputWords(this.tl);
    this.chunks = chunkWords(this.words, st.caption_words || 3);
    this.layers = polishLayers(this.tl, this.total, st);
    this.speechEnd = this.total;
    if (this.layers.endCard) this.total = this.layers.endCard.s + this.layers.endCard.dur;
    $("#pvScrub").max = this.total || 1;
    $("#previewEmpty").classList.toggle("hidden", !!this.tl.length || S.previewMode !== "live");
    this.t = Math.min(this.t, this.total);
    renderOutStrip();
    if (!this.playing) this.seek(this.t);
  },
  segAt(t) {
    for (let i = this.tl.length - 1; i >= 0; i--) if (t >= this.tl[i].o) return i;
    return 0;
  },
  seek(t) {
    if (!this.tl.length) { this.draw(); return; }
    this.t = clamp(t, 0, this.total);
    this.k = this.segAt(this.t);
    const x = this.tl[this.k];
    const v = $("#pvVideo");
    const target = x.seg.start + Math.min(this.t - x.o, x.dur);
    if (v.readyState >= 1) { v.currentTime = target; v.addEventListener("seeked", () => this.draw(), { once: true }); }
    // the edit timeline drives the rendered video too when that's what the preview shows
    const o = $("#outVideo");
    if (S.previewMode === "rendered" && o.readyState >= 1) o.currentTime = Math.min(this.t, o.duration || this.t);
    this.draw();
  },
  play() {
    if (!this.tl.length) return;
    if (this.t >= this.total - 0.05) this.seek(0);
    this.playing = true; $("#pvPlay").textContent = "❚❚";
    audioStart(this.t);
    const v = $("#pvVideo");
    // the video may not have been positioned yet (seeked before it loaded): put it where the edit is
    const at = this.tl[this.k].seg.start + (this.t - this.tl[this.k].o);
    if (Math.abs(v.currentTime - at) > 0.1) v.currentTime = at;
    v.muted = !$("#pvSound").checked || !!this.tl[this.k].seg.mute;
    let ecWall = null; // past the last clip: the end card plays on the wall clock
    if (this.t >= this.speechEnd - 0.02 && this.layers.endCard) ecWall = performance.now() - (this.t - this.speechEnd) * 1000;
    else v.play().catch(() => { });
    const loop = () => {
      if (!this.playing) return;
      if (ecWall !== null) {
        this.t = this.speechEnd + (performance.now() - ecWall) / 1000;
        if (this.t >= this.total) { this.t = this.total; this.stop(); this.draw(); return; }
        this.draw(); this.raf = requestAnimationFrame(loop); return;
      }
      const x = this.tl[this.k], nx = this.tl[this.k + 1];
      v.muted = !$("#pvSound").checked || !!x.seg.mute; // muted b-roll segments
      const vt = v.currentTime;
      if (vt < x.seg.start - 0.3 || vt > x.seg.start + x.dur + 0.5) {  // not on this clip: put it back, keep the time
        v.currentTime = x.seg.start + clamp(this.t - x.o, 0, x.dur);
        this.raf = requestAnimationFrame(loop); return;
      }
      this.t = x.o + (vt - x.seg.start);
      const switchAt = x.seg.start + x.dur - (nx ? nx.d : 0);
      if (vt >= switchAt - 0.02) {
        if (!nx && this.layers.endCard) { v.pause(); this.t = this.speechEnd; ecWall = performance.now(); this.draw(); this.raf = requestAnimationFrame(loop); return; }
        if (!nx) { this.t = this.total; this.stop(); this.draw(); return; }
        this.k++;
        v.currentTime = nx.seg.start;
        this.t = nx.o;
      }
      this.draw();
      this.raf = requestAnimationFrame(loop);
    };
    this.raf = requestAnimationFrame(loop);
  },
  stop() {
    this.playing = false; cancelAnimationFrame(this.raf);
    $("#pvVideo").pause(); $("#pvPlay").textContent = "▶";
    audioStop();
  },
  draw() {
    const c = $("#previewCanvas"), ctx = c.getContext("2d"), W = c.width, H = c.height;
    ctx.fillStyle = "#000"; ctx.fillRect(0, 0, W, H);
    $("#pvScrub").value = this.t;
    $("#previewTime").textContent = `${fmt(this.t)} / ${fmt(this.total)}`;
    updateOutCursor();
    if (this.playing) audioTick(this.t);
    if (!this.tl.length) return;
    const x = this.tl[this.k], v = $("#pvVideo");
    const st = S.proj.settings;
    const layout = x.seg.layout || st.layout || "track";
    const vw = v.videoWidth, vh = v.videoHeight;
    const srcT = x.seg.start + (this.t - x.o);
    setPvPlayhead(srcT);
    if (vw) {
      if (layout === "fit_blur") {
        const cover = Math.max(W / vw, H / vh);
        ctx.save(); ctx.filter = "blur(18px) brightness(0.8)";
        ctx.drawImage(v, (W - vw * cover) / 2, (H - vh * cover) / 2, vw * cover, vh * cover); ctx.restore();
        const fit = Math.min(W / vw, H / vh);
        ctx.drawImage(v, (W - vw * fit) / 2, (H - vh * fit) / 2, vw * fit, vh * fit);
      } else {
        const ar = W / H, cam = x.seg.camera, f = clamp((this.t - x.o) / Math.max(0.01, x.dur), 0, 1), e = f * f * (3 - 2 * f), amt = x.seg.camera_amount || 0.09;
        const z = Math.max(1, x.seg.zoom || 1) * (cam === "push_in" ? 1 + amt * e : cam === "pull_out" ? 1 + amt * (1 - e) : 1); // mirrors render.py zoompan
        let cw = vw / vh > ar ? vh * ar : vw, ch = vw / vh > ar ? vh : vw / ar;
        cw /= z; ch /= z;
        const [cx, cy] = layout === "center" ? [0.5, 0.45] : trackAt(S.an?.tracks?.runs, srcT);
        const sx = clamp(cx * vw - cw / 2, 0, vw - cw), sy = ch < vh ? clamp(cy * vh - ch / 2, 0, vh - ch) : 0;
        ctx.drawImage(v, sx, sy, cw, ch, 0, 0, W, H);
      }
    }
    // transition hint: fade-in over the overlap window
    const into = this.t - x.o;
    if (x.d > 0 && into < x.d) {
      ctx.fillStyle = `rgba(0,0,0,${0.6 * (1 - into / x.d)})`; ctx.fillRect(0, 0, W, H);
      ctx.fillStyle = "rgba(34,211,238,.9)"; ctx.font = "600 16px Segoe UI"; ctx.textAlign = "left";
      ctx.fillText(`⟡ ${x.type}`, 12, H - 14);
    }
    const scale = H / 1920, L = this.layers || { overlays: [], broll: [] };
    drawBroll(ctx, L, this.t, W, H);
    const tEnd = st.title_mode === "pinned" && st.motion_graphics !== false ? this.speechEnd : Math.min(3.2, Math.max(1.5, this.total));
    if (st.title_enabled && S.plan?.title && this.t < tEnd) drawTitle(ctx, S.plan.title, W, scale, this.t, tEnd, st.motion_graphics !== false, st);
    drawOverlays(ctx, L, this.t, st, W, H, this.total);
    if (st.captions_enabled) {
      const ch = this.chunks.find((c) => this.t >= c.start && this.t < c.end);
      if (ch) drawCaption(ctx, ch, this.t, st, W, H, scale);
    }
    drawEndCard(ctx, L.endCard, this.t, st, W, H);
    if ($("#pvSafe")?.checked) drawSafeZones(ctx, W, H);
  },
};

/* ---- AI polish layers in the live preview (mirrors render.py + captions.py) ---- */

function srcToOut(tl, t) {
  for (const x of tl) if (t >= x.seg.start - 0.05 && t <= x.seg.start + x.dur + 0.05) return x.o + clamp(t - x.seg.start, 0, x.dur);
  return null;
}

const IMG_CACHE = {};
function brollImg(p) {
  if (!IMG_CACHE[p]) { const i = new Image(); i.onload = () => pv.draw(); i.src = media(p); IMG_CACHE[p] = i; }
  return IMG_CACHE[p];
}

function polishLayers(tl, speechEnd, st) {
  const pol = S.an?.polish, L = { overlays: [], broll: [], endCard: null };
  if (!pol || !tl.length) return L;
  const meta = S.proj?.meta || {};
  const faceTop = (t) => { // top of the head in 1920-tall output pixels, from the face track
    const cy = trackAt(S.an?.tracks?.runs, t)[1], H = meta.height || 1920, Wd = meta.width || 1080;
    const ch = Wd / H > 9 / 16 ? H : Wd * 16 / 9, y0 = clamp(cy * H - ch / 2, 0, H - ch);
    return ((cy * H - y0) / ch - 0.11) * 1920;
  };
  const ts = +st.text_scale || 1, pinned = st.title_mode === "pinned" && st.title_enabled !== false && !!S.plan?.title;
  // mirrors mograph.title_bottom (estimated: ~30 px a character at 54 px) and render's top_shift
  const tLines = pinned ? Math.max(1, Math.ceil(S.plan.title.length * 30 * ts / 900)) : 0, tBh = tLines * 62 * ts + 44 * ts;
  const tBottom = Math.max(150, (+st.title_position || 0.16) * 1920 - tBh / 2) + tBh + ((st.pinned_sticker || "").trim() ? 72 * ts : 0);
  Object.assign(L, { ts, pinned, shift: pinned && st.motion_graphics !== false ? Math.max(0, tBottom + 30 + 185 * ts - 430) : 0, card: st.motion_graphics !== false && (st.broll_layout || "card") === "card",
    cardY: Math.max(600, (+st.caption_position || 0.7) * 1920 - 70 - 860 * 0.75 / 2) }); // mirrors mograph.card_center
  if (st.text_overlays !== false) {
    const nSteps = {};
    for (const o of pol.overlays || []) if (o.style === "step") nSteps[o.group] = (nSteps[o.group] || 0) + 1;
    for (const o of pol.overlays || []) {
      if (o.enabled === false) continue;
      const s = srcToOut(tl, o.src_start); if (s == null) continue;
      const e = srcToOut(tl, o.src_end);
      const bottom = L.shift + (o.style === "step" ? 300 + 92 * Math.min(4, nSteps[o.group] || 1) : 480);
      const low = (st.layout || "track") !== "fit_blur" && bottom > faceTop(o.src_start) - 15;
      L.overlays.push({ ...o, s, e: Math.max(e ?? s + 1.5, s + 0.5), zone: low ? "low" : "top" });
    }
    for (const o of L.overlays) if (o.style === "step" && L.overlays.some((p) => p.style === "step" && p.group === o.group && p.zone === "low")) o.zone = "low";
    const titleEnd = st.title_enabled !== false && S.plan?.title && !pinned ? 3.2 : 0;
    for (const o of L.overlays) if (o.s < titleEnd) o.s = titleEnd + 0.1;
  }
  if (st.broll_images !== false) for (const b of pol.broll || []) {
    if (b.enabled === false || !b.image) continue;
    const s = srcToOut(tl, b.src_start); if (s == null) continue;
    let e = srcToOut(tl, b.src_end);
    e = Math.min(e != null && e > s + 1 ? e : s + 2.5, s + 4.5, speechEnd);
    if (e - s >= 1) L.broll.push({ ...b, s, e, img: brollImg(b.image) });
  }
  const ec = pol.end_card;
  if (ec?.enabled && st.motion_graphics !== false && (ec.headline || ec.takeaway || ec.cta)) {
    const spec = outroSpec(ec, pol.overlays || [], st), T = outroTiming(spec);
    L.endCard = { ...ec, mg: true, spec, T, s: speechEnd, dur: T.total }; // starts on the frozen last frame: no fade
  } else if (ec?.enabled && ec.headline) L.endCard = { ...ec, s: speechEnd - 0.45, dur: ec.duration || 2.5 };
  return L;
}

/* ---- the motion-graphics outro (mirrors mograph.outro_spec / outro_timing; the looks roughly) ---- */

const ease = {
  outExpo: (x) => (x >= 1 ? 1 : 1 - 2 ** (-10 * x)), outCubic: (x) => 1 - (1 - x) ** 3, inCubic: (x) => x ** 3,
  inOutCubic: (x) => (x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2),
  outBack: (x, s = 1.70158) => 1 + (s + 1) * (x - 1) ** 3 + s * (x - 1) ** 2,
};
const prog = (t, s, d) => (d > 0 ? clamp((t - s) / d, 0, 1) : +(t >= s));

function outroSpec(ec, overlays, st) {
  const ov = overlays.filter((o) => o.enabled !== false && String(o.text || "").trim()).sort((a, b) => (a.src_start || 0) - (b.src_start || 0));
  let recap = [];
  if (ec.recap !== false) {
    const groups = new Map();
    for (const o of ov) if (o.style === "step") { if (!groups.has(o.group)) groups.set(o.group, []); groups.get(o.group).push(o.text.trim()); }
    let best = [];
    for (const g of groups.values()) if (g.length > best.length) best = g;
    recap = best.length >= 2 ? best.slice(0, 4) : ov.filter((o) => o.style === "headline").map((o) => o.text.trim()).slice(0, 3);
    recap = recap.map((r) => r.replace(/^\s*(?:\d+\s*[.):-]|[→>•-])\s*/, "").trim()).filter(Boolean); // the recap numbers its items
    if (recap.length < 2) recap = [];
  }
  return { recap, takeaway: (ec.takeaway || "").trim().replace(/(?<!\.)\.\s*$/, ""), cta: (ec.cta || "").trim(), brand: (ec.headline || "").trim(),
    subline: (ec.subline || "").trim(), color: st.brand_color || "#7C5CFF", accent: st.emphasis_color || "#22D3EE",
    scale: Math.min(1.6, Math.max(0.7, +st.text_scale || 1)) };
}

function outroTiming(spec, fps = 30) {
  let t = 0.35; const T = {};
  if (spec.recap.length) { T.recap = t; t += 0.16 * spec.recap.length + 0.95; }
  if (spec.takeaway) { T.takeaway = t; t += 1.3; }
  if (spec.cta) { T.cta = t; t += 0.5; }
  T.brand = t; T.total = Math.round(Math.max(t + 1.5, 2.8) * fps) / fps;
  return T;
}

const OUTRO_SNAP = document.createElement("canvas");
const OUTRO_Y = { recap: 760, takeaway: 760, cta: 1040, brand: 1290, subline: 1370 }; // mograph.OUTRO_Y
const shade = (hex, k) => { const h = (hex || "#7C5CFF").replace("#", ""); return `rgb(${[0, 2, 4].map((i) => Math.round(parseInt(h.slice(i, i + 2), 16) * k)).join(",")})`; };

function drawOutro(ctx, ec, t, W, H) {
  const sc = H / 1920, age = t - ec.s, { spec, T } = ec;
  const ks = spec.scale || 1, Y = OUTRO_Y; // above the platforms' bottom caption / account bar
  const BLACK = (s) => `900 ${s * sc * ks}px 'Segoe UI Black', 'Arial Black', Arial`, BRAND = (s) => `700 ${s * sc * ks}px Bahnschrift, 'Segoe UI', Arial`;
  // backdrop: the frozen last frame, pushed in, defocused, darkened and tinted
  OUTRO_SNAP.width = W; OUTRO_SNAP.height = H;
  OUTRO_SNAP.getContext("2d").drawImage(ctx.canvas, 0, 0);
  const d = ease.outCubic(prog(age, 0, 0.6)), z = 1 + 0.1 * ease.inOutCubic(prog(age, 0, T.total));
  ctx.save();
  ctx.filter = `blur(${16 * sc * d}px)`;
  ctx.drawImage(OUTRO_SNAP, W * (1 - z) / 2, H * 0.42 * (1 - z), W * z, H * z);
  ctx.filter = "none";
  ctx.fillStyle = `rgba(0,0,0,${0.62 * d})`; ctx.fillRect(0, 0, W, H);
  const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, shade(spec.color, 0.55)); g.addColorStop(1, "#05050a");
  ctx.globalAlpha = 0.45 * d; ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const text = (s, x, y, font, color, a = 1, k = 1, align = "center") => {
    if (a <= 0.003) return;
    ctx.save(); ctx.globalAlpha = Math.min(1, a); ctx.translate(x * sc, y * sc); ctx.scale(k, k);
    ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.shadowColor = "rgba(0,0,0,.55)"; ctx.shadowBlur = 12 * sc; ctx.shadowOffsetY = 5 * sc;
    ctx.fillText(s, 0, 0); ctx.restore();
  };
  if (T.recap != null) { // the video's own points, numbered, sliding in; they slide off for the takeaway
    const n = spec.recap.length, y0 = Y.recap - (n - 1) * 66 * ks;
    const out = (k) => (T.takeaway != null ? ease.inCubic(prog(age, T.takeaway - 0.34 + 0.04 * k, 0.26)) : 0);
    ctx.font = BLACK(66);
    const fit = spec.recap.map((r) => Math.min(1, (820 - 130 * ks) / Math.max(1, ctx.measureText(r.toUpperCase()).width / sc)));
    const col = 540 - Math.max(...spec.recap.map((r, k) => 96 + 28 + ctx.measureText(r.toUpperCase()).width / sc * fit[k])) / 2;
    ctx.save(); ctx.letterSpacing = `${9 * sc}px`;
    text("QUICK RECAP", 540, y0 - 100 * ks + 16 * (1 - ease.outCubic(prog(age, T.recap - 0.05, 0.3))), BRAND(38), spec.accent, prog(age, T.recap - 0.05, 0.3) * (1 - out(0)));
    ctx.restore();
    spec.recap.forEach((r, k) => {
      const p = prog(age, T.recap + 0.16 * k, 0.45); if (p <= 0) return;
      const q = out(k), off = -170 * (1 - ease.outExpo(p)) + 160 * q, a = Math.min(1, p * 4) * (1 - q), y = y0 + k * 132 * ks;
      ctx.save(); ctx.globalAlpha = a; ctx.fillStyle = spec.color; ctx.beginPath();
      ctx.roundRect((col + off) * sc, (y - 37) * sc, 96 * sc, 74 * sc, 16 * sc); ctx.fill(); ctx.restore();
      text(String(k + 1).padStart(2, "0"), col + off + 48, y, BRAND(48), "#fff", a);
      text(r.toUpperCase(), col + off + 124, y, BLACK(66 * fit[k]), "#fff", a, 1, "left");
    });
  }
  if (T.takeaway != null) { // the one line to remember: words pop in, an accent bar draws underneath
    let size = 96, lines;
    for (size of [96, 84, 74, 64]) { ctx.font = BLACK(size); lines = wrapText(ctx, spec.takeaway.toUpperCase(), 820 * sc); if (lines.length <= 3) break; }
    const lh = size * 1.1 * ks; let j = 0;
    lines.forEach((ln, li) => {
      ctx.font = BLACK(size);
      const words = ln.split(" "), sp = ctx.measureText(" ").width / sc, ws = words.map((w) => ctx.measureText(w).width / sc);
      let x = 540 - (ws.reduce((a, b) => a + b, 0) + sp * (words.length - 1)) / 2;
      const y = Y.takeaway + (li - (lines.length - 1) / 2) * lh;
      words.forEach((w, i) => {
        const p = prog(age, T.takeaway + 0.06 * j++, 0.42), b = ease.outBack(p, 2);
        if (p > 0) text(w, x + ws[i] / 2, y + 44 * (1 - b), BLACK(size), "#fff", p * 5, 0.4 + 0.6 * b);
        x += ws[i] + sp;
      });
    });
    const bp = ease.outExpo(prog(age, T.takeaway + 0.06 * j + 0.15, 0.55));
    if (bp > 0) { ctx.fillStyle = spec.accent; ctx.globalAlpha = 1; ctx.fillRect((540 - 120 * bp) * sc, (Y.takeaway + lines.length * lh / 2 + 29) * sc, 240 * bp * sc, 10 * sc); }
  }
  if (T.cta != null) { // call-to-action pill: pops in, then breathes
    const p = prog(age, T.cta, 0.48), wave = age > T.cta + 0.6 ? Math.sin(2 * Math.PI * 1.3 * (age - T.cta - 0.6)) : 0;
    const k = (0.25 + 0.75 * ease.outBack(p, 2.4)) * (1 + 0.022 * wave), label = spec.cta.toUpperCase() + "  →";
    ctx.font = BLACK(50);
    const pw = Math.min(820, ctx.measureText(label).width / sc + 85 * ks), ph = (50 * 0.72 + 62) * ks;
    ctx.save(); ctx.globalAlpha = Math.min(1, p * 5); ctx.translate(540 * sc, Y.cta * sc); ctx.scale(k, k);
    ctx.shadowColor = spec.color; ctx.shadowBlur = 40 * sc * (0.8 + 0.2 * wave);
    ctx.fillStyle = spec.color; ctx.beginPath(); ctx.roundRect(-pw / 2 * sc, -ph / 2 * sc, pw * sc, ph * sc, ph / 2 * sc); ctx.fill(); ctx.restore();
    text(label, 540, Y.cta, BLACK(50), "#fff", p * 5, k);
  }
  if (spec.brand) { // lockup: letters track in from wide spacing, rules draw out to both sides
    const tr = 46 + (12 - 46) * ease.outExpo(prog(age, T.brand, 0.9)), a = prog(age, T.brand, 0.3);
    ctx.save(); ctx.letterSpacing = `${tr * sc}px`; ctx.font = BRAND(64);
    const bw = ctx.measureText(spec.brand.toUpperCase()).width / sc;
    text(spec.brand.toUpperCase(), 540 + tr / 2, Y.brand + 10 * (1 - ease.outCubic(a)), BRAND(64), "#fff", a * 1.5);
    ctx.restore();
    const lp = ease.outExpo(prog(age, T.brand + 0.2, 0.6)) * Math.min(1, ((1080 - bw) / 2 - 80) / 130);
    if (lp > 0.1) { ctx.fillStyle = spec.accent; ctx.globalAlpha = lp; for (const side of [-1, 1]) ctx.fillRect((540 + side * (bw / 2 + 30 + 65 * lp) - 65 * lp) * sc, (Y.brand - 2) * sc, 130 * lp * sc, 4 * sc); }
  }
  if (spec.subline) { const sp = prog(age, T.brand + 0.35, 0.4); text(spec.subline, 540, Y.subline + 14 * (1 - ease.outCubic(sp)), `600 ${38 * sc * ks}px 'Segoe UI Semibold', 'Segoe UI'`, "#d8d8d8", sp); }
  ctx.restore();
}

function boxText(ctx, text, cx, cy, size, font, fill, box, scale, alpha = 1, k = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.translate(cx, cy); ctx.scale(k, k);
  ctx.font = font.replace("{s}", size);
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  const w = ctx.measureText(text).width, p = size * 0.3;
  ctx.fillStyle = box; ctx.beginPath(); ctx.roundRect(-w / 2 - p, -size * 0.62 - p * 0.5, w + p * 2, size * 1.24 + p, 6 * scale); ctx.fill();
  ctx.fillStyle = fill; ctx.fillText(text, 0, size * 0.04);
  ctx.restore();
}

function drawBroll(ctx, L, t, W, H) {
  L.broll.forEach((b, i) => {
    if (t < b.s || t > b.e || !b.img.complete || !b.img.naturalWidth) return;
    const f = (t - b.s) / (b.e - b.s), z = i % 2 === 0 ? 1 + 0.07 * f : 1.07 - 0.07 * f;
    if (L.card) { // mograph.Card: pops up with a little overshoot and twist, eased Ken Burns inside
      const sc = H / 1920, T = b.e - b.s, age = t - b.s, p = prog(age, 0, 0.45), q = ease.inCubic(prog(age, T - 0.28, 0.28));
      const k = (0.7 + 0.3 * ease.outBack(p, 1.6)) * (1 - 0.08 * q), rot = (-3 * (1 - ease.outCubic(p)) + 2 * q) * Math.PI / 180;
      const cw = 860 * sc, ch = cw * 0.75, cy = (L.cardY + 90 * (1 - ease.outCubic(p)) + 70 * q) * sc;
      const iw = b.img.naturalWidth, ih = b.img.naturalHeight, cover = Math.max(cw / iw, ch / ih) * z;
      ctx.save(); ctx.globalAlpha = Math.min(1, p * 4) * (1 - q); ctx.translate(W / 2, cy); ctx.rotate(rot); ctx.scale(k, k);
      ctx.shadowColor = "rgba(0,0,0,.55)"; ctx.shadowBlur = 30 * sc; ctx.shadowOffsetY = 20 * sc;
      ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.roundRect(-cw / 2, -ch / 2, cw, ch, 34 * sc); ctx.fill();
      ctx.shadowColor = "transparent"; const r = 10 * sc;
      ctx.beginPath(); ctx.roundRect(-cw / 2 + r, -ch / 2 + r, cw - 2 * r, ch - 2 * r, 24 * sc); ctx.clip();
      ctx.drawImage(b.img, -iw * cover / 2, -ih * cover / 2, iw * cover, ih * cover);
      ctx.restore(); return;
    }
    const iw = b.img.naturalWidth, ih = b.img.naturalHeight, cover = Math.max(W / iw, H / ih) * z;
    ctx.save();
    ctx.globalAlpha = Math.min(1, (t - b.s) / 0.25, (b.e - t) / 0.25);
    ctx.drawImage(b.img, (W - iw * cover) / 2, (H - ih * cover) / 2, iw * cover, ih * cover);
    ctx.restore();
  });
}

function drawOverlays(ctx, L, t, st, W, H, total) {
  const scale = H / 1920, brand = st.brand_color || "#7C5CFF", mg = st.motion_graphics !== false, ts = L.ts || 1, shift = L.shift || 0;
  const groups = {};
  for (const o of L.overlays) {
    if (o.style === "step") { (groups[o.group] ||= []).push(o); continue; }
    const e = Math.min(Math.max(o.e + 0.6, o.s + 1.8), total);
    if (t < o.s || t > e || e - o.s < 0.8) continue;
    const age = t - o.s, fade = Math.min(1, age / 0.08, (e - t) / 0.18);
    if (o.style === "label") {
      boxText(ctx, o.text, W / 2, 1150 * scale, 50 * scale * ts, "600 {s}px 'Segoe UI Semibold', 'Segoe UI'", "#141414", "#fff", scale, fade, age < 0.16 ? 0.8 + 0.2 * age / 0.16 : 1);
    } else if (o.style === "stat" && mg && parseStat(o.text)) { // mograph.Stat: a number that counts up on a white card
      const [pre, val, dec, commas, suf, label] = parseStat(o.text), y = (o.zone === "low" ? 1110 : 430 + shift) * scale;
      const v = val * ease.outExpo(prog(age, 0.12, 0.95)), k = (0.4 + 0.6 * ease.outBack(prog(age, 0, 0.36), 1.8)) * (1 - 0.12 * ease.inCubic(prog(t, e - 0.2, 0.2)));
      const num = pre + (commas ? v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec }) : v.toFixed(dec)) + suf;
      ctx.save(); ctx.globalAlpha = fade; ctx.translate(W / 2, y); ctx.scale(k, k);
      ctx.font = `900 ${110 * scale * ts}px 'Segoe UI Black', 'Arial Black', Arial`; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      const bw = Math.max(ctx.measureText(num).width, label ? 380 * scale * ts : 0) + 90 * scale * ts, bh = (label ? 230 : 170) * scale * ts;
      ctx.fillStyle = "#fff"; ctx.beginPath(); ctx.roundRect(-bw / 2, -bh / 2, bw, bh, 26 * scale * ts); ctx.fill();
      ctx.fillStyle = "#141414"; ctx.fillText(num, 0, (label ? -24 : 0) * scale * ts);
      if (label) { ctx.font = `700 ${38 * scale * ts}px Bahnschrift, 'Segoe UI'`; ctx.fillStyle = brand; ctx.fillText(label.toUpperCase(), 0, 70 * scale * ts); }
      ctx.restore();
    } else {
      const k = mg ? (0.35 + 0.65 * ease.outBack(prog(age, 0, 0.38), 2)) * (1 - 0.14 * ease.inCubic(prog(t, e - 0.2, 0.2))) // mograph.Headline
        : age < 0.12 ? 0.6 + 0.48 * age / 0.12 : age < 0.22 ? 1.08 - 0.08 * (age - 0.12) / 0.1 : 1;
      boxText(ctx, o.text.toUpperCase(), W / 2, (o.zone === "low" ? 1110 : 430 + shift) * scale, 72 * scale * ts, mg ? "900 {s}px 'Segoe UI Black', 'Arial Black', Arial" : "900 {s}px 'Arial Black', Arial", "#fff", brand, scale, fade, k);
    }
  }
  for (const steps of Object.values(groups)) {
    steps.sort((a, b) => a.s - b.s);
    const gEnd = Math.min(Math.max(...steps.map((o) => o.e)) + 1.2, total);
    steps.slice(0, 4).forEach((o, i) => {
      if (t < o.s || t > gEnd || gEnd - o.s < 0.6) return;
      const age = t - o.s, slide = Math.min(1, age / 0.2);
      const dim = steps[i + 1] && t > steps[i + 1].s ? 0.44 : 1;
      const y = ((o.zone === "low" ? 940 : 300 + shift) + i * 92 * ts) * scale;
      const x = mg ? W / 2 + scale * (-140 * (1 - ease.outExpo(prog(age, 0, 0.42))) + 90 * ease.inCubic(prog(t, gEnd - 0.26, 0.26))) // mograph.Step
        : W / 2 - 70 * scale * (1 - slide);
      boxText(ctx, (i ? "→ " : "") + o.text.toUpperCase(), x, y, 50 * scale * ts,
        mg ? "900 {s}px 'Segoe UI Black', 'Arial Black', Arial" : "900 {s}px 'Arial Black', Arial", "#fff", brand, scale, Math.min(1, age / 0.14, (gEnd - t) / 0.2) * dim);
    });
  }
}

function drawEndCard(ctx, ec, t, st, W, H) {
  if (!ec || t < ec.s) return;
  if (ec.mg) { drawOutro(ctx, ec, t, W, H); return; }
  const scale = H / 1920, a = Math.min(1, (t - ec.s) / 0.45), age = t - ec.s;
  ctx.save();
  ctx.globalAlpha = a;
  const g = ctx.createLinearGradient(0, 0, W, H); g.addColorStop(0, "#1b1340"); g.addColorStop(1, "#06060c");
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  ctx.textAlign = "center"; ctx.textBaseline = "middle";
  if (age > 0.15) {
    ctx.globalAlpha = Math.min(1, (age - 0.15) / 0.25);
    const k = Math.min(1, 0.85 + 0.15 * (age - 0.15) / 0.3);
    ctx.font = `900 ${84 * scale * k}px 'Arial Black', Arial`; ctx.fillStyle = "#fff";
    ctx.fillText(ec.headline, W / 2, 860 * scale);
  }
  if (age > 0.25) { ctx.globalAlpha = Math.min(1, (age - 0.25) / 0.2); ctx.fillStyle = st.brand_color || "#7C5CFF"; ctx.fillRect(W / 2 - 120 * scale, 920 * scale, 240 * scale, 10 * scale); }
  if (age > 0.35) {
    ctx.globalAlpha = Math.min(1, (age - 0.35) / 0.3);
    ctx.font = `600 ${46 * scale}px 'Segoe UI Semibold', 'Segoe UI'`; ctx.fillStyle = "#d8d8d8";
    ctx.fillText(ec.subline || "", W / 2, 990 * scale);
  }
  ctx.restore();
}

/* Where TikTok / Reels / Shorts put their own buttons and text: keep titles, captions and CTAs out of these. */
const SAFE = { top: 140, bottom: 1440, right: [940, 880, 1660] }; // px of 1080x1920; right column x from, y range
function parseStat(text) { // mirrors mograph.parse_stat
  const m = /^([^\d]{0,3}?)(\d[\d,]*(?:\.\d+)?)([kKmMbB%+x×]{0,2})\s*(.*)$/.exec(String(text).trim());
  if (!m) return null;
  const val = parseFloat(m[2].replace(/,/g, "")), dec = m[2].includes(".") ? m[2].split(".")[1].length : 0;
  return [m[1], val, dec, m[2].includes(",") || val >= 10000, m[3], m[4].trim()];
}
function drawSafeZones(ctx, W, H) {
  const s = H / 1920;
  ctx.save(); ctx.fillStyle = "rgba(255,46,46,.22)"; ctx.strokeStyle = "rgba(255,90,90,.8)"; ctx.setLineDash([6, 4]);
  ctx.fillRect(0, 0, W, SAFE.top * s); ctx.fillRect(0, SAFE.bottom * s, W, H - SAFE.bottom * s);
  ctx.fillRect(SAFE.right[0] * s, SAFE.right[1] * s, W - SAFE.right[0] * s, (SAFE.right[2] - SAFE.right[1]) * s);
  ctx.strokeRect(0.5, SAFE.top * s, W - 1, (SAFE.bottom - SAFE.top) * s);
  ctx.fillStyle = "rgba(255,255,255,.85)"; ctx.font = `600 ${11 * s * 2}px Segoe UI`; ctx.textAlign = "center";
  ctx.fillText("app UI covers this", W / 2, (SAFE.bottom + 60) * s); ctx.restore();
}

function drawTitle(ctx, text, W, scale, t = 1, end = 3.2, mg = false, st = {}) {
  ctx.save();
  const ts = +st.text_scale || 1, pinned = mg && st.title_mode === "pinned";
  const size = (pinned ? 54 : 70) * scale * ts;
  ctx.font = mg ? `900 ${size}px 'Segoe UI Black', 'Arial Black', Arial` : `900 ${size}px 'Arial Black', Arial`;
  ctx.textAlign = "center"; ctx.textBaseline = "top";
  const lines = wrapText(ctx, pinned ? text : text.toUpperCase(), W - 180 * scale);
  const pad = 22 * scale * ts, lh = size * 1.15;
  const bw = Math.max(...lines.map((l) => ctx.measureText(l).width)) + pad * 2;
  const bh = lines.length * lh + pad * 2 - (lh - size);
  const top = mg ? Math.max(150 * scale, (+st.title_position || 0.16) * 1920 * scale - bh / 2) + pad : 250 * scale; // mograph.Title
  // mograph.Title: the box wipes open from the centre, then the whole title lifts away
  const q = mg ? ease.inCubic(prog(t, end - 0.28, 0.28)) : 0, sx = mg ? ease.outExpo(prog(t, 0.05, 0.34)) : 1;
  ctx.globalAlpha = 1 - q; ctx.translate(0, -40 * scale * q);
  ctx.fillStyle = pinned ? "#fff" : "#FFE500";
  ctx.beginPath(); ctx.roundRect(W / 2 - bw * sx / 2, top - pad, bw * sx, bh, (pinned ? 14 : 10) * scale); ctx.fill();
  ctx.fillStyle = "#141414";
  if (mg) ctx.globalAlpha = (1 - q) * prog(t, 0.15, 0.15);
  lines.forEach((l, i) => ctx.fillText(l, W / 2, top + i * lh));
  if (pinned && (st.pinned_sticker || "").trim() && t > 0.85) { // the sticker under a pinned title
    ctx.globalAlpha = (1 - q) * prog(t, 0.85, 0.3);
    boxText(ctx, st.pinned_sticker.trim(), W / 2, top - pad + bh + 40 * scale * ts, 32 * scale * ts, "900 {s}px 'Segoe UI Black', 'Arial Black', Arial", "#fff", "#FF2E2E", scale, (1 - q) * prog(t, 0.85, 0.3));
  }
  ctx.restore();
}

function wrapText(ctx, text, maxW) {
  const words = text.split(/\s+/), lines = [];
  let cur = "";
  for (const w of words) {
    const t = cur ? cur + " " + w : w;
    if (ctx.measureText(t).width > maxW && cur) { lines.push(cur); cur = w; } else cur = t;
  }
  if (cur) lines.push(cur);
  return lines;
}

function drawCaption(ctx, chunk, t, st, W, H, scale) {
  const sty = CAP_STYLES[st.caption_style] || CAP_STYLES.bold_pop;
  const age = t - chunk.start;
  const pop = sty.hl && age < 0.09 ? 0.82 + 0.18 * (age / 0.09) : 1;
  let size = sty.size * scale * pop;
  ctx.save();
  ctx.font = sty.font.replace("{s}", size);
  const words = chunk.map((w) => (sty.upper ? w.w.toUpperCase() : w.w));
  const space = ctx.measureText(" ").width;
  let widths = words.map((w) => ctx.measureText(w).width);
  let total = widths.reduce((a, b) => a + b, 0) + space * (words.length - 1);
  const maxW = W - 140 * scale;
  if (total > maxW) { const f = maxW / total; size *= f; ctx.font = sty.font.replace("{s}", size); widths = widths.map((x) => x * f); total = maxW; }
  const y = H * (st.caption_position ?? 0.7);
  let x = W / 2 - total / 2;
  ctx.textBaseline = "middle"; ctx.textAlign = "left"; ctx.lineJoin = "round";
  if (sty.box) {
    const p = 14 * scale;
    ctx.fillStyle = sty.box; ctx.beginPath();
    ctx.roundRect(x - p, y - size * 0.62 - p / 2, total + p * 2, size * 1.24 + p, 8 * scale); ctx.fill();
  }
  const cur = chunk.findIndex((w, i) => t >= (i === 0 ? chunk.start : w.s) && (i === chunk.length - 1 || t < chunk[i + 1].s));
  words.forEach((w, i) => {
    if (sty.glow) { ctx.shadowColor = sty.glow; ctx.shadowBlur = 14 * scale; }
    if (sty.stroke) { ctx.strokeStyle = sty.stroke; ctx.lineWidth = sty.sw * scale; ctx.strokeText(w, x, y); }
    ctx.shadowBlur = 0;
    ctx.fillStyle = chunk[i].emph ? (st.emphasis_color || "#22D3EE") : sty.hl && i === cur ? sty.hl : sty.fill;
    ctx.fillText(w, x, y);
    x += widths[i] + space;
  });
  ctx.restore();
}

function renderOutStrip() {
  const el = $("#outStrip");
  if (!pv.tl.length) { el.innerHTML = ""; renderEditTimeline(); return; }
  el.innerHTML = pv.tl.map((x, i) => `<div class="os ${x.seg.kind} ${S.sel === x.seg.id ? "sel" : ""}" data-i="${i}"
      style="width:${(100 * (x.dur - (pv.tl[i + 1]?.d || 0))) / pv.total}%" title="#${i + 1} ${fmt(x.seg.start)}–${fmt(x.seg.end)}${x.type !== "cut" ? " · " + x.type : ""}">${i + 1}</div>`).join("")
    + `<div class="cursor" id="outCursor"></div>`;
  renderEditTimeline();
  $$(".os", el).forEach((d) => d.onclick = () => { const x = pv.tl[+d.dataset.i]; selectSeg(x.seg.id); pv.seek(x.o + 0.01); });
}
function updateOutCursor() { const c = $("#outCursor"); if (c && pv.total) c.style.left = `${(100 * pv.t) / pv.total}%`; setEtPlayhead(); }

/* ------------------------------------------------------------------ edited-video timeline (output time) */

S.epx = 30; S.etlFit = null; S.tlView = "edit"; S.undo = [];
const EX = (t) => t * S.epx;

function outToSrc(t) {
  for (const x of pv.tl) if (t >= x.o - 1e-3 && t <= x.o + x.dur + 1e-3) return x.seg.start + clamp(t - x.o, 0, x.dur);
  return null;
}
function thumbAt(src) {
  const m = S.proj?.meta;
  if (!m?.thumb_count) return "";
  const i = clamp(Math.floor(src / m.thumb_interval), 0, m.thumb_count - 1) + 1;
  return media(`thumbs/${String(i).padStart(5, "0")}.jpg`);
}

function snapshot() {
  S.undo.push(JSON.stringify({ segs: S.plan?.segments, pol: S.an?.polish, snd: S.an?.sounds }));
  if (S.undo.length > 40) S.undo.shift();
}
function undoEdit() {
  const u = S.undo.pop();
  if (!u) return toast("Nothing to undo");
  const { segs, pol, snd } = JSON.parse(u);
  if (segs && S.plan) { S.plan.segments = segs; S.planDirty = true; }
  if (pol && S.an) { S.an.polish = pol; markPolDirty(); }
  if (snd && S.an && JSON.stringify(snd) !== JSON.stringify(S.an.sounds)) saveSounds(snd);
  pv.rebuild(); renderEditLane(); renderTab(); renderRenderActions();
}

function renderEditTimeline() {
  if (S.tlView !== "edit") return;
  const inner = $("#etInner");
  if (!pv.tl.length) {
    $("#etVideo").innerHTML = `<div class="muted" style="padding:16px 10px">The edited timeline appears after the AI edit plan.</div>`;
    ["#etRuler", "#etBroll", "#etText", "#etCap", "#etAudio"].forEach((s) => $(s).innerHTML = "");
    return;
  }
  const total = pv.total, sc = $("#etScroll");
  if (S.etlFit !== S.pid && sc.clientWidth) { S.epx = clamp((sc.clientWidth - 30) / total, 5, 300); $("#etZoom").value = S.epx; S.etlFit = S.pid; }
  inner.style.width = EX(total) + 40 + "px";
  // ruler
  const step = S.epx > 60 ? 1 : S.epx > 25 ? 2 : S.epx > 12 ? 5 : 10;
  let r = "";
  for (let t = 0; t <= total; t += step) r += `<div class="tick" style="left:${EX(t)}px">${fmt(t).replace(/\.\d$/, "")}</div>`;
  $("#etRuler").innerHTML = r;
  // video track
  const cams = { push_in: "⤢ push", pull_out: "⤡ pull", punch_in: "◎ punch" };
  $("#etVideo").innerHTML = pv.tl.map((x, i) => {
    const s = x.seg, mid = s.start + x.dur / 2;
    return `<div class="eclip ${s.kind} ${S.sel === s.id ? "sel" : ""} ${s.mute ? "muted-clip" : ""}" data-k="${i}"
        style="left:${EX(x.o)}px;width:${Math.max(4, EX(x.dur) - 1)}px;background-image:url('${thumbAt(mid)}')"
        title="#${i + 1} · source ${fmt(s.start)}–${fmt(s.end)} (${x.dur.toFixed(2)}s)${s.camera && s.camera !== "none" ? " · " + s.camera : ""}${s.direction ? "\nDirector: " + esc(s.direction) : ""}">
        <span class="h l" data-h="l"></span><span class="lab">${i + 1}${cams[s.camera] ? ` <i>${cams[s.camera]}</i>` : ""}${s.mute ? " 🔇" : ""}</span><span class="h r" data-h="r"></span></div>`
      + (x.d > 0 ? `<div class="etr" data-k="${i}" style="left:${EX(x.o)}px;width:${Math.max(10, EX(x.d))}px" title="Transition: ${esc(x.type)} (${x.d.toFixed(2)}s), click to change in the Edit tab">⟡</div>` : "");
  }).join("");
  // b-roll
  const L = pv.layers || { broll: [], overlays: [] };
  $("#etBroll").innerHTML = (L.broll || []).map((b) => `<div class="eblk broll" data-kind="broll" data-id="${b.id}"
      style="left:${EX(b.s)}px;width:${Math.max(8, EX(b.e - b.s))}px;background-image:url('${media(b.image)}')" title="B-roll ${fmt(b.s)}–${fmt(b.e)}\n${esc(b.prompt || "")}">
      <span class="h l" data-h="l"></span><span class="h r" data-h="r"></span></div>`).join("");
  // text: hook title, overlays, end card
  const st = S.proj.settings;
  let tx = st.title_enabled !== false && S.plan?.title
    ? `<div class="eblk title" style="left:0;width:${EX(Math.min(3.2, total))}px" title="Hook title (edit in Overview)">${esc(S.plan.title)}</div>` : "";
  tx += (L.overlays || []).map((o) => `<div class="eblk text ${o.style}" data-kind="overlays" data-id="${o.id}"
      style="left:${EX(o.s)}px;width:${Math.max(8, EX(Math.max(o.e - o.s, 0.6)))}px" title="${esc(o.style)}: ${esc(o.text)}">
      <span class="h l" data-h="l"></span>${esc(o.text)}<span class="h r" data-h="r"></span></div>`).join("");
  if (L.endCard) tx += `<div class="eblk endcard" style="left:${EX(L.endCard.s)}px;width:${EX(total - L.endCard.s)}px" title="Outro (edit in Polish)">${esc(L.endCard.mg ? "Outro: " + (L.endCard.takeaway || L.endCard.cta || L.endCard.headline) : L.endCard.headline)}</div>`;
  $("#etText").innerHTML = tx;
  // captions
  $("#etCap").innerHTML = pv.chunks.map((ch) => `<div class="ecap-b" data-t="${ch.start}" style="left:${EX(ch.start)}px;width:${Math.max(4, EX(ch.end - ch.start) - 1)}px"
      title="${esc(ch.map((w) => w.w).join(" "))}">${esc(ch.map((w) => w.w).join(" "))}</div>`).join("");
  // audio: music, your sounds, automatic sound effects
  let au = "";
  if (st.music_file) au += `<div class="emusic" style="left:0;width:${EX(total)}px" title="Music: ${esc(st.music_file)} (Audio tab)">♪ ${esc(st.music_file)}${st.music_ducking !== false ? " · ducked" : ""}</div>`;
  au += (S.an?.sounds || []).map((s, i) => {
    const d = S.lib.sounds.find((x) => x.name === s.file)?.duration || 0.5;
    return `<div class="esnd" data-snd="${i}" style="left:${EX(s.t)}px;width:${Math.max(18, EX(d))}px" title="${esc(s.file)} at ${fmt(s.t)}: drag to move">🔊 ${esc(s.file)}</div>`;
  }).join("");
  if (st.sfx !== false) {
    const cues = [];
    if (S.plan?.title && st.title_enabled !== false) cues.push([0.05, "impact"]);
    pv.tl.forEach((x) => { if (x.d > 0) cues.push([x.o - 0.08, "swoosh"]); });
    (L.broll || []).forEach((b) => cues.push([b.s - 0.1, "swoosh"]));
    (L.overlays || []).forEach((o) => cues.push([o.s, o.style === "step" ? "tick" : "pop"]));
    if (L.endCard?.mg) { // mirrors render.sfx_cues: freeze, recap items, takeaway, CTA, brand
      const s0 = L.endCard.s, T = L.endCard.T;
      cues.push([s0, "whoosh"]);
      L.endCard.spec.recap.forEach((_, k) => cues.push([s0 + T.recap + 0.16 * k + 0.08, "tick"]));
      if (T.takeaway != null) cues.push([s0 + T.takeaway, "whoosh"]);
      if (T.cta != null) cues.push([s0 + T.cta, "pop"]);
      cues.push([s0 + T.brand + 0.1, "chime"]);
    } else if (L.endCard) cues.push([L.endCard.s + 0.6, "chime"]);
    au += cues.map(([t, n]) => `<div class="esfx" style="left:${EX(Math.max(0, t))}px" title="Auto sound effect: ${n}">◆</div>`).join("");
  }
  $("#etAudio").innerHTML = au;
  setEtPlayhead();
}
function setEtPlayhead() {
  const p = $("#etPlayhead");
  if (p) p.style.left = EX(pv.t) + "px";
  const lbl = $("#etPhTime");
  if (lbl) lbl.textContent = fmt(pv.t);
  keepInView($("#etScroll"), EX(pv.t));
  const tm = $("#etTime");
  if (tm) tm.textContent = `${fmt(pv.t)} / ${fmt(pv.total)}`;
}

function etTime(e) { return Math.max(0, (e.clientX - $("#etInner").getBoundingClientRect().left) / S.epx); }

function initEditTimeline() {
  const inner = $("#etInner");
  inner.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    const t0 = etTime(e), handle = e.target.dataset.h;
    const clip = e.target.closest(".eclip"), blk = e.target.closest(".eblk[data-kind]"), snd = e.target.closest(".esnd");
    const tr = e.target.closest(".etr"), cap = e.target.closest(".ecap-b");
    let move = null, up = null, started = false;
    const begin = () => { if (!started) { started = true; snapshot(); } };
    if (tr) { const x = pv.tl[+tr.dataset.k]; selectSeg(x.seg.id); S.tab = "plan"; renderTabs(); return; }
    if (clip) {
      const x = pv.tl[+clip.dataset.k], seg = x.seg, s0 = seg.start, e0 = seg.end;
      selectSeg(seg.id);
      if (handle) {  // trim
        // While dragging, the edge you hold follows the mouse and nothing else moves (CapCut-style);
        // the following clips close the gap only when you let go.
        const k = +clip.dataset.k, L0 = EX(x.o), W0 = EX(x.dur);
        let ns = s0, ne = e0;
        move = (ev) => {
          const dt = etTime(ev) - t0;
          if (Math.abs(dt) < 0.01 && !started) return;
          begin();
          const el = $(`#etVideo .eclip[data-k="${k}"]`);
          if (handle === "l") {
            ns = clamp(s0 + dt, Math.max(0, s0 - 30), e0 - 0.2);
            const d = ns - s0;
            if (el) { el.style.left = L0 + EX(d) + "px"; el.style.width = Math.max(4, W0 - EX(d) - 1) + "px"; }
            seekSource(ns);  // the source viewer shows the new first frame
          } else {
            ne = clamp(e0 + dt, s0 + 0.2, dur());
            if (el) el.style.width = Math.max(4, W0 + EX(ne - e0) - 1) + "px";
            seekSource(Math.max(s0, ne - 0.04));  // ...or the new last frame
          }
          if (el) {
            const d = handle === "l" ? s0 - ns : ne - e0;  // + = longer, - = shorter
            el.classList.add("trimming");
            el.dataset.trim = `${d >= 0 ? "+" : "−"}${Math.abs(d).toFixed(2)}s · ${(ne - ns).toFixed(2)}s`;
          }
        };
        up = () => {
          if (!started) { pv.seek(t0); return; }
          seg.start = +ns.toFixed(3); seg.end = +ne.toFixed(3);
          markPlanDirty(); renderEditLane();
          pv.seek(handle === "l" ? x.o : Math.max(0, x.o + (ne - ns) - 0.05));
        };
      } else {  // reorder by dragging the clip
        const k = +clip.dataset.k;  // selecting re-rendered the track: find the element again
        move = (ev) => {
          const ghost = $(`#etVideo .eclip[data-k="${k}"]`);
          const dx = ev.clientX - e.clientX;
          if (Math.abs(dx) < 6 && !started) return;
          begin(); if (ghost) { ghost.classList.add("dragging"); ghost.style.transform = `translateX(${dx}px)`; }
        };
        up = (ev) => {
          if (!started) { pv.seek(t0); return; }
          const t = etTime(ev), segs = S.plan.segments;
          const target = pv.tl.find((y) => t < y.o + y.dur / 2 && y.seg !== seg);
          segs.splice(segs.indexOf(seg), 1);
          if (target) segs.splice(segs.indexOf(target.seg), 0, seg); else segs.push(seg);
          markPlanDirty(); toast("Clip moved: re-render to apply");
        };
      }
    } else if (blk) {  // move / resize b-roll and text
      const kind = blk.dataset.kind, id = +blk.dataset.id;
      const item = (S.an.polish[kind] || []).find((o) => o.id === id);
      const lay = (pv.layers[kind === "broll" ? "broll" : "overlays"] || []).find((o) => o.id === id);
      if (!item || !lay) return;
      const os = lay.s, oe = lay.e;
      move = (ev) => {
        const dt = etTime(ev) - t0;
        if (Math.abs(dt) < 0.02) return;
        begin();
        let ns = os, ne = oe;
        if (handle === "l") ns = clamp(os + dt, 0, oe - 0.6);
        else if (handle === "r") ne = clamp(oe + dt, os + 0.6, pv.speechEnd);
        else { ns = clamp(os + dt, 0, pv.speechEnd - (oe - os)); ne = ns + (oe - os); }
        const a = outToSrc(ns), b = outToSrc(ne);
        if (a == null || b == null) return;
        item.src_start = +a.toFixed(3); item.src_end = +b.toFixed(3);
        markPolDirty(); pv.rebuild(); renderRenderActions();
      };
      up = () => { if (!started) pv.seek(t0); else if (S.tab === "polish") renderTab(); };
    } else if (snd) {  // move a placed sound
      const i = +snd.dataset.snd, list = S.an.sounds.map((s) => ({ ...s })), ts = list[i].t;
      move = (ev) => {
        const dt = etTime(ev) - t0;
        if (Math.abs(dt) < 0.02) return;
        begin(); list[i].t = +clamp(ts + dt, 0, pv.total).toFixed(2);
        S.an.sounds = list; renderEditTimeline();
      };
      up = () => { if (started) saveSounds(list); else pv.seek(ts); };
    } else {
      pv.seek(cap ? +cap.dataset.t : t0);
      move = (ev) => pv.seek(etTime(ev));  // scrub
    }
    S.tlDragging = true;
    const mv = (ev) => move && move(ev);
    const fin = (ev) => { S.tlDragging = false; document.removeEventListener("pointermove", mv); document.removeEventListener("pointerup", fin); up && up(ev); };
    document.addEventListener("pointermove", mv);
    document.addEventListener("pointerup", fin);
    e.preventDefault();
  });
  $("#etZoom").addEventListener("input", (e) => {
    const sc = $("#etScroll"), rel = EX(pv.t) - sc.scrollLeft;
    S.epx = +e.target.value; renderEditTimeline(); sc.scrollLeft = EX(pv.t) - rel;
  });
  $("#etScroll").addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const z = $("#etZoom"); z.value = clamp(+z.value * (e.deltaY < 0 ? 1.15 : 0.87), 5, 300); z.dispatchEvent(new Event("input"));
  }, { passive: false });
  $("#etPlay").onclick = () => $("#pvPlay").click();
  $("#etSplit").onclick = splitAtPlayhead;
  $("#etDelete").onclick = removeSelected;
  $("#etUndo").onclick = undoEdit;
  $("#etSave").onclick = () => saveAll(true);
  $("#etSaveRender").onclick = renderWithEdits;
  $$("#tlView button").forEach((b) => b.onclick = () => setTlView(b.dataset.v));
  document.addEventListener("keydown", (e) => {
    if (S.tlView !== "edit" || ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
    if (e.key === "s" || e.key === "S") { if (!e.ctrlKey) { e.preventDefault(); splitAtPlayhead(); } }
    else if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); removeSelected(); }
    else if (e.key.toLowerCase() === "z" && e.ctrlKey) { e.preventDefault(); undoEdit(); }
  });
  let v = "edit"; try { v = localStorage.getItem("ve.tlView") || "edit"; } catch { }
  setTlView(v);
}

function setTlView(v) {
  S.tlView = v;
  try { localStorage.setItem("ve.tlView", v); } catch { }
  $$("#tlView button").forEach((b) => b.classList.toggle("on", b.dataset.v === v));
  $("#editTl").classList.toggle("hidden", v !== "edit"); $("#editTools").classList.toggle("hidden", v !== "edit");
  $("#rawTl").classList.toggle("hidden", v !== "raw"); $("#rawTools").classList.toggle("hidden", v !== "raw");
  if (v === "edit") renderEditTimeline(); else if (S.proj) buildTimeline();
}

function splitAtPlayhead() {
  const k = pv.segAt(pv.t), x = pv.tl[k];
  if (!x) return;
  const seg = x.seg, src = seg.start + (pv.t - x.o);
  if (src - seg.start < 0.2 || seg.end - src < 0.2) return toast("Move the playhead further inside a clip to split it", true);
  snapshot();
  const segs = S.plan.segments, id = Math.max(...segs.map((s) => s.id)) + 1;
  const b = { ...JSON.parse(JSON.stringify(seg)), id, start: +src.toFixed(3), transition: { type: "cut", duration: 0 } };
  seg.end = +src.toFixed(3);
  segs.splice(segs.indexOf(seg) + 1, 0, b);
  S.sel = id; markPlanDirty(); toast("Clip split");
}

function removeSelected() {
  const seg = S.plan?.segments.find((s) => s.id === S.sel);
  if (!seg) return toast("Click a clip on the Video track first", true);
  snapshot(); seg.disabled = true; markPlanDirty();
  toast("Clip removed (Undo or 'include' in the Edit tab brings it back)");
}
/* ------------------------------------------------------------------ timeline */

function dur() { return S.proj?.meta?.duration || 0; }
const X = (t) => t * S.pxPerSec;

function buildTimeline() {
  if (!S.proj?.meta?.duration) return;
  const D = dur(), pps = S.pxPerSec, W = Math.ceil(D * pps) + 40;
  $("#tlInner").style.width = W + "px";
  // ruler
  const step = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300].find((s) => s * pps >= 70) || 600;
  let r = "";
  for (let t = 0; t <= D; t += step) r += `<div class="tick" style="left:${X(t)}px">${fmt(t).replace(/\.\d$/, "")}</div>`;
  // where each supporting video starts on the joined timeline
  r += (S.proj.meta.sources || []).filter((s) => s.kind === "support")
    .map((s) => `<div class="src-mark" style="left:${X(s.start)}px" title="Supporting video: ${esc(s.name)}">▶ ${esc(s.name)}</div>`).join("");
  $("#laneRuler").innerHTML = r;
  // filmstrip
  const m = S.proj.meta;
  let f = "";
  if (m.thumb_count) {
    const iv = m.thumb_interval, tw = Math.max(20, iv * pps);
    const every = Math.max(1, Math.ceil(64 / tw));
    for (let i = 0; i < m.thumb_count; i += every)
      f += `<img loading="lazy" src="${media(`thumbs/${String(i + 1).padStart(5, "0")}.jpg`)}" style="left:${X(i * iv)}px;width:${Math.max(tw * every, 20)}px">`;
  }
  $("#laneFilm").innerHTML = f;
  // scenes (AI)
  const scenes = S.an?.scenes?.scenes || [];
  $("#laneScenes").innerHTML = scenes.map((s) => {
    const a = s.annotation, h = a?.highlight_score ?? 0;
    const bg = a ? `hsl(${260 - h * 14} 55% ${18 + h * 2.2}%)` : "#1e2330";
    return `<div class="blk ${s.hard_cut ? "cut" : ""}" data-t="${s.start}" data-scene="${s.id}" style="left:${X(s.start)}px;width:${X(s.end - s.start) - 2}px;background:${bg}"
      title="${esc(a ? `${a.description}\n${a.shot_type} · energy ${a.energy}/5 · highlight ${a.highlight_score}/10\n${(a.tags || []).join(", ")}` : "not annotated yet")}">${esc(a?.description || "…")}</div>`;
  }).join("");
  // chapters
  $("#laneChap").innerHTML = (S.plan?.chapters || []).map((c) =>
    `<div class="blk" data-t="${c.start}" style="left:${X(c.start)}px;width:${Math.max(4, X(c.end - c.start) - 2)}px" title="${esc(c.label)}">${esc(c.label)}</div>`).join("");
  // speech / units
  const units = S.plan?.units;
  if (units) {
    $("#laneSpeech").innerHTML = units.map((u) => `<div class="blk ${u.kind === "visual" ? "visual" : ""} ${u.selected ? "sel" : ""}" data-t="${u.start}"
      style="left:${X(u.start)}px;width:${Math.max(3, X(u.end - u.start) - 1)}px" title="U${u.id} ${fmt(u.start)}–${fmt(u.end)}\n${esc(u.text || u.visual)}${u.reason ? "\n\nAI: " + esc(u.reason) : ""}">${esc(u.text || "▣ " + u.visual)}</div>`).join("");
  } else {
    $("#laneSpeech").innerHTML = (S.an?.transcript?.segments || []).map((s) => `<div class="blk" data-t="${s.start}"
      style="left:${X(s.start)}px;width:${Math.max(3, X(s.end - s.start) - 1)}px" title="${esc(s.text)}">${esc(s.text)}</div>`).join("");
  }
  // takes: Gemini's delivery rating per phrase, with flagged moments hatched on top
  const rv = S.an?.review;
  $("#laneTakes").innerHTML = rv ? rv.phrases.map((u) => {
    const cls = u.delivery >= 7 && u.eye_contact !== false ? "good" : u.delivery >= 5 ? "ok" : "bad";
    return `<div class="blk ${cls}" data-t="${u.start}" style="left:${X(u.start)}px;width:${Math.max(3, X(u.end - u.start) - 1)}px"
      title="${fmt(u.start)} delivery ${u.delivery}/10${u.eye_contact === false ? " · not looking at camera" : ""}${u.issue ? "\n" + esc(u.issue) : ""}\n“${esc(u.text)}”">${u.delivery}</div>`;
  }).join("") + rv.issues.map((it) => `<div class="blk issue" data-t="${it.start}" style="left:${X(it.start)}px;width:${Math.max(3, X(it.end - it.start))}px"
      title="${fmt(it.start)}–${fmt(it.end)} ${esc(it.type.replace(/_/g, " "))}: ${esc(it.note)}"></div>`).join("")
    : `<div class="muted" style="font-size:10px;padding:5px 8px">${S.sys?.gemini ? "Run AI annotate for Gemini's take review" : "Gemini take review needs an API key"}</div>`;
  renderEditLane();
  drawCanvases();
  setPlayhead($("#srcVideo").currentTime || 0);
}

function renderEditLane() {
  const segs = S.plan?.segments || [];
  const order = new Map(activeSegments().map((s, i) => [s.id, i + 1]));
  $("#laneEdit").innerHTML = segs.map((s) => `<div class="seg ${s.kind} ${s.disabled ? "off" : ""} ${S.sel === s.id ? "sel" : ""}" data-id="${s.id}"
      style="left:${X(s.start)}px;width:${Math.max(6, X(s.end - s.start))}px" title="${esc(s.label || "")}">
      <span class="h l"></span>${order.get(s.id) || "–"}${s.transition.type !== "cut" ? `<span class="tri">⟡${s.transition.type}</span>` : s.zoom > 1 ? `<span class="tri">🔍</span>` : ""}<span class="h r"></span></div>`).join("");
}

function drawCanvases() {
  const sc = $("#tlScroll"), vis = sc.clientWidth, left = sc.scrollLeft, pps = S.pxPerSec;
  // audio waveform + silences
  const ac = $("#audioCanvas"), a = S.an?.audio;
  ac.width = vis; ac.height = 38; ac.style.left = left + "px"; ac.style.width = vis + "px";
  const g = ac.getContext("2d"); g.clearRect(0, 0, vis, 38);
  if (a) {
    g.fillStyle = "rgba(248,113,113,.13)";
    for (const [s, e] of a.silences || []) { const x0 = X(s) - left, x1 = X(e) - left; if (x1 > 0 && x0 < vis) g.fillRect(x0, 0, x1 - x0, 38); }
    const wf = a.waveform || [], step = a.step || 0.05;
    g.fillStyle = "#38bdf8";
    for (let px = 0; px < vis; px++) {
      const t0 = (left + px) / pps, t1 = (left + px + 1) / pps;
      let m = 0; for (let i = Math.floor(t0 / step); i <= Math.floor(t1 / step) && i < wf.length; i++) m = Math.max(m, wf[i] || 0);
      const h = m * 32; g.fillRect(px, 19 - h / 2, 1, Math.max(1, h));
    }
  }
  // reframe track (cx)
  const tc = $("#trackCanvas"), runs = S.an?.tracks?.runs || [];
  tc.width = vis; tc.height = 34; tc.style.left = left + "px"; tc.style.width = vis + "px";
  const h = tc.getContext("2d"); h.clearRect(0, 0, vis, 34);
  h.strokeStyle = "#263047"; h.beginPath(); h.moveTo(0, 17); h.lineTo(vis, 17); h.stroke();
  h.strokeStyle = "#22d3ee"; h.lineWidth = 1.5;
  for (const r of runs) {
    h.beginPath();
    r.points.forEach(([t, x], i) => { const px = X(t) - left, py = 3 + x * 28; i ? h.lineTo(px, py) : h.moveTo(px, py); });
    h.stroke();
  }
}

function setPlayhead(t) {
  $("#playhead").style.left = X(t) + "px"; $("#tlTime").textContent = fmt(t);
  const lbl = $("#rawPhTime"); if (lbl) lbl.textContent = fmt(t);
  keepInView($("#tlScroll"), X(t));
}
// the timeline follows the playhead (like CapCut) unless you are dragging something on it
function keepInView(sc, x) {
  if (!sc || S.tlDragging || !sc.clientWidth) return;
  if (x < sc.scrollLeft + 30 || x > sc.scrollLeft + sc.clientWidth - 60) sc.scrollLeft = Math.max(0, x - sc.clientWidth * 0.3);
}
function setPvPlayhead(t) { $("#pvPlayhead").style.left = X(t) + "px"; }

function initTimeline() {
  const sc = $("#tlScroll");
  sc.addEventListener("scroll", drawCanvases);
  window.addEventListener("resize", () => { drawCanvases(); updateCropBox(); });
  $("#tlZoom").addEventListener("input", (e) => {
    const t = $("#srcVideo").currentTime || 0, rel = X(t) - sc.scrollLeft;
    S.pxPerSec = +e.target.value; buildTimeline(); sc.scrollLeft = X(t) - rel;
  });
  sc.addEventListener("wheel", (e) => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    const z = $("#tlZoom"); z.value = clamp(+z.value * (e.deltaY < 0 ? 1.15 : 0.87), 2, 200); z.dispatchEvent(new Event("input"));
  }, { passive: false });
  // click to seek / select
  $("#tlInner").addEventListener("mousedown", (e) => {
    const segEl = e.target.closest(".seg");
    if (segEl) return startSegDrag(e, segEl);
    const rect = $("#tlInner").getBoundingClientRect();
    const t = clamp((e.clientX - rect.left) / S.pxPerSec, 0, dur());
    seekSource(t);
    const scene = e.target.closest("[data-scene]");
    if (scene) { S.tab === "scenes" ? highlightScene(+scene.dataset.scene) : null; }
  });
  $("#tlPlay").onclick = () => { const v = $("#srcVideo"); v.paused ? v.play() : v.pause(); };
  // drag the raw timeline's playhead handle to scrub the source
  $("#playhead .ph-head").addEventListener("pointerdown", (e) => {
    e.stopPropagation(); e.preventDefault(); S.tlDragging = true;
    const rect = () => $("#tlInner").getBoundingClientRect();
    const mv = (ev) => seekSource(clamp((ev.clientX - rect().left) / S.pxPerSec, 0, dur()));
    const fin = () => { S.tlDragging = false; document.removeEventListener("pointermove", mv); document.removeEventListener("pointerup", fin); };
    document.addEventListener("pointermove", mv); document.addEventListener("pointerup", fin);
  });
  $("#addSegBtn").onclick = addSegAtPlayhead;
}

function startSegDrag(e, el) {
  const id = +el.dataset.id, seg = S.plan.segments.find((s) => s.id === id);
  selectSeg(id);
  const mode = e.target.classList.contains("l") ? "l" : e.target.classList.contains("r") ? "r" : "move";
  const x0 = e.clientX, s0 = seg.start, e0 = seg.end;
  let moved = false;
  const mm = (ev) => {
    const dt = (ev.clientX - x0) / S.pxPerSec;
    if (Math.abs(ev.clientX - x0) > 2) moved = true;
    if (!moved) return;
    if (mode === "l") seg.start = clamp(s0 + dt, 0, seg.end - 0.2);
    else if (mode === "r") seg.end = clamp(e0 + dt, seg.start + 0.2, dur());
    else { const len = e0 - s0; seg.start = clamp(s0 + dt, 0, dur() - len); seg.end = seg.start + len; }
    seg.start = +seg.start.toFixed(3); seg.end = +seg.end.toFixed(3);
    markPlanDirty(false);
    const w = el; w.style.left = X(seg.start) + "px"; w.style.width = Math.max(6, X(seg.end - seg.start)) + "px";
    seekSource(mode === "r" ? seg.end : seg.start);
  };
  const mu = () => {
    window.removeEventListener("mousemove", mm); window.removeEventListener("mouseup", mu);
    if (moved) { markPlanDirty(); } else seekSource(seg.start);
  };
  window.addEventListener("mousemove", mm); window.addEventListener("mouseup", mu);
}

function addSegAtPlayhead() {
  if (!S.plan) return toast("Run the AI edit plan first", true);
  const t = $("#srcVideo").currentTime || 0;
  const segs = S.plan.segments;
  const id = Math.max(-1, ...segs.map((s) => s.id)) + 1;
  const seg = { id, start: +t.toFixed(3), end: +Math.min(dur(), t + 3).toFixed(3), kind: "speech", units: [], label: "manual",
    transition: { type: "cut", duration: 0 }, zoom: 1, layout: null };
  // insert in output order after the last segment that starts before t
  let idx = segs.length;
  for (let i = segs.length - 1; i >= 0; i--) if (segs[i].start <= t) { idx = i + 1; break; }
  if (!segs.some((s) => s.start <= t)) idx = 0;
  segs.splice(idx, 0, seg);
  selectSeg(id); markPlanDirty(); S.tab = "plan"; renderTabs();
}

function markPlanDirty(full = true) {
  S.planDirty = true; S.editVer = (S.editVer || 0) + 1; S.dirtyAt = Date.now(); updateSaveState();
  pv.rebuild();
  if (full) { renderEditLane(); renderTab(); renderRenderActions(); }
}

/* ------------------------------------------------------------------ source viewer */

function seekSource(t) { const v = $("#srcVideo"); if (v.readyState >= 1) v.currentTime = t; setPlayhead(t); updateNowCard(t); updateCropBox(); }

function updateCropBox() {
  const v = $("#srcVideo"), box = $("#cropBox");
  if (!$("#showCrop").checked || !v.videoWidth) { box.classList.add("hidden"); return; }
  const t = v.currentTime, vw = v.videoWidth, vh = v.videoHeight;
  const r = v.getBoundingClientRect(), wrap = $("#srcWrap").getBoundingClientRect();
  const scale = Math.min(r.width / vw, r.height / vh), dw = vw * scale, dh = vh * scale;
  const ox = r.left - wrap.left + (r.width - dw) / 2, oy = r.top - wrap.top + (r.height - dh) / 2;
  const seg = (S.plan?.segments || []).find((s) => !s.disabled && t >= s.start && t < s.end);
  const layout = seg?.layout || S.proj?.settings.layout || "track";
  const ar = 9 / 16, z = Math.max(1, seg?.zoom || 1);
  let cw = vw / vh > ar ? vh * ar : vw, ch = vw / vh > ar ? vh : vw / ar;
  if (layout === "fit_blur") { cw = vw; ch = vh; } else { cw /= z; ch /= z; }
  const [cx, cy] = layout === "center" ? [0.5, 0.45] : trackAt(S.an?.tracks?.runs, t);
  const sx = clamp(cx * vw - cw / 2, 0, vw - cw), sy = ch < vh ? clamp(cy * vh - ch / 2, 0, vh - ch) : 0;
  Object.assign(box.style, { left: ox + sx * scale + "px", top: oy + sy * scale + "px", width: cw * scale + "px", height: ch * scale + "px", bottom: "auto" });
  box.classList.toggle("off", !seg);
  box.classList.remove("hidden");
}

function updateNowCard(t) {
  const sc = (S.an?.scenes?.scenes || []).find((s) => t >= s.start && t < s.end);
  const words = (S.an?.transcript?.segments || []).find((s) => t >= s.start - 0.2 && t <= s.end + 0.2);
  const seg = (S.plan?.segments || []).find((s) => !s.disabled && t >= s.start && t < s.end);
  const a = sc?.annotation;
  $("#nowCard").innerHTML = `
    <div>${a ? `<b>AI:</b> ${esc(a.description)}` : `<span class="muted">${sc ? "Scene not annotated yet" : "Scrub the source to see AI context"}</span>`}</div>
    ${words ? `<div class="muted" style="margin-top:3px">🗣 “${esc(words.text)}”</div>` : ""}
    <div class="row">${a ? `<span class="tag">${esc(a.shot_type)}</span><span class="tag">energy ${a.energy}/5</span><span class="tag hl">★ ${a.highlight_score}/10</span>${(a.tags || []).map((x) => `<span class="tag">${esc(x)}</span>`).join("")}` : ""}
    ${seg ? `<span class="tag" style="color:var(--accent2)">in edit #${activeSegments().indexOf(seg) + 1}</span>` : S.plan ? `<span class="tag">cut</span>` : ""}</div>`;
}

function initSource() {
  const v = $("#srcVideo");
  let raf = 0;
  const tick = () => { setPlayhead(v.currentTime); updateCropBox(); if (!v.paused) raf = requestAnimationFrame(tick); };
  v.addEventListener("play", () => { $("#tlPlay").textContent = "❚❚"; pv.stop(); raf = requestAnimationFrame(tick); });
  v.addEventListener("pause", () => { $("#tlPlay").textContent = "▶"; cancelAnimationFrame(raf); });
  v.addEventListener("timeupdate", () => { updateNowCard(v.currentTime); const sc = $("#tlScroll"); const x = X(v.currentTime);
    if (!v.paused && (x < sc.scrollLeft || x > sc.scrollLeft + sc.clientWidth - 40)) sc.scrollLeft = x - 80; });
  v.addEventListener("seeked", () => { setPlayhead(v.currentTime); updateCropBox(); });
  v.addEventListener("loadedmetadata", updateCropBox);
  $("#showCrop").onchange = updateCropBox;
}

/* ------------------------------------------------------------------ preview panel */

function initPreview() {
  $("#pvPlay").onclick = () => { if (S.previewMode === "rendered") { const o = $("#outVideo"); o.paused ? o.play() : o.pause(); return; } pv.playing ? pv.stop() : ($("#srcVideo").pause(), pv.play()); };
  $("#pvScrub").addEventListener("input", (e) => { if (S.previewMode === "rendered") { $("#outVideo").currentTime = +e.target.value; return; } pv.stop(); pv.seek(+e.target.value); });
  $("#pvSound").onchange = () => { $("#pvVideo").muted = !$("#pvSound").checked; };
  $("#pvSafe").onchange = () => pv.draw();
  $("#pvVideo").addEventListener("loadeddata", () => pv.seek(pv.t));  // a seek made before it loaded is lost
  $$("#previewTabs button").forEach((b) => b.onclick = () => setPreviewMode(b.dataset.mode));
  const o = $("#outVideo");
  o.addEventListener("timeupdate", () => { if (S.previewMode === "rendered") { $("#pvScrub").max = o.duration || 1; $("#pvScrub").value = o.currentTime; $("#previewTime").textContent = `${fmt(o.currentTime)} / ${fmt(o.duration)}`; } });
  // the red edit-timeline playhead follows the rendered video while it plays (timeupdate is only ~4x a second)
  const follow = () => {
    if (S.previewMode !== "rendered") return;
    pv.t = Math.min(o.currentTime, pv.total || o.currentTime); setEtPlayhead();
    if (!o.paused && !o.ended) requestAnimationFrame(follow);
  };
  o.addEventListener("play", () => { $("#pvPlay").textContent = "❚❚"; requestAnimationFrame(follow); });
  o.addEventListener("seeked", follow);
  o.addEventListener("pause", () => $("#pvPlay").textContent = "▶");
}

function setPreviewMode(m) {
  S.previewMode = m;
  $$("#previewTabs button").forEach((b) => b.classList.toggle("on", b.dataset.mode === m));
  pv.stop(); $("#outVideo").pause();
  const rendered = m === "rendered";
  $("#previewCanvas").classList.toggle("hidden", rendered);
  $("#outVideo").classList.toggle("hidden", !rendered || !S.an?.render);
  $("#previewEmpty").classList.toggle("hidden", rendered ? !!S.an?.render : !!pv.tl.length);
  $("#previewEmpty").textContent = rendered ? "Not rendered yet — hit Render" : "Preview uses the local manual edit plan";
  const ov = $("#outVideo");  // switching views keeps the playhead where it is
  if (rendered && ov.readyState >= 1) ov.currentTime = Math.min(pv.t, ov.duration || pv.t);
  $("#outVideo").controls = false;
  if (!rendered) pv.draw();
}

function renderRenderActions() {
  const r = S.an?.render, busy = S.proj?.running || S.proj?.queued;
  const canRender = S.proj?.stages.plan.status === "done";
  $("#renderActions").innerHTML = `
    <button class="primary" id="renderBtn" ${!canRender || busy ? "disabled" : ""}>🎬 ${r ? "Re-render" : "Render"}${S.planDirty ? " (edited)" : ""}</button>
    ${r ? `<a href="media/vertical.mp4" download="recorded-cpu-crop.mp4"><button>⬇ Download</button></a>` : ""}
    <div class="muted" style="width:100%;font-size:11px">${r ? `Recorded CPU crop (not current edits) ${r.width}×${r.height}${r.draft ? " (draft)" : ""} · ${fmt(r.duration)} · ${new Date(r.rendered * 1000).toLocaleTimeString()}` : ""}
    </div>`;
  updateSaveState();
  $("#renderBtn").onclick = renderWithEdits;
  if (S.previewMode === "rendered") setPreviewMode("rendered");
}

/* ------------------------------------------------------------------ inspector tabs */

function renderTabs() { $$("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === S.tab)); renderTab(); }

function renderTab() {
  if (!S.proj) return;
  const body = $("#tabBody");
  const keepScroll = body.scrollTop;
  const fn = { overview: tabOverview, scenes: tabScenes, script: tabScript, polish: tabPolish, audio: tabAudio, plan: tabPlan, captions: tabCaptions, settings: tabSettings, log: tabLog }[S.tab];
  // don't clobber a field the user is typing in
  if (body.contains(document.activeElement) && ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName) && S.tab !== "log") return;
  fn(body);
  body.scrollTop = S.tab === "log" ? body.scrollHeight : keepScroll;
}

const QC_LABEL = { cut_mid_word: "chopped word", stray_word: "stray word", filler: "filler", repeated_words: "repeated words",
  awkward_pause: "dead air", bad_take: "bad take", audio_glitch: "audio glitch", caption_error: "caption typo",
  text_covers_face: "text covers face", text_wrong: "on-screen text", broll_mismatch: "b-roll", jarring_cut: "jarring cut", other: "other" };

function qcReport() {
  const q = S.an?.qc;
  if (!q?.rounds?.length) return S.proj.stages.qc?.status === "done" ? `<h4>AI final check</h4><div class="muted">${esc(S.proj.stages.qc.message || "")}</div>` : "";
  const fin = q.rounds[q.rounds.length - 1], first = q.rounds[0];
  const fixed = q.rounds.flatMap((r) => r.issues.filter((i) => i.fixed));
  const open = fin.issues.filter((i) => !i.fixed);
  const row = (i, cls) => `<div class="qc-issue ${cls}" data-out="${i.t}" title="Play this moment in the rendered video">
      <span class="mono">${esc(i.time)}</span><span class="tag">${esc(QC_LABEL[i.type] || i.type)}</span>
      <span>${esc(i.note)}${i.words ? ` <i class="muted">“${esc(i.words)}”</i>` : ""}</span></div>`;
  return `<h4>AI final check <span class="muted" style="text-transform:none;letter-spacing:0">— Gemini watched the finished video</span></h4>
    <div class="qc-score"><b class="${fin.score >= 8 ? "ok" : fin.score >= 6 ? "warn" : "bad"}">${fin.score}/10</b>
      <span>${esc(fin.verdict)}${q.rounds.length > 1 ? `<br><span class="muted">First pass ${first.score}/10 → ${q.rounds.length - 1} fix round(s)</span>` : ""}</span></div>
    ${q.rounds.some((r) => r.auditions?.length) ? `<div class="muted" style="margin:6px 0 3px">Cut auditions: ${q.rounds.flatMap((r) => r.auditions || []).map((a) => `${fmt(a.t)} → ${esc(a.chose)}${a.clean ? "" : " (best available)"}`).join(" · ")}</div>` : ""}
    ${fixed.length ? `<div class="muted" style="margin:6px 0 3px">Fixed automatically (${fixed.length})</div>${fixed.map((i) => row(i, "fixed")).join("")}` : ""}
    ${open.length ? `<div class="muted" style="margin:6px 0 3px">Left for you to check (${open.length}) — click to play</div>${open.map((i) => row(i, "open")).join("")}` : `<div class="muted" style="margin-top:6px">No open issues.</div>`}`;
}

function tabOverview(el) {  const p = S.plan, m = S.proj.meta, tr = S.an?.transcript, sc = S.an?.scenes?.scenes || [];
  const words = (tr?.segments || []).reduce((a, s) => a + s.words.length, 0);
  el.innerHTML = `
    <h4>Hook title</h4>
    ${p ? `<input class="title-input" id="titleIn" value="${esc(p.title)}" placeholder="On-screen title">` : `<div class="muted">Generated by the AI edit plan stage.</div>`}
    <h4>Summary</h4><div>${esc(p?.summary || "—")}</div>
    <h4>Stats</h4>
    <div class="stats">
      <div class="stat"><b>${fmt(m.duration)}</b><span>raw footage</span></div>
      <div class="stat"><b>${p ? fmt(pv.total) : "—"}</b><span>edited length (target ${S.proj.settings.target_seconds}s)</span></div>
      <div class="stat"><b>${sc.length}</b><span>scene chunks · ${sc.filter((s) => s.annotation).length} annotated</span></div>
      <div class="stat"><b>${words}</b><span>words · ${esc(tr?.language || "?")}</span></div>
      <div class="stat"><b>${activeSegments().length}</b><span>cuts in edit</span></div>
      <div class="stat"><b>${p ? esc(p.source) : "—"}</b><span>plan source · ${esc(p?.transition_style || "")}</span></div>
    </div>
    ${S.proj.stages.render.status === "done" ? `<h4>💬 Feedback on this render</h4>
    <div class="muted" style="margin-bottom:6px">Say what you'd change, like you would to an editor: "the hook text is too small", "too much silence at 0:06", "round the image corners". Standing preferences are saved to your taste and used on every video from now on; the rest applies to this one. Then it's re-made from the stage that needs it.</div>
    <textarea id="fbText" rows="3" placeholder="e.g. Text on screen is too small and the hook sits too high (it's under the TikTok search bar). Cut the silence between lines tighter."></textarea>
    <div class="fb-actions"><button id="fbSend" class="primary">✦ Learn &amp; re-make</button><label class="check"><input type="checkbox" id="fbRerun" checked> re-make the video now</label></div>
    <div id="fbResult"></div>` : ""}
    ${qcReport()}
    ${refReport()}
    ${p?.directed ? `<h4>Director</h4><div class="gem-note" style="margin-top:0">${esc(p.directed.by === "rules" ? "Rule-based" : p.directed.by)}: ${p.directed.transitions} transitions, ${p.directed.moves} camera moves, ${p.directed.dropped} clips dropped${p.directed.notes ? " · " + esc(p.directed.notes) : ""}</div>` : ""}
    ${p?.chapters?.length ? `<h4>Chapters (raw footage)</h4>${p.chapters.map((c) => `<div class="chapter" data-t="${c.start}"><span class="mono">${fmt(c.start)}</span>${esc(c.label)}</div>`).join("")}` : ""}
    <div class="sticky-actions">
      <button id="replanBtn" ${S.proj.stages.annotate.status !== "done" ? "disabled" : ""}>🧠 Re-plan with AI</button>
    </div>`;
  $("#titleIn")?.addEventListener("input", (e) => { S.plan.title = e.target.value; S.planDirty = true; pv.draw(); renderRenderActions(); });
  $$(".chapter", el).forEach((c) => c.onclick = () => seekSource(+c.dataset.t));
  $$(".qc-issue[data-out]", el).forEach((r) => r.onclick = () => { setPreviewMode("rendered"); const v = $("#outVideo"); v.currentTime = Math.max(0, +r.dataset.out - 0.5); v.play().catch(() => { }); });
  $("#replanBtn").onclick = () => { if (!S.planDirty || confirm("Discard your manual edits and re-plan?")) { S.planDirty = false; runFrom("plan"); } };
  $("#fbSend")?.addEventListener("click", async () => {
    const text = $("#fbText").value.trim(), btn = $("#fbSend");
    if (!text) return toast("Write what you'd like changed", true);
    if ((S.planDirty || S.polDirty) && !confirm("Re-making the video replaces your unsaved timeline edits. Continue?")) return;
    btn.disabled = true; btn.textContent = "Learning…";
    try {
      const r = await api(`/api/projects/${S.pid}/feedback`, { json: { feedback: text, rerun: $("#fbRerun").checked } });
      S.planDirty = S.polDirty = false;
      const knobs = Object.entries(r.settings || {}).map(([k, v]) => `${k} → ${v}`).join(", ");
      $("#fbResult").innerHTML = `<div class="gem-note">${esc(r.summary)}${knobs ? `<br>Settings: ${esc(knobs)}` : ""}${r.this_video ? `<br>For this video: ${esc(r.this_video)}` : ""}
        <br>${r.queued ? `Re-making from <b>${esc(r.rerun_from)}</b>…` : "Not re-made yet."} Your taste now has ${r.rules.length} rule(s) (Settings → Taste).</div>`;
      $("#fbText").value = "";
      toast(r.queued ? "Feedback learned: re-making the video" : "Feedback learned");
      poll(true);
    } catch (e) { toast(e.message, true); }
    btn.disabled = false; btn.textContent = "✦ Learn & re-make";
  });
}

/* What the AI took from the reference video (filled in during AI annotate). */
function refReport() {
  const st = S.proj.settings, ref = S.an?.reference;
  if (!st.reference_url && !st.reference_file) return "";
  const src = esc(st.reference_file || st.reference_url);
  if (!ref?.style?.length) return `<h4>Reference video</h4><div class="muted">${src} · its style is read during AI annotate${S.proj.stages.annotate.status === "done" ? " (re-run from AI annotate to use it)" : ""}.</div>`;
  return `<h4>Reference video</h4><div class="gem-note" style="margin-top:0">${src}<br>${esc(ref.summary)}${ref.avg_shot_seconds ? ` · a cut every ~${(+ref.avg_shot_seconds).toFixed(1)}s` : ""}
    <ul class="ref-style">${ref.style.map((s) => `<li>${esc(s)}</li>`).join("")}</ul></div>`;
}

function tabScenes(el) {
  const sc = S.an?.scenes?.scenes || [];
  if (!sc.length) { el.innerHTML = `<div class="muted">Scenes appear after scene detection.</div>`; return; }
  el.innerHTML = sc.map((s) => {
    const a = s.annotation;
    return `<div class="scene-card" data-id="${s.id}" data-t="${s.start}">
      <img loading="lazy" src="${media(s.keyframe)}">
      <div><div class="t">${fmt(s.start)} – ${fmt(s.end)} ${s.hard_cut ? "· ✂ cut" : ""}</div>
      <div class="d">${esc(a?.description || "AI annotation not executed in this demo.")}</div>
      ${a ? `<div class="row" style="display:flex;gap:4px;flex-wrap:wrap"><span class="tag">${esc(a.shot_type)}</span><span class="tag">👥 ${a.people}</span><span class="tag">⚡ ${a.energy}</span><span class="tag hl">★ ${a.highlight_score}</span>${(a.tags || []).slice(0, 4).map((t) => `<span class="tag">${esc(t)}</span>`).join("")}</div>
      ${a.on_screen_text ? `<div class="muted" style="font-size:11px;margin-top:3px">Text: ${esc(a.on_screen_text)}</div>` : ""}` : ""}
      ${s.speech ? `<div class="muted" style="font-size:11px;margin-top:3px">🗣 ${esc(s.speech.slice(0, 140))}</div>` : ""}</div></div>`;
  }).join("");
  $$(".scene-card", el).forEach((c) => c.onclick = () => { seekSource(+c.dataset.t + 0.01); highlightScene(+c.dataset.id); });
}
function highlightScene(id) { $$(".scene-card").forEach((c) => c.classList.toggle("active", +c.dataset.id === id)); $(`.scene-card[data-id="${id}"]`)?.scrollIntoView({ block: "nearest" }); }

const SCRIPT_STATUS = {
  matched: ["✓", "ok", "found word for word"], loose: ["≈", "warn", "close wording, check it"],
  meaning: ["≈", "ok", "found by meaning (reworded)"], keyword: ["✓", "ok", "shot found from the AI scene descriptions"],
  missing: ["✗", "bad", "not in the footage, skipped"],
};

function scriptResults(beats) {
  if (!beats.length) return "";
  return `<h4>Match results <span class="muted" style="text-transform:none;letter-spacing:0">— ${beats.filter((b) => b.status !== "missing").length}/${beats.length} found</span></h4>
    ${beats.map((b) => { const [ic, cls, tip] = SCRIPT_STATUS[b.status] || ["?", "", ""];
      return `<div class="beat ${cls}" ${b.start != null ? `data-t="${b.start}"` : ""} title="${esc(tip)}">
        <span class="ic">${ic}</span><div><div>${b.kind === "show" ? "🎞 " : ""}${esc(b.text)}</div>
        ${b.status !== "missing" ? `<div class="muted">${fmt(b.start)} · ${esc(tip)}${b.takes > 1 ? ` · best of ${b.takes} takes` : ""}${b.cut_words ? ` · ${(b.runs || []).length} clean part(s), ${b.cut_words} stray word(s) cut` : ""}${b.heard && b.status !== "matched" ? ` · “${esc(b.heard.slice(0, 90))}”` : ""}</div>` : `<div class="muted">${esc(tip)}</div>`}</div></div>`; }).join("")}`;
}

const briefCache = new Map();
async function parseBrief(text) {
  if (!briefCache.has(text)) briefCache.set(text, await api("/api/briefs/parse", { json: { text } }));
  return briefCache.get(text);
}

function tabScript(el) {
  const st = S.proj.settings, beats = S.plan?.source === "script" ? S.plan.script || [] : [];
  const ready = S.proj.stages.transcribe.status === "done";
  const briefMode = !!(st.brief || "").trim() || S.scriptMode === "brief";
  const go = () => { if (!S.planDirty || confirm("Discard your manual edits and re-plan?")) { S.planDirty = false; runFrom("plan"); } };
  el.innerHTML = `
    <div class="mode-switch" id="scriptMode" style="margin-bottom:10px">
      <button type="button" data-m="script" class="${briefMode ? "" : "on"}">📜 Script</button>
      <button type="button" data-m="brief" class="${briefMode ? "on" : ""}">📋 Video brief</button>
    </div>
    ${briefMode ? `
    <div class="muted" style="margin-bottom:8px">Paste the whole video brief. Its <b>script</b> sets the cut; its <b>visual direction</b>, <b>on-screen text</b>, service line and length guide the director, the design and the final check.</div>
    <div id="briefPick"></div>
    <div id="briefCard" class="brief-card"><div class="muted">Reading the brief…</div></div>
    <details class="brief-raw" ${(st.brief || "").trim() ? "" : "open"}><summary>Brief text</summary>
      <textarea data-s="brief" rows="12" class="mono-ta script-ta" placeholder="VIDEO 1 — …
Objective …
SCRIPT
0:00–0:07 — HOOK
“…”
VISUAL DIRECTION …
ON-SCREEN TEXT …">${esc(st.brief || "")}</textarea></details>
    ${scriptResults(beats)}
    <div class="sticky-actions">
      <button id="briefGo" class="primary" ${ready ? "" : "disabled"}>📋 Edit to brief</button>
      <button id="briefClear" ${st.brief ? "" : "disabled"}>Remove brief</button>
    </div>` : `
    <div class="muted" style="margin-bottom:8px">Write the video you want; the edit follows it line by line. Leave it empty to let the AI choose (using the <b>Prompt</b> in Settings).</div>
    <textarea data-s="script" rows="10" class="mono-ta script-ta" placeholder="[TITLE: 3 editing tricks]
Open with your strongest line.
[B-ROLL 3s: close-up of the laptop screen]
Trick number one, cut out the dead air.">${esc(st.script || "")}</textarea>
    <div class="hint">Plain lines = things you say in the footage (reworded is fine; the last take wins).
      <code>[B-ROLL 3s: …]</code> or <code>[SHOW: …]</code> = a shot (muted) · <code>[TITLE: …]</code> = hook title · <code>[STYLE: smooth|energetic|minimal]</code> · <code># note</code></div>
    ${scriptResults(beats)}
    <div class="sticky-actions">
      <button id="scriptGo" class="primary" ${ready ? "" : "disabled"}>📜 Edit to script</button>
      <button id="scriptClear" ${st.script ? "" : "disabled"}>Clear script (AI picks)</button>
    </div>`}`;
  bindSettingInputs(el, false);
  $$(".beat[data-t]", el).forEach((b) => b.onclick = () => seekSource(+b.dataset.t));
  $$("#scriptMode button", el).forEach((b) => b.onclick = async () => {
    if (b.dataset.m === "script" && (st.brief || "").trim()) {
      if (!confirm("Remove the video brief and edit to a plain script?")) return;
      S.proj.settings.brief = ""; S.proj.settings.brief_all = ""; await saveSettings(true);
    }
    S.scriptMode = b.dataset.m; renderTab();
  });
  if (!briefMode) {
    $("#scriptGo").onclick = () => {
      if (!(S.proj.settings.script || "").trim()) return toast("Write a script first", true);
      go();
    };
    $("#scriptClear").onclick = async () => { S.proj.settings.script = ""; await saveSettings(true); renderTab(); toast("Script cleared: re-plan to let the AI choose"); };
    return;
  }
  const ta = $("[data-s=brief]", el);
  let briefT;
  ta.addEventListener("input", () => { clearTimeout(briefT); briefT = setTimeout(() => showBrief(el), 400); });
  $("#briefGo").onclick = async () => {
    const text = (S.proj.settings.brief || "").trim();
    if (!text) return toast("Paste a video brief first", true);
    const r = await parseBrief(text);
    if (!r.briefs.length) return toast("No spoken script found in the brief: it needs a SCRIPT section", true);
    go();
  };
  $("#briefClear").onclick = async () => { S.proj.settings.brief = ""; S.proj.settings.brief_all = ""; await saveSettings(true); renderTab(); toast("Brief removed"); };
  showBrief(el);
}

/* The Script tab's brief card: which video this is (when a document of several was pasted) and what was read. */
async function showBrief(el) {
  const st = S.proj.settings, card = $("#briefCard", el), pickBox = $("#briefPick", el);
  if (!card) return;
  const text = (st.brief || "").trim();
  if (!text) { card.innerHTML = `<div class="muted">Paste a brief below.</div>`; pickBox.innerHTML = ""; return; }
  let r, all = { briefs: [] };
  try { r = await parseBrief(text); if ((st.brief_all || "").trim()) all = await parseBrief(st.brief_all); } catch (e) { card.innerHTML = `<div class="bad-note">${esc(e.message)}</div>`; return; }
  if (!$("#briefCard")) return; // tab changed meanwhile
  if (all.briefs.length > 1) {
    const cur = r.briefs.length === 1 ? all.briefs.findIndex((b) => b.raw === r.briefs[0].raw) : -1;
    pickBox.innerHTML = `<label class="brief-pick">Which video is this footage?
      <select id="briefSel">${r.briefs.length > 1 ? `<option value="auto" selected>🔎 Auto: match it by what's said</option>` : ""}
        ${all.briefs.map((b, k) => `<option value="${k}" ${k === cur ? "selected" : ""}>${esc(b.label)}</option>`).join("")}</select></label>`;
    $("#briefSel").onchange = async (e) => {
      S.proj.settings.brief = e.target.value === "auto" ? S.proj.settings.brief_all : all.briefs[+e.target.value].raw;
      await saveSettings(true); renderTab(); toast("Brief changed: click Edit to brief to re-cut");
    };
  } else pickBox.innerHTML = "";
  if (!r.briefs.length) { card.innerHTML = `<div class="bad-note">No spoken script found. A brief needs a SCRIPT section (or a Hook) with the lines you say.</div>`; return; }
  if (r.briefs.length > 1) {
    card.innerHTML = `<div>🔎 ${r.briefs.length} videos pasted: this footage is matched to one of them by what's said, right after transcription.</div>
      ${r.briefs.map((b) => `<div class="muted">· ${briefLine(b)}</div>`).join("")}`;
    return;
  }
  const b = r.briefs[0];
  const list = (title, items) => items.length ? `<div class="bc-h">${title}</div>${items.map((x) => `<div class="bc-i">${esc(x)}</div>`).join("")}` : "";
  card.innerHTML = `<div class="bc-title">${esc(b.label)}</div>
    <div class="muted">${[b.pillar, b.length || (b.target ? `~${b.target}s` : "")].filter(Boolean).map(esc).join(" · ")}</div>
    ${b.objective ? `<div class="bc-obj">${esc(b.objective)}</div>` : ""}
    ${list(`Spoken lines (${b.lines}) → the cut`, b.spoken)}
    ${list("On-screen text", b.onscreen)}
    ${list("Visual direction", [...b.visual, ...b.shots.map((s) => `${s.part ? `${s.part}: ` : ""}${s.text}`)])}
    ${b.service ? list("Service connection → end card", [b.service]) : ""}`;
}

function tabPolish(el) {
  const pol = S.an?.polish, st = S.proj.settings;
  const planDone = S.proj.stages.plan.status === "done";
  const busy = S.proj.running || S.proj.queued;
  if (!pol) {
    el.innerHTML = `<div class="muted" style="margin-bottom:10px">${S.sys.gemini
      ? "AI polish adds CapCut-style finishing: timed on-screen text (from your production notes), key-word emphasis, AI-generated b-roll over your voice and a branded end card."
      : "AI polish needs a Gemini API key (GEMINI_API_KEY). Without it, only the end card text from Settings is used."}</div>
      <button id="polRun" class="primary" ${planDone && !busy ? "" : "disabled"}>✦ Run AI polish</button>`;
    $("#polRun").onclick = () => runFrom("polish", "polish");
    return;
  }
  const ec = pol.end_card || {};
  const keyWords = pv.words.filter((w) => w.emph).map((w) => w.w);
  el.innerHTML = `
    <div class="gem-note">Designed by ${esc(pol.model || "Gemini")} from your cut, production notes and script. Changes show in the preview right away; render to burn them in.</div>
    <h4>On-screen text</h4>
    ${(pol.overlays || []).map((o, i) => `<div class="pol-row ${o.enabled === false ? "off" : ""}" data-kind="overlays" data-i="${i}">
        <span class="t" data-t="${o.src_start}">${fmt(o.src_start)}</span>
        <input type="text" data-f="text" value="${esc(o.text)}">
        <select data-f="style">${["headline", "step", "label", "stat"].map((s) => `<option ${s === o.style ? "selected" : ""}>${s}</option>`).join("")}</select>
        <input type="checkbox" data-f="enabled" title="show" ${o.enabled !== false ? "checked" : ""}></div>`).join("") || `<div class="muted">None.</div>`}
    <h4>B-roll over the voice</h4>
    ${(pol.broll || []).map((b, i) => `<div class="broll-card ${b.enabled === false ? "off" : ""}" data-kind="broll" data-i="${i}">
        ${b.image ? `<img src="${media(b.image)}" data-t="${b.src_start}" title="Jump to this moment">` : `<div class="ph">${esc(b.error || "no image yet")}</div>`}
        <div><div class="muted" style="font-size:11px">${fmt(b.src_start)}–${fmt(b.src_end)} · ${esc(b.reason || "")}</div>
          <textarea data-f="prompt" rows="4">${esc(b.prompt)}</textarea>
          <div class="acts"><button class="mini" data-act="regen" ${S.sys.gemini ? "" : "disabled"} title="Generates one new image with Gemini (about $0.07)">↻ New image · $0.07</button>
            <label class="check"><input type="checkbox" data-f="enabled" ${b.enabled !== false ? "checked" : ""}> show</label></div></div></div>`).join("") || `<div class="muted">None.</div>`}
    <h4>Key words <span class="muted" style="text-transform:none;letter-spacing:0">— highlighted in the captions</span></h4>
    <div style="display:flex;gap:4px;flex-wrap:wrap">${keyWords.map((w) => `<span class="tag hl">${esc(w)}</span>`).join("") || `<span class="muted">None.</span>`}</div>
    <h4>Outro</h4>
    <div class="form-grid">
      <label class="check full"><input type="checkbox" id="ecOn" ${ec.enabled ? "checked" : ""}> Close with the outro (the last frame freezes behind it)</label>
      <label class="check full"><input type="checkbox" id="ecRecap" ${ec.recap !== false ? "checked" : ""}> Recap this video's on-screen points first
        <span class="muted" id="ecRecapList"></span></label>
      <label class="full">Takeaway — the one line to remember<input id="ecTake" maxlength="70" value="${esc(ec.takeaway || "")}" placeholder="e.g. Organized files ship projects faster"></label>
      <label class="full">Call-to-action button<input id="ecCta" maxlength="40" value="${esc(ec.cta || "")}" placeholder="e.g. Book a free call"></label>
      <label class="full">Brand<input id="ecHead" value="${esc(ec.headline || "")}"></label>
      <label class="full">Under the brand<input id="ecSub" value="${esc(ec.subline || "")}"></label>
    </div>
    <div class="sticky-actions"><button id="polSave" ${S.polDirty ? "" : "disabled"}>💾 Save polish</button>
      <button id="polRun" ${planDone && !busy && S.sys.gemini ? "" : "disabled"} title="Ask Gemini for a fresh design (replaces your edits)">✦ Redesign</button></div>`;
  const dirty = () => { markPolDirty(); $("#polSave").disabled = false; pv.rebuild(); };
  $$("[data-kind]", el).forEach((row) => {
    const item = pol[row.dataset.kind][+row.dataset.i];
    $$("[data-f]", row).forEach((inp) => inp.addEventListener(inp.type === "checkbox" || inp.tagName === "SELECT" ? "change" : "input", () => {
      item[inp.dataset.f] = inp.type === "checkbox" ? inp.checked : inp.value;
      if (inp.type === "checkbox") row.classList.toggle("off", !inp.checked);
      dirty();
    }));
    row.querySelector("[data-act=regen]")?.addEventListener("click", async (e) => {
      const btn = e.target; btn.disabled = true; btn.textContent = "Generating…";
      try {
        if (S.polDirty) await savePolish(true);
        S.an.polish = await api(`/api/projects/${S.pid}/polish/broll/${item.id}`, { json: { prompt: item.prompt } });
        pv.rebuild(); renderTab(); toast("New b-roll image ready");
      } catch (err) { toast(err.message, true); btn.disabled = false; btn.textContent = "↻ New image"; }
    });
  });
  $$("[data-t]", el).forEach((m) => m.onclick = () => { seekSource(+m.dataset.t); const o = srcToOut(pv.tl, +m.dataset.t); if (o != null) pv.seek(o + 0.05); });
  const recapList = () => { const r = outroSpec({ ...pol.end_card, recap: true }, pol.overlays || [], st).recap; $("#ecRecapList").textContent = r.length ? `(${r.join(" · ")})` : "(needs 2+ on-screen headlines or list steps)"; };
  const ecSet = () => {
    pol.end_card = { ...ec, enabled: $("#ecOn").checked, recap: $("#ecRecap").checked, takeaway: $("#ecTake").value, cta: $("#ecCta").value,
      headline: $("#ecHead").value, subline: $("#ecSub").value, duration: 2.5 };
    dirty(); recapList();
  };
  ["#ecOn", "#ecRecap", "#ecTake", "#ecCta", "#ecHead", "#ecSub"].forEach((s) => $(s).addEventListener(["#ecOn", "#ecRecap"].includes(s) ? "change" : "input", ecSet));
  recapList();
  $("#polSave").onclick = () => savePolish();
  $("#polRun").onclick = () => { if (!S.polDirty || confirm("Discard your polish edits and redesign?")) { S.polDirty = false; runFrom("polish", "polish"); } };
}

async function savePolish(silent) {
  const p = S.an.polish, ver = S.polVer;
  const saved = await api(`/api/projects/${S.pid}/polish`, { method: "PUT", json: { overlays: p.overlays, broll: p.broll, emphasis: p.emphasis, end_card: p.end_card } });
  if (S.polVer === ver) { S.an.polish = saved; S.polDirty = false; }  // else: edited meanwhile, keep it (still unsaved)
  S.unrendered = true; pv.rebuild(); updateSaveState();
  if (!silent) { toast("Polish saved — render to burn it in"); renderTab(); }
}

function tabPlan(el) {
  if (!S.plan) { el.innerHTML = `<div class="muted">The cut list appears after the AI edit plan stage.</div>`; return; }
  const trans = S.sys.transitions;
  const segs = S.plan.segments;
  const active = activeSegments();
  el.innerHTML = `<div class="muted" style="margin-bottom:8px">Output order, top to bottom. Drag segment edges on the timeline's <b>Edit</b> lane to trim.</div>` +
    segs.map((s, i) => `<div class="seg-row ${s.disabled ? "off" : ""} ${S.sel === s.id ? "sel" : ""}" data-id="${s.id}">
      <div class="hd"><span class="idx">${s.disabled ? "–" : active.indexOf(s) + 1}</span>
        <span class="mono" style="cursor:pointer" data-seek="${s.start}">${fmt(s.start)} → ${fmt(s.end)}</span>
        <span class="muted">${(s.end - s.start).toFixed(1)}s</span><span class="spacer"></span>
        <button class="mini ghost" data-act="up" ${i === 0 ? "disabled" : ""}>↑</button>
        <button class="mini ghost" data-act="down" ${i === segs.length - 1 ? "disabled" : ""}>↓</button>
        <button class="mini ghost" data-act="toggle" title="Leave this segment out of the video">${s.disabled ? "include" : "skip"}</button>
        <button class="mini ghost danger" data-act="del">✕</button></div>
      <div class="grid">
        <label>In (s)<input type="number" step="0.05" data-f="start" value="${s.start}"></label>
        <label>Out (s)<input type="number" step="0.05" data-f="end" value="${s.end}"></label>
        <label>Zoom<input type="number" step="0.05" min="1" max="2" data-f="zoom" value="${s.zoom || 1}"></label>
        <label>Transition in<select data-f="ttype">${trans.map((t) => `<option ${t === s.transition.type ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label>Trans. sec<input type="number" step="0.05" min="0.1" max="2" data-f="tdur" value="${s.transition.duration || 0.35}"></label>
        <label>Camera<select data-f="camera">${["none", "punch_in", "push_in", "pull_out"].map((c) => `<option ${(s.camera || "none") === c ? "selected" : ""}>${c}</option>`).join("")}</select></label>
        <label>Framing<select data-f="layout"><option value="">default</option>${["track", "center", "fit_blur"].map((l) => `<option ${s.layout === l ? "selected" : ""}>${l}</option>`).join("")}</select></label>
        <label class="check"><input type="checkbox" data-f="mute" ${s.mute ? "checked" : ""}> 🔇 Mute audio</label>
      </div>
      ${s.label ? `<div class="lbl">Manual: ${esc(s.label)}</div>` : ""}</div>`).join("") +
    `<div class="sticky-actions"><button id="savePlanBtn" ${S.planDirty ? "" : "disabled"}>💾 Save edits</button>
      <button id="revertPlanBtn" ${S.planDirty ? "" : "disabled"}>↺ Revert</button></div>`;
  $$(".seg-row", el).forEach((row) => {
    const id = +row.dataset.id, seg = segs.find((s) => s.id === id);
    row.addEventListener("click", (e) => { if (!e.target.closest("input,select,button")) selectSeg(id); });
    row.querySelector("[data-seek]").onclick = () => { seekSource(seg.start); const x = pv.tl.find((q) => q.seg.id === id); if (x) pv.seek(x.o + 0.01); };
    $$("[data-f]", row).forEach((inp) => inp.addEventListener("change", () => {
      const f = inp.dataset.f, v = inp.value;
      if (f === "start") seg.start = clamp(+v, 0, seg.end - 0.2);
      else if (f === "end") seg.end = clamp(+v, seg.start + 0.2, dur());
      else if (f === "zoom") seg.zoom = clamp(+v || 1, 1, 2);
      else if (f === "ttype") seg.transition = { type: v, duration: v === "cut" ? 0 : +(seg.transition.duration || S.proj.settings.transition_duration) };
      else if (f === "tdur") { if (seg.transition.type !== "cut") seg.transition.duration = clamp(+v, 0.1, 2); }
      else if (f === "layout") seg.layout = v || null;
      else if (f === "mute") seg.mute = inp.checked;
      else if (f === "camera") { seg.camera = v; seg.zoom = v === "punch_in" ? 1.14 : v === "none" ? 1 : seg.zoom; seg.camera_amount = 0.09; }
      markPlanDirty();
    }));
    $$("[data-act]", row).forEach((b) => b.onclick = () => {
      const i = segs.indexOf(seg), act = b.dataset.act;
      if (act === "up" && i > 0) [segs[i - 1], segs[i]] = [segs[i], segs[i - 1]];
      if (act === "down" && i < segs.length - 1) [segs[i + 1], segs[i]] = [segs[i], segs[i + 1]];
      if (act === "toggle") seg.disabled = !seg.disabled;
      if (act === "del") segs.splice(i, 1);
      markPlanDirty();
    });
  });
  $("#savePlanBtn").onclick = () => savePlan();
  $("#revertPlanBtn").onclick = () => { S.planDirty = false; S.plan = JSON.parse(JSON.stringify(S.an.plan)); pv.rebuild(); renderEditLane(); renderTab(); renderRenderActions(); };
}

async function savePlan(silent) {
  const ver = S.editVer, selIdx = S.plan.segments.findIndex((s) => s.id === S.sel);
  S.an.plan = await api(`/api/projects/${S.pid}/plan`, { method: "PUT", json: { segments: S.plan.segments, title: S.plan.title } });
  S.needsReframe = true; S.unrendered = true;
  if (S.editVer === ver) {  // nothing changed while saving: take the saved copy (the server renumbers clips)
    S.plan = JSON.parse(JSON.stringify(S.an.plan)); S.planDirty = false;
    if (selIdx >= 0 && S.plan.segments[selIdx]) S.sel = S.plan.segments[selIdx].id;
  }
  updateSaveState();
  pv.rebuild(); renderEditLane(); renderTab(); renderRenderActions();
  if (!silent) toast("Edit plan saved");
}

function selectSeg(id) {
  S.sel = id; renderEditLane(); renderOutStrip();
  $$(".seg-row").forEach((r) => r.classList.toggle("sel", +r.dataset.id === id));
  $(`.seg-row[data-id="${id}"]`)?.scrollIntoView({ block: "nearest" });
}

function tabCaptions(el) {
  const st = S.proj.settings, segs = S.an?.transcript?.segments || [];
  el.innerHTML = `
    <div class="form-grid">
      <label>Style<select data-s="caption_style">${Object.keys(CAP_STYLES).map((k) => `<option ${st.caption_style === k ? "selected" : ""}>${k}</option>`).join("")}</select></label>
      <label>Words per caption<input type="number" min="1" max="8" data-s="caption_words" value="${st.caption_words}"></label>
      <label class="full">Vertical position <input type="range" min="0.15" max="0.9" step="0.01" data-s="caption_position" value="${st.caption_position}"></label>
      <label class="check"><input type="checkbox" data-s="captions_enabled" ${st.captions_enabled ? "checked" : ""}> Burn in captions</label>
      <label class="check"><input type="checkbox" data-s="title_enabled" ${st.title_enabled ? "checked" : ""}> Show hook title</label>
    </div>
    <h4>Transcript <span class="muted" style="text-transform:none;letter-spacing:0">— fix any words, captions update everywhere</span></h4>
    ${segs.length ? segs.map((s) => {
      const low = s.words.some((w) => w.p < 0.5);
      return `<div class="tr-seg ${low ? "low" : ""}"><span class="mono" data-t="${s.start}">${fmt(s.start)}</span>${low ? ` <span class="muted" style="color:var(--warn)">low-confidence words</span>` : ""}
        <textarea data-seg="${s.id}" rows="2">${esc(S.trEdits[s.id] ?? s.words.map((w) => w.w).join(" "))}</textarea></div>`;
    }).join("") : `<div class="muted">No transcript yet.</div>`}
    <div class="sticky-actions"><button id="saveTrBtn" ${Object.keys(S.trEdits).length ? "" : "disabled"}>💾 Save caption text</button></div>`;
  bindSettingInputs(el, true);
  $$("[data-t]", el).forEach((m) => m.onclick = () => seekSource(+m.dataset.t));
  $$("textarea[data-seg]", el).forEach((ta) => ta.addEventListener("input", () => { S.trEdits[ta.dataset.seg] = ta.value; $("#saveTrBtn").disabled = false; }));
  $("#saveTrBtn").onclick = () => saveTranscript();
}

async function saveTranscript(silent) {
  if (!Object.keys(S.trEdits).length) return;
  S.an.transcript = await api(`/api/projects/${S.pid}/transcript`, { method: "PUT", json: S.trEdits });
  S.trEdits = {}; pv.rebuild(); renderTab();
  if (!silent) toast("Captions saved — re-render to burn them in");
}

function tabSettings(el) {
  const st = S.proj.settings, models = S.sys.ollama_models || [];
  const modelSel = (key) => `<select data-s="${key}">${[...new Set([st[key], ...models])].map((m) => `<option ${m === st[key] ? "selected" : ""}>${esc(m)}</option>`).join("")}</select>`;
  el.innerHTML = `
    <div class="form-grid">
      <label class="full">Prompt: tell the AI how to edit${st.brief ? ` <span class="muted">(added to the video brief's notes)</span>` : st.script ? ` <span class="muted">(ignored while a Script is set)</span>` : ""}<textarea rows="3" data-s="instructions" placeholder="e.g. 30 seconds, only the product demo, open with the price reveal, end on the call to action">${esc(st.instructions)}</textarea></label>
      <label class="full">🎬 Reference video: edit in the style of this video <span class="muted">(re-run from AI annotate after changing it)</span>
        ${st.reference_file ? `<span class="ref-file">📎 ${esc(st.reference_file)} <button type="button" class="mini ghost danger" id="refClear" title="Stop using this file">✕</button></span>`
          : `<textarea rows="2" data-s="reference_url" placeholder="Paste a link: YouTube, TikTok, Instagram, … (up to 5 of one creator's videos, one per line, for a creator teardown)">${esc(st.reference_url || "")}</textarea>`}
        <input data-s="reference_notes" value="${esc(st.reference_notes || "")}" placeholder="What to copy from it, e.g. the fast cuts and the caption style"></label>
      <label>Target length (s)<input type="number" min="5" max="600" data-s="target_seconds" value="${st.target_seconds}"></label>
      <label>Default framing<select data-s="layout">${["track", "center", "fit_blur"].map((l) => `<option ${st.layout === l ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="check"><input type="checkbox" data-s="remove_silence" ${st.remove_silence ? "checked" : ""}> Jump-cut long pauses</label>
      <label>Max pause (s)<input type="number" step="0.05" min="0.2" max="3" data-s="max_pause" value="${st.max_pause}"></label>
      <label class="check"><input type="checkbox" data-s="jumpcut_zoom" ${st.jumpcut_zoom ? "checked" : ""}> Punch-in on jump cuts</label>
      <label class="check"><input type="checkbox" data-s="transitions_enabled" ${st.transitions_enabled ? "checked" : ""}> Transitions between scenes</label>
      <label>Transition length (s)<input type="number" step="0.05" min="0.1" max="2" data-s="transition_duration" value="${st.transition_duration}"></label>
      <label>Render quality<select data-s="render_quality"><option value="final" ${st.render_quality !== "draft" ? "selected" : ""}>final 1080×1920</option><option value="draft" ${st.render_quality === "draft" ? "selected" : ""}>draft 540×960</option></select></label>
      <label>Whisper model<select data-s="whisper_model">${["large-v3-turbo", "large-v3", "medium", "small", "base"].map((m) => `<option ${st.whisper_model === m ? "selected" : ""}>${m}</option>`).join("")}</select></label>
      <label>Language<input data-s="language" value="${esc(st.language)}" placeholder="auto"></label>
      <label>Scene sensitivity<input type="number" step="0.05" min="0.05" max="0.9" data-s="scene_threshold" value="${st.scene_threshold}"></label>
      <label>Vision model${modelSel("vision_model")}</label>
      <label>Editor LLM${modelSel("text_model")}</label>
    </div>
    <h4>Supporting videos <span class="muted" style="text-transform:none;letter-spacing:0">— extra footage the AI can pull takes from (hooks, CTAs, retakes)</span></h4>
    <div id="setSupport" class="sb-list"></div>
    <div class="sb-actions">
      <label class="btn-like">⬆ Upload a supporting video<input type="file" id="setSupportFile" accept="video/*,.mov,.mkv,.mts,.m2ts" hidden></label>
      <span class="muted" id="setSupportProg"></span>
      <button id="supportApply" ${JSON.stringify(S.proj.meta.sources?.filter((s) => s.kind === "support").map((s) => s.name) || []) === JSON.stringify(st.support_files || []) ? "disabled" : ""}
        title="Joins the supporting footage to this project and re-runs the whole edit">↻ Apply &amp; re-run</button>
    </div>
    <h4>Studio look <span class="muted" style="text-transform:none;letter-spacing:0">— on the clips that make the final cut, at render</span></h4>
    <div class="form-grid">
      <label class="check full"><input type="checkbox" data-s="studio_light" ${st.studio_light !== false ? "checked" : ""}> Studio lighting: one consistent grade, a soft key light that follows your face, a slightly darker room</label>
      <label class="check full"><input type="checkbox" data-s="eye_contact" ${st.eye_contact !== false ? "checked" : ""}> Eye contact: nudge glances back to the lens while you face the camera</label>
      <label class="full">Eye contact strength<input type="range" min="0.3" max="1.5" step="0.1" data-s="eye_contact_strength" value="${st.eye_contact_strength ?? 1}"></label>
    </div>
    <h4>AI engine</h4>
    <div class="form-grid">
      <label>Engine<select data-s="ai_engine">${[["auto", "Auto (Gemini if key)"], ["gemini", "Gemini"], ["local", "Local (Ollama)"]].map(([v, l]) => `<option value="${v}" ${st.ai_engine === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label>Gemini model<select data-s="gemini_model">${[...new Set([st.gemini_model, ...(S.sys.gemini_models || [])])].map((m) => `<option ${m === st.gemini_model ? "selected" : ""}>${esc(m)}</option>`).join("")}</select></label>
      <label class="full">Image model (b-roll)<select data-s="gemini_image_model">${[...new Set([st.gemini_image_model, ...(S.sys.gemini_image_models || [])])].map((m) => `<option ${m === st.gemini_image_model ? "selected" : ""}>${esc(m)}</option>`).join("")}</select></label>
    </div>
    <div class="gem-note">${S.sys.gemini ? "Gemini watches the footage (a 480p copy is uploaded to Google) to rate every take, plans the edit and designs the polish." : "No GEMINI_API_KEY found: the local models are used and AI polish is limited to the end card."}</div>
    <h4>Gemini budget <span class="muted" style="text-transform:none;letter-spacing:0">— for all projects</span></h4>
    <div id="usageBox" class="muted">Loading usage…</div>
    <h4>Polish</h4>
    <div class="form-grid">
      <label class="check"><input type="checkbox" data-s="polish_enabled" ${st.polish_enabled ? "checked" : ""}> AI polish stage</label>
      <label class="check"><input type="checkbox" data-s="text_overlays" ${st.text_overlays ? "checked" : ""}> On-screen text</label>
      <label class="check"><input type="checkbox" data-s="emphasis" ${st.emphasis ? "checked" : ""}> Key-word emphasis</label>
      <label class="check"><input type="checkbox" data-s="broll_images" ${st.broll_images ? "checked" : ""}> AI b-roll images</label>
      <label>Max b-roll<input type="number" min="0" max="8" data-s="broll_max" value="${st.broll_max}"></label>
      <label class="check"><input type="checkbox" data-s="end_card" ${st.end_card ? "checked" : ""}> Outro</label>
      <label class="full">B-roll look<input data-s="broll_style" value="${esc(st.broll_style)}"></label>
      <label class="full">Outro brand<input data-s="end_card_text" value="${esc(st.end_card_text)}" placeholder="e.g. Tap 4 Technologies (AI suggests one if empty)"></label>
      <label class="check full"><input type="checkbox" data-s="motion_graphics" ${st.motion_graphics !== false ? "checked" : ""}> After Effects-style motion graphics (motion-blurred transitions, kinetic text, animated outro)</label>
      <label class="check full"><input type="checkbox" data-s="cinematic_finish" ${st.cinematic_finish !== false ? "checked" : ""}> Cinematic finish (grade, vignette, highlight glow, film grain)</label>
      <label>Text size <span class="muted">${(+st.text_scale || 1).toFixed(2)}×</span><input type="range" min="0.7" max="1.6" step="0.05" data-s="text_scale" value="${st.text_scale ?? 1}"></label>
      <label>Hook title height<input type="range" min="0.1" max="0.5" step="0.01" data-s="title_position" value="${st.title_position ?? 0.16}"></label>
      <label>Hook title<select data-s="title_mode">${[["intro", "first 3 seconds"], ["pinned", "pinned, POV-style"]].map(([v, l]) => `<option value="${v}" ${(st.title_mode || "intro") === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label>B-roll<select data-s="broll_layout">${[["card", "rounded card over you"], ["full", "full-screen cutaway"]].map(([v, l]) => `<option value="${v}" ${(st.broll_layout || "card") === v ? "selected" : ""}>${l}</option>`).join("")}</select></label>
      <label class="full">Sticker under a pinned title<input data-s="pinned_sticker" value="${esc(st.pinned_sticker || "")}" placeholder='e.g. comment "XR" for the guide'></label>
      <label class="check"><input type="checkbox" data-s="enhance_voice" ${st.enhance_voice ? "checked" : ""}> Voice clean-up</label>
      <label class="check"><input type="checkbox" data-s="sfx" ${st.sfx ? "checked" : ""}> Sound effects</label>
      <label>SFX volume<input type="range" min="0" max="1.5" step="0.05" data-s="sfx_volume" value="${st.sfx_volume ?? 0.7}"></label>
      <label class="check"><input type="checkbox" data-s="director" ${st.director !== false ? "checked" : ""}> AI director (camera moves, transitions)</label>
      <label class="check"><input type="checkbox" data-s="qc_enabled" ${st.qc_enabled !== false ? "checked" : ""}> AI final check + auto-fix</label>
      <label>Fix rounds<input type="number" min="0" max="3" data-s="qc_rounds" value="${st.qc_rounds ?? 2}"></label>
      <label class="check full"><input type="checkbox" data-s="qc_audition" ${st.qc_audition !== false ? "checked" : ""}> Audition flagged cuts (Gemini listens to alternative versions of each cut)</label>
      <label>Brand colour<input type="color" data-s="brand_color" value="${esc(st.brand_color)}"></label>
      <label>Emphasis colour<input type="color" data-s="emphasis_color" value="${esc(st.emphasis_color)}"></label>
    </div>
    <h4>Taste <span class="muted" style="text-transform:none;letter-spacing:0">— your standing preferences, learned from feedback, used on every video</span></h4>
    <div id="tasteBox" class="muted">Loading…</div>
    <h4>Editor doctor</h4>
    <div class="muted" style="margin-bottom:6px">Checks the projects drive, FFmpeg/NVENC, Whisper on the GPU, motion graphics, Gemini and Ollama, and says how to fix what's missing.</div>
    <button id="doctorBtn">🩺 Run the editor doctor</button><div id="doctorBox"></div>
    <div class="muted" style="margin-top:10px;font-size:11px">Planning settings apply when you re-run <b>AI edit plan</b>; polish settings when you re-run <b>AI polish</b> (colours, voice clean-up and sound effects at the next render); transcription settings when you re-run <b>Transcribe</b>.</div>
    <div class="sticky-actions"><button id="saveSetBtn" ${S.settingsDirty ? "" : "disabled"}>💾 Save settings</button><button id="replan2" class="primary">🧠 Save &amp; re-plan</button></div>`;
  bindSettingInputs(el, false);
  // design knobs show in the preview right away
  $$('[data-s="text_scale"],[data-s="title_position"],[data-s="title_mode"],[data-s="broll_layout"],[data-s="pinned_sticker"]', el)
    .forEach((i) => i.addEventListener("input", () => pv.rebuild()));
  renderUsage();
  renderTaste();
  $("#doctorBtn").onclick = async () => {
    const box = $("#doctorBox"); box.innerHTML = `<div class="muted">Checking…</div>`;
    try {
      const checks = await api("/api/doctor");
      box.innerHTML = checks.map((c) => `<div class="doc-row ${c.ok === true ? "ok" : c.ok === false ? "bad" : "off"}">
        <b>${c.ok === true ? "✔" : c.ok === false ? "✖" : "–"} ${esc(c.name)}</b> <span>${esc(c.detail)}</span>
        ${c.fix && c.ok !== true ? `<div class="doc-fix">Fix: ${esc(c.fix)}</div>` : ""}</div>`).join("");
    } catch (e) { box.textContent = e.message; }
  };
  const rc = $("#refClear");
  if (rc) rc.onclick = () => { S.proj.settings.reference_file = ""; S.settingsDirty = true; tabSettings(el); };
  const drawSup = () => supportPicker($("#setSupport"), st.support_files || [], (sel) => {
    st.support_files = sel; S.settingsDirty = true; $("#saveSetBtn").disabled = false; $("#supportApply").disabled = false;
  });
  if (S.support.length) drawSup(); else loadSupport().then(drawSup);
  $("#setSupportFile").onchange = async (e) => {
    const file = e.target.files[0]; e.target.value = "";
    if (!file) return;
    try {
      const name = await uploadSupportFile(file, $("#setSupportProg"));
      st.support_files = [...new Set([...(st.support_files || []), name])].slice(0, 3);
      S.settingsDirty = true; $("#supportApply").disabled = false; drawSup();
    } catch (err) { toast(err.message, true); }
  };
  $("#supportApply").onclick = async () => {
    if ((S.planDirty || S.polDirty) && !confirm("This re-edits the video from the start (your manual timeline edits will be replaced). Continue?")) return;
    S.planDirty = S.polDirty = false;
    await saveSettings(true);
    runFrom("ingest");
  };
  $("#saveSetBtn").onclick = () => saveSettings();
  $("#replan2").onclick = () => { if (!S.planDirty || confirm("Discard your manual edits and re-plan?")) { S.planDirty = false; runFrom("plan"); } };
}

const USAGE_KIND = { review: "take review", plan: "edit plan", polish: "polish design", broll: "b-roll images", taste: "feedback", other: "other" };

async function renderTaste() {
  const box = $("#tasteBox");
  if (!box) return;
  let t;
  try { t = await api("/api/taste"); } catch (e) { box.textContent = e.message; return; }
  if (!$("#tasteBox")) return;
  box.classList.remove("muted");
  const knobs = Object.entries(t.settings || {});
  box.innerHTML = `<textarea id="tasteRules" rows="${Math.min(12, Math.max(3, t.rules.length + 1))}" placeholder="No preferences yet: give feedback on a render (Overview tab), or write one per line">${esc(t.rules.join("\n"))}</textarea>
    ${knobs.length ? `<div class="muted" style="margin:4px 0">New videos start with: ${knobs.map(([k, v]) => `<span class="tag">${esc(k)} ${esc(String(v))}</span>`).join(" ")} <button class="mini ghost" id="tasteKnobsClear">reset</button></div>` : ""}
    <button id="tasteSave">Save taste</button>
    ${t.history?.length ? `<details style="margin-top:6px"><summary class="muted">Feedback so far (${t.history.length})</summary>${t.history.slice().reverse().map((h) => `<div class="muted" style="margin:4px 0">${new Date(h.t * 1000).toLocaleDateString()} · “${esc(h.feedback)}” → ${esc(h.summary || "")}</div>`).join("")}</details>` : ""}`;
  $("#tasteSave").onclick = async () => {
    try { await api("/api/taste", { method: "PUT", json: { rules: $("#tasteRules").value.split("\n").map((r) => r.trim()).filter(Boolean) } }); toast("Taste saved: used from the next AI stage on"); renderTaste(); }
    catch (e) { toast(e.message, true); }
  };
  $("#tasteKnobsClear")?.addEventListener("click", async () => { await api("/api/taste", { method: "PUT", json: { settings: {} } }); renderTaste(); });
}

async function renderUsage() {
  const box = $("#usageBox");
  if (!box) return;
  let u;
  try { u = await api("/api/usage"); } catch (e) { box.textContent = e.message; return; }
  if (!$("#usageBox")) return;
  const pct = u.budget > 0 ? Math.min(100, (100 * u.month.usd) / u.budget) : 100;
  const proj = S.proj?.gemini_spend || { usd: 0, calls: 0, images: 0 };
  box.classList.remove("muted");
  box.innerHTML = `
    <div class="budget-bar ${pct >= 100 ? "bad" : pct >= 80 ? "warn" : ""}"><div style="width:${pct}%"></div></div>
    <div class="budget-line"><b>$${u.month.usd.toFixed(2)}</b> of $${u.budget.toFixed(2)} this month · $${Math.max(0, u.left).toFixed(2)} left
      ${u.left <= 0 ? `<span class="bad-note">budget reached: the local models are used until next month or a higher budget</span>` : ""}</div>
    <div class="form-grid" style="margin-top:8px">
      <label>Monthly budget ($)<input type="number" id="budgetIn" min="0" step="1" value="${u.budget}"></label>
      <label>&nbsp;<button id="budgetSave">Save budget</button></label>
    </div>
    <div class="usage-grid">
      <div><span>This project</span><b>$${proj.usd.toFixed(3)}</b><small>${proj.calls} calls · ${proj.images} images</small></div>
      <div><span>All time</span><b>$${u.all_time.usd.toFixed(2)}</b><small>${u.all_time.calls} calls · ${u.all_time.images} images</small></div>
      ${Object.entries(u.by_kind).map(([k, v]) => `<div><span>${esc(USAGE_KIND[k] || k)} (month)</span><b>$${v.usd.toFixed(3)}</b><small>${v.calls} calls${v.images ? ` · ${v.images} images` : ` · ${(v.tokens_in / 1000).toFixed(0)}k in / ${(v.tokens_out / 1000).toFixed(1)}k out`}</small></div>`).join("")}
    </div>
    <div class="gem-note">Prices: Gemini 3.8 Flash $0.75 / $3.75 per 1M tokens in/out, b-roll image $0.067 (Google paid tier). Every call's real token count is logged.</div>`;
  $("#budgetSave").onclick = async () => {
    try {
      await api("/api/usage", { method: "PUT", json: { gemini_monthly_budget: +$("#budgetIn").value } });
      await loadSystem(); renderUsage(); toast("Budget saved");
    } catch (e) { toast(e.message, true); }
  };
}

function bindSettingInputs(el, live) {
  $$("[data-s]", el).forEach((inp) => {
    const ev = inp.type === "range" || inp.tagName === "TEXTAREA" || inp.type === "text" ? "input" : "change";
    inp.addEventListener(ev, () => {
      const k = inp.dataset.s;
      let v = inp.type === "checkbox" ? inp.checked : inp.type === "number" || inp.type === "range" ? +inp.value : inp.value;
      S.proj.settings[k] = v; S.settingsDirty = true;
      const b = $("#saveSetBtn"); if (b) b.disabled = false;
      if (live) { pv.rebuild(); clearTimeout(S._setT); S._setT = setTimeout(() => saveSettings(true), 600); }
    });
  });
}

async function saveSettings(silent) {
  S.proj.settings = await api(`/api/projects/${S.pid}/settings`, { method: "PUT", json: S.proj.settings });
  S.settingsDirty = false;
  const b = $("#saveSetBtn"); if (b) b.disabled = true;
  pv.rebuild(); loadSystem();
  if (!silent) toast("Settings saved");
}

function tabLog(el) {
  el.innerHTML = (S.proj.log || []).map((l) => `<div class="log-line ${l.level}">${new Date(l.t * 1000).toLocaleTimeString()}  ${esc(l.msg)}</div>`).join("") || `<div class="muted">No log yet.</div>`;
}

/* ------------------------------------------------------------------ saving edits */

function markPolDirty() { S.polDirty = true; S.polVer = (S.polVer || 0) + 1; S.dirtyAt = Date.now(); updateSaveState(); }

// Save everything that's unsaved (timeline / Edit tab / Polish edits). Placed sounds save on their own.
async function saveAll(announce) {
  if (!S.pid || S.saving) return;
  if (!S.planDirty && !S.polDirty) { if (announce) toast("All changes are saved"); return; }
  S.saving = true; updateSaveState();
  try {
    if (S.planDirty && S.plan) await savePlan(true);
    if (S.polDirty && S.an?.polish) await savePolish(true);
    S.lastSaveAt = Date.now();
    if (announce) toast("Saved locally; recorded CPU crop is unchanged");
  } catch (e) {
    toast(`Couldn't save: ${e.message}`, true);
  } finally {
    S.saving = false; updateSaveState(); renderRenderActions();
  }
}

function updateSaveState() {
  const el = $("#saveState");
  if (!el) return;
  const dirty = S.planDirty || S.polDirty;
  const r = S.an?.render;
  const stale = !dirty && r && S.lastSaveAt && r.rendered * 1000 < S.lastSaveAt;
  el.className = "save-state " + (S.saving ? "saving" : dirty ? "dirty" : stale ? "stale" : "ok");
  el.textContent = S.saving ? "Saving…" : dirty ? "● Unsaved changes" : stale ? "✓ Saved · video not rendered yet" : S.lastSaveAt ? "✓ All changes saved" : "";
  el.title = stale ? "Your edits are saved in the project. Click Save & render to update the video file." : "";
  const b = $("#etSave"); if (b) b.disabled = S.saving || !dirty;
  const busy = S.proj?.running || S.proj?.queued;
  const sr = $("#etSaveRender"); if (sr) sr.disabled = S.saving || busy || S.proj?.stages.plan.status !== "done";
}

// save, then render (re-tracking the framing first when clips changed)
async function renderWithEdits() {
  await saveAll(false);
  if (S.planDirty || S.polDirty) return;  // the save failed: don't render stale edits
  const from = S.needsReframe || S.proj.stages.reframe.status !== "done" ? "reframe" : "render";
  S.needsReframe = false;
  await runFrom(from);
}

// autosave: shortly after you stop editing (never in the middle of a drag)
setInterval(() => {
  if (!S.pid || S.saving || S.tlDragging || !(S.planDirty || S.polDirty)) return;
  if (Date.now() - (S.dirtyAt || 0) > 1500) saveAll(false);
}, 600);
/* ------------------------------------------------------------------ supporting videos */

S.support = [];
async function loadSupport() { try { S.support = await api("/api/support"); } catch { } }

function supportPicker(el, selected, onChange) {
  el.innerHTML = S.support.map((s) => `<label class="sb-item"><input type="checkbox" value="${esc(s.name)}" ${selected.includes(s.name) ? "checked" : ""}>
      🎞 ${esc(s.name)} <span class="muted">${fmt(s.duration)} · ${esc(s.resolution)}</span></label>`).join("")
    || `<div class="muted" style="font-size:11.5px">No supporting videos yet.</div>`;
  $$("input", el).forEach((cb) => cb.onchange = () => onChange($$("input:checked", el).map((x) => x.value).slice(0, 3)));
}

function uploadSupportFile(file, progEl) {
  return new Promise((res, rej) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `/api/support?filename=${encodeURIComponent(file.name)}`);
    xhr.upload.onprogress = (e) => { if (progEl) progEl.textContent = `Uploading ${Math.round(100 * e.loaded / e.total)}%`; };
    xhr.onload = () => { let d = {}; try { d = JSON.parse(xhr.responseText); } catch { } xhr.status < 300 ? res(d) : rej(new Error(d.detail || xhr.statusText)); };
    xhr.onerror = () => rej(new Error("Upload failed"));
    xhr.send(file);
  }).then((d) => { S.support = d.support; if (progEl) progEl.textContent = `Added ${d.name}`; return d.name; });
}
/* ------------------------------------------------------------------ upload */

let pendingFiles = []; // [{ file, script, brief }]  brief: "auto" | index into upBriefs | undefined (= guess)
let upBriefs = [];     // briefs parsed from the brief box
let upRefFile = null;  // reference video file picked in the dialog (or a link in #upRefUrl)
const refUploaded = new WeakMap();  // reference File -> its name on the server (uploaded once per batch)
const uploads = { list: [], i: 0, pct: 0, active: false };

function renderUpRef() {
  const box = $("#upRefChosen");
  box.classList.toggle("hidden", !upRefFile);
  box.innerHTML = upRefFile ? `📎 ${esc(upRefFile.name)} <span class="muted">${(upRefFile.size / 1e6).toFixed(0)} MB</span>
    <button type="button" class="mini ghost danger" id="upRefClear" title="Remove">✕</button>` : "";
  if (upRefFile) $("#upRefClear").onclick = () => { upRefFile = null; renderUpRef(); };
  $("#upRefUrl").disabled = !!upRefFile;
}

/* Upload the batch's reference video file (once); returns its name on the server. */
async function uploadReference(file) {
  if (refUploaded.has(file)) return refUploaded.get(file);
  const r = await fetch(`/api/references?filename=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`reference video: ${d.detail || r.statusText}`);
  refUploaded.set(file, d.name);
  return d.name;
}

function upMode() { return $("#upMode .on").dataset.mode; }

/* Which pasted brief a file is: "Video 3" in its name, the only brief, or matched by what's said. */
function guessBrief(name) {
  const m = /video\s*[_\-#]?\s*(\d+)/i.exec(name);
  const i = m ? upBriefs.findIndex((b) => b.num === +m[1]) : -1;
  return i >= 0 ? i : upBriefs.length === 1 ? 0 : "auto";
}

function briefLine(b) {
  return `<b>${esc(b.label)}</b> <span class="muted">· ${b.lines} spoken line${b.lines === 1 ? "" : "s"}${b.length ? ` · ${esc(b.length)}` : b.target ? ` · ~${b.target}s` : ""}${b.onscreen.length ? " · on-screen text" : ""}${b.visual.length || b.shots.length ? " · visual direction" : ""}</span>`;
}

async function parseUpBrief() {
  const text = $("#upBrief").value;
  try { upBriefs = text.trim() ? (await api("/api/briefs/parse", { json: { text } })).briefs : []; } catch { upBriefs = []; }
  $("#upBriefFound").innerHTML = !text.trim() ? "" : upBriefs.length
    ? `<div class="muted">Found ${upBriefs.length} video${upBriefs.length > 1 ? "s" : ""}:</div>` + upBriefs.map((b) => `<div>✓ ${briefLine(b)}</div>`).join("")
    : `<div class="bad-note">No spoken script found. A brief needs a SCRIPT section (or a Hook) with the lines you say.</div>`;
  pendingFiles.forEach((p) => { if (typeof p.brief === "number" && p.brief >= upBriefs.length) p.brief = undefined; });
  renderUpFiles();
}

function renderUpFiles() {
  const box = $("#upFiles"), mode = upMode(), script = mode === "script", brief = mode === "brief" && upBriefs.length;
  box.innerHTML = pendingFiles.map((p, i) => { const pick = p.brief ?? guessBrief(p.file.name);
    return `<div class="up-file" data-i="${i}">
      <div class="up-row"><span class="nm">🎞 ${esc(p.file.name)}</span><span class="muted">${(p.file.size / 1e6).toFixed(0)} MB</span>
        <button class="mini ghost danger" data-rm="${i}" title="Remove">✕</button></div>
      ${script ? `<textarea class="mono-ta" rows="4" data-script="${i}" placeholder="Script for this video (optional; empty = AI picks using the prompt)">${esc(p.script)}</textarea>` : ""}
      ${brief ? `<select data-brief="${i}" class="up-brief">
          ${upBriefs.length > 1 ? `<option value="auto" ${pick === "auto" ? "selected" : ""}>🔎 Auto: match it by what's said</option>` : ""}
          ${upBriefs.map((b, k) => `<option value="${k}" ${pick === k ? "selected" : ""}>${esc(b.label)}</option>`).join("")}</select>` : ""}
    </div>`; }).join("");
  $$("[data-rm]", box).forEach((b) => b.onclick = () => { pendingFiles.splice(+b.dataset.rm, 1); renderUpFiles(); });
  $$("[data-script]", box).forEach((t) => t.oninput = () => { pendingFiles[+t.dataset.script].script = t.value; });
  $$("[data-brief]", box).forEach((s) => s.onchange = () => { pendingFiles[+s.dataset.brief].brief = s.value === "auto" ? "auto" : +s.value; });
  const n = pendingFiles.length;
  $("#dropText").innerHTML = n ? `${n} video${n > 1 ? "s" : ""} selected · drop or <u>browse</u> to add more` : "Drop videos or <u>browse</u> (you can pick several)";
  $("#upGo").disabled = !n;
  $("#upGo").textContent = n > 1 ? `Upload & queue ${n} videos` : "Upload & queue";
}

function initUpload() {
  const modal = $("#uploadModal"), drop = $("#drop"), input = $("#fileInput");
  let upSupport = [];  // supporting videos (shared pool) the whole batch can pull takes from
  const drawSupport = () => supportPicker($("#upSupport"), upSupport, (sel) => { upSupport = sel; });
  const open = () => { modal.classList.remove("hidden"); pendingFiles = []; renderUpFiles(); $("#upProg").classList.add("hidden"); upRefFile = null; renderUpRef(); loadSupport().then(drawSupport); };
  $("#upSupportFile").onchange = async (e) => {
    const file = e.target.files[0]; e.target.value = "";
    if (!file) return;
    try { const name = await uploadSupportFile(file, $("#upSupportProg")); upSupport = [...new Set([...upSupport, name])].slice(0, 3); drawSupport(); }
    catch (err) { toast(err.message, true); $("#upSupportProg").textContent = ""; }
  };
  $("#upRefPick").onclick = () => $("#upRefFile").click();
  $("#upRefFile").onchange = () => {
    const f = $("#upRefFile").files[0];
    $("#upRefFile").value = "";
    if (!f) return;
    if (!/^video\//.test(f.type) && !/\.(mkv|mts|m2ts|mov|mp4|webm|avi|m4v|wmv|flv|3gp)$/i.test(f.name)) return toast("That isn't a video file", true);
    upRefFile = f; $("#upRefUrl").value = ""; renderUpRef();
  };
  $("#newBtn").onclick = open;
  $("#bigPick").onclick = () => { open(); input.click(); };
  $("#upCancel").onclick = () => modal.classList.add("hidden");
  $$("#upMode button").forEach((b) => b.onclick = () => {
    $$("#upMode button").forEach((x) => x.classList.toggle("on", x === b));
    $("#upPromptWrap").classList.toggle("hidden", b.dataset.mode === "script");
    $("#upScriptWrap").classList.toggle("hidden", b.dataset.mode !== "script");
    $("#upBriefWrap").classList.toggle("hidden", b.dataset.mode !== "brief");
    renderUpFiles();
  });
  let briefT;
  $("#upBrief").oninput = () => { clearTimeout(briefT); briefT = setTimeout(parseUpBrief, 350); };
  drop.onclick = () => input.click();
  const addFiles = (files) => {
    const vids = [...(files || [])].filter((f) => /^video\//.test(f.type) || /\.(mkv|mts|m2ts|mov|mp4|webm|avi|m4v|wmv|flv|3gp)$/i.test(f.name));
    for (const f of vids) if (!pendingFiles.some((p) => p.file.name === f.name && p.file.size === f.size)) pendingFiles.push({ file: f, script: "" });
    if (files?.length && !vids.length) toast("Those aren't video files", true);
    renderUpFiles();
  };
  input.onchange = () => { addFiles(input.files); input.value = ""; };
  const dnd = (el, onDrop) => {
    el.addEventListener("dragover", (e) => { e.preventDefault(); el.classList.add("over"); });
    el.addEventListener("dragleave", () => el.classList.remove("over"));
    el.addEventListener("drop", (e) => { e.preventDefault(); el.classList.remove("over"); onDrop(e.dataTransfer.files); });
  };
  dnd(drop, addFiles);
  dnd($("#bigDrop"), (files) => { open(); addFiles(files); });
  $("#upGo").onclick = async () => {
    if (!pendingFiles.length) return;
    // room left = queue max - (running + waiting) - uploads not yet queued
    let q = { max: 20, jobs: [] };
    try { q = await api("/api/queue"); } catch { }
    const room = q.max - q.jobs.length - (uploads.list.length - uploads.i);
    if (pendingFiles.length > room) return toast(`Only ${Math.max(0, room)} more video(s) fit in the queue (max ${q.max})`, true);
    const settings = {
      target_seconds: +$("#upTarget").value, caption_style: $("#upStyle").value, layout: $("#upLayout").value,
      language: $("#upLang").value.trim(), instructions: $("#upNotes").value.trim(), music_file: $("#upMusic").value, support_files: upSupport,
      reference_url: upRefFile ? "" : $("#upRefUrl").value.trim(), reference_file: "", reference_notes: $("#upRefNotes").value.trim(),
    };
    if (settings.reference_url && !settings.reference_url.split(/\s+/).filter(Boolean).every((u) => /^https?:\/\/\S+$/i.test(u))) return toast("Each reference link should start with http:// or https://", true);
    const script = upMode() === "script", briefMode = upMode() === "brief";
    if (briefMode && !upBriefs.length) return toast("Paste a video brief with a SCRIPT section first", true);
    const doc = $("#upBrief").value.trim();
    for (const p of pendingFiles) {
      const pick = p.brief ?? guessBrief(p.file.name);
      const brief = !briefMode ? {} : { brief: pick === "auto" ? doc : upBriefs[pick].raw, brief_all: upBriefs.length > 1 ? doc : "" };
      uploads.list.push({ file: p.file, refFile: upRefFile, settings: { ...settings, script: script ? p.script.trim() : "", ...brief } });
    }
    modal.classList.add("hidden");
    toast(`${pendingFiles.length} video(s) added: uploading in the background`);
    pendingFiles = [];
    runUploads();
  };
  window.addEventListener("beforeunload", (e) => {
    if (uploads.active || S.planDirty || S.polDirty || S.saving) { e.preventDefault(); e.returnValue = ""; }
  });
}

/* Uploads one file at a time in the background; each video joins the queue as soon as it's on disk. */
async function runUploads() {
  if (uploads.active) return;
  uploads.active = true;
  while (uploads.i < uploads.list.length) {
    const job = uploads.list[uploads.i];
    uploads.pct = 0; renderQueue();
    try {
      const proj = await new Promise((res, rej) => {
        const xhr = new XMLHttpRequest();
        xhr.open("POST", `/api/projects?filename=${encodeURIComponent(job.file.name)}&autorun=false`);
        xhr.upload.onprogress = (e) => { uploads.pct = e.loaded / e.total; renderQueue(); };
        xhr.onload = () => { let d = {}; try { d = JSON.parse(xhr.responseText); } catch { } xhr.status < 300 ? res(d) : rej(new Error(d.detail || xhr.statusText)); };
        xhr.onerror = () => rej(new Error("Upload failed"));
        xhr.send(job.file);
      });
      if (job.refFile) job.settings.reference_file = await uploadReference(job.refFile);
      await api(`/api/projects/${proj.id}/settings`, { method: "PUT", json: job.settings });
      await api(`/api/projects/${proj.id}/run`, { json: { from: "ingest" } });
      if (!S.pid || uploads.i === 0) await loadProjects(proj.id); else await loadProjects(S.pid);
    } catch (e) { toast(`${job.file.name}: ${e.message}`, true); }
    uploads.i++;
  }
  uploads.active = false; uploads.list = []; uploads.i = 0;
  renderQueue(); pollQueue();
}

/* ------------------------------------------------------------------ queue panel */

let QUEUE = { max: 20, jobs: [] };
async function pollQueue() {
  let q;
  try { q = await api("/api/queue"); } catch { return; }
  const before = new Map(QUEUE.jobs.map((j) => [j.pid, j]));
  QUEUE = q;
  const now = new Set(q.jobs.map((j) => j.pid));
  for (const [pid, j] of before) {
    if (now.has(pid) || j.state !== "running") continue;
    // a job left the queue: tell the user how it went
    api(`/api/projects/${pid}`).then((p) => {
      const ok = p.stages.render.status === "done";
      toast(ok ? `✔ ${p.name} is edited and ready` : `✖ ${p.name} stopped: ${Object.values(p.stages).find((s) => s.status === "error")?.error?.slice(0, 80) || "see its log"}`, !ok);
      loadProjects(S.pid);
    }).catch(() => { });
  }
  renderQueue();
}

function renderQueue() {
  const btn = $("#queueBtn"), panel = $("#queuePanel");
  const run = QUEUE.jobs.find((j) => j.state === "running"), wait = QUEUE.jobs.filter((j) => j.state === "queued");
  const upLeft = uploads.list.length - uploads.i;
  const show = QUEUE.jobs.length || upLeft;
  btn.classList.toggle("hidden", !show);
  if (!show) { panel.classList.add("hidden"); return; }
  const parts = [];
  if (run) parts.push(`● ${esc(run.name)} · ${esc(run.stage_name || "starting")} ${Math.round((run.progress || 0) * 100)}%`);
  if (wait.length) parts.push(`${wait.length} waiting`);
  if (upLeft) parts.push(`⬆ uploading ${uploads.i + 1}/${uploads.list.length} · ${Math.round(uploads.pct * 100)}%`);
  btn.innerHTML = `Queue <b>${QUEUE.jobs.length}/${QUEUE.max}</b> · ${parts.join(" · ")}`;
  if (panel.classList.contains("hidden")) return;
  const row = (j) => `<div class="q-row ${j.state}" data-pid="${j.pid}">
      <span class="q-pos">${j.state === "running" ? "▶" : j.position}</span>
      <div class="q-main"><div class="q-name">${esc(j.name)}</div>
        <div class="q-sub">${j.state === "running" ? `${esc(j.stage_name || "starting")} · ${esc(j.message || "")}` : `waiting · ${j.done}/${j.total} stages done`}</div>
        ${j.state === "running" ? `<div class="q-bar"><div style="width:${Math.round(((j.done + (j.progress || 0)) / j.total) * 100)}%"></div></div>` : ""}</div>
      <div class="q-acts">
        <button class="mini ghost" data-open title="Open">↗</button>
        ${j.state === "queued" ? `<button class="mini ghost" data-mv="-1" title="Move up" ${j.position === 1 ? "disabled" : ""}>↑</button>
          <button class="mini ghost" data-mv="1" title="Move down" ${j.position === wait.length ? "disabled" : ""}>↓</button>` : ""}
        <button class="mini ghost danger" data-rm title="${j.state === "running" ? "Cancel" : "Remove from queue"}">✕</button></div></div>`;
  const ups = uploads.list.slice(uploads.i).map((u, k) => `<div class="q-row up"><span class="q-pos">⬆</span>
      <div class="q-main"><div class="q-name">${esc(u.file.name)}</div><div class="q-sub">${k === 0 ? `uploading ${Math.round(uploads.pct * 100)}%` : "waiting to upload"}</div>
      ${k === 0 ? `<div class="q-bar"><div style="width:${Math.round(uploads.pct * 100)}%"></div></div>` : ""}</div></div>`).join("");
  panel.innerHTML = `<div class="q-head">Edit queue <span class="muted">— one video at a time on the GPU; up to ${QUEUE.max}</span></div>
    ${QUEUE.jobs.map(row).join("")}${ups}
    ${upLeft ? `<div class="q-note">Keep this tab open until uploads finish.</div>` : ""}`;
  $$(".q-row[data-pid]", panel).forEach((r) => {
    const pid = r.dataset.pid;
    r.querySelector("[data-open]").onclick = () => { panel.classList.add("hidden"); loadProjects(pid); };
    $$("[data-mv]", r).forEach((b) => b.onclick = async () => { QUEUE = await api(`/api/queue/${pid}/move`, { json: { delta: +b.dataset.mv } }); renderQueue(); });
    r.querySelector("[data-rm]").onclick = async () => {
      const running = r.classList.contains("running");
      if (!confirm(running ? "Cancel the video being edited now?" : "Remove this video from the queue? (The project stays; you can run it later.)")) return;
      try { QUEUE = await api(`/api/queue/${pid}`, { method: "DELETE" }); renderQueue(); } catch (e) { toast(e.message, true); }
    };
  });
}

function initQueue() {
  $("#queueBtn").onclick = (e) => { e.stopPropagation(); $("#queuePanel").classList.toggle("hidden"); renderQueue(); };
  document.addEventListener("click", (e) => { if (!e.target.closest(".queue-wrap")) $("#queuePanel").classList.add("hidden"); });
}
/* ------------------------------------------------------------------ audio: your music + sounds */

S.lib = { music: [], sounds: [] };
async function loadLibrary() {
  try { S.lib = await api("/api/library"); } catch { }
  const sel = $("#upMusic");
  if (sel) { const v = sel.value; sel.innerHTML = `<option value="">None</option>` + S.lib.music.map((m) => `<option ${m.name === v ? "selected" : ""}>${esc(m.name)}</option>`).join(""); }
}

// live preview: the music plays along (quieter while you talk if ducking is on); placed sounds fire on time
const MUS = new Audio(); let lastAudT = 0; const ONESHOTS = [];
function musicLevel(st, t) {
  const v = +(st.music_volume ?? 0.35);
  const talking = st.music_ducking !== false && pv.words.some((w) => t >= w.s - 0.1 && t < w.e + 0.25);
  return clamp(v * (talking ? 0.35 : 1) * Math.min(1, t / 1.0, (pv.total - t) / 2), 0, 1);
}
function audioStart(t) {
  lastAudT = t;
  const st = S.proj?.settings || {}, m = S.lib.music.find((x) => x.name === st.music_file);
  if (!m || !$("#pvSound").checked) return;
  if (!MUS.src.endsWith(m.url)) MUS.src = m.url;
  const off = (+(st.music_start || 0) + t) % Math.max(0.1, m.duration || 9999);
  const go = () => { MUS.currentTime = off; MUS.volume = musicLevel(st, t); MUS.play().catch(() => { }); };
  MUS.readyState >= 1 ? go() : MUS.addEventListener("loadedmetadata", go, { once: true });
}
function audioStop() { MUS.pause(); ONESHOTS.splice(0).forEach((a) => a.pause()); }
function audioTick(t) {
  const st = S.proj?.settings || {};
  if (!MUS.paused) {
    MUS.volume += (musicLevel(st, t) - MUS.volume) * 0.25; // smooth dips, like the render's compressor
    if (MUS.ended || (S.lib.music.find((x) => x.name === st.music_file)?.duration || 1e9) - MUS.currentTime < 0.05) MUS.currentTime = 0;
  }
  if ($("#pvSound").checked) for (const s of S.an?.sounds || []) {
    if (s.t > lastAudT && s.t <= t) {
      const a = new Audio(`/library/sounds/${encodeURIComponent(s.file)}`); a.volume = clamp(s.volume, 0, 1);
      a.play().catch(() => { }); ONESHOTS.push(a); if (ONESHOTS.length > 8) ONESHOTS.shift();
    }
  }
  lastAudT = t;
}

const PREVIEW = new Audio();
function previewFile(url) { if (!PREVIEW.paused && PREVIEW.src.endsWith(url)) { PREVIEW.pause(); return; } PREVIEW.src = url; PREVIEW.play().catch(() => { }); }

function uploadToLibrary(kind, files) {
  return [...files].reduce((p, f) => p.then(async () => {
    try {
      const r = await fetch(`/api/library/${kind}?filename=${encodeURIComponent(f.name)}`, { method: "POST", body: f });
      const d = await r.json();
      if (!r.ok) throw new Error(d.detail || r.statusText);
      S.lib = d.library; toast(`Added ${d.name}`);
    } catch (e) { toast(`${f.name}: ${e.message}`, true); }
  }), Promise.resolve()).then(() => { loadLibrary(); if (S.tab === "audio") renderTab(); });
}

async function saveSounds(list) {
  S.an.sounds = await api(`/api/projects/${S.pid}/sounds`, { method: "PUT", json: list });
  renderTab(); renderRenderActions();
}

function tabAudio(el) {
  const st = S.proj.settings, placed = S.an?.sounds || [];
  const libRow = (kind, x) => `<div class="lib-row"><button class="mini ghost" data-play="${esc(x.url)}" title="Listen">▶</button>
      <span class="nm" title="${esc(x.name)}">${esc(x.name)}</span><span class="muted mono">${fmt(x.duration)}</span>
      <button class="mini ghost danger" data-del="${kind}|${esc(x.name)}" title="Delete from the library">✕</button></div>`;
  const opts = (sel) => S.lib.sounds.map((s) => `<option ${s.name === sel ? "selected" : ""}>${esc(s.name)}</option>`).join("");
  el.innerHTML = `
    <h4>Background music</h4>
    <div class="form-grid">
      <label class="full">Track<select data-s="music_file"><option value="">None</option>${S.lib.music.map((m) => `<option ${m.name === st.music_file ? "selected" : ""}>${esc(m.name)}</option>`).join("")}</select></label>
      <label>Volume<input type="range" min="0" max="1" step="0.05" data-s="music_volume" value="${st.music_volume ?? 0.35}"></label>
      <label>Start at (s)<input type="number" min="0" step="0.5" data-s="music_start" value="${st.music_start || 0}"></label>
      <label class="check full"><input type="checkbox" data-s="music_ducking" ${st.music_ducking !== false ? "checked" : ""}> Duck under the voice (music dips while you talk)</label>
    </div>
    <div class="gem-note">Loops if the video is longer than the track, fades in and out. Play the live preview to hear it.</div>
    <h4>Sounds on this video</h4>
    ${placed.map((s, i) => `<div class="pol-row" data-i="${i}">
        <input type="number" step="0.1" min="0" data-k="t" value="${s.t}" title="Seconds into the video" style="width:70px">
        <select data-k="file">${opts(s.file)}</select>
        <input type="range" min="0" max="2" step="0.05" data-k="volume" value="${s.volume}" title="Volume" style="width:70px">
        <button class="mini ghost" data-play="/library/sounds/${encodeURIComponent(s.file)}">▶</button>
        <button class="mini ghost" data-jump="${s.t}" title="Show in preview">↦</button>
        <button class="mini ghost danger" data-rm="${i}">✕</button></div>`).join("") || `<div class="muted">No sounds placed yet.</div>`}
    <div class="lib-actions"><button id="addSnd" ${S.lib.sounds.length && pv.tl.length ? "" : "disabled"}>＋ Add sound at preview time (${fmt(pv.t)})</button></div>
    <h4>Your sound library <span class="muted" style="text-transform:none;letter-spacing:0">— shared by all projects</span></h4>
    <div class="lib-head"><b>Music</b><label class="btn-like">⬆ Add music<input type="file" id="libMusic" accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.opus" multiple hidden></label></div>
    ${S.lib.music.map((x) => libRow("music", x)).join("") || `<div class="muted">No music yet: add MP3/WAV/M4A files you have the rights to use.</div>`}
    <div class="lib-head"><b>Sounds</b><label class="btn-like">⬆ Add sounds<input type="file" id="libSounds" accept="audio/*,.mp3,.wav,.m4a,.aac,.ogg,.flac,.opus" multiple hidden></label></div>
    ${S.lib.sounds.map((x) => libRow("sounds", x)).join("") || `<div class="muted">No sounds yet.</div>`}
    <div class="gem-note">Built-in effects (swoosh, pop, impact…) live in <span class="mono">VE_HOME\\sfx</span>; drop a WAV with the same name there to replace one. Render to burn music and sounds in.</div>`;
  bindSettingInputs(el, true);
  $$("[data-play]", el).forEach((b) => b.onclick = () => previewFile(b.dataset.play));
  $$("[data-jump]", el).forEach((b) => b.onclick = () => pv.seek(+b.dataset.jump));
  $$("[data-del]", el).forEach((b) => b.onclick = async () => {
    const [kind, name] = b.dataset.del.split("|");
    if (!confirm(`Delete ${name} from the library? Videos that use it will render without it.`)) return;
    S.lib = await api(`/api/library/${kind}/${encodeURIComponent(name)}`, { method: "DELETE" }); loadLibrary(); renderTab();
  });
  $("#libMusic").onchange = (e) => uploadToLibrary("music", e.target.files);
  $("#libSounds").onchange = (e) => uploadToLibrary("sounds", e.target.files);
  $("#addSnd").onclick = () => saveSounds([...placed, { file: S.lib.sounds[0].name, t: +pv.t.toFixed(2), volume: 1 }]);
  $$(".pol-row[data-i]", el).forEach((row) => {
    const i = +row.dataset.i;
    row.querySelector("[data-rm]").onclick = () => saveSounds(placed.filter((_, k) => k !== i));
    $$("[data-k]", row).forEach((inp) => inp.addEventListener("change", () => {
      const list = placed.map((s) => ({ ...s })); const k = inp.dataset.k;
      list[i][k] = k === "file" ? inp.value : +inp.value;
      saveSounds(list);
    }));
  });
}

/* ------------------------------------------------------------------ boot */

async function boot() {
  initUpload(); initQueue(); initTimeline(); initSource(); initPreview(); initEditTimeline(); loadLibrary();
  $$("#tabs button").forEach((b) => b.onclick = () => { S.tab = b.dataset.tab; history.replaceState(null, "", `#${S.tab}`); renderTabs(); });
  const hashTab = location.hash.slice(1);
  if ($(`#tabs button[data-tab="${hashTab}"]`)) { S.tab = hashTab; renderTabs(); } // e.g. /#script
  $("#projectSelect").onchange = (e) => openProject(e.target.value);
  $("#deleteBtn").onclick = async () => {
    if (!S.pid || !confirm("Delete this project and all its files?")) return;
    try { await api(`/api/projects/${S.pid}`, { method: "DELETE" }); S.pid = null; await loadProjects(); } catch (e) { toast(e.message, true); }
  };
  $("#renameBtn").onclick = async () => {
    const n = prompt("Project name", S.proj?.name); if (!n) return;
    await api(`/api/projects/${S.pid}/name`, { method: "PUT", json: { name: n } }); loadProjects(S.pid);
  };
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey && e.key.toLowerCase() === "s") { e.preventDefault(); saveAll(false); return; }
    if (["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement.tagName)) return;
    if (e.code === "Space") { e.preventDefault(); $("#pvPlay").click(); }
  });
  await loadSystem();
  loadHealth(); setInterval(loadHealth, 30000); // the editor doctor's automatic checks
  let saved = null;
  try { saved = localStorage.getItem("ve.pid"); } catch { }
  await loadProjects(saved || undefined);
  setInterval(() => poll(), 1000);
  pollQueue(); setInterval(() => pollQueue(), 2000);
  setInterval(() => { loadSystem(); loadProjects(S.pid).catch(() => { }); }, 8000);
}
boot();

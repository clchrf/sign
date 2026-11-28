import { DICT } from "./i18n.js";
import { Pretrained } from "./tsl25.js";

// MediaPipe 在按下「開啟鏡頭」時才載入，介面不用等網路
let MP;
const HAND_CONN = [[0,1],[1,2],[2,3],[3,4],[0,5],[5,6],[6,7],[7,8],[5,9],[9,10],[10,11],[11,12],
  [9,13],[13,14],[14,15],[15,16],[13,17],[17,18],[18,19],[19,20],[0,17]];

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const N = 16; // 每段動作重取樣成 16 幀
const KEY = "signbridge.clips.v1", PREF = "sign.prefs.v1";
const LIPS = [61,146,91,181,84,17,314,405,321,375,291,185,40,39,37,0,267,269,270,409,
  78,95,88,178,87,14,317,402,318,324,308,191,80,81,82,13,312,311,310,415];

const S = {
  mode: "sign", running: false, hand: null, face: null,
  clips: JSON.parse(localStorage.getItem(KEY) || "[]"), // 使用者自己教的
  pack: [],                                             // 內建詞庫包（vocab/pack.json）
  seg: [], raw: [], lastSeen: 0, holding: false, arming: false,
  thresh: { sign: 0.5, lip: 0.12 }, replay: null, status: ["status.off", {}],
};
const save = () => localStorage.setItem(KEY, JSON.stringify(S.clips));
const allClips = () => S.pack.concat(S.clips);

/* ---------- 多語 / 顯示偏好 ---------- */
const prefs = Object.assign(
  { lang: /^zh/i.test(navigator.language) ? "zh" : "en", size: 1, contrast: false, theme: null },
  JSON.parse(localStorage.getItem(PREF) || "{}"));
const t = (k, p = {}) => (DICT[prefs.lang][k] ?? DICT.zh[k] ?? k).replace(/\{(\w+)\}/g, (_, x) => p[x] ?? "");
const savePrefs = () => localStorage.setItem(PREF, JSON.stringify(prefs));

function applyStatic() {
  $$("[data-i18n]").forEach(e => e.textContent = t(e.dataset.i18n));
  $$("[data-i18n-html]").forEach(e => e.innerHTML = t(e.dataset.i18nHtml));
  $$("[data-i18n-attr]").forEach(e => e.dataset.i18nAttr.split(";").forEach(pair => {
    const [a, k] = pair.split(":"); e.setAttribute(a, t(k));
  }));
}
function applyPrefs() {
  document.documentElement.lang = prefs.lang === "zh" ? "zh-TW" : "en";
  document.documentElement.style.setProperty("--fs", prefs.size);
  document.documentElement.dataset.contrast = prefs.contrast ? "high" : "";
  $("#chkContrast").checked = prefs.contrast;
  const theme = prefs.theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
  document.documentElement.dataset.theme = theme;
  $("#btnTheme").innerHTML = theme === "dark" ? SUN : MOON;
  $("#btnLang").textContent = prefs.lang === "zh" ? "EN" : "中";
  $$("[data-lang]").forEach(b => b.setAttribute("aria-pressed", b.dataset.lang === prefs.lang));
  $$("[data-size]").forEach(b => b.setAttribute("aria-pressed", +b.dataset.size === prefs.size));
  document.title = prefs.lang === "zh" ? "Sign — 手語／唇語 ⇄ 中文，即時翻譯" : "Sign — Sign language / lip-reading ⇄ Chinese";
}
function refreshDynamic() {
  applyStatic(); applyPrefs();
  setStatus(...S.status);
  $("#hint").textContent = t("hint." + S.mode);
  $("#micText").textContent = t(rec ? "mic.on" : "mic.idle");
  $("#learnP").innerHTML = t("learn.p", { n: COMMON.length });
  $("#distInfo").textContent = S.lastDist ? S.lastDist() : t("set.dist.none");
  if (S.guide) guideArm(true);
  renderClips(); renderPack();
  $("#micNote").hidden = !!SR;
}
const SUN = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const MOON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
$("#btnTheme").onclick = () => { prefs.theme = document.documentElement.dataset.theme === "dark" ? "light" : "dark"; savePrefs(); applyPrefs(); };
$("#btnLang").onclick = () => { prefs.lang = prefs.lang === "zh" ? "en" : "zh"; savePrefs(); refreshDynamic(); };
$$("[data-lang]").forEach(b => b.onclick = () => { prefs.lang = b.dataset.lang; savePrefs(); refreshDynamic(); });
$$("[data-size]").forEach(b => b.onclick = () => { prefs.size = +b.dataset.size; savePrefs(); applyPrefs(); });
$("#chkContrast").onchange = e => { prefs.contrast = e.target.checked; savePrefs(); applyPrefs(); };
document.addEventListener("click", e => { const m = $("#menu"); if (m.open && !m.contains(e.target)) m.open = false; });

function toast(msg) {
  const el = $("#toast"); el.textContent = msg; el.hidden = false;
  clearTimeout(toast.id); toast.id = setTimeout(() => el.hidden = true, 3500);
}

/* ---------- 特徵 ---------- */
function handFeat(hands) {
  const hs = [...hands].sort((a, b) => a[0].x - b[0].x).slice(0, 2), out = [];
  for (let i = 0; i < 2; i++) {
    const h = hs[i];
    if (!h) { out.push(...new Array(65).fill(0)); continue; }
    const w = h[0], s = Math.hypot(h[9].x - w.x, h[9].y - w.y) || 1e-3;
    for (const p of h) out.push((p.x - w.x) / s, (p.y - w.y) / s, (p.z - w.z) / s);
    out.push(w.x * 4, w.y * 4);
  }
  return out;
}
function lipFeat(f) {
  const a = f[61], b = f[291], cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
  const w = Math.hypot(a.x - b.x, a.y - b.y) || 1e-3;
  return LIPS.flatMap(i => [(f[i].x - cx) / w, (f[i].y - cy) / w]);
}
const rawHands = hands => [...hands].sort((a, b) => a[0].x - b[0].x).slice(0, 2)
  .map(h => h.map(p => [+p.x.toFixed(3), +p.y.toFixed(3)]));
function resample(arr) {
  const out = [];
  for (let i = 0; i < N; i++) out.push(arr[Math.round(i * (arr.length - 1) / (N - 1))]);
  return out;
}
function dist(A, B) {
  let s = 0, n = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < A[i].length; j++) { const d = A[i][j] - B[i][j]; s += d * d; n++; }
  return Math.sqrt(s / n);
}
function classify(seq, type) {
  let best = null, bd = Infinity;
  for (const c of allClips()) if (c.type === type) { const d = dist(seq, c.seq); if (d < bd) { bd = d; best = c; } }
  const th = S.thresh[type];
  S.lastDist = () => best ? t("set.dist", { d: bd.toFixed(3), w: best.label, th: th.toFixed(3) }) : t("set.dist.empty");
  $("#distInfo").textContent = S.lastDist();
  return best && bd <= th ? best : null;
}

/* ---------- 對話 ---------- */
function addMsg(side, text, src, interim) {
  const d = document.createElement("div");
  d.className = `msg ${side}` + (interim ? " interim" : "");
  $("#empty")?.remove();
  const sm = document.createElement("small"); sm.textContent = src; d.append(sm, text);
  const log = $("#log"); log.append(d); log.scrollTop = log.scrollHeight; return d;
}
function speak(txt) {
  if (!$("#chkSpeak").checked || !window.speechSynthesis) return;
  const u = new SpeechSynthesisUtterance(txt); u.lang = "zh-TW"; speechSynthesis.speak(u);
}
function fromDeaf(text, src) { addMsg("deaf", text, src); speak(text); }

/* ---------- 訓練 / 辨識結果處理 ---------- */
function finishSegment(seqFeat, rawSeq, type) {
  if (seqFeat.length < 6) return;
  const seq = resample(seqFeat), raw = rawSeq ? resample(rawSeq) : null;
  if (S.arming) {
    const label = $("#label").value.trim();
    S.clips.push({ id: Date.now(), type, label, seq, raw }); save(); renderClips();
    S.arming = false;
    $("#trainStatus").textContent = t("words.saved", { w: label, n: S.clips.filter(c => c.label === label && c.type === type).length });
    if (S.guide) { S.guide.count++; if (S.guide.count >= GUIDE_PER) guideGo(1); else guideArm(); }
    return;
  }
  const hit = classify(seq, type);
  if (hit) fromDeaf(hit.label, t(type === "sign" ? "msg.sign" : "msg.lip"));
  else addMsg("deaf", t("msg.unrec"), t(type === "sign" ? "msg.sign" : "msg.lip"));
}

/* ---------- 鏡頭 / 模型 ---------- */
const video = $("#video"), canvas = $("#overlay"), ctx = canvas.getContext("2d");
let du;
const HAND_C = HAND_CONN;
const pre = new Pretrained({
  handConn: HAND_C,
  onWord: w => fromDeaf(w, t("msg.pre")),
  onStatus: (k, p) => { if (S.mode === "pre") { if (p) setStatus(k, p); else setStatusOnce(k); } },
  onDraw(res, poseConn, handConn) {
    if (S.mode !== "pre") return;
    const W = canvas.width, H = canvas.height; ctx.clearRect(0, 0, W, H);
    const line = (pts, conn, color) => {
      if (!pts) return; ctx.strokeStyle = color; ctx.lineWidth = 3;
      for (const [a, b] of conn) { if (!pts[a] || !pts[b]) continue; ctx.beginPath(); ctx.moveTo((1 - pts[a].x) * W, pts[a].y * H); ctx.lineTo((1 - pts[b].x) * W, pts[b].y * H); ctx.stroke(); }
    };
    line(res.poseLandmarks, poseConn, "#5AA9FF"); line(res.leftHandLandmarks, handConn, "#FFC178"); line(res.rightHandLandmarks, handConn, "#2DD4A7");
  },
});
function preTick() {
  if (!pre.ready) {
    if (!pre.loading) {
      setStatusOnce("status.preLoading");
      pre.load().then(() => { if (S.mode === "pre") { pre.start(); setStatus("pre.ready"); } })
        .catch(e => { toast(t("toast.preFail", { msg: e.message })); setMode("sign"); });
    }
    return;
  }
  if (!S.preBusy) { S.preBusy = true; pre.send(video).catch(() => {}).finally(() => S.preBusy = false); }
}
let PRE_LABELS = [];
fetch("vendor/tsl25/model/labels.json").then(r => r.json()).then(l => { PRE_LABELS = Object.values(l); renderPreWords(); }).catch(() => {});
function renderPreWords() {
  const ul = $("#preWords"); ul.hidden = S.mode !== "pre"; ul.innerHTML = "";
  for (const w of PRE_LABELS) { const li = document.createElement("li"); li.textContent = w; ul.append(li); }
}
function setStatus(k, p = {}) { S.status = [k, p]; $("#status").textContent = t(k, p); }
async function start() {
  const msg = $("#startMsg"); msg.textContent = "";
  if (!window.isSecureContext) return msg.textContent = t("start.err.insecure");
  if (!navigator.mediaDevices?.getUserMedia) return msg.textContent = t("start.err.nosupport");
  const btn = $("#btnStart"); btn.disabled = true; btn.textContent = t("start.loading"); setStatus("status.loading");
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 } });
    video.srcObject = stream; await video.play();
    MP = await import("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14");
    const { FilesetResolver, HandLandmarker, FaceLandmarker, DrawingUtils } = MP;
    const fs = await FilesetResolver.forVisionTasks("https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm");
    const base = "https://storage.googleapis.com/mediapipe-models/";
    S.hand = await HandLandmarker.createFromOptions(fs, {
      baseOptions: { modelAssetPath: base + "hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task" },
      runningMode: "VIDEO", numHands: 2 });
    S.face = await FaceLandmarker.createFromOptions(fs, {
      baseOptions: { modelAssetPath: base + "face_landmarker/face_landmarker/float16/1/face_landmarker.task" },
      runningMode: "VIDEO", numFaces: 1 });
    canvas.width = video.videoWidth; canvas.height = video.videoHeight; du = new DrawingUtils(ctx);
    S.running = true; setStatus("status.ready"); $("#startCard").hidden = true; requestAnimationFrame(loop);
  } catch (e) {
    msg.textContent = e.name === "NotAllowedError" ? t("start.err.denied")
      : e.name === "NotFoundError" ? t("start.err.none") : t("start.err.generic", { msg: e.message });
    setStatus("status.off"); btn.disabled = false; btn.textContent = t("start.btn");
  }
}

function loop() {
  if (!S.running) return;
  const now = performance.now();
  if (S.mode !== "pre") ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (S.mode === "pre") preTick();
  else if (S.mode === "sign") {
    const r = S.hand.detectForVideo(video, now);
    const hands = r.landmarks || [];
    hands.forEach(h => { du.drawConnectors(h, MP.HandLandmarker.HAND_CONNECTIONS, { color: "#22d3ee", lineWidth: 3 }); du.drawLandmarks(h, { color: "#f43f5e", radius: 3 }); });
    if (hands.length) {
      S.lastSeen = now; S.seg.push(handFeat(hands)); S.raw.push(rawHands(hands));
      setStatusOnce(S.arming ? "status.recHand" : "status.hand");
      if (S.seg.length > 120) endSign();
    } else if (S.seg.length && now - S.lastSeen > 600) endSign();
    else if (!S.seg.length) setStatusOnce(S.arming ? "status.armHand" : "status.waitHand");
  } else {
    const r = S.face.detectForVideo(video, now), f = r.faceLandmarks?.[0];
    if (f) {
      du.drawConnectors(f, MP.FaceLandmarker.FACE_LANDMARKS_LIPS, { color: "#facc15", lineWidth: 2 });
      if (S.holding) S.seg.push(lipFeat(f));
      setStatusOnce(S.holding ? "status.lipRec" : "status.face");
    } else setStatusOnce("status.noFace");
  }
  stepReplay(now);
  requestAnimationFrame(loop);
}
const setStatusOnce = k => { if (S.status[0] !== k) setStatus(k); };
function endSign() { const s = S.seg, r = S.raw; S.seg = []; S.raw = []; finishSegment(s, r, "sign"); }

/* ---------- 唇語：按住錄製 ---------- */
function holdOn() { if (S.mode !== "lip" || S.holding) return; S.holding = true; S.seg = []; $("#btnHold").classList.add("on"); }
function holdOff() {
  if (!S.holding) return; S.holding = false; $("#btnHold").classList.remove("on");
  const s = S.seg; S.seg = []; finishSegment(s, null, "lip");
}
const hb = $("#btnHold");
hb.onpointerdown = holdOn; hb.onpointerup = hb.onpointerleave = holdOff;
hb.onkeydown = e => { if (e.code === "Space" || e.code === "Enter") { e.preventDefault(); holdOn(); } };
hb.onkeyup = e => { if (e.code === "Space" || e.code === "Enter") holdOff(); };
const typing = e => /INPUT|TEXTAREA|SELECT/.test(e.target.tagName);
addEventListener("keydown", e => {
  if (e.code === "Space" && S.mode === "lip" && !typing(e) && e.target !== hb) { e.preventDefault(); holdOn(); }
  if ((e.key === "m" || e.key === "M") && !typing(e) && !e.ctrlKey && !e.metaKey && !e.altKey) $("#btnMic").click();
});
addEventListener("keyup", e => { if (e.code === "Space" && e.target !== hb) holdOff(); });

/* ---------- 模式 / 設定 ---------- */
function setMode(m) {
  if (S.guide) guideStop();
  if (S.mode === "pre" && m !== "pre") { pre.stop(); ctx.clearRect(0, 0, canvas.width, canvas.height); }
  S.mode = m; S.seg = []; S.raw = []; S.holding = false; S.arming = false;
  $("#tabSign").setAttribute("aria-pressed", m === "sign"); $("#tabLip").setAttribute("aria-pressed", m === "lip");
  $("#tabPre").setAttribute("aria-pressed", m === "pre");
  hb.hidden = m !== "lip";
  $("#hint").textContent = t("hint." + m);
  if (m === "pre") { pre.start(); if (S.running && pre.ready) setStatus("pre.ready"); }
  else if (S.running) setStatus("status.ready");
  if (m !== "pre") $("#thresh").value = m === "sign" ? S.thresh.sign * 100 : S.thresh.lip * 500;
  renderPreWords();
  renderClips(); renderPack();
}
$("#tabSign").onclick = () => setMode("sign"); $("#tabLip").onclick = () => setMode("lip"); $("#tabPre").onclick = () => setMode("pre");
$("#thresh").oninput = e => { if (S.mode === "pre") return; const v = +e.target.value; S.thresh[S.mode] = S.mode === "sign" ? v / 100 : v / 500; };
$("#btnStart").onclick = start;
$("#trainForm").onsubmit = e => {
  e.preventDefault(); if (!S.running) return toast(t("toast.needcam"));
  if (S.mode === "pre") return toast(t("toast.noTrainPre"));
  S.arming = true; S.seg = []; S.raw = [];
  $("#trainStatus").textContent = t(S.mode === "sign" ? "words.armSign" : "words.armLip");
};

/* ---------- 常用詞引導訓練 ---------- */
const GUIDE_PER = 3;
const COMMON = [["你好","Hello"],["謝謝","Thank you"],["不客氣","You're welcome"],["對不起","Sorry"],["請","Please"],
  ["再見","Goodbye"],["好","Good / OK"],["不好","Not good"],["是","Yes"],["不是","No / not"],
  ["我","I / me"],["你","You"],["需要幫忙","I need help"],["請慢一點","Please slow down"],["請再說一次","Please say it again"],
  ["我聽不到","I can't hear"],["我是聽障者","I am deaf / hard of hearing"],["廁所","Restroom"],["水","Water"],["吃飯","Eat"],
  ["多少錢","How much"],["醫院","Hospital"],["痛","Pain"],["警察","Police"],["救命","Help!"],
  ["朋友","Friend"],["家人","Family"],["早安","Good morning"],["晚安","Good night"],["名字","Name"],
  ["什麼","What"],["哪裡","Where"],["為什麼","Why"],["等一下","Wait a moment"],["可以","Can / OK"],
  ["不可以","Not allowed"],["喜歡","Like"],["不喜歡","Dislike"],["我懂了","I understand"],["我不懂","I don't understand"]];
// 已找到的 YouTube 參考影片（內容依搜尋結果標題整理，教學品質未經聾人老師審核）
const V = {
  etiquette: ["禮貌篇（請、謝謝、對不起、不客氣、沒關係）", "K_BuIrHkBtg"],
  top20: ["20個好用手語", "KMgQj2PPK7s"],
  thanksSorry: ["謝謝、對不起篇", "mJvfHXPEe5A"],
  sorryDeaf: ["對不起｜聾人演繹者示範", "p66wRFbFcVc"],
  northSouth: ["北部vs南部（知道、不知道、謝謝…）", "UYTHbEo-9XY"],
};
const REF = {
  "你好": ["top20"], "請": ["etiquette"], "不客氣": ["etiquette", "top20"],
  "謝謝": ["etiquette", "thanksSorry", "top20", "northSouth"],
  "對不起": ["etiquette", "thanksSorry", "sorryDeaf", "top20"],
  "不知道": ["northSouth"],
};
function guideArm(keepArm) {
  const g = S.guide, [w, en] = COMMON[g.i];
  $("#label").value = w; $("#guideWord").textContent = w; $("#guideEn").textContent = prefs.lang === "en" ? en : "";
  const have = S.clips.filter(c => c.label === w && c.type === S.mode).length;
  $("#guideProg").textContent = t("guide.prog", { i: g.i + 1, n: COMMON.length, have });
  $("#guideBar").style.width = (g.i / COMMON.length * 100) + "%";
  $("#guideDots").innerHTML = Array.from({ length: GUIDE_PER }, (_, k) => `<i class="${k < g.count ? "on" : ""}"></i>`).join("");
  $("#guideAct").textContent = t(S.mode === "sign" ? "guide.actSign" : "guide.actLip", { w, k: g.count + 1 });
  const q = encodeURIComponent;
  $("#lkDict").href = "https://www.google.com/search?q=" + q(`台灣手語線上詞典 ${w}`);
  $("#lkYt").href = "https://www.youtube.com/results?search_query=" + q(`台灣手語 ${w}`);
  const box = $("#lkRef"); box.textContent = "";
  for (const k of REF[w] || []) {
    const a = document.createElement("a"); a.target = "_blank"; a.rel = "noopener";
    a.href = "https://www.youtube.com/watch?v=" + V[k][1]; a.textContent = "▶ " + V[k][0]; box.append(a);
  }
  if (!keepArm) { S.arming = true; S.seg = []; S.raw = []; }
}
function guideGo(d) {
  const g = S.guide; g.i += d; g.count = 0;
  if (g.i < 0) g.i = 0;
  if (g.i >= COMMON.length) { guideStop(); addMsg("deaf", t("guide.done", { n: COMMON.length }), t("msg.system")); return; }
  guideArm();
}
function guideStop() { S.guide = null; S.arming = false; $("#guideBox").hidden = true; $("#learnIntro").hidden = false; }
$("#btnGuide").onclick = () => {
  if (!S.running) return toast(t("toast.needcam"));
  S.guide = { i: 0, count: 0 }; $("#guideBox").hidden = false; $("#learnIntro").hidden = true; guideArm();
};
$("#gPrev").onclick = () => guideGo(-1); $("#gSkip").onclick = () => guideGo(1); $("#gStop").onclick = guideStop;

/* ---------- 分頁切換（含方向鍵） ---------- */
const tabs = $$(".nav button");
function showView(b, focus) {
  tabs.forEach(x => { x.setAttribute("aria-selected", x === b); x.tabIndex = x === b ? 0 : -1; });
  $$(".view").forEach(v => v.hidden = v.id !== "v-" + b.dataset.view);
  if (b.dataset.view !== "learn" && S.guide) guideStop();
  if (focus) b.focus();
}
tabs.forEach((b, i) => {
  b.onclick = () => showView(b);
  b.onkeydown = e => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (d) { e.preventDefault(); showView(tabs[(i + d + tabs.length) % tabs.length], true); }
  };
});

/* ---------- 詞庫清單 / 匯出入 / 內建詞庫包 ---------- */
function group(list) {
  const m = new Map();
  for (const c of list) { const g = m.get(c.label) || { label: c.label, n: 0, raw: null }; g.n++; g.raw ||= c.raw ? c : null; m.set(c.label, g); }
  return [...m.values()];
}
function chips(ul, list, deletable) {
  ul.innerHTML = "";
  const gs = group(list);
  if (!gs.length) { const li = document.createElement("li"); li.textContent = t("words.none"); ul.append(li); return; }
  for (const g of gs) {
    const li = document.createElement("li"); li.append(g.label + (g.n > 1 ? ` ×${g.n}` : ""));
    if (g.raw) { const p = document.createElement("button"); p.textContent = "▶"; p.setAttribute("aria-label", t("words.replay", { w: g.label })); p.onclick = () => playReplay(g.raw); li.append(p); }
    if (deletable) {
      const x = document.createElement("button"); x.textContent = "✕"; x.setAttribute("aria-label", t("words.del", { w: g.label }));
      x.onclick = () => {
        if (!confirm(t("words.delConfirm", { w: g.label, n: g.n }))) return;
        S.clips = S.clips.filter(k => !(k.label === g.label && k.type === listType())); save(); renderClips();
      };
      li.append(x);
    }
    ul.append(li);
  }
}
const listType = () => S.mode === "lip" ? "lip" : "sign";
const renderClips = () => chips($("#clips"), S.clips.filter(c => c.type === listType()), true);
function renderPack() {
  const list = S.pack.filter(c => c.type === listType()), n = group(list).length;
  $("#packInfo").textContent = t(n ? "words.builtin.n" : "words.builtin.none", { n });
  chips($("#packClips"), list, false);
  if (!n) $("#packClips").innerHTML = "";
}
async function loadPack() {
  try {
    const r = await fetch("vocab/pack.json", { cache: "no-cache" });
    if (!r.ok) return;
    const d = await r.json(), arr = Array.isArray(d) ? d : d.clips || [];
    S.pack = arr.filter(c => c.label && c.seq && c.type).map((c, i) => ({ ...c, id: "p" + i, pack: true }));
  } catch { /* 沒有詞庫包也能用 */ }
  renderPack();
}
const round = v => Array.isArray(v) ? v.map(round) : typeof v === "number" ? +v.toFixed(3) : v;
$("#btnExport").onclick = () => {
  const clips = S.clips.map(({ type, label, seq, raw }) => ({ type, label, seq: round(seq), raw: raw && round(raw) }));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify({ name: "Sign vocabulary pack", version: 1, clips })], { type: "application/json" }));
  a.download = "sign-vocab.json"; a.click();
};
$("#fileImport").onchange = async e => {
  try {
    const d = JSON.parse(await e.target.files[0].text()), arr = Array.isArray(d) ? d : d.clips;
    if (!Array.isArray(arr)) throw 0;
    arr.forEach((c, i) => { if (c.label && c.seq && c.type) S.clips.push({ ...c, id: Date.now() + i }); });
    save(); renderClips();
  } catch { toast(t("words.badfile")); }
  e.target.value = "";
};

/* ---------- 聽人 → 文字（語音辨識）+ 手語骨架示範 ---------- */
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null, interimEl = null;
if (!SR) $("#btnMic").setAttribute("aria-disabled", "true");
$("#btnMic").onclick = () => {
  const b = $("#btnMic");
  if (!SR) return $("#micNote").hidden = false;
  if (rec) { rec.onend = null; rec.stop(); rec = null; b.setAttribute("aria-pressed", "false"); $("#micText").textContent = t("mic.idle"); return; }
  rec = new SR(); rec.lang = "zh-TW"; rec.continuous = true; rec.interimResults = true;
  rec.onresult = ev => {
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i], txt = r[0].transcript;
      if (!interimEl) interimEl = addMsg("hearing", "", t("msg.hearing"), true);
      interimEl.lastChild.textContent = txt;
      if (r.isFinal) { interimEl.classList.remove("interim"); interimEl = null; demoFor(txt); }
    }
  };
  rec.onerror = e => { if (e.error === "not-allowed" || e.error === "service-not-allowed") { rec.onend = null; rec = null; b.setAttribute("aria-pressed", "false"); $("#micText").textContent = t("mic.idle"); toast(t("start.err.denied")); } };
  rec.onend = () => rec && rec.start();
  rec.start(); b.setAttribute("aria-pressed", "true"); $("#micText").textContent = t("mic.on");
};
$("#textForm").onsubmit = e => { e.preventDefault(); const v = $("#textIn").value.trim(); if (!v) return; addMsg("hearing", v, t("msg.text")); $("#textIn").value = ""; demoFor(v); };

function demoFor(text) {
  const hit = allClips().find(c => c.type === "sign" && c.raw && text.includes(c.label));
  if (hit) playReplay(hit); else $("#demoLabel").textContent = t("demo.none");
}
const dc = $("#demo"), dctx = dc.getContext("2d");
function playReplay(c) { S.replay = { c, t0: performance.now() }; $("#demoLabel").textContent = t("demo.play", { w: c.label }); }
function stepReplay(now) {
  const r = S.replay; if (!r) return;
  dctx.clearRect(0, 0, dc.width, dc.height);
  const i = Math.floor(((now - r.t0) / 120)) % (N + 6);
  const f = r.c.raw[Math.min(i, N - 1)];
  dctx.strokeStyle = "#22d3ee"; dctx.lineWidth = 2; dctx.fillStyle = "#f43f5e";
  for (const h of f) {
    for (const [start, end] of HAND_CONN) { dctx.beginPath(); dctx.moveTo(h[start][0] * dc.width, h[start][1] * dc.height); dctx.lineTo(h[end][0] * dc.width, h[end][1] * dc.height); dctx.stroke(); }
    for (const p of h) { dctx.beginPath(); dctx.arc(p[0] * dc.width, p[1] * dc.height, 2.5, 0, 7); dctx.fill(); }
  }
  if (now - r.t0 > 120 * (N + 6) * 3) S.replay = null;
}
// 示範的重播在鏡頭未啟動時也要能動
(function idle() { if (!S.running) stepReplay(performance.now()); requestAnimationFrame(idle); })();

setMode("sign");
refreshDynamic();
loadPack();

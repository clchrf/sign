// 內建「台灣手語 25 詞」模型的接線。模型與前處理取自
// Meganlin0000/taiwan-sign-language-recognition（MIT，見 vendor/tsl25/NOTICE.md）。
// 流程與參數照原專案 app.js：鏡像畫面 → MediaPipe Holistic → 258 維關鍵點 → 滑動窗格 → LSTM（背景執行緒）→ 連續確認。
import { ContinuousRecognition } from "./vendor/tsl25/continuous-core.js";
import { extractKeypoints, validFraming } from "./vendor/tsl25/recognition-core.js";
import { setFrameAspect } from "./vendor/tsl25/preprocess.js";

const HOLISTIC = "https://cdn.jsdelivr.net/npm/@mediapipe/holistic@0.5.1675471629/";
const CONFIRM = 0.90;          // 記進句子所需的最低信心（原專案值）
const INTERVAL_MS = 250;       // 每 250 毫秒推論一次
const RELEASE_HOLD_MS = 250;   // 手離開畫面滿這麼久才算放下
const RELEASE_WINDOW_MS = 650; // 放下後補判一次的期限
const EXPIRY_HOLD_MS = 1600;
const POSE_CONN = [[11, 12], [11, 13], [13, 15], [12, 14], [14, 16], [11, 23], [12, 24], [23, 24]];

const loadScript = src => new Promise((ok, fail) => {
  const s = document.createElement("script"); s.src = src; s.crossOrigin = "anonymous";
  s.onload = ok; s.onerror = () => fail(new Error("script " + src)); document.head.append(s);
});

export class Pretrained {
  constructor({ onWord, onStatus, onDraw, handConn }) {
    Object.assign(this, { onWord, onStatus, onDraw, handConn });
    this.cv = document.createElement("canvas"); this.cx = this.cv.getContext("2d");
    this.pending = new Map(); this.reqId = 0;
    this.ready = false; this.loading = false; this.active = false;
    this.inflight = false; this.lastPred = -Infinity; this.handsGoneSince = null; this.releaseDone = false;
  }

  async load() {
    if (this.ready || this.loading) return;
    // MediaPipe 的舊版 Holistic 在同一頁重複初始化會壞掉，失敗後只能重新整理頁面
    if (this.failed) throw new Error("請重新整理頁面後再試 / Reload the page and try again");
    this.loading = true;
    try {
      this.labels = await (await fetch("vendor/tsl25/model/labels.json")).json();
      await loadScript(HOLISTIC + "holistic.js");
      this.holistic = new window.Holistic({ locateFile: f => HOLISTIC + f });
      this.holistic.setOptions({ selfieMode: false, modelComplexity: 1, smoothLandmarks: true,
        enableSegmentation: false, refineFaceLandmarks: false, minDetectionConfidence: .5, minTrackingConfidence: .5 });
      this.holistic.onResults(r => this.onResults(r));
      this.worker = new Worker("vendor/tsl25/inference-worker.js");
      this.worker.onmessage = ({ data }) => {
        const p = this.pending.get(data.id); if (!p) return;
        clearTimeout(p.timer); this.pending.delete(data.id);
        data.type === "error" ? p.reject(new Error(data.message)) : p.resolve(data);
      };
      await this.ask("init");
      await this.holistic.initialize();
      this.continuous = new ContinuousRecognition();
      this.ready = true;
    } catch (e) { this.failed = true; throw e; }
    finally { this.loading = false; }
  }

  ask(type, values) {
    return new Promise((resolve, reject) => {
      const id = ++this.reqId;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error("timeout")); }, 60000);
      this.pending.set(id, { resolve, reject, timer });
      this.worker.postMessage({ id, type, values }, values ? [values.buffer] : []);
    });
  }

  start() { this.active = true; this.continuous?.reset(); this.handsGoneSince = null; this.releaseDone = false; }
  stop() { this.active = false; this.continuous?.reset(); }

  // 把「鏡像後」的畫面送進 Holistic（原專案就是這樣訓練與推論的）
  async send(video) {
    const w = 640, h = Math.round(640 * video.videoHeight / video.videoWidth) || 480;
    if (this.cv.width !== w || this.cv.height !== h) { this.cv.width = w; this.cv.height = h; setFrameAspect(w, h); }
    const c = this.cx; c.save(); c.translate(w, 0); c.scale(-1, 1); c.drawImage(video, 0, 0, w, h); c.restore();
    await this.holistic.send({ image: this.cv });
  }

  onResults(res) {
    if (!this.active) return;
    const now = performance.now();
    this.onDraw(res, POSE_CONN, this.handConn);
    const valid = validFraming(res);
    const state = this.continuous.push(extractKeypoints(res), valid, now);
    if (!valid) {
      this.onStatus(res.poseLandmarks ? "pre.ready" : "pre.noperson");
      // 手放下那一刻的窗格最完整：補推論一次（原專案的「放開補判」）
      if (this.handsGoneSince === null) { this.handsGoneSince = now; this.releaseDone = false; }
      const gone = now - this.handsGoneSince;
      if (!this.releaseDone && gone >= RELEASE_HOLD_MS && gone < RELEASE_WINDOW_MS && !this.inflight) {
        this.releaseDone = true; this.predict(now, true);
      }
      return;
    }
    this.handsGoneSince = null; this.releaseDone = false;
    if (!state.ready) { this.onStatus(state.reason === "not_moving" ? "pre.ready" : "pre.watching"); return; }
    this.onStatus("pre.watching");
    if (!this.inflight && now - this.lastPred >= INTERVAL_MS) this.predict(now, false);
  }

  async predict(now, released) {
    const values = this.continuous.makeInput(now, true, released); // true＝加做左右鏡像，機率平均
    if (!values) { if (released) this.releaseDone = false; return; }
    const gen = this.continuous.generation;
    this.inflight = true; this.lastPred = now;
    try {
      if (released) this.continuous.holdExpiry(now + EXPIRY_HOLD_MS);
      const r = await this.ask("predict", values);
      if (!this.active || gen !== this.continuous.generation) return;
      if (performance.now() - now > 1500) { this.continuous.reset(); return; }
      const d = this.continuous.observe(r.scores, CONFIRM, performance.now(), gen, released);
      if (d.confirmed) this.onWord(this.labels[String(d.confirmed.index)]);
    } catch (e) {
      this.onStatus("pre.error", { msg: e.message });
    } finally {
      this.inflight = false;
      if (released) this.continuous.holdExpiry(0);
    }
  }
}

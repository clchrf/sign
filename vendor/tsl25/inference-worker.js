/* 取自 Meganlin0000/taiwan-sign-language-recognition（MIT, © 2026 林欣頤）web/js/inference-worker.js
   Sign 的修改：TensorFlow.js 改由 CDN 載入（固定 4.22.0），模型路徑改為本資料夾的 ./model/。其餘邏輯不變。 */
const ROWS = 80, DIM = 291, LEN = ROWS * DIM;
importScripts('https://cdn.jsdelivr.net/npm/@tensorflow/tfjs@4.22.0/dist/tf.min.js');
let model, initialization, prior = null;
function initialize() {
  if (!initialization) initialization = (async () => {
    await tf.setBackend('cpu');
    await tf.ready();
    model = await tf.loadLayersModel('./model/model.json');
    try {
      const r = await fetch('./model/class-prior.json');
      if (r.ok) {
        const d = await r.json();
        if (Array.isArray(d.先驗) && d.先驗.length === 25 && d.先驗.every(v => v > 0)) prior = d.先驗;
      }
    } catch { /* 沒有先驗檔就照常跑 */ }
    const warm = tf.zeros([1, ROWS, DIM]);
    const result = model.predict(warm);
    await result.data(); result.dispose(); warm.dispose();
  })();
  return initialization;
}
self.onmessage = async ({ data }) => {
  try {
    await initialize();
    if (data.type === 'init') { self.postMessage({ id: data.id, type: 'ready' }); return; }
    const n = data.values instanceof Float32Array ? data.values.length / LEN : 0;
    if (data.type !== 'predict' || (n !== 1 && n !== 2) || !data.values.every(Number.isFinite)) throw new Error('Invalid input');
    const start = performance.now();
    const input = tf.tensor3d(data.values, [n, ROWS, DIM]);
    let result;
    try {
      result = model.predict(input);
      const flat = Array.from(await result.data());
      let scores = n === 1 ? flat : Array.from({ length: 25 }, (_, k) => (flat[k] + flat[25 + k]) / 2);
      if (prior) {
        const q = scores.map((v, k) => v / prior[k]);
        const sum = q.reduce((a, b) => a + b, 0);
        if (sum > 0 && Number.isFinite(sum)) scores = q.map(v => v / sum);
      }
      if (scores.length !== 25 || scores.some(x => !Number.isFinite(x))) throw new Error('Invalid output');
      self.postMessage({ id: data.id, type: 'prediction', scores, milliseconds: performance.now() - start });
    } finally { result?.dispose(); input.dispose(); }
  } catch (error) { self.postMessage({ id: data?.id, type: 'error', message: error.message }); }
};

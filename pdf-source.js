// Webページ版（方式B）：PDF ファイルを pdf.js で読み、ビューワーの「source」にする。
// 外部への通信はしない（pdf.js も同じフォルダに同梱。PDF は端末の中だけで開く）。
import * as pdfjsLib from "./vendor/pdfjs/pdf.min.mjs";

const VENDOR = new URL("./vendor/pdfjs/", import.meta.url).href;
pdfjsLib.GlobalWorkerOptions.workerSrc = `${VENDOR}pdf.worker.min.mjs`;

// 1枚の描画の上限（画素数）。iPhone の canvas は約1,670万画素を超えると真っ白になる
const MAX_PIXELS = 16_000_000;

export async function openPdf(data) {
  return pdfjsLib.getDocument({
    data,
    cMapUrl: `${VENDOR}cmaps/`, cMapPacked: true,          // 日本語の PDF の文字表
    standardFontDataUrl: `${VENDOR}standard_fonts/`,
    wasmUrl: `${VENDOR}wasm/`, iccUrl: `${VENDOR}iccs/`,
    isEvalSupported: false, enableXfa: false,                 // PDF の中のプログラムは動かさない
  }).promise;
}

// 検索用の正規化：サーバー側（ocr/booktext.py の normalize）と同じ。全角英数→半角・大文字→小文字・中黒のゆれ
export const normalize = (s) => s.normalize("NFKC").replace(/[·･]/g, "・").toLowerCase();

export async function pdfSource(doc, { storeKey, name, backHref }) {
  const n = doc.numPages;
  const prefs = await doc.getViewerPreferences().catch(() => null);
  const pageLabels = await doc.getPageLabels().catch(() => null);

  // ---- 描画：画面に合わせた大きさ × 画面の細かさ × 拡大率。前後のページは先に描いておく ----
  const rendered = new Map();  // `${i}|${w}x${h}@${dpr}x${z}` → Promise<canvas>
  async function draw(i, fit, z) {
    const page = await doc.getPage(i + 1);
    const vp1 = page.getViewport({ scale: 1 });
    const s = Math.min(fit.w / vp1.width, fit.h / vp1.height);
    let scale = s * fit.dpr * z;
    const px = vp1.width * vp1.height * scale * scale;
    if (px > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / px);
    const vp = page.getViewport({ scale });
    const canvas = document.createElement("canvas");
    canvas.width = Math.floor(vp.width);
    canvas.height = Math.floor(vp.height);
    canvas.style.width = `${vp1.width * s}px`;    // 見た目の大きさは拡大率によらず「画面に合わせた大きさ」
    canvas.style.height = `${vp1.height * s}px`;  // （拡大は外側でまとめて行う）
    await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
    return canvas;
  }
  function render(i, fit, z = 1) {
    const k = `${i}|${fit.w}x${fit.h}@${fit.dpr}x${z}`;
    if (!rendered.has(k)) {
      const p = draw(i, fit, z);
      p.catch(() => rendered.delete(k));
      rendered.set(k, p);
    }
    for (const key of rendered.keys()) {  // 近くのページだけ残す（canvas はメモリを食う）
      const j = +key.split("|")[0];
      if (Math.abs(j - i) > 3 || (key !== k && j === i && !key.endsWith("x1"))) rendered.delete(key);
    }
    return rendered.get(k);
  }

  // ---- 文字：OCR 済みの PDF には透明な文字が重ねてある。ページごとに一度だけ取り出す ----
  const texts = new Map();  // i → Promise<{ norm, segs: [{s, e, item}] , vp }>
  function pageText(i) {
    if (!texts.has(i)) {
      texts.set(i, (async () => {
        const page = await doc.getPage(i + 1);
        const vp = page.getViewport({ scale: 1 });
        const { items } = await page.getTextContent();
        let norm = "";
        const segs = [];
        for (const it of items) {
          if (!it.str || !it.str.trim()) continue;
          const t = normalize(it.str);
          segs.push({ s: norm.length, e: norm.length + t.length, it });
          norm += t;
        }
        return { norm, segs, vp };
      })());
    }
    return texts.get(i);
  }
  // 文字が入っているか（OCR 前の PDF は検索できない）：真ん中あたりの数ページを見る
  let searchable = false;
  for (const i of [Math.floor(n / 2), Math.floor(n / 3), Math.floor((2 * n) / 3)]) {
    if (i < n && (await pageText(i)).norm.length > 20) { searchable = true; break; }
  }

  function snippet(norm, q, width = 40) {
    const i = norm.indexOf(q);
    const s = Math.max(0, i - width), e = Math.min(norm.length, i + q.length + width);
    return (s ? "…" : "") + norm.slice(s, i) + "【" + norm.slice(i, i + q.length) + "】" + norm.slice(i + q.length, e) + (e < norm.length ? "…" : "");
  }
  async function search(query, onProgress) {
    const q = normalize(query).trim();
    if (!q) return [];
    const hits = [];
    const BATCH = 8;
    for (let start = 0; start < n; start += BATCH) {
      const batch = [];
      for (let i = start; i < Math.min(n, start + BATCH); i++) batch.push(pageText(i).then((t) => [i, t]));
      for (const [i, t] of await Promise.all(batch)) {
        let count = 0;
        for (let at = t.norm.indexOf(q); at >= 0; at = t.norm.indexOf(q, at + q.length)) count++;
        if (count) hits.push({ page: i, label: label(i), snippet: snippet(t.norm, q), hits: count });
      }
      onProgress?.(Math.min(n, start + BATCH), n);
    }
    return hits;
  }

  // 一致した部分の矩形（ページに対する割合）。文字の並びの向き（縦書きは90度回した文字）に沿って、行の中の位置を文字数の比で割り振る
  async function marks(i, query) {
    const q = normalize(query).trim();
    const { norm, segs, vp } = await pageText(i);
    const boxes = [];
    for (let at = norm.indexOf(q); q && at >= 0; at = norm.indexOf(q, at + q.length)) {
      const end = at + q.length;
      for (const { s, e, it } of segs) {
        if (e <= at || s >= end || e === s) continue;
        const a = (Math.max(at, s) - s) / (e - s), b = (Math.min(end, e) - s) / (e - s);
        const tx = pdfjsLib.Util.transform(vp.transform, it.transform);
        const ang = Math.atan2(tx[1], tx[0]);
        const dir = [Math.cos(ang), Math.sin(ang)], up = [Math.sin(ang), -Math.cos(ang)];
        const fh = Math.hypot(tx[2], tx[3]);
        const len = it.width;  // 文字の進む向きの長さ（ページの単位）
        const pts = [];
        for (const f of [a, b]) for (const u of [-0.2, 1]) {  // 少し下（ディセント）から文字の高さまで
          pts.push([tx[4] + dir[0] * len * f + up[0] * fh * u, tx[5] + dir[1] * len * f + up[1] * fh * u]);
        }
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        boxes.push([Math.min(...xs) / vp.width, Math.min(...ys) / vp.height, Math.max(...xs) / vp.width, Math.max(...ys) / vp.height]);
      }
    }
    return boxes;
  }

  const label = (i) => (pageLabels?.[i] && pageLabels[i] !== String(i + 1) ? pageLabels[i] : "");
  return {
    storeKey, name, count: n, backHref, backLabel: "本棚へ",
    defaultRtl: prefs?.Direction === "R2L",  // PDF に「右綴じ」と書いてあれば ← で進む
    label, pageKey: (i) => String(i), zoomRender: true,
    render, prefetch: (i, fit) => { render(i, fit, 1); },
    searchable, search: searchable ? search : null, marks: searchable ? marks : null,
  };
}

// Book-Capture の Kindle 風ビューワー：操作の中身（方式A＝ローカルサーバー版・方式B＝Webページ版で共通）。
// ページをどこから持ってくるか（撮影画像／PDF）は「source」に任せ、ここはめくる・拡大・検索・しおりだけを受け持つ。
//
// source に必要なもの：
//   storeKey          この本の設定を localStorage に置くときの接頭辞（例 "bookcap:B01DSVN9X2"）
//   name, count       表示名・ページ数
//   defaultRtl        右綴じ（縦書き：←で進む）なら true
//   label(i)          ページの補足表記（例「Kindle 27ページ」）。i は 0 始まり
//   pageKey(i)        しおり用のページの名前（並びが変わっても同じページを指すもの）
//   render(i, fit, z) ページの要素（class="page"）を返す Promise。fit={w,h,dpr} は画面の大きさ、z は拡大率
// 任意：pdfHref(i) / backHref / backLabel / searchable / search(q, onProgress) / marks(i, q) / prefetch(i, fit) / zoomRender

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

const MARKUP = `
<div id="stage"><div id="sheet"><div id="marks"></div></div></div>
<div id="msg">読み込み中…</div>
<div id="top" class="bar">
  <a id="back" title="本の一覧へ">← <span class="wide">一覧</span></a>
  <span id="title"></span>
  <button id="bm" title="このページにしおりを挟む／外す（B）">🔖</button>
  <button id="sideBtn" title="この本の中を検索・しおりの一覧（/）">🔍<span class="wide"> 検索・しおり</span></button>
  <button id="inv" title="白黒を反転する（I）">🌙</button>
  <button id="dir" title="ページ送りの向きを切り替える"></button>
  <a id="pdf" class="wide" target="_blank" title="このページを PDF ビューアで開く（文字の選択・コピー用）">PDF</a>
  <button id="full" title="全画面（F）">⛶<span class="wide"> 全画面</span></button>
  <button id="helpBtn" title="操作方法">？</button>
</div>
<div id="bottom" class="bar">
  <button id="zoom" title="拡大率（押すと元に戻す・0）">100%</button>
  <input id="slider" type="range" min="1" value="1" aria-label="ページの位置">
  <span id="where"></span>
</div>
<div id="help" class="pop">
  <div><kbd>←</kbd> <kbd>→</kbd>：ページ送り（向きは上の「送り」ボタン）</div>
  <div><kbd>Space</kbd> <kbd>PageDown</kbd>：次へ　<kbd>PageUp</kbd>：前へ　<kbd>Home</kbd> <kbd>End</kbd>：最初・最後</div>
  <div>画面の左右を押す・スワイプ：ページ送り　中央を押す：メニューの表示切替</div>
  <div>ホイール：1ノッチで1ページ（拡大中は移動）</div>
  <div><kbd>Ctrl</kbd>+ホイール・ピンチ・中央のダブルクリック・<kbd>+</kbd> <kbd>-</kbd>：拡大縮小　<kbd>0</kbd>：元の大きさ　拡大中はドラッグで移動</div>
  <div><kbd>/</kbd>：この本の中を検索　<kbd>N</kbd> / <kbd>Shift</kbd>+<kbd>N</kbd>：次／前の一致ページ</div>
  <div><kbd>B</kbd>：しおり　<kbd>I</kbd>：白黒反転　<kbd>F</kbd>：全画面　<kbd>Esc</kbd>：閉じる</div>
</div>
<aside id="side">
  <div class="head"><input id="q" type="search" placeholder="この本の中を検索（Enter）" enterkeyhint="search"><button id="sideClose" title="閉じる（Esc）">✕</button></div>
  <div class="body"><div id="hits"></div><h4>🔖 しおり</h4><div id="bms"></div></div>
</aside>`;

export function startReader(src) {
  document.body.classList.add("reading", "ui");
  document.body.insertAdjacentHTML("beforeend", MARKUP);
  const $ = (id) => document.getElementById(id);
  const key = (k) => `${src.storeKey}:${k}`;
  const n = src.count;
  let idx = -1, rtl = false, query = "", hits = [];

  $("title").textContent = src.name;
  document.title = src.name;
  $("back").href = src.backHref || "./";
  if (src.backLabel) $("back").title = src.backLabel;
  $("slider").max = n;
  if (!src.pdfHref) $("pdf").remove();

  // ---- 向き：右綴じ（縦書き）は Kindle と同じく「←で進む・左を押すと進む」 ----
  function applyDir() {
    const pref = localStorage.getItem(key("dir"));  // "rtl" / "ltr" / null（本に合わせる）
    rtl = pref ? pref === "rtl" : !!src.defaultRtl;
    $("dir").textContent = rtl ? "←で進む" : "→で進む";
    $("slider").style.direction = rtl ? "rtl" : "ltr";  // スライダーも進む向きに（右綴じは右が先頭）
  }
  $("dir").onclick = () => {
    const want = rtl ? "ltr" : "rtl";
    if ((want === "rtl") === !!src.defaultRtl) localStorage.removeItem(key("dir"));
    else localStorage.setItem(key("dir"), want);
    applyDir(); flash();
  };

  // ---- URL の #p=ページ&q=検索語（ほかの値はそのまま残す） ----
  function parseHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    return { p: parseInt(h.get("p"), 10) || 0, q: h.get("q") || "" };
  }
  function setHash(push) {
    const h = new URLSearchParams(location.hash.slice(1));
    h.set("p", idx + 1);
    if (query) h.set("q", query); else h.delete("q");
    history[push ? "pushState" : "replaceState"](null, "", `#${h}`);
  }

  // ---- しおり（ページの名前で覚える） ----
  function bookmarks() { try { return JSON.parse(localStorage.getItem(key("bm")) || "[]"); } catch { return []; } }
  function label(i) {
    const extra = src.label(i);
    return `${i + 1} / ${n}${extra ? `（${extra}）` : ""}${bookmarks().includes(src.pageKey(i)) ? " 🔖" : ""}`;
  }

  // ---- ページを出す ----
  const fit = () => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio || 1 });
  let shownEl = null, renderSeq = 0;
  async function show(i, zoomLevel = 1) {
    const seq = ++renderSeq;
    let el;
    try { el = await src.render(i, fit(), zoomLevel); }
    catch (e) { if (seq === renderSeq) { $("msg").style.display = ""; $("msg").textContent = `ページを表示できません：${e.message}`; } return; }
    if (seq !== renderSeq || idx !== i) return;  // 待っている間にさらに送られたら古い方は出さない
    el.classList.add("page");
    if (shownEl) shownEl.replaceWith(el); else $("sheet").prepend(el);
    shownEl = el;
    $("msg").style.display = "none";
    applyZoom();
  }
  async function go(i, push = false) {
    i = Math.max(0, Math.min(n - 1, i));
    const turned = i !== idx;
    idx = i;
    if (turned) { z = 1; tx = ty = 0; applyZoom(); $("marks").innerHTML = ""; }
    $("slider").value = i + 1;
    $("where").textContent = label(i);
    $("bm").classList.toggle("on", bookmarks().includes(src.pageKey(i)));
    if (src.pdfHref) $("pdf").href = src.pdfHref(i);
    setHash(push);
    localStorage.setItem(key("pos"), String(i));
    localStorage.setItem(key("read"), String(Date.now()));
    markCurrentHit();
    await show(i);
    if (idx !== i) return;
    drawMarks(i);
    if (src.prefetch) for (const j of [i + 1, i + 2, i - 1]) if (j >= 0 && j < n) src.prefetch(j, fit());
  }
  const next = () => go(idx + 1);
  const prev = () => go(idx - 1);
  // 画面の左側を押して進むのは右綴じのとき。スワイプは逆で、指を左へ払う（次のページを引き出す）と横書きが進む
  const tapForward = (left) => left === rtl;
  const swipeForward = (dx) => (dx < 0) !== rtl;

  // ---- 拡大・移動 ----
  let z = 1, tx = 0, ty = 0, sharpTimer = 0;
  function applyZoom() {
    const sheet = $("sheet");
    const mx = Math.max(0, (sheet.offsetWidth * z - innerWidth) / 2), my = Math.max(0, (sheet.offsetHeight * z - innerHeight) / 2);
    tx = Math.max(-mx, Math.min(mx, tx));
    ty = Math.max(-my, Math.min(my, ty));
    sheet.style.transform = z === 1 ? "" : `translate(${tx}px, ${ty}px) scale(${z})`;
    $("zoom").textContent = `${Math.round(z * 100)}%`;
    document.body.classList.toggle("zoomed", z > 1);
  }
  function zoomAt(nz, cx = innerWidth / 2, cy = innerHeight / 2) {
    nz = Math.max(1, Math.min(5, nz));
    const ox = cx - innerWidth / 2, oy = cy - innerHeight / 2;  // 指した点が動かないように
    tx = ox - (ox - tx) * (nz / z);
    ty = oy - (oy - ty) * (nz / z);
    z = nz;
    if (z === 1) tx = ty = 0;
    applyZoom();
    // PDF は拡大すると粗くなるので、拡大が落ち着いたらその倍率で描き直す
    if (src.zoomRender) { clearTimeout(sharpTimer); const at = z; sharpTimer = setTimeout(() => { if (z === at && idx >= 0) show(idx, z); }, 250); }
  }
  function resetZoom() { if (z !== 1) zoomAt(1); }
  $("zoom").onclick = resetZoom;
  let resizeTimer = 0;
  addEventListener("resize", () => { applyZoom(); clearTimeout(resizeTimer); resizeTimer = setTimeout(() => idx >= 0 && show(idx, z), 200); });

  // ---- キー ----
  document.addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.target.tagName === "INPUT") return;
    const k = e.key;
    if (k === "ArrowLeft") rtl ? next() : prev();
    else if (k === "ArrowRight") rtl ? prev() : next();
    else if (k === "PageDown" || k === "ArrowDown" || (k === " " && !e.shiftKey)) next();
    else if (k === "PageUp" || k === "ArrowUp" || (k === " " && e.shiftKey)) prev();
    else if (k === "Home") go(0);
    else if (k === "End") go(n - 1);
    else if (k === "f" || k === "F") toggleFull();
    else if (k === "+" || k === "=" || k === ";") zoomAt(z * 1.25);
    else if (k === "-") zoomAt(z / 1.25);
    else if (k === "0") resetZoom();
    else if (k === "b" || k === "B") toggleBookmark();
    else if (k === "i" || k === "I") toggleInvert();
    else if (k === "/") openSide(true);
    else if (k === "n") jumpHit(1);
    else if (k === "N") jumpHit(-1);
    else if (k === "Escape") {
      if ($("side").classList.contains("show")) closeSide();
      else if ($("help").classList.contains("show")) $("help").classList.remove("show");
      else resetZoom();
    } else return;
    e.preventDefault();
  });
  // ボタンを押した後にフォーカスが残ると Space で同じボタンが押されるので外す
  document.addEventListener("click", (e) => { const b = e.target.closest?.("button"); if (b) b.blur(); });

  // ---- 押す・スワイプ・ドラッグ・ピンチ ----
  const pts = new Map();  // 画面に触れている指（マウスは1本）
  let down = null, pinch = null;
  const stage = $("stage");
  stage.addEventListener("pointerdown", (e) => {
    if (e.button > 0) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { stage.setPointerCapture(e.pointerId); } catch { /* 指が既に離れていると失敗する。追えなくなるだけで害はない */ }
    if (pts.size === 2) {  // 2本目の指：ピンチ開始（ページ送りはしない）
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, z };
      down = null;
      return;
    }
    down = { x: e.clientX, y: e.clientY, tx, ty, moved: false };
    if (z > 1) document.body.classList.add("panning");
  });
  stage.addEventListener("pointermove", (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch && pts.size === 2) {
      const [a, b] = [...pts.values()];
      zoomAt(pinch.z * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d), (a.x + b.x) / 2, (a.y + b.y) / 2);
      return;
    }
    if (!down || z === 1) return;
    tx = down.tx + (e.clientX - down.x);
    ty = down.ty + (e.clientY - down.y);
    applyZoom();
  });
  const release = (e) => {
    pts.delete(e.pointerId);
    if (pinch) { if (pts.size === 0) pinch = null; return; }
    if (!down) return;
    const dx = e.clientX - down.x, dy = e.clientY - down.y;
    down = null;
    document.body.classList.remove("panning");
    if (e.type === "pointercancel" || z > 1) return;  // 拡大中の操作はページを送らない
    if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy)) { swipeForward(dx) ? next() : prev(); return; }
    if (Math.abs(dx) > 10 || Math.abs(dy) > 10) return;
    const r = e.clientX / innerWidth;
    if (r < 0.3) tapForward(true) ? next() : prev();
    else if (r > 0.7) tapForward(false) ? next() : prev();
    else toggleUi();
  };
  stage.addEventListener("pointerup", release);
  stage.addEventListener("pointercancel", release);
  stage.addEventListener("dblclick", (e) => {
    const r = e.clientX / innerWidth;
    if (r < 0.3 || r > 0.7) return;  // 端のダブルクリックは2回送ったのと同じ
    z > 1 ? resetZoom() : zoomAt(2, e.clientX, e.clientY);
  });

  // ---- ホイール：1ノッチ＝1ページ。拡大中は移動。Ctrl+ホイール（タッチパッドのピンチも）は拡大縮小 ----
  let wheelAcc = 0, wheelLast = 0, wheelTurn = 0;
  addEventListener("wheel", (e) => {
    if (e.target.closest?.("#side, .pop")) return;  // 検索結果の一覧は普通にスクロールする
    e.preventDefault();
    if (e.ctrlKey) { zoomAt(z * Math.exp(-e.deltaY / 300), e.clientX, e.clientY); return; }
    if (z > 1) { tx -= e.shiftKey ? e.deltaY : e.deltaX; ty -= e.shiftKey ? 0 : e.deltaY; applyZoom(); return; }
    const now = Date.now();
    if (now - wheelLast > 300) wheelAcc = 0;  // 間が空いたら溜めた量を捨てる
    wheelLast = now;
    wheelAcc += e.deltaY || e.deltaX;
    if (Math.abs(wheelAcc) >= 50 && now - wheelTurn > 200) {  // 慣性スクロールで何枚も飛ばない
      wheelAcc > 0 ? next() : prev();
      wheelAcc = 0; wheelTurn = now;
    }
  }, { passive: false });

  // ---- スライダー ----
  $("slider").oninput = () => { $("where").textContent = label($("slider").value - 1); };
  $("slider").onchange = () => { go($("slider").value - 1, true); $("slider").blur(); };

  // ---- メニュー：マウスを動かすと出て、しばらくすると消える。中央を押すと固定／解除 ----
  let pinned = false, hideTimer = 0;
  function flash() {
    document.body.classList.add("ui");
    clearTimeout(hideTimer);
    if (!pinned) hideTimer = setTimeout(() => {
      if (!document.querySelector(".bar:hover") && !document.querySelector(".pop.show")) document.body.classList.remove("ui");
    }, 2500);
  }
  function toggleUi() {
    pinned = !pinned;
    if (pinned) flash(); else { document.body.classList.remove("ui"); $("help").classList.remove("show"); }
  }
  addEventListener("mousemove", (e) => { if ((e.movementX || e.movementY) && !down) flash(); });
  $("helpBtn").onclick = () => { $("help").classList.toggle("show"); flash(); };

  function toggleFull() {
    const d = document;
    if (d.fullscreenElement) d.exitFullscreen();
    else (d.documentElement.requestFullscreen?.() || Promise.resolve()).catch(() => {});  // iPhone は全画面にできない
  }
  $("full").onclick = toggleFull;

  // ---- 白黒反転（全部の本で共通の設定） ----
  function toggleInvert(on = !document.body.classList.contains("invert")) {
    document.body.classList.toggle("invert", on);
    $("inv").classList.toggle("on", on);
    if (on) localStorage.setItem("bookcap:invert", "1"); else localStorage.removeItem("bookcap:invert");
  }
  $("inv").onclick = () => toggleInvert();

  function toggleBookmark() {
    const name = src.pageKey(idx), list = bookmarks();
    const nextList = list.includes(name) ? list.filter((x) => x !== name) : [...list, name];
    localStorage.setItem(key("bm"), JSON.stringify(nextList));
    $("bm").classList.toggle("on", nextList.includes(name));
    $("where").textContent = label(idx);
    renderBookmarks();
    flash();
  }
  $("bm").onclick = toggleBookmark;
  function renderBookmarks() {
    const pos = new Map(Array.from({ length: n }, (_, i) => [src.pageKey(i), i]));
    const list = bookmarks().filter((x) => pos.has(x)).map((x) => pos.get(x)).sort((a, b) => a - b);
    $("bms").innerHTML = list.length
      ? list.map((i) => `<div class="item" data-i="${i}"><div>${i + 1}ページ目</div><div class="w">${esc(src.label(i))}</div></div>`).join("")
      : `<div class="note">まだありません（🔖 か B キーで挟めます）</div>`;
    $("bms").querySelectorAll(".item").forEach((el) => { el.onclick = () => go(+el.dataset.i, true); });
  }

  // ---- この本の中を検索：一致したページの一覧と、ページ上のハイライト ----
  const marksCache = new Map();
  function openSide(focus) {
    $("side").classList.add("show");
    renderBookmarks();
    if (focus) { $("q").focus(); $("q").select(); }
  }
  function closeSide() { $("side").classList.remove("show"); $("q").blur(); }
  $("sideBtn").onclick = () => ($("side").classList.contains("show") ? closeSide() : openSide(true));
  $("sideClose").onclick = closeSide;
  $("q").addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); runSearch($("q").value.trim(), true); }
    else if (e.key === "Escape") { e.preventDefault(); closeSide(); }
  });
  $("q").addEventListener("search", () => { if (!$("q").value) runSearch("", false); });  // ✕ で消したとき

  async function runSearch(q, jump) {
    query = q;
    hits = [];
    setHash(false);
    if (!q) { $("hits").innerHTML = ""; drawMarks(idx); return; }
    if (!src.searchable || !src.search) { $("hits").innerHTML = `<div class="note">この本は文字が入っていないので検索できません（OCR 前）</div>`; return; }
    $("hits").innerHTML = `<div class="note">検索中…</div>`;
    try {
      const found = await src.search(q, (done, total) => {
        if (q === query) $("hits").innerHTML = `<div class="note">検索中… ${done} / ${total}ページ（初回だけ時間がかかります）</div>`;
      });
      if (q !== query) return;
      hits = found;
    } catch (e) { $("hits").innerHTML = `<div class="note">検索エラー：${esc(e.message)}</div>`; return; }
    $("hits").innerHTML = hits.length
      ? `<div class="note">${hits.length}ページで見つかりました（N で次へ）</div>` + hits.map((h, k) =>
        `<div class="item" data-k="${k}"><div class="w">${h.page + 1}ページ目${h.label ? `（${esc(h.label)}）` : ""}×${h.hits}</div>
          <div>${esc(h.snippet).replace(/【/g, "<mark>").replace(/】/g, "</mark>")}</div></div>`).join("")
      : `<div class="note">見つかりませんでした</div>`;
    $("hits").querySelectorAll(".item").forEach((el) => { el.onclick = () => go(hits[+el.dataset.k].page, true); });
    drawMarks(idx);
    markCurrentHit();
    if (jump && hits.length && !hits.some((h) => h.page === idx)) jumpHit(1);
  }
  function jumpHit(step) {
    if (!hits.length) { if (!query) openSide(true); return; }
    const pages = hits.map((h) => h.page);
    const target = step > 0 ? (pages.find((p) => p > idx) ?? pages[0]) : ([...pages].reverse().find((p) => p < idx) ?? pages[pages.length - 1]);
    go(target, true);
  }
  function markCurrentHit() {
    $("hits").querySelectorAll(".item").forEach((el) => {
      const on = hits[+el.dataset.k]?.page === idx;
      el.classList.toggle("cur", on);
      if (on && $("side").classList.contains("show")) el.scrollIntoView({ block: "nearest" });
    });
  }
  // 矩形は「ページの幅・高さに対する割合」[x1, y1, x2, y2]（0〜1）で受け取る
  async function drawMarks(i) {
    const q = query;
    if (!q || !src.marks || i < 0) { $("marks").innerHTML = ""; return; }
    const ck = `${i}\n${q}`;
    if (!marksCache.has(ck)) {
      try { marksCache.set(ck, await src.marks(i, q)); } catch { return; }
    }
    if (idx !== i || query !== q) return;
    const pad = 0.002;
    $("marks").innerHTML = marksCache.get(ck).map(([x1, y1, x2, y2]) =>
      `<div style="left:${(x1 - pad) * 100}%;top:${(y1 - pad) * 100}%;width:${(x2 - x1 + pad * 2) * 100}%;height:${(y2 - y1 + pad * 2) * 100}%"></div>`).join("");
  }

  addEventListener("hashchange", () => {
    const h = parseHash();
    if (h.q !== query) { $("q").value = h.q; runSearch(h.q, false); }
    if (h.p && h.p - 1 !== idx) go(h.p - 1);
  });

  // ---- 開く：URL の #p=N（検索結果から）＞ 前回の続き ＞ 先頭。#q= があればその語をハイライトする ----
  applyDir();
  toggleInvert(localStorage.getItem("bookcap:invert") === "1");
  const h = parseHash();
  const saved = parseInt(localStorage.getItem(key("pos")), 10);
  if (h.q) { query = h.q; $("q").value = h.q; }
  go(h.p ? h.p - 1 : (Number.isFinite(saved) ? saved : 0)).then(() => { if (h.q) runSearch(h.q, false); });
  flash();
}

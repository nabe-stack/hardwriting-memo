import { InkCanvas, drawThumb, hitStroke } from './ink.js';
import { regroup, newId } from './grouping.js';
import { DOC_VERSION, textSegment, brSegment, docText, docLines, moveSegment, readingOrder, migrateNote, inkGroups, kanaRuns, applyConversion, blankPage, noteHeadline } from './doc.js';
import { voiceSupported, startVoice, voiceErrorMessage } from './voice-input.js';
import { convertKana } from './kanji.js';
import { speechSupported, speak, stop as stopSpeech, missingVoice } from './speech.js';
import { LANGS, translateLines, prepareOffline, offlineReady } from './translate.js';
import { store, requestPersist } from './store.js';
import { syncNote, cloudReady } from './cloud.js';
import { FONTS, cssFamily, loadFonts } from './fonts.js';
import { createRecognizer } from './recognizers.js';

const $ = (s) => document.querySelector(s);
const PEN_WIDTH = 4;
const ERASER_R = 14;

// ---------- 設定 ----------
const settings = Object.assign(
  { engine: 'auto', finger: true, delay: 1200, font: 'noto-sans-jp', split: 0.4, translate: false, trLang: 'en', kanji: 'auto', kanjiDelay: 3000, speechRate: 1 },
  JSON.parse(localStorage.getItem('memo-settings') || '{}'),
);
const saveSettings = () => localStorage.setItem('memo-settings', JSON.stringify(settings));

// ---------- 状態 ----------
// note.pages: ページの一覧、note.page: 表示中のページ番号。
// note.segments（上部の文章）と note.pad（手書き欄の未変換の線）は表示中のページの内容で、
// 保存やページ切り替えの前に commitPage() で note.pages に書き戻す。
let note = null;
let tool = 'pen';
let history = [];
let penSeen = false; // ペンを一度でも使ったら指の描画を無効化（手のひら誤入力対策）
let idleTimer = null;
const recTokens = new Map();
let recognizeImpl = null; // init() で設定
let vendorInfo = null;     // vendor/manifest.json（オフライン用ファイルの有無）

const docArea = $('#doc-area');
const jpPane = $('#jp-pane'); // 文章のスクロール領域
const docEl = $('#doc');
const padArea = $('#pad-area');
const padWrap = $('#pad-wrap');
const canvas = $('#pad');
const pad = new InkCanvas(canvas);

function blankNote() {
  const now = Date.now();
  return {
    id: newId('n'), version: DOC_VERSION, title: '', font: settings.font, cloud: false,
    pages: [blankPage()], page: 0, createdAt: now, updatedAt: now,
  };
}

function commitPage() {
  const pg = note.pages[note.page];
  note.pages[note.page] = { ...pg, segments: note.segments, pad: note.pad };
}
function loadPage(i) {
  note.page = Math.max(0, Math.min(i, note.pages.length - 1));
  note.segments = note.pages[note.page].segments;
  note.pad = note.pages[note.page].pad;
}
const segIndex = (id) => note.segments.findIndex((s) => s.id === id);
const segById = (id) => note.segments.find((s) => s.id === id);

// ---------- レイアウト ----------
function applySplit() {
  docArea.style.flex = `${settings.split} 1 0`;
  padArea.style.flex = `${1 - settings.split} 1 0`;
}

new ResizeObserver(() => {
  pad.resize(padWrap.clientWidth, padWrap.clientHeight);
  renderPad();
}).observe(padWrap);

// 境界線のドラッグで上下の比率を変える
const divider = $('#divider');
divider.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  divider.setPointerCapture(e.pointerId);
  const top = docArea.getBoundingClientRect().top;
  const total = docArea.offsetHeight + padArea.offsetHeight;
  const move = (ev) => {
    settings.split = Math.max(0.15, Math.min(0.8, (ev.clientY - top) / total));
    applySplit();
  };
  const up = () => {
    divider.removeEventListener('pointermove', move);
    divider.removeEventListener('pointerup', up);
    divider.removeEventListener('pointercancel', up);
    saveSettings();
  };
  divider.addEventListener('pointermove', move);
  divider.addEventListener('pointerup', up);
  divider.addEventListener('pointercancel', up);
});

// ---------- 描画 ----------
function renderPad() {
  if (!note) return;
  pad.render(note.pad);
  $('#pad-hint').hidden = note.pad.length > 0 || note.segments.length > 0;
}

function renderDoc() {
  docEl.style.fontFamily = cssFamily(note.font);
  const els = note.segments.map((s) => {
    const el = document.createElement('span');
    el.className = `seg ${s.type} ${s.status || ''}`;
    el.dataset.id = s.id;
    if (s.type === 'br') {
      el.textContent = '↵';
      return [el, document.createElement('br')];
    }
    el.textContent = s.status === 'error' ? '⚠' : s.status === 'pending' && !s.text ? '…' : s.text;
    return [el];
  }).flat();
  if (!els.length) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = '変換した文字がここに並びます。タップで修正、ドラッグで並べ替えできます。';
    els.push(p);
  }
  docEl.replaceChildren(...els);
}

function render() { renderDoc(); renderPad(); }

// ---------- 手書き欄の入力 ----------
let cur = null;

function canDraw(e) {
  if (e.pointerType === 'pen') { penSeen = true; return true; }
  if (e.pointerType === 'touch') return settings.finger && !penSeen;
  return true;
}
const pressure = (e) => (e.pointerType === 'mouse' || !e.pressure ? 0.5 : e.pressure);

canvas.addEventListener('pointerdown', (e) => {
  if (cur || !canDraw(e)) return;
  e.preventDefault();
  canvas.setPointerCapture(e.pointerId);
  clearTimeout(idleTimer);
  clearTimeout(kanjiTimer); // 書いている間は漢字変換しない
  closeFix();
  const [x, y] = pad.toPage(e);
  if (tool === 'eraser') {
    cur = { eraser: true, pointerId: e.pointerId, removed: [] };
    eraseAt(x, y);
    return;
  }
  cur = { id: newId('s'), pointerId: e.pointerId, color: '#1f2a44', width: PEN_WIDTH, points: [[x, y, Date.now(), pressure(e)]] };
  $('#pad-hint').hidden = true;
  pad.drawStroke(cur);
});

canvas.addEventListener('pointermove', (e) => {
  if (!cur || e.pointerId !== cur.pointerId) return;
  for (const ev of e.getCoalescedEvents?.() ?? [e]) {
    const [x, y] = pad.toPage(ev);
    if (cur.eraser) { eraseAt(x, y); continue; }
    const last = cur.points[cur.points.length - 1];
    if (Math.hypot(x - last[0], y - last[1]) < 0.8) continue;
    cur.points.push([x, y, Date.now(), pressure(ev)]);
    pad.drawStroke(cur, cur.points.length - 1);
  }
});

function endStroke(e) {
  if (!cur || e.pointerId !== cur.pointerId) return;
  const done = cur;
  cur = null;
  if (done.eraser) {
    if (done.removed.length) { history.push({ type: 'pad-restore', strokes: done.removed }); changed(); }
    if (note.pad.length) scheduleConvert();
    return;
  }
  const { pointerId, ...stroke } = done;
  note.pad.push(stroke);
  history.push({ type: 'add', id: stroke.id });
  changed({ render: false });
  scheduleConvert();
}
canvas.addEventListener('pointerup', endStroke);
canvas.addEventListener('pointercancel', endStroke);

function eraseAt(x, y) {
  const hit = note.pad.filter((s) => hitStroke(s, x, y, ERASER_R));
  if (!hit.length) return;
  const ids = new Set(hit.map((s) => s.id));
  note.pad = note.pad.filter((s) => !ids.has(s.id));
  cur.removed.push(...hit);
  renderPad();
}

// ---------- 変換（ペンが止まったら自動） ----------
function scheduleConvert() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(convertPad, settings.delay);
}

function convertPad() {
  clearTimeout(idleTimer);
  if (!note.pad.length) return;
  const strokes = note.pad;
  const byId = new Map(strokes.map((s) => [s.id, s]));
  const { blocks } = regroup(strokes, []);
  const segs = readingOrder(blocks).map((b) => textSegment(b.strokeIds.map((id) => byId.get(id)), b.bbox));
  note.segments.push(...segs);
  note.pad = [];
  history.push({ type: 'convert', ids: segs.map((s) => s.id), strokes });
  changed();
  jpPane.scrollTop = jpPane.scrollHeight;
  segs.forEach((s) => recognizeSeg(s.id));
}

async function recognizeSeg(id) {
  const noteId = note.id;
  const pageAt = note.page;
  const token = (recTokens.get(id) ?? 0) + 1;
  recTokens.set(id, token);
  const seg = segById(id);
  if (!seg || seg.type !== 'text') return;
  seg.status = 'pending';
  renderDoc();
  let result, error;
  try {
    result = await recognizeImpl(seg.strokes, seg.bbox);
  } catch (e) {
    error = e;
  }
  if (note.id !== noteId || note.page !== pageAt || recTokens.get(id) !== token) return; // 古い結果は捨てる
  const s = segById(id);
  if (!s) return;
  if (error || !result.text) {
    s.status = 'error';
    setStatus(error ? `認識できませんでした: ${error.message}` : '文字として認識できませんでした');
  } else {
    Object.assign(s, { text: result.text, candidates: result.candidates, status: 'done', edited: false });
    scheduleKanji();
  }
  changed({ pad: false });
}

// ---------- かな漢字変換 ----------
let kanjiTimer = null;
let kanjiBusy = false;
let kanjiAgain = false;

function scheduleKanji(delay = settings.kanjiDelay) {
  if (settings.kanji !== 'auto') return;
  clearTimeout(kanjiTimer);
  kanjiTimer = setTimeout(convertKanji, delay);
}

// ひらがなを含む未変換の区間を、行の流れ（前後の文字）ごとまとめて変換する
async function convertKanji({ manual = false } = {}) {
  clearTimeout(kanjiTimer);
  if (kanjiBusy) { kanjiAgain = true; return; }
  kanjiBusy = true;
  const noteId = note.id;
  const pageAt = note.page;
  try {
    const runs = kanaRuns(note.segments);
    if (manual && !runs.length) setStatus('変換するひらがなはありません');
    for (const ids of runs) {
      const texts = ids.map((id) => segById(id).text);
      let r;
      try {
        r = await convertKana(texts.join(''), { offlineAvailable: !!vendorInfo?.kanji });
      } catch (e) {
        setStatus(`漢字に変換できませんでした: ${e.message}`);
        break;
      }
      if (note.id !== noteId || note.page !== pageAt) return;
      const next = applyConversion(note.segments, ids, texts, r.phrases);
      if (!next) continue; // 変換中に文章が変わった
      history.push({ type: 'segments', prev: note.segments });
      note.segments = next;
      setStatus(`漢字変換: ${r.engine}`);
      changed({ pad: false });
    }
  } finally {
    kanjiBusy = false;
    if (kanjiAgain) { kanjiAgain = false; scheduleKanji(0); }
  }
}
$('#btn-kanji').onclick = () => convertKanji({ manual: true });

// ---------- 文章: タップで修正、ドラッグで並べ替え ----------
const DRAG_START_PX = 8;
const LONG_PRESS_MS = 350;
const caret = $('#drop-caret');
let drag = null;

docEl.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.seg');
  if (!el || drag) return;
  // 指は長押しでドラッグ開始（そのまま動かすと文章をスクロール）。ペンとマウスはすぐドラッグできる。
  drag = { id: el.dataset.id, el, pointerId: e.pointerId, x0: e.clientX, y0: e.clientY, armed: e.pointerType !== 'touch', active: false, cancelled: false };
  if (!drag.armed) {
    drag.timer = setTimeout(() => {
      if (!drag || drag.cancelled) return;
      drag.armed = true;
      el.classList.add('lift');
      navigator.vibrate?.(10);
    }, LONG_PRESS_MS);
  } else {
    e.preventDefault();
  }
});

// ドラッグ中はスクロールさせない（iOS は touchmove を止める必要がある）
document.addEventListener('touchmove', (e) => { if (drag?.armed && !drag.cancelled) e.preventDefault(); }, { passive: false });

addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.pointerId || drag.cancelled) return;
  const dist = Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0);
  if (!drag.armed) {
    if (dist > DRAG_START_PX) { drag.cancelled = true; clearTimeout(drag.timer); } // スクロールとみなす
    return;
  }
  if (!drag.active) {
    if (dist < DRAG_START_PX) return;
    drag.active = true;
    closeFix();
    drag.el.classList.add('dragging');
    drag.ghost = drag.el.cloneNode(true);
    drag.ghost.className = 'seg ghost';
    drag.ghost.style.fontFamily = cssFamily(note.font);
    document.body.appendChild(drag.ghost);
  }
  e.preventDefault();
  drag.ghost.style.left = `${e.clientX + 8}px`;
  drag.ghost.style.top = `${e.clientY - 36}px`;
  drag.to = dropTarget(e.clientX, e.clientY);
  autoScroll(e.clientY);
}, { passive: false });

function endDrag(e, cancel = false) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const d = drag;
  drag = null;
  clearTimeout(d.timer);
  d.el.classList.remove('lift', 'dragging');
  d.ghost?.remove();
  caret.hidden = true;
  if (d.active) {
    if (cancel || d.to == null) return;
    const from = segIndex(d.id);
    const before = note.segments.map((s) => s.id);
    const next = moveSegment(note.segments, from, d.to);
    if (next !== note.segments) {
      note.segments = next;
      history.push({ type: 'order', ids: before });
      changed({ pad: false });
    }
    return;
  }
  if (!d.cancelled && !cancel) openFix(d.id, d.el.getBoundingClientRect());
}
addEventListener('pointerup', (e) => endDrag(e));
addEventListener('pointercancel', (e) => endDrag(e, true));

// ポインタ位置から差し込み位置（移動前の並びでのインデックス）を求め、キャレットを表示する
function dropTarget(x, y) {
  let best = null;
  docEl.querySelectorAll('.seg').forEach((el) => {
    if (el.dataset.id === drag.id) return;
    const r = el.getBoundingClientRect();
    const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
    const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
    const score = dy * 1000 + dx;
    if (!best || score < best.score) best = { el, r, score };
  });
  if (!best) { caret.hidden = true; return null; }
  const i = segIndex(best.el.dataset.id);
  const after = x > best.r.left + best.r.width / 2;
  const area = jpPane.getBoundingClientRect();
  Object.assign(caret.style, {
    left: `${(after ? best.r.right : best.r.left) - area.left + jpPane.scrollLeft - 1}px`,
    top: `${best.r.top - area.top + jpPane.scrollTop}px`,
    height: `${best.r.height}px`,
  });
  caret.hidden = false;
  return after ? i + 1 : i;
}

function autoScroll(y) {
  const r = jpPane.getBoundingClientRect();
  if (y > r.bottom - 30) jpPane.scrollBy(0, 10);
  else if (y < r.top + 30) jpPane.scrollBy(0, -10);
}

// ---------- 修正ポップアップ ----------
const pop = $('#fix-pop');
let fixId = null;

function openFix(id, rect) {
  const s = segById(id);
  if (!s) return;
  fixId = id;
  const isText = s.type === 'text';
  pop.classList.toggle('br-only', !isText);
  if (isText) {
    const groups = inkGroups(s);
    $('#fix-ink').hidden = !groups.length;
    if (groups.length) drawThumb($('#fix-ink'), groups, 396, 110);
    $('#fix-reading').textContent = s.reading ? `読み: ${s.reading}` : '';
    $('#fix-retry').hidden = !s.strokes?.length; // 漢字変換したものは再認識しない
    pop.querySelector('.cands').replaceChildren(...(s.candidates || []).map((c) => {
      const b = document.createElement('button');
      b.textContent = c;
      b.onclick = () => applyFix(c);
      return b;
    }));
    $('#fix-input').value = s.text;
  }
  $('#fix-del').textContent = isText ? '削除' : '改行を削除';
  pop.hidden = false;
  const below = rect.bottom + 8;
  const top = below + pop.offsetHeight < innerHeight ? below : rect.top - pop.offsetHeight - 8;
  pop.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.top = `${Math.max(8, top)}px`;
}

function applyFix(text) {
  const s = segById(fixId);
  const t = text.trim();
  if (s && t && t !== s.text) {
    history.push({ type: 'edit', id: s.id, prev: { text: s.text, candidates: s.candidates, status: s.status, edited: s.edited } });
    Object.assign(s, { text: t, status: 'done', edited: true });
    changed({ pad: false });
  }
  closeFix();
}
function closeFix() { pop.hidden = true; fixId = null; }

$('#fix-ok').onclick = () => applyFix($('#fix-input').value);
$('#fix-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) applyFix(e.target.value); });
$('#fix-close').onclick = closeFix;
$('#fix-retry').onclick = () => { const id = fixId; closeFix(); recognizeSeg(id); };
$('#fix-del').onclick = () => {
  const i = segIndex(fixId);
  closeFix();
  if (i < 0) return;
  history.push({ type: 'delete', seg: note.segments[i], index: i });
  note.segments = note.segments.filter((_, j) => j !== i);
  changed();
};
jpPane.addEventListener('scroll', closeFix);

// ---------- 手書き欄のボタン ----------
$('#btn-br').onclick = () => {
  convertPad();
  const s = brSegment();
  note.segments.push(s);
  history.push({ type: 'insert', id: s.id });
  changed({ pad: false });
  jpPane.scrollTop = jpPane.scrollHeight;
  scheduleKanji(0); // 行が終わったので漢字に変換
};
$('#btn-convert').onclick = convertPad;
$('#btn-clear').onclick = () => {
  if (!note.pad.length) return;
  clearTimeout(idleTimer);
  history.push({ type: 'pad-restore', strokes: note.pad });
  note.pad = [];
  changed();
};

// ---------- 元に戻す ----------
$('#btn-undo').onclick = () => {
  const h = history.pop();
  if (!h) return;
  clearTimeout(idleTimer);
  switch (h.type) {
    case 'add': note.pad = note.pad.filter((s) => s.id !== h.id); break;
    case 'pad-restore': note.pad.push(...h.strokes); break;
    case 'convert': // 変換を取り消して手書き欄に戻す
      note.segments = note.segments.filter((s) => !h.ids.includes(s.id));
      note.pad.push(...h.strokes);
      break;
    case 'insert': note.segments = note.segments.filter((s) => s.id !== h.id); break;
    case 'delete': note.segments.splice(Math.min(h.index, note.segments.length), 0, h.seg); break;
    case 'order': {
      const m = new Map(note.segments.map((s) => [s.id, s]));
      note.segments = h.ids.map((id) => m.get(id)).filter(Boolean);
      break;
    }
    case 'edit': Object.assign(segById(h.id) ?? {}, h.prev); break;
    case 'segments': note.segments = h.prev; break; // 漢字変換の取り消し
    case 'clear': note.segments = h.segments; note.pad = h.pad; break;
  }
  closeFix();
  changed();
};

// ---------- ツールバー ----------
$('#tool-seg').addEventListener('click', (e) => {
  const v = e.target.closest('button')?.dataset.tool;
  if (!v) return;
  tool = v;
  canvas.dataset.tool = v;
  syncToolSeg();
});
const syncToolSeg = () => $('#tool-seg').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool));

async function copyText(text, msg) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    const ta = Object.assign(document.createElement('textarea'), { value: text });
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    ta.remove();
  }
  setStatus(msg);
}
$('#btn-copy').onclick = () => copyText(docText(note.segments), '文章をコピーしました');

const fontSel = $('#font');
fontSel.replaceChildren(...FONTS.map((f) => new Option(f.label, f.id)));
fontSel.onchange = () => {
  note.font = settings.font = fontSel.value;
  saveSettings();
  trOut.style.fontFamily = cssFamily(note.font);
  changed({ pad: false });
};

$('#cloud').onchange = (e) => {
  note.cloud = e.target.checked;
  if (note.cloud && !cloudReady()) setStatus('クラウド保存を予約しました（連携先は未設定のため、今は端末内のみに保存）');
  changed({ render: false });
};

$('#engine').value = settings.engine;
$('#engine').onchange = (e) => { settings.engine = e.target.value; saveSettings(); };
$('#finger').checked = settings.finger;
$('#finger').onchange = (e) => { settings.finger = e.target.checked; penSeen = false; saveSettings(); };
$('#kanji').value = settings.kanji;
$('#kanji').onchange = (e) => { settings.kanji = e.target.value; saveSettings(); if (settings.kanji === 'auto') scheduleKanji(); };
$('#delay').value = String(settings.delay);
$('#delay').onchange = (e) => { settings.delay = Number(e.target.value); saveSettings(); };

let statusTimer;
function setStatus(msg) {
  const el = $('#status');
  el.textContent = `${navigator.onLine ? '' : '［オフライン］'}${msg}`;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => { el.textContent = navigator.onLine ? '' : '［オフライン］'; }, 6000);
}
addEventListener('online', () => setStatus('オンラインに戻りました'));
addEventListener('offline', () => setStatus('オフラインです（端末内の認識を使います）'));
addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });

// ---------- 翻訳（右側に表示。ボタンでオン・オフ） ----------
const trOut = $('#tr-out');
let trTimer = null;
let trToken = 0;
let trEngine = '';
let trTab = 'jp'; // 画面が狭いときに表示するタブ
let preparing = false;

function applyTranslateUI() {
  stopAllSpeech();
  const on = settings.translate;
  const L = LANGS[settings.trLang];
  docArea.classList.toggle('tr-on', on);
  $('#btn-tr').classList.toggle('on', on);
  $('#btn-tr').setAttribute('aria-pressed', String(on));
  $('#tr-lang').hidden = !on;
  $('#tr-lang').value = settings.trLang;
  $('#tr-title').textContent = L.label;
  $('#tab-tr').textContent = L.label;
  trOut.lang = settings.trLang;
  trOut.style.fontFamily = cssFamily(note?.font ?? settings.font);
  updatePrep();
  syncTabs();
  if (on) { trEngine = ''; scheduleTranslate(0); }
}

function updatePrep() {
  const show = settings.translate && !offlineReady(settings.trLang);
  $('#tr-prep').hidden = !show;
  const L = LANGS[settings.trLang];
  $('#tr-prep-msg').textContent = `${L.name}をオフラインでも翻訳できるよう、翻訳モデル（約 ${L.sizeMB}MB）を端末に保存できます。Wi-Fi での実行がおすすめです。`;
  $('#btn-tr-prep').disabled = preparing;
}

function syncTabs() {
  docArea.classList.toggle('narrow', docArea.clientWidth < 640);
  docArea.dataset.tab = trTab;
  $('#tr-tabs').querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset.pane === trTab));
}
new ResizeObserver(syncTabs).observe(docArea);
$('#tr-tabs').addEventListener('click', (e) => {
  const v = e.target.closest('button')?.dataset.pane;
  if (v) { trTab = v; syncTabs(); }
});

function scheduleTranslate(delay = 800) {
  if (!settings.translate) return;
  clearTimeout(trTimer);
  trTimer = setTimeout(runTranslate, delay);
}

async function runTranslate() {
  if (!settings.translate || !note) return;
  const token = ++trToken;
  const lang = settings.trLang;
  const noteId = note.id;
  const pageAt = note.page;
  const lines = docLines(note.segments);
  note.tr ??= {};
  const cache = (note.tr[lang] ??= {});
  if (lines.some((l) => l.trim() && !(l in cache))) {
    $('#tr-engine').textContent = '翻訳中…';
    renderTr(lines.map((l) => (l.trim() ? cache[l] ?? '…' : ''))); // 訳待ちの行は「…」
  }
  try {
    const r = await translateLines(lines, lang, cache);
    if (token !== trToken || note.id !== noteId || note.page !== pageAt) return;
    // 使わなくなった行の訳は、溜まりすぎたときだけ捨てる（元に戻したときに再利用するため）
    if (Object.keys(cache).length > 200) for (const k of Object.keys(cache)) if (!lines.includes(k)) delete cache[k];
    if (r.engine) { trEngine = r.engine; scheduleSave(); }
    renderTr(r.lines);
    $('#tr-engine').textContent = trEngine;
  } catch (e) {
    if (token !== trToken || note.id !== noteId || note.page !== pageAt) return;
    $('#tr-engine').textContent = '';
    renderTr(lines.map((l) => cache[l] ?? ''), e.message);
  }
}

let trLines = [];        // 表示中の訳（行ごと）
let speakingLine = -1;   // 読み上げ中の行
let speaking = false;

const speakable = (l) => !!l && l !== '…';

function renderTr(lines, error) {
  trLines = lines;
  const els = [];
  if (error) {
    const d = document.createElement('div');
    d.className = 'tr-error';
    d.textContent = error;
    els.push(d);
  }
  if (lines.some((l) => l)) {
    lines.forEach((l, i) => {
      const row = document.createElement('div');
      row.className = 'tr-line';
      row.dataset.i = i;
      if (speechSupported() && speakable(l)) {
        const b = document.createElement('button');
        b.className = 'say';
        b.title = 'この行を読み上げる';
        b.textContent = '🔊';
        b.onclick = () => startSpeech([{ text: l, index: i }]);
        row.appendChild(b);
      }
      const p = document.createElement('p');
      p.textContent = l;
      row.appendChild(p);
      els.push(row);
    });
  } else if (!error) {
    const p = document.createElement('p');
    p.className = 'empty';
    p.textContent = '日本語の文章を書くと、ここに訳が表示されます。';
    els.push(p);
  }
  trOut.replaceChildren(...els);
  markSpeaking();
}

// ---------- 訳の読み上げ ----------
function markSpeaking() {
  trOut.querySelectorAll('.tr-line').forEach((r) => r.classList.toggle('speaking', speaking && Number(r.dataset.i) === speakingLine));
  const b = $('#btn-speak');
  b.textContent = speaking ? '■ 停止' : '🔊 読み上げ';
  b.classList.toggle('on', speaking);
}

function startSpeech(items) {
  const lang = settings.trLang;
  const list = items.filter((it) => speakable(it.text));
  if (!list.length) { setStatus('読み上げる訳がありません'); return; }
  if (missingVoice(lang)) setStatus(`この端末に${LANGS[lang].name}の音声が見つかりません。端末の設定で音声を追加してください`);
  speaking = true;
  speakingLine = list[0].index;
  markSpeaking();
  speak(list, lang, {
    rate: settings.speechRate,
    onLine: (i) => { speakingLine = i; markSpeaking(); },
    onDone: () => { speaking = false; speakingLine = -1; markSpeaking(); },
  });
}

function stopAllSpeech() {
  stopSpeech();
  speaking = false;
  speakingLine = -1;
  markSpeaking();
}

$('#btn-speak').hidden = !speechSupported();
$('#btn-speak').onclick = () => {
  if (speaking) stopAllSpeech();
  else startSpeech(trLines.map((text, index) => ({ text, index })));
};
$('#speech-rate').value = String(settings.speechRate);
$('#speech-rate').onchange = (e) => { settings.speechRate = Number(e.target.value); saveSettings(); };

$('#btn-tr').onclick = () => { settings.translate = !settings.translate; saveSettings(); applyTranslateUI(); };
$('#tr-lang').onchange = (e) => { settings.trLang = e.target.value; saveSettings(); applyTranslateUI(); };
$('#btn-tr-copy').onclick = () => copyText(trLines.join('\n'), '訳をコピーしました');
$('#btn-tr-prep').onclick = async () => {
  if (!navigator.onLine) { setStatus('ネットにつないでから準備してください'); return; }
  const lang = settings.trLang;
  preparing = true;
  updatePrep();
  try {
    await prepareOffline(lang, ({ loaded, total }) => {
      $('#tr-prog').textContent = total ? `${Math.round(loaded / 1e6)} / ${Math.round(total / 1e6)} MB` : '';
    });
    setStatus(`${LANGS[lang].name}のオフライン翻訳を準備しました`);
  } catch (e) {
    setStatus(`準備に失敗しました: ${e.message}`);
  } finally {
    preparing = false;
    $('#tr-prog').textContent = '';
    updatePrep();
  }
};
addEventListener('online', () => scheduleTranslate(0));

// ---------- 保存 ----------
let saveTimer = null;
function changed({ render: doRender = true, pad: doPad = true } = {}) {
  if (doRender) { renderDoc(); if (doPad) renderPad(); }
  scheduleSave();
  scheduleTranslate();
}
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
}

async function save() {
  saveTimer = null;
  commitPage();
  const empty = note.pages.every((p) => !p.segments.length && !p.pad.length);
  if (empty && !note.title && note.pages.length === 1) return; // 空のメモは保存しない
  note.updatedAt = Date.now();
  const { segments: _s, pad: _p, ...stored } = note;
  await store.put(structuredClone(stored));
  const r = await syncNote(note);
  if (r.error) setStatus(`クラウド保存に失敗: ${r.error.message}`);
  refreshList();
}
async function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); await save(); }
}

// ---------- メモ一覧 ----------
async function refreshList() {
  const notes = await store.list();
  $('#note-list').replaceChildren(...notes.map((raw) => {
    const n = migrateNote(raw);
    const li = document.createElement('li');
    li.className = n.id === note.id ? 'active' : '';
    const title = n.title || noteHeadline(n) || '無題';
    const date = new Date(n.updatedAt).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
    li.innerHTML = '<div class="t"></div><div class="d"></div><button class="del" title="削除">🗑</button>';
    li.querySelector('.t').textContent = title;
    li.querySelector('.d').textContent = date + (n.pages.length > 1 ? ` ・${n.pages.length} ページ` : '') + (n.cloud ? ' ☁' : '');
    li.onclick = () => openNote(n.id);
    li.querySelector('.del').onclick = async (ev) => {
      ev.stopPropagation();
      if (!confirm(`「${title}」を削除しますか？`)) return;
      await store.remove(n.id);
      if (n.id === note.id) setNote(blankNote());
      refreshList();
    };
    return li;
  }));
}

async function openNote(id) {
  await flushSave();
  const n = await store.get(id);
  if (n) setNote(n);
  document.body.classList.remove('side-open');
}

function setNote(n) {
  note = migrateNote(n);
  $('#title').value = note.title;
  $('#font').value = note.font;
  $('#cloud').checked = note.cloud;
  showPage(note.page ?? 0);
  refreshList();
}

// ページを表示する（メモを開いたときとページを切り替えたとき）
function showPage(i) {
  stopVoice();
  loadPage(i);
  history = []; // 元に戻すはページごと
  recTokens.clear();
  clearTimeout(idleTimer);
  clearTimeout(kanjiTimer);
  closeFix();
  render();
  updatePageNav();
  trEngine = '';
  trOut.replaceChildren();
  applyTranslateUI();
  jpPane.scrollTop = 0;
  // 認識中のまま残っていたものは認識し直す
  note.segments.filter((s) => s.type === 'text' && s.status === 'pending').forEach((s) => recognizeSeg(s.id));
}

// ---------- ページ ----------
function updatePageNav() {
  const n = note.pages.length;
  $('#pg-label').textContent = `${note.page + 1} / ${n}`;
  $('#pg-prev').disabled = note.page === 0;
  $('#pg-next').disabled = note.page === n - 1;
  $('#pg-del').disabled = n === 1;
}

function goPage(i) {
  if (i === note.page || i < 0 || i >= note.pages.length) return;
  convertPad(); // 手書き欄に書きかけの線があれば、今のページで文字にしておく
  commitPage();
  showPage(i);
  scheduleSave();
}
$('#pg-prev').onclick = () => goPage(note.page - 1);
$('#pg-next').onclick = () => goPage(note.page + 1);
$('#pg-add').onclick = () => {
  convertPad();
  commitPage();
  note.pages.splice(note.page + 1, 0, blankPage());
  showPage(note.page + 1);
  scheduleSave();
  setStatus(`${note.page + 1} ページ目を追加しました`);
};
$('#pg-del').onclick = () => {
  if (note.pages.length === 1) return;
  if (!confirm(`${note.page + 1} ページ目を削除しますか？（元に戻せません）`)) return;
  note.pages.splice(note.page, 1);
  showPage(Math.min(note.page, note.pages.length - 1));
  scheduleSave();
};

// ---------- 全消去（表示中のページ） ----------
$('#btn-clear-all').onclick = () => {
  if (!note.segments.length && !note.pad.length) return;
  if (!confirm('このページの文章と手書きをすべて消しますか？（「元に戻す」で戻せます）')) return;
  stopAllSpeech();
  clearTimeout(idleTimer);
  clearTimeout(kanjiTimer);
  history.push({ type: 'clear', segments: note.segments, pad: note.pad });
  note.segments = [];
  note.pad = [];
  closeFix();
  changed();
};

// ---------- 文字で追加（音声入力・手入力） ----------
// 漢字まじりの確定した文字として末尾に追加する（漢字変換・再認識の対象にしない）
function appendText(text, source) {
  const t = text.trim();
  if (!t) return;
  convertPad();
  const seg = { id: newId('g'), type: 'text', text: t, candidates: [t], status: 'done', edited: false, converted: true, source, strokes: [], bbox: null };
  note.segments.push(seg);
  history.push({ type: 'insert', id: seg.id });
  changed({ pad: false });
  jpPane.scrollTop = jpPane.scrollHeight;
}

// 手入力
const typeBar = $('#type-bar');
const typeInput = $('#type-input');
function setTypeBar(open) {
  typeBar.hidden = !open;
  $('#btn-type').classList.toggle('on', open);
  if (open) typeInput.focus();
}
$('#btn-type').onclick = () => setTypeBar(typeBar.hidden);
$('#type-close').onclick = () => setTypeBar(false);
const addTyped = () => { appendText(typeInput.value, 'keyboard'); typeInput.value = ''; typeInput.focus(); };
$('#type-add').onclick = addTyped;
typeInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) addTyped(); });

// 音声入力
let voice = null;
function setVoiceUI(on) {
  $('#btn-voice').classList.toggle('on', on);
  $('#btn-voice').textContent = on ? '■ 停止' : '🎤 音声入力';
  if (!on) $('#voice-interim').textContent = '';
}
function stopVoice() { voice?.stop(); }
$('#btn-voice').onclick = () => {
  if (voice) { voice.stop(); return; }
  if (!voiceSupported()) { setStatus('このブラウザは音声入力に対応していません。「⌨ 手入力」でキーボードの 🎤 を試してください'); return; }
  try {
    voice = startVoice({
      onInterim: (t) => { $('#voice-interim').textContent = t ? `「${t}」` : '聞き取り中…'; },
      onFinal: (t) => appendText(t, 'voice'),
      onEnd: (err) => {
        voice = null;
        setVoiceUI(false);
        if (err) setStatus(voiceErrorMessage(!navigator.onLine && err !== 'not-allowed' ? 'network' : err));
      },
    });
    setVoiceUI(true);
    $('#voice-interim').textContent = '聞き取り中…';
  } catch (e) {
    voice = null;
    setVoiceUI(false);
    setStatus(`音声入力を開始できません: ${e.message}`);
  }
};

$('#btn-new').onclick = async () => {
  await flushSave();
  setNote(blankNote());
  document.body.classList.remove('side-open');
};
$('#btn-side').onclick = () => document.body.classList.toggle('side-open');
$('#title').addEventListener('input', (e) => { note.title = e.target.value; changed({ render: false }); });

// ---------- 起動 ----------
async function init() {
  const vendor = await fetch('vendor/manifest.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  vendorInfo = vendor;
  const remoteFonts = loadFonts(vendor);
  recognizeImpl = createRecognizer({
    getMode: () => settings.engine,
    vendor,
    onEngine: (name) => setStatus(`認識: ${name}`),
  });

  const info = [];
  info.push(vendor?.tesseract ? 'オフライン認識: 準備済み' : 'オフライン認識: 未準備（vendor ファイルなし）');
  info.push(vendor?.kanji ? 'オフライン漢字変換: 準備済み' : 'オフライン漢字変換: 未準備');
  if (remoteFonts.length) info.push('フォントはネットから読み込み中（オフライン時は表示されない場合あり）');
  info.push(`クラウド: ${cloudReady() ? '接続済み' : '未設定（端末内のみ）'}`);
  $('#engine-info').textContent = info.join(' / ');

  canvas.dataset.tool = tool;
  syncToolSeg();
  applySplit();
  const notes = await store.list();
  setNote(notes[0] ?? blankNote());
  requestPersist();

  const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
  if ('serviceWorker' in navigator && secure) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW 登録失敗', e));
  }
}

init();

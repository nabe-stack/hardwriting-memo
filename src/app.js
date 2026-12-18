import { InkCanvas, PAGE_W, hitStroke } from './ink.js';
import { regroup, removeStrokes, noteText, newId } from './grouping.js';
import { store, requestPersist } from './store.js';
import { syncNote, cloudReady } from './cloud.js';
import { FONTS, cssFamily, loadFonts } from './fonts.js';
import { createRecognizer } from './recognizers.js';

const $ = (s) => document.querySelector(s);
const PAGE_H_MIN = 1700;
const PAGE_H_STEP = 800;
const PEN_WIDTH = 4;
const ERASER_R = 14;

// ---------- 設定 ----------
const settings = Object.assign(
  { engine: 'auto', finger: true, delay: 1200, mode: 'both', font: 'noto-sans-jp' },
  JSON.parse(localStorage.getItem('memo-settings') || '{}'),
);
const saveSettings = () => localStorage.setItem('memo-settings', JSON.stringify(settings));

// ---------- 状態 ----------
let note = null;
let tool = 'pen';
let history = [];       // 元に戻す用 { type: 'add', id } | { type: 'erase', strokes } | { type: 'move', id, dx, dy }
let penSeen = false;    // ペンを一度でも使ったら指の描画を無効化（手のひら誤入力対策）
let idleTimer = null;
const recTokens = new Map();

const ink = new InkCanvas($('#ink'));
const overlay = $('#overlay');
const stage = $('#stage');

function blankNote() {
  const now = Date.now();
  return {
    id: newId('n'), title: '', font: settings.font, cloud: false,
    strokes: [], blocks: [], pageH: PAGE_H_MIN, createdAt: now, updatedAt: now,
  };
}

// ---------- 描画 ----------
function layout() {
  const w = Math.min(stage.clientWidth - 24, 1400);
  ink.resize(w, note.pageH);
  $('#page').style.width = `${w}px`;
  $('#page').style.height = `${note.pageH * ink.scale}px`;
  render();
}

function render() {
  const converted = new Set();
  for (const b of note.blocks) if (b.status === 'done' && b.text) b.strokeIds.forEach((id) => converted.add(id));
  const mode = settings.mode;
  ink.render(note.strokes, (s) => {
    if (!converted.has(s.id)) return 1;
    return mode === 'ink' ? 1 : mode === 'both' ? 0.22 : 0;
  });
  renderOverlay();
}

const measureCtx = document.createElement('canvas').getContext('2d');
function fitFontSize(text, family, bbox) {
  measureCtx.font = `100px ${family}`;
  const unit = measureCtx.measureText(text).width / 100 || 1;
  const byWidth = bbox.w / unit;
  return Math.max(14, Math.min(byWidth, 1.4 * Math.max(bbox.h, 24)));
}

function renderOverlay() {
  const s = ink.scale;
  const family = cssFamily(note.font);
  const showText = settings.mode !== 'ink';
  overlay.className = `${tool === 'fix' ? 'fixing' : ''}`;
  overlay.replaceChildren();
  for (const b of note.blocks) {
    if (!showText && tool !== 'fix') continue;
    const el = document.createElement('div');
    el.className = `blk ${b.status}`;
    el.dataset.id = b.id;
    const fs = b.text ? fitFontSize(b.text, family, b.bbox) : b.bbox.h;
    // テキストは手書きの行の縦中央に合わせる
    const top = b.bbox.y + b.bbox.h / 2 - fs * 0.65;
    Object.assign(el.style, {
      left: `${b.bbox.x * s}px`,
      top: `${top * s}px`,
      minWidth: `${b.bbox.w * s}px`,
      fontSize: `${fs * s}px`,
      fontFamily: family,
    });
    el.textContent = showText ? (b.status === 'error' ? '⚠ 認識失敗' : b.text) : '';
    if (!showText) el.style.height = `${fs * 1.3 * s}px`;
    overlay.appendChild(el);
  }
}

// ---------- 入力 ----------
const canvas = $('#ink');
let cur = null;           // 描画中のストローク
let scrollTouch = null;   // 指でスクロール中

function canDraw(e) {
  if (e.pointerType === 'pen') { penSeen = true; return true; }
  if (e.pointerType === 'touch') return settings.finger && !penSeen;
  return true; // mouse
}

function pressure(e) {
  return e.pointerType === 'mouse' || !e.pressure ? 0.5 : e.pressure;
}

canvas.addEventListener('pointerdown', (e) => {
  if (tool === 'fix') return;
  if (!canDraw(e)) {
    if (e.pointerType === 'touch') scrollTouch = { id: e.pointerId, y: e.clientY, x: e.clientX };
    return;
  }
  if (cur) return; // 2 本目の指などは無視
  e.preventDefault();
  canvas.setPointerCapture(e.pointerId);
  clearTimeout(idleTimer);
  const [x, y] = ink.toPage(e);
  if (tool === 'eraser') {
    cur = { eraser: true, pointerId: e.pointerId, removed: [] };
    eraseAt(x, y);
    return;
  }
  cur = {
    id: newId('s'), pointerId: e.pointerId, color: '#1f2a44', width: PEN_WIDTH,
    points: [[x, y, Date.now(), pressure(e)]],
  };
  ink.drawStroke(cur);
});

canvas.addEventListener('pointermove', (e) => {
  if (scrollTouch && e.pointerId === scrollTouch.id) {
    stage.scrollBy(scrollTouch.x - e.clientX, scrollTouch.y - e.clientY);
    scrollTouch.x = e.clientX; scrollTouch.y = e.clientY;
    return;
  }
  if (!cur || e.pointerId !== cur.pointerId) return;
  const events = e.getCoalescedEvents?.() ?? [e];
  for (const ev of events) {
    const [x, y] = ink.toPage(ev);
    if (cur.eraser) { eraseAt(x, y); continue; }
    const last = cur.points[cur.points.length - 1];
    if (Math.hypot(x - last[0], y - last[1]) < 0.8) continue;
    cur.points.push([x, y, Date.now(), pressure(ev)]);
    ink.drawStroke(cur, 1, cur.points.length - 1);
  }
});

function endPointer(e) {
  if (scrollTouch && e.pointerId === scrollTouch.id) { scrollTouch = null; return; }
  if (!cur || e.pointerId !== cur.pointerId) return;
  const done = cur;
  cur = null;
  if (done.eraser) {
    if (done.removed.length) {
      history.push({ type: 'erase', strokes: done.removed });
      const r = removeStrokes(note.strokes, note.blocks, done.removed.map((s) => s.id));
      note.blocks = r.blocks;
      changed();
      r.dirtyIds.forEach(recognizeBlock);
    }
    return;
  }
  const { pointerId, ...stroke } = done;
  note.strokes.push(stroke);
  history.push({ type: 'add', id: stroke.id });
  growPageIfNeeded(stroke);
  changed({ render: false });
  scheduleConvert();
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);

function eraseAt(x, y) {
  const hit = note.strokes.filter((s) => hitStroke(s, x, y, ERASER_R));
  if (!hit.length) return;
  const ids = new Set(hit.map((s) => s.id));
  note.strokes = note.strokes.filter((s) => !ids.has(s.id));
  cur.removed.push(...hit);
  render();
}

function growPageIfNeeded(stroke) {
  const maxY = Math.max(...stroke.points.map((p) => p[1]));
  if (maxY > note.pageH - 300) {
    note.pageH += PAGE_H_STEP;
    layout();
  }
}

// ---------- 変換（書き終わって一定時間ペンが止まったら自動） ----------
function scheduleConvert() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(convertPending, settings.delay);
}

function convertPending() {
  const r = regroup(note.strokes, note.blocks);
  note.blocks = r.blocks;
  render();
  r.dirtyIds.forEach(recognizeBlock);
}

let recognizeImpl = null; // init() で設定

async function recognizeBlock(id) {
  const noteId = note.id;
  const token = (recTokens.get(id) ?? 0) + 1;
  recTokens.set(id, token);
  const b = note.blocks.find((x) => x.id === id);
  if (!b) return;
  b.status = 'pending';
  const strokes = b.strokeIds.map((sid) => note.strokes.find((s) => s.id === sid)).filter(Boolean);
  const bbox = b.bbox;
  let result, error;
  try {
    result = await recognizeImpl(strokes, bbox);
  } catch (e) {
    error = e;
  }
  if (note.id !== noteId || recTokens.get(id) !== token) return; // 古い結果は捨てる
  const blk = note.blocks.find((x) => x.id === id);
  if (!blk) return;
  if (error || !result.text) {
    blk.status = 'error';
    setStatus(error ? `認識できませんでした: ${error.message}` : '文字として認識できませんでした');
  } else {
    Object.assign(blk, { text: result.text, candidates: result.candidates, status: 'done', edited: false });
  }
  changed();
}

// ---------- 修正（候補の選択・手入力） ----------
const pop = $('#fix-pop');
let fixId = null;

// タップで修正ポップアップ、ドラッグで行（手書き＋文字）を移動
const DRAG_START_PX = 8;
let drag = null;

overlay.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('.blk');
  if (!el || tool !== 'fix' || drag) return;
  const b = note.blocks.find((x) => x.id === el.dataset.id);
  if (!b) return;
  e.preventDefault();
  const ids = new Set(b.strokeIds);
  drag = {
    pointerId: e.pointerId, id: b.id, x0: e.clientX, y0: e.clientY, moved: false, dx: 0, dy: 0,
    bbox: { ...b.bbox },
    strokes: note.strokes.filter((s) => ids.has(s.id)).map((s) => ({ s, pts: s.points.map((p) => [...p]) })),
  };
});

addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const cx = e.clientX - drag.x0, cy = e.clientY - drag.y0;
  if (!drag.moved && Math.hypot(cx, cy) < DRAG_START_PX) return;
  if (!drag.moved) { drag.moved = true; closeFix(); }
  e.preventDefault();
  // ページの外に出ないようにする
  const { bbox } = drag;
  const dx = Math.max(-bbox.x, Math.min(PAGE_W - bbox.x - bbox.w, cx / ink.scale));
  const dy = Math.max(-bbox.y, cy / ink.scale);
  moveBlock(drag, dx, dy);
  autoScroll(e.clientY);
}, { passive: false });

function endDrag(e) {
  if (!drag || e.pointerId !== drag.pointerId) return;
  const d = drag;
  drag = null;
  if (!d.moved) {
    const el = overlay.querySelector(`.blk[data-id="${d.id}"]`);
    if (el) openFix(d.id, el.getBoundingClientRect());
    return;
  }
  if (d.dx || d.dy) history.push({ type: 'move', id: d.id, dx: d.dx, dy: d.dy });
  const bottom = d.bbox.y + d.bbox.h + d.dy;
  if (bottom > note.pageH - 300) { note.pageH += PAGE_H_STEP; layout(); }
  changed();
}
addEventListener('pointerup', endDrag);
addEventListener('pointercancel', endDrag);

// 移動開始時点の座標から (dx, dy) ずらした位置に置く
function moveBlock(d, dx, dy) {
  const b = note.blocks.find((x) => x.id === d.id);
  if (!b) return;
  d.dx = dx; d.dy = dy;
  for (const { s, pts } of d.strokes) s.points = pts.map(([x, y, t, p]) => [x + dx, y + dy, t, p]);
  b.bbox = { ...d.bbox, x: d.bbox.x + dx, y: d.bbox.y + dy };
  render();
}

function autoScroll(clientY) {
  const r = stage.getBoundingClientRect();
  if (clientY > r.bottom - 40) stage.scrollBy(0, 12);
  else if (clientY < r.top + 40) stage.scrollBy(0, -12);
}

function shiftBlock(id, dx, dy) {
  const b = note.blocks.find((x) => x.id === id);
  if (!b) return;
  const ids = new Set(b.strokeIds);
  for (const s of note.strokes) if (ids.has(s.id)) s.points = s.points.map(([x, y, t, p]) => [x + dx, y + dy, t, p]);
  b.bbox = { ...b.bbox, x: b.bbox.x + dx, y: b.bbox.y + dy };
}

function openFix(id, rect) {
  const b = note.blocks.find((x) => x.id === id);
  if (!b) return;
  fixId = id;
  const cands = pop.querySelector('.cands');
  cands.replaceChildren(...(b.candidates || []).map((c) => {
    const btn = document.createElement('button');
    btn.textContent = c;
    btn.onclick = () => applyFix(c);
    return btn;
  }));
  $('#fix-input').value = b.text;
  pop.hidden = false;
  const top = Math.min(rect.bottom + 8, innerHeight - pop.offsetHeight - 8);
  pop.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - pop.offsetWidth - 8))}px`;
  pop.style.top = `${Math.max(8, top)}px`;
}

function applyFix(text) {
  const b = note.blocks.find((x) => x.id === fixId);
  if (b && text.trim()) Object.assign(b, { text: text.trim(), status: 'done', edited: true });
  closeFix();
  changed();
}
function closeFix() { pop.hidden = true; fixId = null; }

$('#fix-ok').onclick = () => applyFix($('#fix-input').value);
$('#fix-input').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) applyFix(e.target.value); });
$('#fix-close').onclick = closeFix;
$('#fix-retry').onclick = () => { const id = fixId; closeFix(); recognizeBlock(id); render(); };
$('#fix-del').onclick = () => {
  const b = note.blocks.find((x) => x.id === fixId);
  closeFix();
  if (!b) return;
  const ids = new Set(b.strokeIds);
  const removed = note.strokes.filter((s) => ids.has(s.id));
  note.strokes = note.strokes.filter((s) => !ids.has(s.id));
  note.blocks = note.blocks.filter((x) => x.id !== b.id);
  history.push({ type: 'erase', strokes: removed });
  changed();
};

// ---------- 元に戻す ----------
$('#btn-undo').onclick = () => {
  const h = history.pop();
  if (!h) return;
  if (h.type === 'move') {
    shiftBlock(h.id, -h.dx, -h.dy);
    changed();
  } else if (h.type === 'add') {
    note.strokes = note.strokes.filter((s) => s.id !== h.id);
    const r = removeStrokes(note.strokes, note.blocks, [h.id]);
    note.blocks = r.blocks;
    changed();
    r.dirtyIds.forEach(recognizeBlock);
  } else {
    note.strokes.push(...h.strokes);
    changed();
    convertPending();
  }
};

$('#btn-convert').onclick = () => {
  clearTimeout(idleTimer);
  convertPending();
  note.blocks.forEach((b) => recognizeBlock(b.id));
};

// ---------- 保存 ----------
let saveTimer = null;
function changed({ render: doRender = true } = {}) {
  if (doRender) render();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 400);
}

async function save() {
  saveTimer = null;
  if (!note.strokes.length && !note.title) return; // 空のメモは保存しない
  note.updatedAt = Date.now();
  await store.put(structuredClone(note));
  const r = await syncNote(note);
  if (r.error) setStatus(`クラウド保存に失敗: ${r.error.message}`);
  refreshList();
}

// ---------- メモ一覧 ----------
async function refreshList() {
  const notes = await store.list();
  const ul = $('#note-list');
  ul.replaceChildren(...notes.map((n) => {
    const li = document.createElement('li');
    li.className = n.id === note.id ? 'active' : '';
    const title = n.title || noteText(n.blocks).split('\n')[0] || '無題';
    const date = new Date(n.updatedAt).toLocaleString('ja-JP', { dateStyle: 'short', timeStyle: 'short' });
    li.innerHTML = '<div class="t"></div><div class="d"></div><button class="del" title="削除">🗑</button>';
    li.querySelector('.t').textContent = title;
    li.querySelector('.d').textContent = date + (n.cloud ? ' ☁' : '');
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

async function flushSave() {
  if (saveTimer) { clearTimeout(saveTimer); await save(); }
}

function setNote(n) {
  // 前回の変換待ちや認識中だったブロックは再認識する
  note = n;
  history = [];
  recTokens.clear();
  closeFix();
  $('#title').value = note.title;
  $('#font').value = note.font;
  $('#cloud').checked = note.cloud;
  layout();
  refreshList();
  note.blocks.filter((b) => b.status === 'pending').forEach((b) => recognizeBlock(b.id));
  if (note.strokes.some((s) => !note.blocks.some((b) => b.strokeIds.includes(s.id)))) convertPending();
}

$('#btn-new').onclick = async () => {
  await flushSave();
  setNote(blankNote());
  document.body.classList.remove('side-open');
};
$('#btn-side').onclick = () => document.body.classList.toggle('side-open');
$('#title').addEventListener('input', (e) => { note.title = e.target.value; changed({ render: false }); });

// ---------- ツールバー ----------
function bindSeg(sel, attr, get, set) {
  const seg = $(sel);
  const sync = () => seg.querySelectorAll('button').forEach((b) => b.classList.toggle('on', b.dataset[attr] === get()));
  seg.addEventListener('click', (e) => {
    const v = e.target.closest('button')?.dataset[attr];
    if (v) { set(v); sync(); }
  });
  sync();
}
bindSeg('#tool-seg', 'tool', () => tool, (v) => {
  tool = v;
  canvas.dataset.tool = v;
  closeFix();
  render();
});
bindSeg('#mode-seg', 'mode', () => settings.mode, (v) => { settings.mode = v; saveSettings(); render(); });

const fontSel = $('#font');
fontSel.replaceChildren(...FONTS.map((f) => new Option(f.label, f.id)));
fontSel.onchange = () => {
  note.font = settings.font = fontSel.value;
  saveSettings();
  changed();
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

let resizeTimer;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(layout, 150); });
document.fonts?.addEventListener('loadingdone', () => renderOverlay());
addEventListener('visibilitychange', () => { if (document.hidden) flushSave(); });

// ---------- 起動 ----------
async function init() {
  const vendor = await fetch('vendor/manifest.json').then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const remoteFonts = loadFonts(vendor);
  recognizeImpl = createRecognizer({
    getMode: () => settings.engine,
    vendor,
    onEngine: (name) => setStatus(`認識: ${name}`),
  });

  const info = [];
  info.push(vendor?.tesseract ? 'オフライン認識: 準備済み' : 'オフライン認識: 未準備（vendor ファイルなし）');
  if (remoteFonts.length) info.push('フォントはネットから読み込み中（オフライン時は表示されない場合あり）');
  info.push(`クラウド: ${cloudReady() ? '接続済み' : '未設定（端末内のみ）'}`);
  $('#engine-info').textContent = info.join(' / ');

  canvas.dataset.tool = tool;
  const notes = await store.list();
  setNote(notes[0] ?? blankNote());
  requestPersist();

  const secure = location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname);
  if ('serviceWorker' in navigator && secure) {
    navigator.serviceWorker.register('sw.js').catch((e) => console.warn('SW 登録失敗', e));
  }
}

init();
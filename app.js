'use strict';

/* ===================== 保存データ ===================== */

const STORE_KEY = 'yomiage.articles.v1';
const SETTINGS_KEY = 'yomiage.settings.v1';
const RATES = [0.8, 1.0, 1.2, 1.5, 1.8, 2.0];

let articles = loadJSON(STORE_KEY, []);
let settings = Object.assign(
  { rate: 1.0, voiceURI: '', autoNext: true, proxy: '' },
  loadJSON(SETTINGS_KEY, {})
);

function loadJSON(key, fallback) {
  try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
}
function saveArticles() { localStorage.setItem(STORE_KEY, JSON.stringify(articles)); }
function saveSettings() { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }
function findArticle(id) { return articles.find(a => a.id === id); }

/* ===================== 記事の取得 ===================== */

function normalizeUrl(u) {
  try {
    const url = new URL(u);
    url.hash = '';
    url.search = '';
    return url.toString().replace(/\/$/, '');
  } catch { return u; }
}

function findUrlIn(text) {
  if (!text) return null;
  const m = String(text).match(/https?:\/\/[^\s「」『』（）()<>"']+/);
  return m ? m[0] : null;
}

// note の記事URL https://note.com/ユーザー/n/n1234abcd から記事キーを取り出す
function noteKeyOf(url) {
  const m = url.match(/\/n\/(n[0-9a-z]+)/i);
  return m ? m[1] : null;
}

// 本文を取りに行く方法を、上から順番に試す
function fetchPlans(url) {
  const key = noteKeyOf(url);
  const api = key ? 'https://note.com/api/v3/notes/' + key : null;
  const enc = encodeURIComponent;
  const plans = [];
  if (settings.proxy) {
    const base = settings.proxy.replace(/\/$/, '') + '/?url=';
    if (api) plans.push({ name: '自分のサーバー', url: base + enc(api), parse: parseNoteApi });
    plans.push({ name: '自分のサーバー(ページ)', url: base + enc(url), parse: parseHtmlPage });
  }
  if (api) plans.push({ name: '直接', url: api, parse: parseNoteApi });
  plans.push({
    name: 'Jina',
    url: 'https://r.jina.ai/' + url,
    headers: { 'X-Target-Selector': '.note-common-styles__textnote-body' },
    parse: parseJina,
  });
  plans.push({ name: 'Jina(全体)', url: 'https://r.jina.ai/' + url, parse: parseJina });
  if (api) {
    plans.push({ name: 'allorigins', url: 'https://api.allorigins.win/raw?url=' + enc(api), parse: parseNoteApi });
    plans.push({ name: 'codetabs', url: 'https://api.codetabs.com/v1/proxy/?quest=' + enc(api), parse: parseNoteApi });
  }
  plans.push({ name: 'allorigins(ページ)', url: 'https://api.allorigins.win/raw?url=' + enc(url), parse: parseHtmlPage });
  return plans;
}

async function fetchText(url, headers = {}, ms = 12000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal, credentials: 'omit', headers });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    return await res.text();
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('時間切れ');
    if (e instanceof TypeError) throw new Error('接続できない');
    throw e;
  } finally { clearTimeout(timer); }
}

async function fetchArticle(url) {
  const log = [];
  for (const p of fetchPlans(url)) {
    try {
      const raw = await fetchText(p.url, p.headers);
      const parsed = p.parse(raw);
      if (parsed && parsed.text && parsed.text.length > 20) return parsed;
      log.push(p.name + ': 本文が見つからない');
    } catch (e) {
      log.push(p.name + ': ' + (e.message || e));
    }
  }
  const err = new Error('本文を取得できませんでした');
  err.log = log;
  throw err;
}

// Jina Reader の結果（Title: … / Markdown Content: …）から本文を取り出す
function parseJina(raw) {
  const title = (raw.match(/^Title:\s*(.*)$/m) || [])[1] || '';
  const i = raw.indexOf('Markdown Content:');
  let md = i >= 0 ? raw.slice(i + 'Markdown Content:'.length) : raw;
  md = md
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')          // 画像
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')       // リンクは文字だけ残す
    .replace(/^\s*(#{1,6}|[-*+]|>|\d+\.)\s+/gm, '') // 見出し・箇条書き・引用の記号
    .replace(/[*_`~]{1,3}/g, '')
    .replace(/^\s*https?:\/\/\S+\s*$/gm, '')
    .replace(/^[=\-]{3,}\s*$/gm, '');
  const text = md.split('\n').map(s => s.trim()).filter(Boolean).join('\n');
  const t = title.replace(/[｜|]\s*note\s*$/i, '').trim();
  const cut = t.lastIndexOf('｜');
  return cut > 0
    ? { title: t.slice(0, cut).trim(), author: t.slice(cut + 1).trim(), text }
    : { title: t, author: '', text };
}

function parseNoteApi(raw) {
  const d = JSON.parse(raw).data;
  if (!d) return null;
  return {
    title: d.name || '',
    author: (d.user && (d.user.nickname || d.user.urlname)) || '',
    text: htmlToText(d.body || ''),
  };
}

function parseHtmlPage(raw) {
  const doc = new DOMParser().parseFromString(raw, 'text/html');
  const meta = sel => doc.querySelector(sel)?.getAttribute('content') || '';
  const bodyEl =
    doc.querySelector('.note-common-styles__textnote-body') ||
    doc.querySelector('[data-name="body"]') ||
    doc.querySelector('article');
  if (!bodyEl) return null;
  return {
    title: meta('meta[property="og:title"]') || doc.title || '',
    author: meta('meta[name="author"]') || '',
    text: htmlToText(bodyEl.innerHTML),
  };
}

const BLOCKS = 'p,h1,h2,h3,h4,h5,li,blockquote,pre,figcaption';

function htmlToText(html) {
  const doc = new DOMParser().parseFromString('<div id="r">' + html + '</div>', 'text/html');
  const root = doc.getElementById('r');
  root.querySelectorAll('script,style,img,iframe,svg,button').forEach(el => el.remove());
  root.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
  const blocks = [...root.querySelectorAll(BLOCKS)].filter(el => !el.querySelector(BLOCKS));
  const text = blocks.length
    ? blocks.map(el => el.textContent.trim()).filter(Boolean).join('\n')
    : root.textContent;
  return text.replace(/[ \t　]+/g, ' ').replace(/\n{2,}/g, '\n').trim();
}

/* ===================== 記事の追加 ===================== */

async function addArticle(rawUrl) {
  const url = normalizeUrl(rawUrl);
  const existing = articles.find(a => a.url === url);
  if (existing) {
    toast('この記事はもう入っています');
    if (existing.status === 'error') loadArticle(existing);
    return;
  }
  const a = {
    id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    url, title: url, author: '', text: '',
    position: 0, done: false, status: 'loading', addedAt: Date.now(),
  };
  articles.unshift(a);
  saveArticles();
  render();
  await loadArticle(a);
}

async function loadArticle(a) {
  a.status = 'loading';
  render();
  try {
    const r = await fetchArticle(a.url);
    Object.assign(a, { title: r.title || a.title, author: r.author, text: r.text, status: 'ready', position: 0 });
    toast('追加しました：' + a.title.slice(0, 30));
  } catch (e) {
    a.status = 'error';
    a.errorLog = e.log || [String(e.message || e)];
    toast('本文を取れませんでした。「本文を貼る」で追加できます');
  }
  saveArticles();
  render();
}

/* ===================== 読み上げ ===================== */

const synth = window.speechSynthesis;
const player = { id: null, chunks: [], index: 0, playing: false, token: 0, utter: null };
let wakeLock = null;

function makeChunks(a) {
  const head = [a.title + '。'];
  if (a.author) head.push(a.author + 'さんの記事です。');
  const sentences = a.text
    .split(/\n+|(?<=[。！？!?])(?![」』）)。！？!?])/)
    .map(s => s.trim())
    .filter(s => s && /[^\s\p{P}]/u.test(s));
  const out = [];
  for (let s of sentences) {
    while (s.length > 180) {
      let cut = s.lastIndexOf('、', 180);
      if (cut < 40) cut = 180;
      out.push(s.slice(0, cut + 1));
      s = s.slice(cut + 1);
    }
    if (s) out.push(s);
  }
  return head.concat(out);
}

function pickVoice() {
  const voices = synth.getVoices();
  return voices.find(v => v.voiceURI === settings.voiceURI) ||
    voices.find(v => /ja[-_]JP/i.test(v.lang)) || null;
}

function startArticle(id, fromStart = false) {
  const a = findArticle(id);
  if (!a || a.status !== 'ready') return;
  player.id = id;
  player.chunks = makeChunks(a);
  if (fromStart || a.done || a.position >= player.chunks.length) {
    a.position = 0;
    a.done = false;
  }
  player.index = a.position;
  player.playing = true;
  speakCurrent();
  keepScreenOn(true);
  render();
}

function speakCurrent() {
  const token = ++player.token;
  if (player.index >= player.chunks.length) { finishArticle(); return; }

  const u = new SpeechSynthesisUtterance(player.chunks[player.index]);
  u.lang = 'ja-JP';
  u.rate = settings.rate;
  const v = pickVoice();
  if (v) u.voice = v;
  u.onend = () => {
    if (token !== player.token || !player.playing) return;
    player.index++;
    savePosition();
    speakCurrent();
  };
  u.onerror = e => {
    if (token !== player.token || !player.playing) return;
    if (e.error === 'interrupted' || e.error === 'canceled') return;
    player.index++;
    speakCurrent();
  };
  player.utter = u; // 参照を持っておかないと onend が呼ばれないことがある

  if (synth.speaking || synth.pending) {
    synth.cancel();
    setTimeout(() => { if (token === player.token) synth.speak(u); }, 120);
  } else {
    synth.speak(u);
  }
  renderPlayer();
}

function savePosition() {
  const a = findArticle(player.id);
  if (!a) return;
  a.position = Math.min(player.index, player.chunks.length);
  saveArticles();
  renderPlayer();
  updateItemProgress(a);
}

function finishArticle() {
  const a = findArticle(player.id);
  if (a) { a.done = true; a.position = 0; saveArticles(); }
  const next = settings.autoNext && nextUnread(player.id);
  if (next) {
    startArticle(next.id);
  } else {
    stop();
    toast('聞き終わりました');
  }
}

// リストの下（古い方）から順に聞いていく
function nextUnread(afterId) {
  const queue = articles.filter(a => a.status === 'ready' && !a.done && a.id !== afterId);
  return queue[queue.length - 1] || null;
}

function pause() {
  player.playing = false;
  player.token++;
  synth.cancel();
  keepScreenOn(false);
  render();
}

function resume() {
  if (!player.id) return;
  player.playing = true;
  speakCurrent();
  keepScreenOn(true);
  render();
}

function stop() {
  pause();
  player.id = null;
  render();
}

function skip(delta) {
  if (!player.id) return;
  player.index = Math.max(0, Math.min(player.chunks.length - 1, player.index + delta));
  savePosition();
  if (player.playing) speakCurrent(); else renderPlayer();
}

async function keepScreenOn(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch { /* 対応していない端末では何もしない */ }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && player.playing) keepScreenOn(true);
});

/* ===================== 画面 ===================== */

const $ = id => document.getElementById(id);
let openMenuId = null;

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function progressOf(a) {
  if (a.done) return 100;
  if (!a.text) return 0;
  const total = makeChunks(a).length;
  return Math.round((a.position / total) * 100);
}

function render() {
  const list = $('list');
  $('empty').hidden = articles.length > 0;
  list.innerHTML = articles.map(a => {
    const isCurrent = a.id === player.id;
    const icon = isCurrent && player.playing ? '⏸' : '▶';
    const pct = progressOf(a);
    let meta;
    if (a.status === 'loading') meta = '本文を読み込み中…';
    else if (a.status === 'error') meta = '<span class="err">本文を取得できませんでした</span>' +
      (openMenuId === a.id && a.errorLog ? '<div class="errlog">' + a.errorLog.map(esc).join('<br>') + '</div>' : '');
    else meta = [a.author, a.done ? '聞き終わり' : pct > 0 ? `${pct}% まで聞いた` : '未読', `約${Math.max(1, Math.round(a.text.length / 350))}分`]
      .filter(Boolean).map(esc).join(' ・ ');
    const actions = openMenuId === a.id ? `
      <div class="actions">
        ${a.status === 'ready' ? '<button data-act="restart">最初から</button>' : ''}
        <button data-act="toggleDone">${a.done ? '未読に戻す' : '聞いたことにする'}</button>
        <button data-act="reload">読み込み直す</button>
        <button data-act="paste">本文を貼る</button>
        <button data-act="open">記事を開く</button>
        <button data-act="delete" class="danger">削除</button>
      </div>` : '';
    return `
      <li class="item ${isCurrent ? 'current' : ''} ${a.done ? 'done' : ''}" data-id="${a.id}">
        <button class="play" data-act="play" ${a.status !== 'ready' ? 'disabled' : ''} aria-label="再生">${icon}</button>
        <div class="body">
          <div class="title">${esc(a.title)}</div>
          <div class="meta">${meta}</div>
          ${pct > 0 && !a.done ? `<div class="mini-bar"><div style="width:${pct}%"></div></div>` : ''}
          ${actions}
        </div>
        <button class="more" data-act="menu" aria-label="メニュー">⋮</button>
      </li>`;
  }).join('');

  $('playAllBtn').disabled = !nextUnread(null) && !player.id;
  $('playAllBtn').textContent = player.playing ? '⏸ 一時停止' : player.id ? '▶ 続きを聞く' : '▶ 未読をまとめて聞く';
  renderPlayer();
}

function updateItemProgress(a) {
  const li = document.querySelector(`.item[data-id="${a.id}"] .mini-bar div`);
  if (li) li.style.width = progressOf(a) + '%';
}

function renderPlayer() {
  const a = findArticle(player.id);
  $('player').hidden = !a;
  if (!a) return;
  $('nowTitle').textContent = a.title;
  $('nowSentence').textContent = player.chunks[player.index] || '';
  $('nowBar').style.width = (player.chunks.length ? (player.index / player.chunks.length) * 100 : 0) + '%';
  $('toggleBtn').textContent = player.playing ? '⏸' : '▶';
  $('rateBtn').textContent = settings.rate.toFixed(1) + 'x';
}

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2800);
}

/* ===================== 操作 ===================== */

$('list').addEventListener('click', e => {
  const btn = e.target.closest('[data-act]');
  const li = e.target.closest('.item');
  if (!li) return;
  const a = findArticle(li.dataset.id);
  if (!a) return;
  const act = btn ? btn.dataset.act : 'menu';

  switch (act) {
    case 'play':
      if (player.id === a.id) player.playing ? pause() : resume();
      else startArticle(a.id);
      break;
    case 'menu':
      openMenuId = openMenuId === a.id ? null : a.id;
      render();
      break;
    case 'restart':
      startArticle(a.id, true);
      break;
    case 'toggleDone':
      a.done = !a.done; a.position = 0; saveArticles(); render();
      break;
    case 'reload':
      loadArticle(a);
      break;
    case 'paste':
      openPaste(a);
      break;
    case 'open':
      window.open(a.url, '_blank');
      break;
    case 'delete':
      if (!confirm('「' + a.title.slice(0, 40) + '」を削除しますか？')) return;
      if (player.id === a.id) stop();
      articles = articles.filter(x => x.id !== a.id);
      saveArticles(); render();
      break;
  }
});

$('playAllBtn').addEventListener('click', () => {
  if (player.playing) return pause();
  if (player.id) return resume();
  const next = nextUnread(null);
  if (next) startArticle(next.id);
});

$('toggleBtn').addEventListener('click', () => (player.playing ? pause() : resume()));
$('backBtn').addEventListener('click', () => skip(-3));
$('fwdBtn').addEventListener('click', () => skip(3));
$('rateBtn').addEventListener('click', () => {
  const i = RATES.indexOf(settings.rate);
  settings.rate = RATES[(i + 1) % RATES.length];
  saveSettings();
  if (player.playing) speakCurrent(); else renderPlayer();
});

$('addForm').addEventListener('submit', e => {
  e.preventDefault();
  const url = findUrlIn($('urlInput').value);
  if (!url) { toast('URLを入れてください'); return; }
  $('urlInput').value = '';
  addArticle(url);
});

// 貼り付けダイアログ
let pasteTarget = null;
function openPaste(a) {
  pasteTarget = a;
  $('pasteText').value = a.text || '';
  $('pasteDlg').showModal();
}
$('pasteDlg').addEventListener('close', () => {
  if ($('pasteDlg').returnValue !== 'save' || !pasteTarget) return;
  const text = $('pasteText').value.trim();
  if (!text) return;
  Object.assign(pasteTarget, { text, status: 'ready', position: 0, done: false });
  if (pasteTarget.title === pasteTarget.url) pasteTarget.title = text.split('\n')[0].slice(0, 60);
  saveArticles(); render();
  toast('本文を保存しました');
});

// 設定ダイアログ
function fillVoices() {
  const voices = synth.getVoices().filter(v => /^ja/i.test(v.lang));
  const sel = $('voiceSel');
  sel.innerHTML = '<option value="">自動（日本語）</option>' +
    voices.map(v => `<option value="${esc(v.voiceURI)}">${esc(v.name)}</option>`).join('');
  sel.value = settings.voiceURI;
}
synth.addEventListener?.('voiceschanged', fillVoices);

$('settingsBtn').addEventListener('click', () => {
  fillVoices();
  $('autoNextChk').checked = settings.autoNext;
  $('proxyInput').value = settings.proxy;
  $('settingsDlg').showModal();
});
$('voiceSel').addEventListener('change', e => { settings.voiceURI = e.target.value; saveSettings(); });
$('autoNextChk').addEventListener('change', e => { settings.autoNext = e.target.checked; saveSettings(); });
$('proxyInput').addEventListener('change', e => { settings.proxy = e.target.value.trim(); saveSettings(); });
$('testVoiceBtn').addEventListener('click', () => {
  synth.cancel();
  const u = new SpeechSynthesisUtterance('こんにちは。この声で記事を読み上げます。');
  u.lang = 'ja-JP'; u.rate = settings.rate;
  const v = pickVoice(); if (v) u.voice = v;
  synth.speak(u);
});
$('clearDoneBtn').addEventListener('click', () => {
  const n = articles.filter(a => a.done).length;
  if (!n) { toast('聞き終わった記事はありません'); return; }
  if (!confirm(`聞き終わった記事 ${n} 件を削除しますか？`)) return;
  if (player.id && findArticle(player.id)?.done) stop();
  articles = articles.filter(a => !a.done);
  saveArticles(); render();
});

/* ===================== 共有メニューから来たとき ===================== */

function handleShare() {
  const q = new URLSearchParams(location.search);
  if (!q.has('url') && !q.has('text') && !q.has('title')) return;
  const url = findUrlIn(q.get('url')) || findUrlIn(q.get('text')) || findUrlIn(q.get('title'));
  history.replaceState(null, '', location.pathname);
  if (url) addArticle(url);
  else toast('共有された内容にURLが見つかりませんでした');
}

// 前回読み込み中のまま閉じた記事は、もう一度読み込む
articles.filter(a => a.status === 'loading').forEach(a => loadArticle(a));

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
if (!('speechSynthesis' in window)) {
  toast('このブラウザは読み上げに対応していません');
}

render();
handleShare();

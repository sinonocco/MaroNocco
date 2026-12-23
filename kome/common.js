/*!
  Copyright (c) 2026 moo6gg. All Rights Reserved.
  Special thanks Sinonocco.
  Free for personal and commercial use.
  Unauthorized redistribution and resale are prohibited,
  except as permitted by the GitHub Terms of Service.
  Provided "AS IS" without warranty.
*/
'use strict';
/* =========================================================
 * コメのっこ 共通処理（ドックと配信画面の両方で使う）
 *
 * 演出の足し方（ドックと配信画面のURLは増えない）
 *  1. 下の KOME_FX に1行足す → ドックにボタン・表示中の枠・履歴のボタンが自動で出る
 *  2. fx/<id>.js を作り、komeStage.<id> = { apply(設定), show(コメント または null) } を登録する
 *  3. 設定があれば、dock.html に data-fx="<id>" の details を足す（入力の data-key が設定の名前になる）
 *
 *  - 通信は BroadcastChannel。マロのっことは別の名前なので混ざらない
 *  - コメントの中身は parts（文字と絵文字画像の並び）で持つ。HTMLのままは扱わない
 * ========================================================= */
const KOME = {
  VERSION: '1.0.0',
  CH: 'kome-nokko-v1',
  SETTINGS_KEY: 'kome-nokko-settings',
  HISTORY_KEY: 'kome-nokko-history',
  LIVE_KEY: 'kome-nokko-live',
  HISTORY_MAX: 50,
};

/* 演出の一覧。hideSec（自動で消すまでの秒数、0 = 外すまで）は全部の演出で共通に使える */
const KOME_FX = {
  sarashi: { label: '晒し上', emoji: '📍', defaults: {
    pos: 'top-left',     // top|bottom - left|center|right
    size: 4,             // 文字の大きさ（画面の短い辺に対する%）
    width: 45,           // 幅の上限（画面の幅に対する%）
    theme: 'dark',       // dark | light | pink
    showName: true,
    showIcon: true,
    hideSec: 0,
  } },
};
/** 保存した設定に、足りない分の初期値を補う（あとから足した演出や設定も初期値で動く） */
function komeSettings(saved) {
  const s = { instant: false, ...(saved || {}) };       // instant: 貼り付けたらすぐ出す
  for (const id in KOME_FX) s[id] = { ...KOME_FX[id].defaults, ...(s[id] || {}) };
  return s;
}

function komeLoad(store, key, fallback) {
  try { const v = JSON.parse(store.getItem(key)); return v == null ? fallback : v; } catch (e) { return fallback; }
}
function komeSave(store, key, v) {
  try { store.setItem(key, JSON.stringify(v)); } catch (e) {}
}

/* 表示してよい画像は、YouTubeのアイコンと絵文字の置き場所だけ */
const KOME_IMG_HOSTS = ['ggpht.com', 'googleusercontent.com', 'gstatic.com', 'youtube.com', 'ytimg.com'];
function komeImgUrl(src) {
  try {
    const u = new URL(src);
    if (u.protocol === 'https:' && KOME_IMG_HOSTS.some(h => u.hostname === h || u.hostname.endsWith('.' + h))) return u.href;
  } catch (e) {}
  return '';
}

/** parts を要素の中に描く（ドックとプレビューと配信画面で共通） */
function komeRender(el, parts) {
  el.replaceChildren(...parts.map(p => {
    if (!p.img) return document.createTextNode(p.t);
    const im = document.createElement('img');
    im.className = 'emoji'; im.referrerPolicy = 'no-referrer';
    im.alt = p.alt || ''; im.src = p.img;
    return im;
  }));
}

/** 要素の中身を parts にする（許可した画像以外は alt の文字に置きかえる） */
function komeParts(root) {
  const out = [];
  const text = t => {
    if (!t) return;
    const last = out[out.length - 1];
    if (last && !last.img) last.t += t; else out.push({ t });
  };
  const walk = n => {
    if (n.nodeType === 3) return text(n.data.replace(/[\u200b\u200e\u200f\ufeff]/g, '').replace(/\u00a0/g, ' '));
    if (n.nodeType !== 1 || /^(STYLE|SCRIPT|TEMPLATE|META|TITLE)$/.test(n.tagName)) return;
    if (n.tagName === 'BR') return text('\n');
    if (n.tagName === 'IMG') {
      const img = komeImgUrl(n.getAttribute('src') || ''), alt = n.getAttribute('alt') || '';
      if (img) out.push({ img, alt }); else text(alt);
      return;
    }
    if (/^(DIV|P)$/.test(n.tagName) && out.length) text('\n');
    n.childNodes.forEach(walk);
  };
  root.childNodes.forEach(walk);
  if (out.length && !out[0].img) out[0].t = out[0].t.trimStart();
  if (out.length && !out[out.length - 1].img) out[out.length - 1].t = out[out.length - 1].t.trimEnd();
  return out.filter(p => p.img || p.t);
}
const komeText = parts => parts.map(p => p.img ? p.alt : p.t).join('');

/* 「20:15」「8:15 PM」「午後8:15」 */
const KOME_TIME = /^(?:午前|午後)?\s*\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?(?=\s|$|@)\s*/i;

/** 文字だけのコピーを、名前と本文に分ける */
function komeParseText(raw) {
  const lines = raw.replace(/[\u200b\u200e\u200f\ufeff]/g, '').replace(/\u00a0/g, ' ')
    .split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  if (lines.length) { lines[0] = lines[0].replace(KOME_TIME, ''); if (!lines[0]) lines.shift(); }
  if (!lines.length) return null;
  let name = '';
  const m = lines[0].match(/^(@\S+)\s*(.*)$/);
  if (m) { name = m[1]; lines[0] = m[2]; }
  else if (lines.length > 1) name = lines.shift();      // YouTubeのコメントは1行なので、2行以上なら1行目は名前
  const body = lines.filter(Boolean).join('\n');
  return { name, icon: '', amount: '', parts: body ? [{ t: body }] : [] };
}

/** 貼り付け・ドロップされたデータを読む。YouTubeのHTMLなら名前・アイコン・絵文字も取り出す */
function komeParse(html, plain) {
  if (html) {
    // DOMParser で作った文書ではスクリプトも画像の読み込みも動かない
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const msgs = doc.querySelectorAll('#message');
    const msg = [...msgs].find(m => komeParts(m).length);
    if (msg) {
      const box = msg.closest('yt-live-chat-text-message-renderer, yt-live-chat-paid-message-renderer, yt-live-chat-membership-item-renderer') || (msgs.length === 1 ? doc.body : msg.parentElement);
      const nameEl = box.querySelector('#author-name');
      if (nameEl) nameEl.querySelectorAll('#chip-badges').forEach(e => e.remove());
      const iconEl = box.querySelector('#author-photo img');
      const amount = box.querySelector('#purchase-amount, #purchase-amount-chip');
      return {
        name: nameEl ? komeText(komeParts(nameEl)) : '',
        icon: iconEl ? komeImgUrl(iconEl.getAttribute('src') || '') : '',
        amount: amount ? amount.textContent.trim() : '',
        parts: komeParts(msg),
        many: msgs.length > 1,
      };
    }
    // 本文の一部だけを選んだとき：絵文字があれば残す
    if (!doc.querySelector('#author-name') && [...doc.images].some(i => komeImgUrl(i.getAttribute('src') || ''))) {
      const parts = komeParts(doc.body);
      if (parts.length) return { name: '', icon: '', amount: '', parts };
    }
  }
  return plain ? komeParseText(plain) : null;
}

/*!
  Copyright (c) 2026 moo6gg. All Rights Reserved.
  Special thanks Sinonocco.
  Free for personal and commercial use.
  Unauthorized redistribution and resale are prohibited,
  except as permitted by the GitHub Terms of Service.
  Provided "AS IS" without warranty.
*/
'use strict';
/* 📍 晒し上：コメントを配信画面に出したままにする */
(() => {
const root = document.createElement('div');
root.id = 'sarashi';
root.innerHTML = `
<style>
  #sarashi { position: fixed; inset: 0; padding: 3vmin; box-sizing: border-box; display: flex; }
  #sarashi[data-pos^=top] { align-items: flex-start; }
  #sarashi[data-pos^=bottom] { align-items: flex-end; }
  #sarashi[data-pos$=left] { justify-content: flex-start; }
  #sarashi[data-pos$=center] { justify-content: center; }
  #sarashi[data-pos$=right] { justify-content: flex-end; }

  #sarashi .card {
    --bg: #1b1c26ee; --fg: #fff; --name: #ffd76a; --edge: #ffd76a;
    position: relative; box-sizing: border-box; max-width: var(--w); padding: .7em .95em .75em; border-radius: .7em;
    background: var(--bg); color: var(--fg); border: .1em solid var(--edge); box-shadow: 0 .2em .8em #0007;
    font: 700 var(--fs)/1.4 "Hiragino Maru Gothic ProN", "BIZ UDPGothic", "Yu Gothic UI", Meiryo, sans-serif;
    opacity: 0; visibility: hidden;
  }
  #sarashi .card[data-theme=light] { --bg: #fffffff2; --fg: #22232e; --name: #b4560b; --edge: #f2a33a; }
  #sarashi .card[data-theme=pink]  { --bg: #fff0f6f5; --fg: #4a2135; --name: #c92f70; --edge: #ff8fb7; }
  #sarashi .card.on { opacity: 1; visibility: visible; animation: sarashi-in .5s cubic-bezier(.2, 1.5, .4, 1); }
  #sarashi .card.out { visibility: visible; animation: sarashi-out .25s ease-in forwards; }
  @keyframes sarashi-in { from { opacity: 0; transform: translateY(var(--from)) scale(.85); } }
  @keyframes sarashi-out { from { opacity: 1; } to { opacity: 0; transform: scale(.92); } }

  #sarashi .head { display: flex; align-items: center; gap: .45em; font-size: .72em; color: var(--name); margin-bottom: .2em; }
  #sarashi .head svg { width: 1.15em; height: 1.15em; flex: none; fill: currentColor; }
  #sarashi .icon { width: 1.7em; height: 1.7em; border-radius: 50%; flex: none; object-fit: cover; }
  #sarashi .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  #sarashi .amount { flex: none; padding: 0 .5em; border-radius: 1em; background: var(--name); color: #fff; }
  #sarashi .card[data-theme=dark] .amount { color: #1b1c26; }
  #sarashi .body { white-space: pre-wrap; overflow-wrap: anywhere; }
  #sarashi .body .emoji { height: 1.35em; width: auto; vertical-align: -.3em; margin: 0 .05em; }
</style>
<div class="card">
  <div class="head">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2a5.5 5.5 0 0 1 1.2 10.9L12 22l-1.2-9.1A5.5 5.5 0 0 1 12 2z"/></svg>
    <img class="icon" alt="" referrerpolicy="no-referrer" hidden><span class="name"></span><span class="amount" hidden></span>
  </div>
  <div class="body"></div>
</div>`;
document.body.append(root);
const q = s => root.querySelector(s);
const card = q('.card');
let cur = null, settings = KOME_FX.sarashi.defaults, swap = 0;

q('.icon').onerror = () => { q('.icon').hidden = true; };

function apply(s) {
  settings = s;
  root.dataset.pos = settings.pos;
  card.dataset.theme = settings.theme;
  card.style.setProperty('--fs', settings.size + 'vmin');
  card.style.setProperty('--w', settings.width + 'vw');
  card.style.setProperty('--from', settings.pos.startsWith('top') ? '-1.5em' : '1.5em');
  if (cur) fillHead();
}
function fillHead() {
  q('.name').textContent = settings.showName && cur.name ? cur.name : KOME_FX.sarashi.label;
  const icon = settings.showIcon && settings.showName ? komeImgUrl(cur.icon) : '';
  q('.icon').hidden = !icon;
  if (icon && q('.icon').src !== icon) q('.icon').src = icon;
  q('.amount').hidden = !cur.amount;
  q('.amount').textContent = cur.amount || '';
}
function enter(c) {
  cur = c;
  fillHead();
  komeRender(q('.body'), c.parts);
  card.classList.remove('out');
  card.classList.add('on');
}
/** c（コメント）を出す。null なら消す。同じコメントなら何もしない（アニメをやり直さない） */
function show(c) {
  if ((c && c.key) === (cur && cur.key)) return;
  clearTimeout(swap);
  const wasOn = card.classList.contains('on') || card.classList.contains('out');
  card.classList.remove('on');
  cur = c;
  if (wasOn) card.classList.add('out');
  if (!wasOn) { if (c) enter(c); return; }
  swap = setTimeout(() => { card.classList.remove('out'); if (c) enter(c); }, 250);
}

komeStage.sarashi = { apply, show };
})();

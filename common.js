/*!
 * Copyright (c) 2026 moo6gg. All Rights Reserved.
 * Special thanks Sinonocco.
 * Free for personal and commercial use.
 * Unauthorized redistribution and resale are prohibited,
 * except as permitted by the GitHub Terms of Service.
 * Provided "AS IS" without warranty.
 */
/* =========================================================
 * マロのっこ 共通処理
 *  - ドック ⇔ 配信画面 の通信（BroadcastChannel）
 *  - 画像・効果音ファイルの保存（IndexedDB / OBS内だけに保存）
 *  - 効果音（Web Audio でプログラム生成 / 音声ファイル差し替え）
 * ========================================================= */

const MARO = {
  NAME: 'マロのっこ',
  // バージョン番号（ドックの名前の後ろに表示）。直したらここを変える
  //   1つ目：大きな作り直しや公開　2つ目：機能・見た目の追加や変更　3つ目：不具合の修正・小さな調整
  VERSION: '1.11.1',
  // 保存場所・通信の名前は前の版と同じ（登録済みの画像や設定をそのまま使うため）
  CH: 'maro-fx-v1',
  DB: 'maro-fx',
  DBV: 1,
  SETTINGS_KEY: 'maro-fx-settings',
};

/* エフェクトの種類（dur = 標準の長さ・秒） */
const EFFECTS = {
  burn:  { label: '燃やす',     emoji: '🔥', key: '1', dur: 2.8 },
  shine: { label: 'ひかりマロ', emoji: '✨', key: '2', dur: 3.2 },
  poof:  { label: 'ボン',       emoji: '💨', key: '3', dur: 1.2 },
};

/* 強制タイマーで使うエフェクト（ボタンには出さない。効果音の設定には出す） */
const TIMER_FX = {
  crash: { label: 'クラッシュ', emoji: '💥', dur: 2.4 },
};
/* 効果音の設定に並べる音（エフェクトの音＋クラッシュの音） */
const SOUND_KINDS = { ...EFFECTS, ...TIMER_FX };
function maroFx(kind) { return EFFECTS[kind] || TIMER_FX[kind] || null; }

const DEFAULT_SETTINGS = {
  widthPct: 100,         // ヨコの大きさ（画面の幅に対する%）
  position: 'center',   // center | top | bottom（画面に収まるマロの縦の位置）
  pvHeight: 190,        // ドックのプレビューの高さ(px)
  v: 3,                 // 設定の版
  speed: 1.0,           // エフェクトの速さ（大きいほど速い）
  shadow: true,         // 画像の影
  nokko: true,          // 配信のマロの右下にしののっこを表示
  volume: 0.8,          // 全体音量
  vol_burn: 1.0, vol_shine: 1.0, vol_poof: 1.0, vol_crash: 1.0,
  snd_burn: 'synth', snd_shine: 'synth', snd_poof: 'synth', snd_crash: 'synth', // synth | file
  autoNext: true,       // エフェクト後に次の未使用を自動選択
};

/* ---------------- バージョンの自動そろえ ----------------
 * ドックと配信画面は、送るメッセージに自分のバージョン番号を付けている。
 * 相手のほうが新しかったら、自分は古いファイルを覚えたままなので、
 * キャッシュを捨てて読み込み直す（OBSのブラウザソースが古い common.js を使い続けるのを防ぐ） */
function maroCompareVer(a, b) {
  const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; }
  return 0;
}
async function maroCheckVersion(otherVer) {
  if (!otherVer || maroCompareVer(otherVer, MARO.VERSION) <= 0) return;   // 相手が同じか古い → 何もしない
  const key = 'maro-fx-reloaded-' + otherVer;
  try { if (sessionStorage.getItem(key)) return; sessionStorage.setItem(key, '1'); } catch (e) { return; }   // 1回だけ
  console.log('[マロのっこ] 新しい版 ' + otherVer + ' に読み込み直します（今は ' + MARO.VERSION + '）');
  const page = location.pathname.split('/').pop() || 'index.html';
  try { await Promise.all(['common.js', page].map(u => fetch(u, { cache: 'reload' }))); } catch (e) {}
  location.reload();
}

/* ---------------- IndexedDB ---------------- */
function maroOpenDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(MARO.DB, MARO.DBV);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('images')) db.createObjectStore('images', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('sounds')) db.createObjectStore('sounds', { keyPath: 'kind' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function maroTx(db, store, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const st = tx.objectStore(store);
    let result;
    const r = fn(st);
    if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
    tx.oncomplete = () => resolve(result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}
const maroDB = {
  getAll: (db, s) => maroTx(db, s, 'readonly', st => st.getAll()),
  put:    (db, s, v) => maroTx(db, s, 'readwrite', st => st.put(v)),
  del:    (db, s, k) => maroTx(db, s, 'readwrite', st => st.delete(k)),
  clear:  (db, s) => maroTx(db, s, 'readwrite', st => st.clear()),
};

/* ---------------- 設定 ---------------- */
function maroLoadSettings() {
  try {
    const raw = localStorage.getItem(MARO.SETTINGS_KEY);
    const saved = raw ? JSON.parse(raw) : null;
    const s = { ...DEFAULT_SETTINGS, ...(saved || {}) };
    // 版3：プレビューの高さを2/3に。「高さの上限」「スクロールバー」は廃止
    if (saved && !(saved.v >= 3)) {
      if (saved.pvHeight) s.pvHeight = Math.max(100, Math.round(saved.pvHeight * 2 / 3 / 10) * 10);
      delete s.maxHeightPct; delete s.scrollbar;
      s.v = 3;
      maroSaveSettings(s);
    }
    // 前の版の「表示エリア：右半分／左半分」は廃止。見た目の大きさが変わらないよう幅を画面全体の割合に直す
    if ('area' in s) {
      if (s.area !== 'full') s.widthPct = Math.max(10, Math.round(s.widthPct * 0.48));
      delete s.area;
      maroSaveSettings(s);
    }
    return s;
  } catch (e) { return { ...DEFAULT_SETTINGS }; }
}
function maroSaveSettings(s) {
  try { localStorage.setItem(MARO.SETTINGS_KEY, JSON.stringify(s)); } catch (e) {}
}

/* ---------------- ノックカウンター（マロ企画配信） ----------------
 * アイデア提供：Wazumiさん
 * マロが「済」になった瞬間に＋1する専用のカウンター。
 * 一覧の済の数とは別に数えるので、「済を未使用に戻す」「済を一覧から削除」をしても減らない。 */
const KNOCK = {
  KEY: 'maro-fx-knock',
  MAX_SHOW: 9999,      // これを超えたら「OVER」と表示（中では数え続ける）
  MAX: 99999999,
  TIMER_MIN: 5,        // 強制タイマーの秒数の範囲
  TIMER_MAX: 3600,
};
const DEFAULT_KNOCK = {
  count: 0,            // 今のカウント（〇本目）
  show: true,          // カウント用ソースに数字を出す
  goalOn: false,       // 目標を設定する
  goal: 10,            // 目標の数
  timerOn: false,      // 強制タイマーを利用する
  timerSec: 60,        // 〇〇秒ごとにクラッシュする
};
function maroNormKnock(k) {
  const s = { ...DEFAULT_KNOCK, ...(k || {}) };
  const int = (v, lo, hi, d) => { v = Math.floor(Number(v)); return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d; };
  s.count = int(s.count, 0, KNOCK.MAX, 0);
  s.goal = int(s.goal, 1, KNOCK.MAX_SHOW, DEFAULT_KNOCK.goal);
  s.timerSec = int(s.timerSec, KNOCK.TIMER_MIN, KNOCK.TIMER_MAX, DEFAULT_KNOCK.timerSec);
  s.timerOn = !!s.timerOn;
  s.show = s.show !== false;
  s.goalOn = !!s.goalOn;
  return s;
}
function maroLoadKnock() {
  try { return maroNormKnock(JSON.parse(localStorage.getItem(KNOCK.KEY) || 'null')); }
  catch (e) { return maroNormKnock(null); }
}
function maroSaveKnock(k) {
  try { localStorage.setItem(KNOCK.KEY, JSON.stringify(k)); } catch (e) {}
}

/* ---------------- 効果音 ---------------- */
class MaroSfx {
  constructor() { this.ctx = null; }

  get() {
    if (!this.ctx) {
      const C = window.AudioContext || window.webkitAudioContext;
      this.ctx = new C();
      this.master = this.ctx.createGain();
      this.master.connect(this.ctx.destination);
      this.rev = this._makeReverb(2.4);
      this.rev.connect(this.master);
      this.noise = this._makeNoise(4);
    }
    return this.ctx;
  }
  resume() { const c = this.get(); return c.state === 'suspended' ? c.resume() : Promise.resolve(); }
  get suspended() { return !this.ctx || this.ctx.state === 'suspended'; }

  async decode(blob) {
    const ab = await blob.arrayBuffer();
    return await this.get().decodeAudioData(ab);
  }

  /** kind: burn|shine|poof  opts: {volume, duration, buffer, delay} */
  play(kind, opts = {}) {
    const c = this.get();
    const { volume = 1, duration = maroFx(kind).dur, buffer = null, delay = 0 } = opts;
    const t = c.currentTime + 0.02 + delay;
    const out = c.createGain();
    out.gain.value = volume;
    out.connect(this.master);
    if (buffer) {                     // 音声ファイル（WAV/MP3など）
      const s = c.createBufferSource();
      s.buffer = buffer; s.connect(out); s.start(t);
      return;
    }
    const send = c.createGain();     // 残響へ送る量
    send.gain.value = { burn: 0.15, shine: 0.7, poof: 0.3, crash: 0.35 }[kind];
    out.connect(send); send.connect(this.rev);
    this['_' + kind](c, t, out, duration);
  }

  /* ---- 部品 ---- */
  _makeNoise(sec) {
    const c = this.ctx, len = Math.floor(c.sampleRate * sec);
    const b = c.createBuffer(1, len, c.sampleRate), d = b.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    return b;
  }
  _makeReverb(sec) {
    const c = this.ctx, len = Math.floor(c.sampleRate * sec);
    const b = c.createBuffer(2, len, c.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3);
    }
    const conv = c.createConvolver(); conv.buffer = b; return conv;
  }
  _noiseSrc(c, t, dur, offset = 0) {
    const s = c.createBufferSource();
    s.buffer = this.noise; s.loop = true;
    s.start(t, offset % 3.5); s.stop(t + dur);
    return s;
  }
  _env(g, t, pts) { // pts: [[time, value], ...] 相対時間
    g.gain.setValueAtTime(pts[0][1], t + pts[0][0]);
    for (let i = 1; i < pts.length; i++) {
      const [dt, v] = pts[i];
      g.gain.exponentialRampToValueAtTime(Math.max(v, 0.0001), t + dt);
    }
  }

  /* 🔥 燃やす：ボッ（着火）＋ ゴォー（炎）＋ パチパチ */
  _burn(c, t, out, d) {
    // 着火の低い「ボッ」
    const o = c.createOscillator(), og = c.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(110, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.45);
    this._env(og, t, [[0, 0.0001], [0.01, 0.9], [0.55, 0.0001]]);
    o.connect(og).connect(out); o.start(t); o.stop(t + 0.6);

    // 炎の「ゴォー」
    const n = this._noiseSrc(c, t, d + 0.8, Math.random() * 3);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.7;
    lp.frequency.setValueAtTime(250, t);
    lp.frequency.exponentialRampToValueAtTime(2600, t + 0.3);
    lp.frequency.exponentialRampToValueAtTime(900, t + d * 0.7);
    lp.frequency.exponentialRampToValueAtTime(300, t + d + 0.6);
    const ng = c.createGain();
    this._env(ng, t, [[0, 0.0001], [0.15, 0.55], [d * 0.75, 0.32], [d + 0.7, 0.0001]]);
    n.connect(lp).connect(ng).connect(out);

    // 「パチパチ」
    const count = Math.round(34 * d / 2.8);
    for (let i = 0; i < count; i++) {
      const ct = t + 0.12 + Math.random() * d * 0.95;
      const len = 0.004 + Math.random() * 0.018;
      const s = this._noiseSrc(c, ct, len + 0.03, Math.random() * 3);
      const hp = c.createBiquadFilter(); hp.type = 'bandpass';
      hp.frequency.value = 1500 + Math.random() * 3500; hp.Q.value = 1.2;
      const g = c.createGain();
      this._env(g, ct, [[0, 0.0001], [0.001, 0.25 + Math.random() * 0.55], [len + 0.02, 0.0001]]);
      s.connect(hp).connect(g).connect(out);
    }
  }

  /* ✨ ひかりマロ：キラリーン（上昇アルペジオ＋きらめき）＋ 昇天のチャイム */
  _shine(c, t, out, d) {
    const bell = (freq, st, vol, decay) => {
      [[1, 1], [2.76, 0.35], [5.4, 0.12]].forEach(([mul, amp]) => {
        if (freq * mul > c.sampleRate * 0.45) return;   // 聞こえない高すぎる音は鳴らさない
        const o = c.createOscillator(), g = c.createGain();
        o.type = 'sine'; o.frequency.value = freq * mul;
        this._env(g, st, [[0, 0.0001], [0.006, vol * amp], [decay, 0.0001]]);
        o.connect(g).connect(out); o.start(st); o.stop(st + decay + 0.05);
      });
    };
    const notes = [1046.5, 1318.5, 1568.0, 2093.0, 2637.0, 3136.0];
    notes.forEach((f, i) => bell(f, t + i * 0.065, 0.16, 1.5));
    // 昇天のタイミングでもう一度
    const up = t + d * 0.6;
    [2093.0, 2637.0, 3136.0, 4186.0].forEach((f, i) => bell(f, up + i * 0.05, 0.11, 1.8));

    // シャラララ（高域のきらめき）
    const n = this._noiseSrc(c, t, d + 1, Math.random() * 3);
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 7000;
    const g = c.createGain();
    this._env(g, t, [[0, 0.0001], [0.35, 0.06], [d * 0.6, 0.04], [d + 0.9, 0.0001]]);
    const trem = c.createOscillator(), tg = c.createGain();
    trem.frequency.value = 13; tg.gain.value = 0.025;
    trem.connect(tg).connect(g.gain); trem.start(t); trem.stop(t + d + 1);
    n.connect(hp).connect(g).connect(out);
  }

  /* 💨 ボン：ぽんっ（音程が上がる泡の音）＋ ぽこっ ＋ ふわっ（やわらかい煙） */
  _poof(c, t, out) {
    // 音程がきゅっと上がる短い音 = かわいい「ぽん」
    const blip = (st, f0, f1, f2, vol, len) => {
      const o = c.createOscillator(), g = c.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(f0, st);
      o.frequency.exponentialRampToValueAtTime(f1, st + len * 0.3);
      o.frequency.exponentialRampToValueAtTime(f2, st + len);
      this._env(g, st, [[0, 0.0001], [0.003, vol], [len, 0.0001]]);
      o.connect(g).connect(out); o.start(st); o.stop(st + len + 0.03);
      // ほんの少し倍音を足して丸みのある音に
      const o2 = c.createOscillator(), g2 = c.createGain();
      o2.type = 'triangle';
      o2.frequency.setValueAtTime(f0 * 2, st);
      o2.frequency.exponentialRampToValueAtTime(f1 * 2, st + len * 0.3);
      o2.frequency.exponentialRampToValueAtTime(f2 * 2, st + len);
      this._env(g2, st, [[0, 0.0001], [0.003, vol * 0.12], [len * 0.7, 0.0001]]);
      o2.connect(g2).connect(out); o2.start(st); o2.stop(st + len + 0.03);
    };
    blip(t,         340, 1050, 860,  0.75, 0.14);   // ぽんっ
    blip(t + 0.085, 600, 1600, 1350, 0.38, 0.11);   // ぽこっ

    // ふわっ（やわらかい煙）
    const n = this._noiseSrc(c, t, 0.45, Math.random() * 3);
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(2600, t);
    bp.frequency.exponentialRampToValueAtTime(900, t + 0.35);
    const g = c.createGain();
    this._env(g, t, [[0, 0.0001], [0.03, 0.12], [0.4, 0.0001]]);
    n.connect(bp).connect(g).connect(out);
  }

  /* 💥 クラッシュ：ドカン（爆破）＋ ガシャーン（ガラスが割れる）＋ カラカラ（かけらが落ちる） */
  _crash(c, t, out) {
    // 爆破の低い「ドン」
    const o = c.createOscillator(), og = c.createGain();
    o.type = 'sine';
    o.frequency.setValueAtTime(95, t);
    o.frequency.exponentialRampToValueAtTime(28, t + 0.7);
    this._env(og, t, [[0, 0.0001], [0.008, 0.55], [0.9, 0.0001]]);
    o.connect(og).connect(out); o.start(t); o.stop(t + 1.0);
    // 爆風の「ゴォッ」
    const n = this._noiseSrc(c, t, 1.8, Math.random() * 3);
    const lp = c.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.6;
    lp.frequency.setValueAtTime(3200, t);
    lp.frequency.exponentialRampToValueAtTime(260, t + 1.4);
    const ng = c.createGain();
    this._env(ng, t, [[0, 0.0001], [0.01, 0.45], [0.25, 0.18], [1.6, 0.0001]]);
    n.connect(lp).connect(ng).connect(out);
    // ガラスが割れる瞬間の「パキッ」
    const ck = this._noiseSrc(c, t, 0.08, Math.random() * 3);
    const hp = c.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 2500;
    const cg = c.createGain();
    this._env(cg, t, [[0, 0.0001], [0.002, 0.45], [0.07, 0.0001]]);
    ck.connect(hp).connect(cg).connect(out);
    // 「ガシャーン」：高い音のかけらがたくさん、少しずつずれて鳴る
    const shard = (st, f, vol, dec) => {
      const so = c.createOscillator(), sg = c.createGain();
      so.type = 'sine'; so.frequency.value = f;
      this._env(sg, st, [[0, 0.0001], [0.002, vol], [dec, 0.0001]]);
      so.connect(sg).connect(out); so.start(st); so.stop(st + dec + 0.02);
    };
    for (let i = 0; i < 46; i++) {
      const st = t + 0.005 + Math.pow(Math.random(), 2) * 0.35;
      shard(st, 2800 + Math.random() * 6500, 0.03 + Math.random() * 0.05, 0.08 + Math.random() * 0.3);
    }
    const sh = this._noiseSrc(c, t, 0.6, Math.random() * 3);
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.frequency.value = 6000; bp.Q.value = 0.8;
    const sg = c.createGain();
    this._env(sg, t, [[0, 0.0001], [0.01, 0.25], [0.5, 0.0001]]);
    sh.connect(bp).connect(sg).connect(out);
    // 「カラカラ」：落ちたかけらの小さな音
    for (let i = 0; i < 22; i++) {
      const st = t + 0.35 + Math.random() * 0.9;
      shard(st, 3500 + Math.random() * 5000, 0.02 + Math.random() * 0.04, 0.05 + Math.random() * 0.12);
    }
  }
}

/* ---------------- アイコン（しののっこ） ---------------- */
const NOKKO_ICON = 'data:image/png;base64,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';
const NOKKO_FAVICON = 'data:image/png;base64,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';
/* 配信画面でマロの右下に出す、しののっこ（大きめの画像） */
const NOKKO_ICON_L = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAKAAAACgCAYAAACLz2ctAAAo0ElEQVR4Xu2dCXhdVbn3/2utvfcZcjK2TZoO0EAp0HKhTDJDi4DytQICCSKfiggiQ/EqOA9Nr14EFfy8DF5F7lVACgmzIKhIywwyCm2hE6VT0rRpm5wkZ9p7rfU979rnpEmbtpmTJvv30AdKss+wz/+8a73jYhhl1FRWiqraWklvm4XDeO8/fnRSeGvTp3RL48luc/xgL5ks567LmGVBh0JxJxpdxQtKXs8U5v+trPrG58YyFqdrdWWlYNnHCeg9rPeX7ltorVltVRUn8dVo7Rxz843nZZYv+QpvazuJp9N5UrrwtIYHBkZ3RWswDViMwRYCrmVrFs1b4kyYfI938y2/m8ZYXM+fz9mCBWrfuhPDi1EhQBIfYyQnYPV/3XqGfPedH/CmbbOYm0LCU1CcyewvMF9+5lehGaNrNdda0b/CjLOQY0OWjH0nfdhx10z/xrxXdU2NYFVVxqIG9Bze80v2LWjJJfFprcMrvzHvZvni4qf55vpZbamEbFVaKsFJnQIAZ6AvpC8+s0RrTTeINCkY5yzFoJozaU811B1pv7n4yY9v/flJJD56jn3rrgwfRrQFzC2RHy/7uDx9+0/uDtdvPLspmdKwhGJAr0WjAC+qpCXHla2a9KP/PCk2deoWs2RnrWxA9xmxFjAnvvr6VaXpX/34kdCGdWc3pzMuLIu+db0WH8HBrCSEF2lpmrr+9luvYoxrVFWN2Hs5kIzImzY/6xzU19eXxn/808fEpg3HN0npQTCbQfeD1ddgHCyVdrVobPzcmrffKiKPmPaaA/lhjUSskfamSATVjKFe67z4NVf8wdm08YQWBZczZnfY3vUHIq21Cidap6Wfqj0BwNNZKxg4JD1gWArQWJLqala7bFkni7J0+nS9YA9hD/plCrUsYEx+/ttf/0WofsPZcem54MLu6Fz0H0zb2hO6NXU8CbC2/x541DBsBEjL5gwSXG0tbebJiuxwRzugySutrOTVXYjxwWyQeeX8H17Ol7x9VTyVklpYtOwOzAfKAC4ZvJZ4iXmC2kCCPWXIBWisHQXhcpaNcWxTsrDp7t+MT2/akN+6aSuHDcRixbLg1E9uYXPmrEM2A6HJH5g/H3Rt1umQax555NDUw/f9XCUSWgtBkbye3pMeoZmGCvZ+vWZIBWhEw5gC5/rjBx6okO+89unMls1n1H+xcrrjeiVCyryYkqQhZomNXmL1yuall1ywIlQ64Rk57aiH2RVf+AgLFmDRaadZWLaMYn3OB1/90m1OU3NxK+eKk0AHEm3sMaxIuNk8TWVlYAV7yJAJkDILJL5VL/+1lD/65I/SjzxwsZVOjHGkhCsVMlpRvI3CweYfSpMJ1pYf4mKSaNp+uvvxR99befUVD4ZmHnvHfpdfvoR+c/n8718e2tb4yRalJBdCDMy+rzOKC3iRwpVGfz28+QEYGgHmLN+KhX84EHff+5C1dfPMNtdFCpAmE8YoI0aJiQ74i6l2ldJIZyDS6eJwqvVriS2bLlk+72u/iZ415/6WB/73WyqV0kzQtQO89FKmDhAZLlLK4f8yW8BAUT1m0ONW5GxUA2i+4LLCTb/+/tPhzQ3HNSuVAeM9itGRAABIoZQVsR1konlxryUeUxq8XxMSdIfo+2CMsalSyP2jQkpxXjb+w7L/+OYp+S/fvB2VVzNgizZKrFyqgWpK8w3sN2EfZ9CXYBIfOQ0rU/HvRrY1HrddK48z5vTUYvkLMyzJuW7xXG01by+g5bDPn3e2HIHQtMeTCtrTUJ6C1rQpMBaanA+VZzs8KZ0nCiYe0+jrYGcbuMBk6BYvni9mzZqhgUoVCLIzg2oByfpRHG/zQw8dtKXm3jd1a3NMcvJU+/46skti795PdtWnl6FcCe160GRKbQGRH4Y9Jg/2mCjskgjs/AismA1mC+2EbGZNKXvFGRtbCS24gtjAbGuj1nkblNarnU3eBsw8L24crSxaz+fADBaI0WdQLaCJ81kC2158dl4kkyxo4cIjJ7I/VpFeiZikT9tFT0KmXLOm28URhA8oQ8FBZQhPKUaoNA9OQQRwBCCy+jaLqqZaLYDzEyHUidAerf2A0oBqhsyotCqz1/BNf/pIfnzfOxnHeSlVfuZrjBU3tYtx0XwLs6qpFGzULtO9sxi9IFeT9+YTi8bmP/Tfr6qtDQdmmKCN/MCGSrqC1Mo5VMaDSnkQBSHEDh2PwqMmInZwKeySKJjFAaUAV/nLMAmLBGfw5Z69eWTdsj9o/zkDZxy2yApXQGWk1B5fp+3oIiDyVFt06qKiosO3+0s9WcVq8r1GXXFrv1ifbuFXi8jY+y8coVtbKjKakwEadPExwaEzEl4qBassHyVn74cxx1cgMrHAdzIyEjqdgU5mRZZzQoxT3uX3tcN76PBzDY2M1Mh4pErNqQLHERWwUAGZuCw/0bzEXX//o1b+lHsYO3EVzH6R6gprRtU+cfAEmEW0xmda0CJNIZc+lkX1CBOZ0XBbkmZPV3bODIw99QDz38i4QMI1TgdZRsaMXPqG7zh33hlklEI6qU0KL2wdxsPyMBlfMk83LHwAuuBOxua8T5fomkqByukaWMaweDrDrFkw3jVGnmc9aEtwDSCqALny2it+Za3/+N/jnqS9T18/5m7BBYdMegDXKDz1AIyfMx2hsgIgmYF2KfSY3QsOJhpKaaW54AL5YSiPNynk/0+TdeAt48YdU+e/lK63hu2OjAn37Nue9aBbQHjKMd/y3S1o/UnWu3XjKYSmFGHSxUch//AJADkc8aRv7cSg7wJy20hO20QoaDSnJOco4gX6myXJd8+XdX96DUoKeN4Wxew2Br1ah6xNCmM/csrOWM0YS+Ruk4lM7sPOzOAJMJsnFaFwnIJ1A256acmVGl4qg+JPHoRJFx0JEbWh4yk/yUJOxnDwPf2l2jJC3J5Q3LGmICSnGIGFODj5JeQAuUkoGW9Ra++qk/X3LtEs+nLKxXN5k85fxhhz/T3kvufMDJ4As8jCorfBBdM6QzUw/WfvstFEP1nBIGlfxxgmfulYjDvzECCVhm5Lt1u8YRf4ICHSlsT1NDwp4VfY7HC7tebc4vmwrYPBkweDpy4Iezqp6v74T6/u/sfdyPTHGJu5xggxu4dkbPi3jA6aACun06Ya0Ecc8qpa+UG9k0qM92gB6ksYJpe1oNCbJ413a8IlgsMqimDy5Z9A4ZETzXJrluOhWm57gv+ttPxvUgfo7xIa0tNIuSYfKBiLIKpOg+WdxuJv/EDWL6z1VNFdbOLZb5t7rWsEY8O7ZbQfTdDeMVMJHn5Yrrj2ql/b61Zd15zJSM55zxyRDrlZEpzMeGY5dUqiCE8uQfTAEkQmFSEyuRjO2GgnqzfioFAPNOUIAUsIxEJQnogrRO73whU/jxQfv4Yce9PhPExjjIMqwGwwGsuffXaC/N/fvM62b52Y5oJiZN16HeQ0aCWhkp5pGndKY8g/bDzyj5iA2JQSWIURP69CAR5Kp2UUWC57MdLRZPw1pcMFYhEoZddLnXfTY+MvvKOKMTlcrWG3Pvj+JDebZeUv/rNKv/7yA+m2hFRCWHt6IWbplBJewgOP2Mg7tBQlJ1cg/+BSWIVh/+WRJXTJGFCRaHa8hm2ZNNuogqyiVsrME4mGIVX0L25q4rWRKaetIW+ZzV7gDaf7MegCNHsTmlbw6KPyg+uuujVvzapvNKXTLjizd7kxZBo1g9eWBo86KDpuP5TMPgix/Yv9vGzaNZUqBEU02g0ppWSlRqKhBdHyfOrjHU73fHAw30RI5EcsJcU6JcZcaZed+wxZQqBKDXivQjcZkk8m1wcCra1VV13+J6tu7YXNntyxHzS5WgZF2QkGFB6/P8Z9+lDkVZQA0oNOSeMfmv36bt4B3f10SxqhPMe3oO153FGG1BIRIZQVSnuqcF5oYuVdFK4ZLh7ykAjQ99DMxhivaB0u+dplT4XrN8xultLjglsU9yKrF502DmWfPRyFFDymyETKXz12LpbeLRTr8/ae35dSGTHznYqwRwbkgyhJxREqHNZaj/2+NfGzNw+X5XjIBGhEmJ1gULdixbjWX/7s4XBj3SnbWpOKCYuPnTMd4+ccCh4S0G0Z/4X2VCDdTbdQuVXKhUxmIPaFUE1vMB6KBs+LMTeTf42zX9Wdw8ExGVIBdhRhS0t96carr/895y1zy750LApmlDG0ZqDJOg2gKFzN8PQLH2DaAaU4ZMYEqO1t4NTPNAJRyoz70joUYp4urwxPPufhoRbh0AuQIv5v/c5ix1zpJlc/cpmlNt1tRZlSbRlORQT9Ae3HTYVzh8dTUoHnR/DqPz/CiefehPHjivDH/7oUZ82aDtWS7PS7IwoNBYtxONFtCO83m5Wc8d5Q7gn75xPuJf4wn2pG4susr/leOLTld5alNNpc1l/iM00ZjjBi64iJKabSOPTgcny58iRs2tKES676PVasbgCPOFCm/2MEQjWYHpVvp0tU2/q7tNYRVPu9K0PxbodMgL74ao03pjc9cJMdbr1RpdLcOA2mTaTvmEiEY2N9XTNee301FBWjZrOr5hk8jaKQwN2/uQyXfPZ4NDa14sEn3gTyHGg5HCoVBggGS8UzkofVJ+TGhd9mCyglWjMkWhiSJ223fKxKyrr7fw6R+A6aW6R5Maaxovf44S8f09TmWLjux7U44byb8f6qBrCoA0Wl9llv2kt7RoxnzZ5hPOGNdU1+hnqEwznnaEtKgeQN6c3PH0WfBQ0LGOy3PehPSIZ+8eJqQZZPbqj5GbeT30K8hapFqRS5D+LLZkAs0S5CUwTtSrS2JY3ItmxugRZ+L1EOMxFaA22JlLnOk6qbicF9HKq+oX4XR8W4u/Y7/ruhptnBZdAFqJ+bb82evcBLra35OrdbvovmNglNDb192IOQoDhHyvWwtSkJ5lhGTFIpWFEbM6ZNNCJ7+721YI4Nz+2QjaK0nVYoLowa4zv1gNLhUSc4GHAmVDypuUqepxv/drzZDtVQpmTwGFQBUtMN5SJTm54817Kaf4nWBJVhUqasD5aP6k4VEA3haz+owVFzfoaNDXFfhLSUegr/56zDTJD5rgdfwub12xEqL2m3cibu15LC+Wccjpee+A6u+8Ip5u/95gQNdzQUDwlHpTZ9xb8pgztgZNAE6A8jqpW64R8H2nLznUK6VAXcL3s+2s64CRf/fHcN1m3cioaGOKgQgUREIZXTT5mOE4+eilVrNuOUc2/Grbf9DSnlD3fxN4t+9+QJx1Qg6timDbNPu4F9CE5ecSKpgcwcvf65SayKRg1TZfXgMChPZJyO2lo6KyEkMxvu5JY7AWlPgvfP8/v7OAXb8reRBfkhKJmtgtEaFjR+f8sXcfpJh2LFmgZcP38hPvx4K1jIMfHAnAhVC+0DR8kecMcmmMHTijsol3bj2b6DSJMbBofBqYiureV0noZX9/B1IizPUs1pj3PWL89NgqOBWU40hKKCqBHj60s2YOpRFVDJbSaroRNpHHzAWDy9cB6eXfwh4q0pzKgYC53KdFpqR82yuzPGKaM0SesZjLG7tP4tp2GLg1HEOuBKz80B1PG3DlXN77zMZbIQnj8Vtb++Y9JTECUx3P7fz2LejxYiPxbB9+edje9ccyaQypg+XxIpJ3sfi/gN6C3UWNZvL2HfhrQXEkxpZ20KJ5+Yt/+hpi3UL91aOqC9JYOwBJNrz6HiH/yIh3UxXGVOdOnPT8xYrngbrvrSqfjuvDmg8sLHnnmXmuLaNUZOCAX7ZXMCcntbIL6OkPufUZrrzP4h/vKLbt2DN6brH59BsUHjGVPb5wDRr0LYxbJnm2IyDc+cKLx1z/FUmo5KMP1f/f5+zKAgZizc0n+tR0lxFOWl+dAZCjT3/elMPtk8Ra/GIO0DMDKEmjuMIRIBPGwFi92P0MG/YsUzB6y3ZGAtYPVSc9YfMpu/xy2E/NkXAyA+wkymAmRTG2ZMLzfiozkvfRWfiSeSV2wJ8JDfvtvuuIwoaLInmEorjeY2D6nkGFit81Ty7VcyGx64/q23tEV7Qr1oUb9aw76bht2g9W9txq50Mxv/epJQa5/nqSTXvI95tm5C+z16Z319NvN9odL/vCg2b44jlXax3/hCY2l1a7bBfaSS6y2xaHRIHuBFnoFX+u9s0ieX92cJV79bQHKeTLUtu5Km/TCuG7/ObU3RdTVQxm9naL/XH+Kj/uJ4RuH67z+AU8+5Gad85iaccdH/w+JXVoLFwr7QRyr0YVHLLPUib49LsJZPK752UWrjo+f5eeP55Cn32YD1+QE64r8g05Gm9daXD1Puupu42zQHaZciu/0u9oGEll1RGMMNP3wQt9z1t05PVZgfxfOPfAtHTB9v+lZGZil/ZxSdPOBYQglbS17yY2fCRT/V83/IUd23Odj9JgoTPa+mNg+m9abar6n0hy9ytOyT4iO7Jii7ks7gtXdWw7YEbMqscIZwyEZzSwI1T7wBREKm3WI0YAYImPFyKW078Z+46+69yT9cqJoSDL02ZP2yocw2GKklS7Qjr6y9FSJ+DU8moDwtOR+cEWz9Cd1NKmSwIw5OPvYgvPzmar9piTGkqf8YwJT9xpqU3aiKJXI6UghaNbVIq0B9R9fdzxm75Nvz54OW416dl9xr5ebItlhS1DIi6xbeK5zE+Sqe8LimA037z8IONr4DItDmSnx9fi0eeeptbI+3oTAWwYVzj8YdN16MEIVmTFxplKGpwYlLHgtZXib/JnvSxd/T+sFezaHp073rYHodufG+B0U0dS62JT0wbg11TRNZsOy30ow3oxL8ve3VOlVLE/7MFSDk4P0P67Bx3RaMn1CCmTMm+lNVR5sF7ICJ8WstURgTUo65wRp/7i29afXsowBp+tJF0q2//w7LSVyttrX1W463L5i0W55jyvH9oksOJNJQKXIYdt325iqk/W44bcrxKTtFpVp+AFqDR0OmwoZmzqhE2j/MqR8C3Ps0tBwzrZGXpxTKLrTHz31cay2yp512i14LsD3LsfHh62yn6dequY0OnOmXPWVfoO43Fgvh9bfX4a77XkRd3VZMm1qOr192OioqxvjTsjr0F5P4eCxsarNaWtPGSkbCDrjNoVv8SmqCfi87dqZLEY9aqMvOZhxWpCEd2v/08NgzlvWky65XAqSqWapuydQtOobjo0UinYxCUphvaE2C32oZxqIXV+DcL9+BlrZUuy4qJo3Fcw9dj/0nFpoJCyY3rBRYQRQvvbQSv777H/hw9SaEHAvjxxXis2fPxFcuPgE65Q712xr+KC2R7wjlRV7gavanMfnudHePKetdGKayktKGjpDrbxHMjVE1yrD5lJjArXc9a8TnOJYJp4RCNtZsaETNY2+A5VEAWZllmkVDeP2tNZh76e146C9v4YPlG/HOkvV46rn3cO9Dr4EGN5sleQTHm/sFinS0Zjweck+V/LVv+XNnarulrR4vmf7Sy6RX99ClIuSeiua0FD0dMjmQ7GzTzd99BVGhqq8mk3gHj4Rwy+1/NXG9L190Cq655izIloRpXpp+cDkEnQ/nB9YD9goTaEkqEcZ3M5v+/nfGznw1V4q3p0t7JECa5UKjvXTTe8Wq5Z/XQ2ayRXbDBTOXDTdceRZefmMVtjdR2RXNNVKYdcIhqLzgODOkXOQ641IZXHHJyZg0oQQLbpiLfDozhBqWyNlIuYBp2QzU1y0odUfd/MyLcLfuF2u0PgPVLOP3Ku5+HHyP7m7O8fAaaq4WLH6Ham5Tpr90GOE7IWEsWVqHhY+/gfotcRx7+GR8/vzjUEhT8juWZ5E1zAv53nJzGySdGUJj4RQ5GiN1WtbAYlJ2RXnCzRRf50y84La9FS70UIBgK6GdA9fd/SK33WORMKe8DGobX3cwYZiIA9AffzQ60JKE9tQuo91y+0EKuQTWru8o6rJzOFMs/HEbP+kT+b9buA3Vuz8Hr9vWy3i+DLqi4fFTIPSRaHMp99Lt6wcTsl4qmYFsjENupT+t/pStLsa7kQG3LDpnuEffxYDdYLrs0lLxECoi+Ne1fr64drc3twcC8vtFuRs/h4cYHSNAWfhh+6mRCIUlsn8C6zaY0FcdyZS2dMtX2xrfmWj8ht0ULHRLgKbYgPpFN74ZBZen0mzmPp3vETCioSErcD2JEMrt9PIv+vOouw7LdEuAOUvnss0z4KZnIE3Lb7evDRiFKDMrJQMu277Y+NpfCrLDj3ZZMbspQH8N56JtOo9YNHhlFMyPCugLZi+Y8pSw5CFjprIz/Mfa1Qp2U4A+TKYONlcEmYGA7qEhoGWi4XP+HpDOO+5M9wRY6zsgWnqHtGfkAwL2BlnBJB1K6c5KNb0wxfQY7zSDsHsCrKz1vRjllvo1cAEB3YBiW3T+i8PG8eaNJ5krFld30txeBeiX20M3AjGmeYkRYBAzC+g21KemYIXV6eaSWZ3nz3Y7Fzx2+0d0UuBeBRsQ0BnGKaeuVfrEhoaGGGNlrR1/3i1BmeW3+ADPPx8ruMEBPYD0Qo1cKj21lL93KF3Zcf5gNwRIk+yZllsem4uo2N/M9evLIdMBow1G5ZciaguZaZjpv/kd8wf3uARnG82Vbn59jGp+/ycQbhiKMi2BHQzoPpwOy+amJewg/6px7evoXiwgWT9olVj9DR5lB6GNpv3s7ZqAgJ3R1FQDeG6F2cPV3tkeD9ytBfTjNUwlG16ZitSyq5BOGRUHNzegx9CKSROZLXui1sphjGWywwz2cDBJbZUJvzje2qt5lJXQAMNg6Q3oFaQcraGYKsD6pbGOj9GlBczt/doaX5uExHufRyIzbGv/AvYF/FYJCOSDrYsCoCJV2gfuxgKak4yg7bZVX+ARXoYM9TsGjkdAr2F0XotWujjtNeebR8keyrSLBczOepH63XfzFH+rCukMFOPDs/Q5YJ/Crwu0OxUkdOFU+J6vN7nhVMblTCRdbUprAgJ6j6ZhnwBrklbUZEKqsxawa2GRRhMNc5ltfhxUHwT0EQ0IQWJrcXURnY+B6upqYwk7LcHtgeemdSUq/vczaPntspMnIKAnUCBacK483lg4+YRmP6Hrx6I7W8Cs8+ElXz+cW/oApD3d4US1gIDeQf3XtARrfGwmZ9VUmm3eLgJcnH14przjYRvr2PdzDgICqJiFcWjhLDc3o3J616m4WbMWmIHHjHunQEpqMg6cj4C+w5hQSVdrXvCa/2Az2j3hdoHlCk9144oC7aYOoUNehnPfb8A+As0PDFm0Bi/fxqe84b/qynbHtoOFM5FpuHrNQUxmJsMzM/SC6r+APqIVwg5TVt5jZWWHtfrDK9muFjBXo8Xdluk84tiQQfgloI+Y2caMqzRLKFH2gP9o2QBglg4WcKlv7dy2/fygYdB8GdBHqH+8IMqVDt8THn/mv7qaF7hDgFkXWDM10S+932EmAwJ6jNn72UIm1HorfMhPdjfLoKMAzUwZrdQkUzwYENAXtGKwLAhR+F027ui67GTdXYRlMiG5k4601mG18Q+lkJQBCapfAvqAX4YvZMaNmkN6F2e3eDvRKc7X2Piyzbmy6ciCYAsY0EdMFFnAPdV4vTv1A+fwc8HZ4sCxbTKmQqKIeykqFWQItoEBvYZxM2/bsqauWfNRmLGKVK4Mv+NDGguYc4wTLM3AZHamdDCBKKBPMLgS0stUTMn7sNh/JD/WvIsAd5DIFl8F8eeAPmIakTwIpcaBhSfu7tGCXG/AAMIUbC48Lz7ePEntjob0HJ0EGGUxOpWFTugbwBcVMGogGdkMTMhy854rd33n/h4wW53ajGgSSrZmMyEBAX2DTtI0HXGZgm4twUk7mubgCRrvS52cfXv2gFEPhfPMeAM1rlsC3Dr+CFdJnjY+SCC/gP7A6MiU9nWJWYIpUFhTUykO80cmbPGX4GAjGNBX/IMh90S7E1JZ6e8QGbMaKIa4twsDAvaOv5TuqbSggxfsj8ySTKw3D0zJ5ICAPkCH3RoNZvt7u6KDALf4XUpOaD08TefpBjHCgD6RqyrVXG/d3QN1LEg1AlQoXo2UVFx0cbJfQEBP0Qy25TR1Q4B+p7odLl+umKiDLWCOFQ8I6C004M/14ElRbx7CP26mE+0WkDxhqttihdO3IuQsg+OXCvb2uQMCKB+s0lJZKlpn7kbl3k5Kqq0xguRKLDHBaL5rBWtAQLcgc0bbOMveBqUazDWd+5EMnR2NcX7VqpT2myAnOPCEA3oN07A4YNnr0Th+my9Af5vXkc4CnFVtavYlou8rD80QTEAHy3BAb9AatgUl2Uo288g206DZRaNbJwEyxsjtYCsnz12hJT5A2DYBwd48fcBoh2KANFZXvOa7EvO7DOt18T9ruEnJ2ZHnYdlBRi6gN2jNuFBpmRFO0evmAWp3zIPZ/RJsqPTXabvwr0h4wXDygJ6joZkjAMnXonTO+76sdsyD2YsA/T2ftX3sW8oKrUTIYkE8MKBHkAcccsDD0RcYYy3ZiQhdhvR2WYJNPLCmUrBpx8eVtJ6hBwLbQz1NQMAuaAaptYfYn/0f1e62rqDrfG9ljX8dK3oUrnYBLYKgdEA3kQjbXLl8pZUZ96J/TdfLL9GlABnjkrxha9LcV6UU7yHqUH104A0H7B2lgXAIioUfY/uduE0vOs3qKvySYzcVL7Rc11DcJg0rthC2E3jDAXuHYsaCcZWScavgoP8xF8xavPty6D2f++t7wxldXos06uFwWoYDKxiwe8w4tjDjIv9BVviJ5TsPo+yK3db8+UHpShGdeMo6BftJRENQmuxrQEAXkOdrcabSbFsaY35lBhJ1lfzdib0UnU43gvPs0jtkSiX8nuHg9gd0KUCF/AhXKnZ7eMJZHwB0FMPei1n2WnafGygjN9x3P7cTFyOelDR2K/gQAtpRWiEvxJW23+WRw2eh+M8tQLXek/ORY7cHVrdTW0tWUnKMuU15qfM5Z7bZbAbzAwMI3/GAVLxFi9JvipJjmvcUeO7hEgywqippNpOT576qVOhhxCKcDt4M7n6AL0CtKe4H6Xxol5+3SM83U/C7rY+97AE7oCVS9uSbpKuToNMzg71gAEHjN5ilpV10h9Yuq52x6wCiPdEtATK2QFHjev742e8z5P+W50cYNB2BHTCaUVJJFEaFUqE/hsrPuae2topXVVV12/oZ/Xb3BtIyDCzQicaXysOZ5a9zLz1JZaTmwUnqoxOtKeUmlA59yAtPPhX50xppQ9gdx6Mj3bKARqlsgaLsSN64k+s8FC1AmIoUpOqBhgNGCpSWFYwpEWqVfOwVrGDaFjpVtafiI7otQCNCfpGkcfsrtx98j5Shv/L8iIAKluLRBbXqKo1ohHuq8BvOxHNe0ovmU763R0tvjh4J0J9XtFQfdthhGclKb1Cu2E65PxrANbo+hFGNRFG+UJnoL0MTL/i9Of9j9gKvt3ekZwLMLsX0pKHyTy3RvOQHyIswpSQpM/CLRzpKeyiIWF7S+SOfdPH3fL+gZ07HznTbCekIZUcAClBXarnhTw+LUPI81ZyQPMiQjFiUVh4vjlnwoo9+nPjc56dMYeneOB0702ML6FtBKq+mLnemRWTGtdJzVvKwJZQKqmVGHJTp0NrjBVFLZcJPbFKzvlBRweggmV45Hf1iAXPkTj9Mrn/qdMeue5InUyFIOp49OGd4RKChldaKl8SEl3Lusdou+SqbxtJdnXrZW3plAXP4JVs1IjJ5znOZTOzbiEZN3ri3LyZgGKEhwTV4YVR4mfxbrAmXXIqDaIJuz1Jte6NXe8Cd8U9CvEjKTX+6jVvJa9Hc5tJUwr09ecAwhZyNsGUp4SQ0G/cdq/yzt2ua1WKmV/Xv+W19soA7qCRLzXjZxd+UMvwoCqO2UvCCIPU+BJ2mQPs9qRSKIpZikVWKlc2xys+9Xdc8IAZCfES/CND/VlTT3s9rEp+/VKXCf+cFYQtK9To+FDCI+MKT3OYMhXkcOu8P3Dr6ZLv8M4tNkLmqSva35WvfxvXn2/T3BwtUy6p3S2ORd5+BSB+pWjMeZ8wKwoTDFMrpQnMURpny7PUaxQus8nPvplfrb62qBnRP368C9F+0NvVgibq39nf00seEnZqJ5pQHTiIMGBbkvFtqIM8Pc6VFGiL/Dzy9/0/Z5OM36JoaQcMk/fz/wNLvojCecU2NYBOOXpvY8P45jvdOjShQx6sWsoQ8sIRDiR/TU4przmNhQXXuCuEnpS79hVP6qRfopS2iJXd21aBtnfrdAubILce6edkYlXjnfu6kzlLbWiVjXARRwkGGejYYFCxume7GlJSShZ5j4ZI77HHnPW7q6k1aLVf1NHgMmADNckyWkEr6G3RMeff/hjvJ/6viCck1o46SfnGAArqAyuRNDzclqxhHxGawbaik2g477wmpCu52Jsx9Cdm54P4QgoHd6+2Ofl+CO2LERz0CZawV4F+Q9Qs/5lH8EKkU4CkJzoLuur7iL6vm+w5TEqUZBBdULEojcmWrqxjLe8VN4c+hwoMeYYUnrPT36mAgA2GENzTiMxa3r++/O3Q07+kNj17q8O23AulitLkenQ02OK9ihKG1pMOEuCWYmcVMx2pYFuCSBvlm6bIPmRN9XiL81MbUEf+qqKhI+cKbz83B0ZVVig2DE1EHRYC+1Bn0gxcKVlUr05sW/5ul1v6O2+7xiCf8EgZuDqgL2Bu0nyNiIU7JCZlWSVjWJtjOaqasd720/YYTK3qXlZ29AnqHL0HxPCyGYgsG3rPtCYMnwCx60SKLzZ7tNSxpiI0tffGH3N12PeBZSHqUORFBv/FuoDP/tAKPOhycYvzOU0oU3i2tkuWhbeM3sGmHxDuO7vFHY9CxG1S11L0m8aFg0AXoLwM7Apx63eOflvb2G4XtHYl4EpCa9oZkDYfktQ0zTNjEjAGIWJxmdksZelNbRTe9VPqZx2cz1ilcQvcVi5cyzIIajBhefzBkH7Ipaq2t4rQk60Zd4KUX3sCRmMdtXYTmhL+hZqPUSTFHY5illiPPYWAWlHbe0Si4rW78uQ/sx1hyh4Xzhz8OVKpsoBkyAbYvyR2tYf0/ZijU/wBIXsiZstGS0mCcUkVixNcYdgydWFwgGgZccjTsF7Q15vfbt5/w53GHjmvJrSBUCj8cnIi+MuQC9G+oX+Kfi0Xp+qdOB9/+7yrdNpeHwNCWooOMpRHhSIof5kRHYRQKnURtgNtQabWFi9ifIe37MOmC53MdZ5SlmDWresAKA4aCYSHAHdawYzSew930lzOZ3PxVgczZcHQeUi6Qcml5ltlTUPYtz3nH0kqBOw6Lc9NfzTlUBs1SW29y7jwhIgc/zkqOXmu+nLQXrqnhdMzBvrrM7olhJcCOy/KOJYZBr3/qcGU3fw5uopILNRVU6prMABmPPlLaK/pxHnM+4zB4T/7xZrSPyx505p8FDorZhS0/XpdRUB42S2G9xUXh057Sf//ZhAtWLMj21/qxU5qzMjKFl2NYCnCHEDU3ZYYL/GYnrbcXeXX/mMVZci505jTuuVMRtUwlJTIu4NJ20aSgsh98x6wzLfNmu76jfZQG65i/ZX/PDJ0z6as93xffkmUfK5uFMP8r+yWwGINFgeHsH4IEJ9lW2KGlysObUkReDoUr3mQlx6zb8X7p81gkgFkjapnd5yzgzlCJF2qrGHnM7R/W2heLYSf+DWLbCTKROEXYmAamy6BlAc2ryxkgmOkhjMI7fnpUZLN/9P/M71EXS9bpJJkr5f8x6a2OOsw+JkHX0fV0pG3u33TAPF0iqXhdNANsGzKqXjn2CsajyzSPvGe5Bcsw8dQGxlims+goXkczuRlJeFT1Vw9rC9iFEBkWLxbYcqfuKEZjHVtWlbpNSyo0S+3HlJ4imHsAGCsHc8tojBPAi0ktmqtt0JYAszYzba2Bdh1wth/gFnOto1KqsZDuGFosTU9Y1qz5qqAKOq4UF42MiRYhWKNiopVrUedJvVELZyNjdr32xDo3WlofHXNcXVcjK0xWYhadnTayl9fu8P8B36OZATqCSDUAAAAASUVORK5CYII=';
function maroApplyIcon() {
  let l = document.querySelector('link[rel=icon]');
  if (!l) { l = document.createElement('link'); l.rel = 'icon'; document.head.appendChild(l); }
  l.type = 'image/png'; l.href = NOKKO_FAVICON;
  document.querySelectorAll('img.nokko').forEach(im => { im.src = NOKKO_ICON; });
}
/* =========================================================
 * マロのっこ 共通処理
 *  - ドック ⇔ 配信画面 の通信（BroadcastChannel）
 *  - 画像・効果音ファイルの保存（IndexedDB / OBS内だけに保存）
 *  - 効果音（Web Audio でプログラム生成 / 音声ファイル差し替え）
 * ========================================================= */

const MARO = {
  NAME: 'マロのっこ',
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

const DEFAULT_SETTINGS = {
  widthPct: 100,         // ヨコの大きさ（画面の幅に対する%）
  position: 'center',   // center | top | bottom（画面に収まるマロの縦の位置）
  pvHeight: 190,        // ドックのプレビューの高さ(px)
  v: 3,                 // 設定の版
  speed: 1.0,           // エフェクトの速さ（大きいほど速い）
  shadow: true,         // 画像の影
  volume: 0.8,          // 全体音量
  vol_burn: 1.0, vol_shine: 1.0, vol_poof: 1.0,
  snd_burn: 'synth', snd_shine: 'synth', snd_poof: 'synth', // synth | file
  autoNext: true,       // エフェクト後に次の未使用を自動選択
};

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
    const { volume = 1, duration = EFFECTS[kind].dur, buffer = null, delay = 0 } = opts;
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
    send.gain.value = { burn: 0.15, shine: 0.7, poof: 0.3 }[kind];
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

  /* 💨 ボン：ぽんっ（音程が上がる泡の音）＋ ぽこっ ＋ きらん ＋ ふわっ（やわらかい煙） */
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

    // きらん（小さな鈴）
    [[2637, 0.15], [3520, 0.22]].forEach(([f, dt]) => {
      const st = t + dt;
      [[1, 0.09], [2.76, 0.025]].forEach(([mul, amp]) => {
        const o = c.createOscillator(), g = c.createGain();
        o.type = 'sine'; o.frequency.value = f * mul;
        this._env(g, st, [[0, 0.0001], [0.004, amp], [0.5, 0.0001]]);
        o.connect(g).connect(out); o.start(st); o.stop(st + 0.55);
      });
    });

    // ふわっ（やわらかい煙）
    const n = this._noiseSrc(c, t, 0.45, Math.random() * 3);
    const bp = c.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 1.1;
    bp.frequency.setValueAtTime(2600, t);
    bp.frequency.exponentialRampToValueAtTime(900, t + 0.35);
    const g = c.createGain();
    this._env(g, t, [[0, 0.0001], [0.03, 0.12], [0.4, 0.0001]]);
    n.connect(bp).connect(g).connect(out);
  }
}

/* ---------------- アイコン（しののっこ） ---------------- */
const NOKKO_ICON = 'data:image/png;base64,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';
const NOKKO_FAVICON = 'data:image/png;base64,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';
function maroApplyIcon() {
  let l = document.querySelector('link[rel=icon]');
  if (!l) { l = document.createElement('link'); l.rel = 'icon'; document.head.appendChild(l); }
  l.type = 'image/png'; l.href = NOKKO_FAVICON;
  document.querySelectorAll('img.nokko').forEach(im => { im.src = NOKKO_ICON; });
}
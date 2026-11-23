// ==================================================================================
// audio.js — 効果音と実況の読み上げ
// ==================================================================================
// 音声ファイルは使わず、Web Audio API でその場で合成する (蹄の音・歓声・ムチ・ファンファーレ)。
// 実況はブラウザの読み上げ機能 (speechSynthesis) で、日本語の声があれば使う。
// ブラウザは「ユーザーが操作するまで音を出せない」ので、最初のクリックで unlock() を呼ぶ。

const PREF = "jockey-road-sound";

export class Sound {
  constructor() {
    let pref = {};
    try { pref = JSON.parse(localStorage.getItem(PREF) || "{}"); } catch {}
    this.sfx = pref.sfx ?? true;
    this.voice = pref.voice ?? true;
    this.ctx = null;
    this.hoofPhase = 0;
    this.lastSpeak = 0;
  }

  savePref() {
    try { localStorage.setItem(PREF, JSON.stringify({ sfx: this.sfx, voice: this.voice })); } catch {}
  }

  unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return;
      const ctx = (this.ctx = new AC());
      this.master = ctx.createGain();
      this.master.gain.value = this.sfx ? 0.8 : 0;
      this.master.connect(ctx.destination);
      // 1 秒分のホワイトノイズ (歓声・ムチ・砂の音の素)
      const buf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = buf.getChannelData(0);
      for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      this.noise = buf;
      // 歓声: ノイズを中音域だけ通して、音量で盛り上がりを表す
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const bp = ctx.createBiquadFilter();
      bp.type = "bandpass";
      bp.frequency.value = 900;
      bp.Q.value = 0.5;
      this.crowdGain = ctx.createGain();
      this.crowdGain.gain.value = 0;
      src.connect(bp).connect(this.crowdGain).connect(this.master);
      src.start();
      // 雨音: 同じノイズの高い音だけを通す
      const rs = ctx.createBufferSource();
      rs.buffer = buf;
      rs.loop = true;
      const hp = ctx.createBiquadFilter();
      hp.type = "highpass";
      hp.frequency.value = 3000;
      this.rainGain = ctx.createGain();
      this.rainGain.gain.value = 0;
      rs.connect(hp).connect(this.rainGain).connect(this.master);
      rs.start();
    }
    if (this.ctx.state === "suspended") this.ctx.resume();
  }

  setSfx(on) {
    this.sfx = on;
    if (this.master) this.master.gain.value = on ? 0.8 : 0;
    this.savePref();
  }
  setVoice(on) {
    this.voice = on;
    if (!on) window.speechSynthesis?.cancel();
    this.savePref();
  }

  /** 歓声の大きさ (0〜1) */
  crowd(level) {
    if (!this.ctx) return;
    this.crowdGain.gain.setTargetAtTime(level * 0.22, this.ctx.currentTime, 0.4);
  }

  /** 蹄の音。毎フレーム、自分の馬の速さ v と経過時間 dt を渡す。1 完歩で 4 拍 (タタタン) */
  hooves(v, dt) {
    if (!this.ctx || v < 1) return;
    this.hoofPhase += dt * (v / 7);
    if (this.hoofPhase < 1) return;
    this.hoofPhase -= 1;
    const t = this.ctx.currentTime, vol = Math.min(1, v / 17) * 0.5;
    [0, 0.06, 0.14, 0.2].forEach((o, i) => this.thump(t + o, vol * (i === 3 ? 1 : 0.7)));
  }

  thump(t, vol) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = "sine";
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(50, t + 0.08);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + 0.1);
    o.connect(g).connect(this.master);
    o.start(t);
    o.stop(t + 0.12);
  }

  noiseBurst(t, dur, freq, vol, type = "highpass") {
    const ctx = this.ctx;
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = this.noise;
    f.type = type;
    f.frequency.value = freq;
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(f).connect(g).connect(this.master);
    s.start(t, Math.random() * 0.5);
    s.stop(t + dur + 0.02);
  }

  whip() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseBurst(t, 0.07, 2500, 0.9);
    this.noiseBurst(t + 0.015, 0.05, 5000, 0.5);
  }

  /** ゲートが開く音 */
  gate() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.noiseBurst(t, 0.25, 300, 0.9, "lowpass");
    this.tone(t, 180, 0.15, "square", 0.15);
  }

  tone(t, freq, dur, type = "sawtooth", vol = 0.12) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(), g = ctx.createGain(), f = ctx.createBiquadFilter();
    o.type = type;
    o.frequency.value = freq;
    f.type = "lowpass";
    f.frequency.value = 2400;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(vol, t + 0.02);
    g.gain.setValueAtTime(vol, t + dur * 0.7);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(f).connect(g).connect(this.master);
    o.start(t);
    o.stop(t + dur + 0.05);
  }

  /** 発走前のファンファーレ (このゲームのための短いオリジナルのフレーズ) */
  fanfare(grand = false) {
    if (!this.ctx) return 0;
    const t0 = this.ctx.currentTime + 0.05;
    const C4 = 261.63, n = (k) => C4 * 2 ** (k / 12);
    // [半音, 長さ]
    const phrase = grand
      ? [[7, 0.18], [12, 0.18], [16, 0.18], [19, 0.36], [16, 0.18], [19, 0.18], [24, 0.7], [19, 0.18], [21, 0.18], [23, 0.18], [24, 0.9]]
      : [[7, 0.16], [12, 0.16], [16, 0.16], [19, 0.4], [16, 0.16], [19, 0.7]];
    let t = t0;
    for (const [k, d] of phrase) {
      this.tone(t, n(k), d * 0.95, "sawtooth", 0.1);
      this.tone(t, n(k - 12), d * 0.95, "square", 0.04);
      t += d;
    }
    return t - t0;
  }

  /** 勝ったとき */
  win() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime + 0.05, C5 = 523.25;
    [0, 4, 7, 12, 7, 12, 16].forEach((k, i) => this.tone(t + i * 0.11, C5 * 2 ** (k / 12), 0.22, "triangle", 0.13));
  }

  /** 雨音の大きさ (0 で止める) */
  rain(level) {
    if (this.rainGain) this.rainGain.gain.setTargetAtTime(level * 0.12, this.ctx.currentTime, 0.5);
  }

  /** 脚がたまった合図 */
  chime() {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.tone(t, 1046.5, 0.12, "triangle", 0.08);
    this.tone(t + 0.09, 1568, 0.2, "triangle", 0.08);
  }

  click() {
    if (!this.ctx) return;
    this.tone(this.ctx.currentTime, 880, 0.05, "triangle", 0.06);
  }

  /** 実況を読み上げる。force = 読み上げ中でも割り込む (大事な場面) */
  speak(text, force = false) {
    if (!this.voice || !("speechSynthesis" in window)) return;
    const now = performance.now();
    if (speechSynthesis.speaking && !force) return;
    if (force) speechSynthesis.cancel();
    this.lastSpeak = now;
    const u = new SpeechSynthesisUtterance(text);
    u.lang = "ja-JP";
    u.rate = 1.35;
    u.pitch = 1.1;
    const v = speechSynthesis.getVoices().find((x) => x.lang?.startsWith("ja"));
    if (v) u.voice = v;
    speechSynthesis.speak(u);
  }
}

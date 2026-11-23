// ==================================================================================
// physics.js — レースの中身 (速さ・スタミナ・位置取り・ライバルの作戦)
// ==================================================================================
// 計算そのものは WebAssembly (wasm/src/lib.rs → wasm/engine.wasm) が行う。
// このファイルはその包み紙で、これまでと同じ形 (race.runners[i].d など) で読み書きできるようにする。
// three.js も DOM も使わない。Node でもそのまま動くので tests/ から検証できる。
//
// 単位: 距離 m、速さ m/秒、時間 秒。
//   d    … スタートからの走行距離 (0 〜 D)
//   lane … 内ラチからの距離 (1.0 が最内)
//
// ゲームの手触りを決める式と定数は wasm/src/lib.rs の冒頭にある。調整したら npm run wasm でビルドし直す。

export const TRACK_W = 24; // コース幅
export const HORSE_LEN = 2.5; // 馬の体長
export const LANE_STEP = 1.3; // 1 回の進路変更で動く幅 (馬 1 頭分)
export const WHIPS = 4;
// 馬場状態: v = 巡航速度の倍率、drain = スタミナ消費の倍率。芝は渋るほど遅く重い。
// ダートは湿ると締まって少し速くなる (脚抜きがいい) が、不良まで行くと消耗が増える
export const GOINGS = ["良", "稍重", "重", "不良"];
const GOING = {
  芝: { 良: [1, 1], 稍重: [0.99, 1.06], 重: [0.975, 1.12], 不良: [0.96, 1.2] },
  ダート: { 良: [1, 1], 稍重: [1.005, 1.02], 重: [1.01, 1.05], 不良: [1.005, 1.1] },
};
// スキル: キャリアで覚える特技。効き目は wasm 側 (順番 = ビットの番号。変えるときは lib.rs の SK_* も)
export const SKILLS = {
  末脚: "スパートの伸びが 15% 増える",
  好位追走: "風よけの効きがよくなり、脚もたまりやすい",
  根性: "追い比べで 1.6 倍伸びる",
  先手必勝: "スタートの加速が鋭く、好スタートの受付が長い",
  不屈: "スタミナが切れても失速が小さい",
  道悪巧者: "渋った馬場 (稍重〜不良) を苦にしない",
};

// --- WebAssembly の読み込み ---
// ブラウザ: fetch。Node (テスト): ファイルを読む。アプリ版: 1 つの HTML に埋め込んだ base64 (__ENGINE_WASM__)
const WASM_URL = new URL("../wasm/engine.wasm", import.meta.url);
async function wasmBytes() {
  const b64 = globalThis.__ENGINE_WASM__;
  if (b64) return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  if (globalThis.process?.versions?.node) return (await import("node:fs/promises")).readFile(WASM_URL);
  const res = await fetch(WASM_URL);
  if (!res.ok) throw new Error(`engine.wasm を読めませんでした (${res.status})`);
  return res.arrayBuffer();
}
/** wasm の関数 (粒子の計算は fx.js からも使う) */
export const engine = (await WebAssembly.instantiate(await wasmBytes(), {})).instance.exports;

// メモリの並び (wasm/src/lib.rs と同じ)。食い違っていたら読み込みの時点で止める
const MAX_N = 24, R0 = 7 + MAX_N, STRIDE = 32, EV_W = 5;
if (engine.layout(0) !== R0 || engine.layout(1) !== STRIDE || engine.layout(2) !== EV_W || engine.layout(3) !== MAX_N)
  throw new Error("engine.wasm と physics.js のメモリの並びが合っていません (npm run wasm でビルドし直す)");
const DATA_LEN = R0 + MAX_N * STRIDE;
const H = { t: 0, done: 1, leader: 2 };
const F = { d: 0, lane: 1, laneTarget: 2, v: 3, stamina: 4, staminaMax: 5, charge: 6, whips: 7, whipT: 8, whipCd: 9, mode: 10, blocked: 11, drafting: 12, duel: 13, tired: 14, finished: 15, finishT: 16, startDelay: 17, vc: 18, goDrain: 19 };
const A = { spurtAt: 20, nextThink: 21, whipGap: 22, nextWhip: 23 };
const IN = { isPlayer: 24, style: 25, spd: 26, sta: 27, pow: 28, guts: 29, skills: 30, cond: 31 };
const MODES = ["hold", "cruise", "push"];
const BOOLS = new Set(["blocked", "drafting", "tired", "finished"]);
const EVENTS = [null, "goodStart", "lateStart", "start", "sideBlocked", "noWhip", "whip", "duel", "tired", "blocked", "finish", "leader", "finalCorner", "straight", "remain200", "done"];

// JS の参照がなくなったレースは wasm 側でも片付ける
const freer = new FinalizationRegistry((id) => engine.race_free(id));

/** wasm のメモリ上のレースの数値の並び。メモリが増えると古い見え方は使えなくなるので、そのたびに作り直す */
function view(race) {
  if (race._v.length === 0) race._v = new Float64Array(engine.memory.buffer, engine.race_data(race._id), DATA_LEN);
  return race._v;
}

// 馬の状態は wasm のメモリをそのまま読み書きする (r.d = 620 のような書き換えもテストで使う)
const RunnerProto = {};
for (const [k, f] of Object.entries(F)) {
  Object.defineProperty(RunnerProto, k, {
    get() {
      const x = view(this._race)[this._b + f];
      if (k === "mode") return MODES[x];
      if (BOOLS.has(k)) return x !== 0;
      if (k === "duel") return x < 0 ? null : x;
      if (k === "finishT" || k === "startDelay") return Number.isNaN(x) ? null : x;
      return x;
    },
    set(val) {
      const x = k === "mode" ? MODES.indexOf(val) : BOOLS.has(k) ? +!!val : k === "duel" ? (val ?? -1) : val ?? NaN;
      view(this._race)[this._b + f] = x;
    },
  });
}
function aiView(race, b) {
  const o = {};
  for (const [k, f] of Object.entries(A))
    Object.defineProperty(o, k, { enumerable: true, get: () => view(race)[b + f], set: (v) => (view(race)[b + f] = v) });
  return o;
}

/** シード付き乱数 (mulberry32)。同じシードなら同じレースになる */
export function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- コースの形 ---
// 直線 2 本 + 半円 2 つの陸上トラック型。S = 最後の直線の長さ、R = コーナー半径。
// s は「1 周の中の位置」(内ラチ沿い)、off は内ラチから外へ何 m か。ゴールはホームストレッチの 85% の地点。
// 右回りのコースは x を反転する。turn === "直線" は直線だけのコース。
export class Track {
  constructor(straight, turn) {
    this.straightOnly = turn === "直線";
    this.S = Math.max(200, straight);
    this.R = this.straightOnly ? 0 : 110 + 0.1 * this.S;
    this.L = this.straightOnly ? Infinity : 2 * this.S + 2 * Math.PI * this.R;
    this.mirror = turn === "右" ? -1 : 1;
    this.finish = this.straightOnly ? this.S * 0.9 : this.S * 0.85;
  }
  /** 位置 s・内ラチから off m の点の座標 (x, z) と進行方向 (dx, dz) */
  at(s, off) {
    const { S, R, mirror } = this;
    let x, z, dx, dz;
    if (this.straightOnly) {
      [x, z, dx, dz] = [-S / 2 + s, off, 1, 0];
    } else {
      s = ((s % this.L) + this.L) % this.L;
      const r = R + off;
      if (s < S) [x, z, dx, dz] = [-S / 2 + s, r, 1, 0];
      else if (s < S + Math.PI * R) {
        const p = Math.PI / 2 - (s - S) / R;
        [x, z, dx, dz] = [
          S / 2 + r * Math.cos(p),
          r * Math.sin(p),
          Math.sin(p),
          -Math.cos(p),
        ];
      } else if (s < 2 * S + Math.PI * R)
        [x, z, dx, dz] = [S / 2 - (s - (S + Math.PI * R)), -r, -1, 0];
      else {
        const p = -Math.PI / 2 - (s - (2 * S + Math.PI * R)) / R;
        [x, z, dx, dz] = [
          -S / 2 + r * Math.cos(p),
          r * Math.sin(p),
          Math.sin(p),
          -Math.cos(p),
        ];
      }
    }
    return { x: x * mirror, z, dx: dx * mirror, dz };
  }
  /** s がコーナーの中か */
  inCurve(s) {
    if (this.straightOnly) return false;
    s = ((s % this.L) + this.L) % this.L;
    const { S, R } = this;
    return (s >= S && s < S + Math.PI * R) || s >= 2 * S + Math.PI * R;
  }
}

/**
 * レースを作る。
 * field: [{ name, stats: {spd, sta, pow, guts}, style (0 逃げ / 1 先行 / 2 差し / 3 追込), cond (調子の倍率), isPlayer, skills }]
 */
export function createRace({ track, distance, surface = "芝", going = "良", field, seed = 1 }) {
  if (field.length > MAX_N) throw new Error(`出走は ${MAX_N} 頭まで`);
  const [goV, goDrain] = (GOING[surface] ?? GOING.芝)[going] ?? [1, 1];
  const id = engine.race_new(field.length, distance, track.S, track.R, track.L, track.finish, track.straightOnly ? 1 : 0, seed >>> 0);
  const race = {
    _id: id,
    _v: new Float64Array(0),
    track,
    D: distance,
    surface,
    going,
    goDrain,
    startS: track.finish - distance,
    runners: [],
    finishOrder: [],
    events: [],
    get t() { return view(this)[H.t]; },
    get done() { return view(this)[H.done] !== 0; },
    get leader() { return view(this)[H.leader]; },
  };
  freer.register(race, id);
  const skillNames = Object.keys(SKILLS);
  field.forEach((f, i) => {
    const b = R0 + i * STRIDE, v = view(race);
    const mask = (f.skills ?? []).reduce((m, k) => m | (skillNames.includes(k) ? 1 << skillNames.indexOf(k) : 0), 0);
    v[b + IN.isPlayer] = f.isPlayer ? 1 : 0;
    v[b + IN.style] = f.style ?? 1;
    v[b + IN.spd] = f.stats.spd;
    v[b + IN.sta] = f.stats.sta;
    v[b + IN.pow] = f.stats.pow;
    v[b + IN.guts] = f.stats.guts;
    v[b + IN.skills] = mask;
    v[b + IN.cond] = f.cond ?? 1;
  });
  engine.race_init(id, goV, goDrain, surface === "ダート" ? 1 : 0);
  field.forEach((f, i) => {
    const r = Object.assign(Object.create(RunnerProto), f);
    r._race = race;
    r._b = R0 + i * STRIDE;
    r.index = i;
    r.sk = Object.fromEntries(Object.keys(SKILLS).map((k) => [k, !!f.skills?.includes(k)]));
    r.ai = f.isPlayer ? null : aiView(race, r._b);
    race.runners.push(r);
  });
  return race;
}

export const remaining = (race, r) => race.D - r.d;
/** 最後の直線に入ったか (直線コースは残り 400m から) */
export const inFinalStraight = (race, r) =>
  race.track.straightOnly ? remaining(race, r) <= 400 : remaining(race, r) <= race.track.finish;
/** 現在の順位 (0 が先頭)。ゴールした馬はゴール順で固定 */
export function standings(race) {
  const done = race.finishOrder.map((i) => race.runners[i]);
  const running = race.runners.filter((r) => !r.finished).sort((a, b) => b.d - a.d);
  return [...done, ...running];
}

/**
 * 時間を dt 秒進める。input はプレイヤーの操作:
 *   mode: "hold" | "cruise" | "push"、lane: -1 (内へ) / +1 (外へ) / 0、whip: true ならムチ
 * lane と whip は 1 回分の操作で、呼び出し側は送ったら消す。
 * 起きたこと (実況のきっかけ) は race.events に足していく (読んだ側が消す)
 */
export function step(race, dt, input = {}) {
  if (race.done) return;
  const m = MODES.indexOf(input.mode ?? "cruise");
  engine.race_step(race._id, dt, m < 0 ? 1 : m, input.lane || 0, input.whip ? 1 : 0);
  const ev = new Float64Array(engine.memory.buffer, engine.race_events(race._id), 1 + 256 * EV_W);
  for (let k = 0, n = ev[0]; k < n; k++) {
    const [type, t, index, a, b] = ev.subarray(1 + k * EV_W, 1 + (k + 1) * EV_W);
    const name = EVENTS[type];
    const e = { type: name, t };
    if (index >= 0) e.index = index;
    if (name === "duel") e.other = a;
    if (name === "finish") {
      e.place = a;
      race.finishOrder.push(index);
    }
    if (name === "goodStart" || name === "lateStart" || name === "start") e.reaction = b;
    race.events.push(e);
  }
}

/** 着順と着差 (馬身)。margin はゴール時刻の差 × 勝ち馬の平均速度 */
export function results(race) {
  const sorted = race.finishOrder.map((i) => race.runners[i]);
  const v = race.D / sorted[0].finishT;
  return sorted.map((r, i) => ({
    index: r.index,
    name: r.name,
    isPlayer: !!r.isPlayer,
    time: r.finishT,
    gap: i === 0 ? 0 : (r.finishT - sorted[i - 1].finishT) * v,
  }));
}

/** 着差 (m) → 「ハナ」「クビ」「1 1/2」など */
export function margin(gapMeters) {
  const l = gapMeters / 2.4;
  if (l < 0.08) return "ハナ";
  if (l < 0.18) return "アタマ";
  if (l < 0.35) return "クビ";
  if (l >= 10) return "大差";
  const q = Math.round(l * 4) / 4;
  const whole = Math.floor(q),
    frac = { 0: "", 0.25: "1/4", 0.5: "1/2", 0.75: "3/4" }[q - whole];
  return (whole ? `${whole}${frac ? " " + frac : ""}` : frac) + "馬身";
}

/**
 * 操作の記録 (リプレイ・ゴースト用)。物理は決まった刻みで進むので、
 * 「何ステップ目に何を押したか」だけ残せば同じレースを再現できる。
 * 1 件 = [ステップ番号, 走り方 (MODES の番号), 進路 (-1/0/1), ムチ (0/1)]。変わったときだけ記録する
 */
export class InputLog {
  constructor(log = []) {
    this.log = log;
    this.ptr = 0;
    this.mode = "cruise";
  }
  record(k, i) {
    const m = MODES.indexOf(i.mode ?? "cruise");
    if (m !== MODES.indexOf(this.mode) || i.lane || i.whip) {
      this.log.push([k, m, i.lane | 0, i.whip ? 1 : 0]);
      this.mode = MODES[m];
    }
  }
  /** k ステップ目の操作 (k は 0 から 1 ずつ増やして呼ぶ) */
  at(k) {
    const e = this.log[this.ptr];
    if (!e || e[0] !== k) return { mode: this.mode };
    this.ptr++;
    this.mode = MODES[e[1]];
    return { mode: this.mode, lane: e[2], whip: !!e[3] };
  }
}

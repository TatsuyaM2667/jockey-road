// ==================================================================================
// career.js — キャリアモード (馬を育てて GI 三冠を目指す) のデータと進み方
// ==================================================================================
// 画面は main.js。ここは three.js も DOM も使わない (Node でテストできる)。
// セーブデータは localStorage に JSON で保存する (save / load)。

import {
  seeded,
  SKILLS,
  Track,
  createRace,
  step,
  results,
} from "./physics.js";

/** 毛色 → [胴, 濃, 淡, たてがみ・尾] (3D の馬のマテリアルに塗る色) */
export const COATS = {
  鹿毛: ["#5a3220", "#3b2015", "#7a4a2c", "#141010"],
  栗毛: ["#8c4a1e", "#6b3714", "#a8642d", "#9b5a2a"],
  栃栗毛: ["#5c2c12", "#40200c", "#72381a", "#6e3a1c"],
  黒鹿毛: ["#3a2318", "#24150e", "#4e3020", "#0d0b0a"],
  青鹿毛: ["#22160f", "#150d09", "#2e2016", "#080808"],
  青毛: ["#141414", "#0b0b0b", "#1e1e1e", "#050505"],
  芦毛: ["#9c9a96", "#7a7874", "#bdbbb6", "#6b6966"],
  白毛: ["#eae7e1", "#d6d2ca", "#f6f4ef", "#f0eee8"],
};
export const coatOf = (name) => COATS[name] ?? COATS["鹿毛"];

/** JRA の 10 場。straight = 最後の直線 (m)、turn = 回り */
export const COURSES = [
  { name: "札幌", turn: "右", straight: 266.1 },
  { name: "函館", turn: "右", straight: 262.1 },
  { name: "福島", turn: "右", straight: 292.0 },
  { name: "新潟", turn: "左", straight: 658.7 },
  { name: "東京", turn: "左", straight: 525.9 },
  { name: "中山", turn: "右", straight: 310.0 },
  { name: "中京", turn: "左", straight: 412.5 },
  { name: "京都", turn: "右", straight: 403.7 },
  { name: "阪神", turn: "右", straight: 473.6 },
  { name: "小倉", turn: "右", straight: 293.0 },
];
export const courseOf = (name) =>
  COURSES.find((c) => c.name === name) ?? COURSES[4];

export const STYLES = ["逃げ", "先行", "差し", "追込"];
export const STAT_NAMES = {
  spd: "スピード",
  sta: "スタミナ",
  pow: "瞬発力",
  guts: "根性",
};
export const CONDITIONS = ["絶不調", "不調", "普通", "好調", "絶好調"];
/** 調子 → 巡航速度の倍率 */
export const condFactor = (c) => [0.99, 0.995, 1, 1.005, 1.01][c] ?? 1;

/**
 * クラスの階段。ai = ライバルの能力の平均、prize = 1 着賞金 (万円)、n = 出走頭数。
 * 1 着で次のクラスへ。最後の GI はクラシック三冠の 3 戦 (勝っても負けても 3 戦で引退)。
 */
export const CLASSES = [
  { name: "新馬戦", ai: 40, prize: 700, n: 9 },
  { name: "未勝利", ai: 44, prize: 550, n: 12 },
  { name: "1勝クラス", ai: 48.5, prize: 800, n: 12 },
  { name: "2勝クラス", ai: 53, prize: 1100, n: 14 },
  { name: "3勝クラス", ai: 57.5, prize: 1500, n: 14 },
  { name: "オープン", ai: 62, prize: 2200, n: 14 },
  { name: "GIII", ai: 66, prize: 4000, n: 16 },
  { name: "GII", ai: 70, prize: 6000, n: 16 },
  { name: "GI", ai: 74, prize: 20000, n: 18 },
];
export const GI_SERIES = [
  { name: "皐月賞", course: "中山", distance: 2000, surface: "芝" },
  { name: "日本ダービー", course: "東京", distance: 2400, surface: "芝" },
  { name: "菊花賞", course: "京都", distance: 3000, surface: "芝" },
];
/** 2〜5 着の賞金 (1 着に対する割合) */
const PLACE_SHARE = [1, 0.4, 0.25, 0.15, 0.1];

// --- 馬名 (カタカナの組み合わせ。実在の馬と同じ名前になることもある) ---
const HEADS = [
  "サクラ",
  "キタノ",
  "シルバー",
  "ゴールド",
  "ミラクル",
  "スター",
  "ハヤテ",
  "アカツキ",
  "ムーン",
  "サンダー",
  "コスモ",
  "ヒカリ",
  "トウカイ",
  "メジロ",
  "ブルー",
  "レッド",
  "ノーザン",
  "ファイン",
  "ラッキー",
  "シャイン",
];
const TAILS = [
  "ボルト",
  "ロード",
  "ウイング",
  "ドリーム",
  "フラッシュ",
  "キング",
  "クイーン",
  "アロー",
  "ストーム",
  "ハート",
  "スピリット",
  "ブレイブ",
  "ソニック",
  "エース",
  "ジャンプ",
  "ミライ",
  "カイザー",
  "リズム",
  "ステップ",
  "ファイア",
];
const RACE_WORDS = ["特別", "ステークス", "カップ", "賞", "記念"];

export function horseName(rnd, taken = new Set()) {
  for (let i = 0; i < 50; i++) {
    const n =
      HEADS[Math.floor(rnd() * HEADS.length)] +
      TAILS[Math.floor(rnd() * TAILS.length)];
    if (!taken.has(n)) {
      taken.add(n);
      return n;
    }
  }
  return `ホース${taken.size + 1}`;
}
const pick = (rnd, list) => list[Math.floor(rnd() * list.length)];
const clamp = (v) => Math.max(20, Math.min(120, v));

/** 脚質ごとの能力の傾向 (逃げはスピード、追込は瞬発力が高めなど) */
const STYLE_BIAS = [
  { spd: 6, sta: 0, pow: -4, guts: 2 },
  { spd: 3, sta: 3, pow: -2, guts: 0 },
  { spd: -2, sta: 2, pow: 4, guts: -2 },
  { spd: -4, sta: -2, pow: 7, guts: 1 },
];
function statsAround(rnd, base, style, spread = 14) {
  const b = STYLE_BIAS[style];
  return Object.fromEntries(
    Object.keys(STAT_NAMES).map((k) => [
      k,
      clamp(Math.round(base + b[k] + (rnd() - 0.5) * spread)),
    ]),
  );
}

/** 新しいキャリアの最初の 3 頭 (どれか 1 頭を選ぶ) */
export function candidates(seed = Date.now()) {
  const rnd = seeded(seed);
  const taken = new Set();
  const coats = Object.keys(COATS);
  return [0, 1, 3].map((style) => ({
    name: horseName(rnd, taken),
    coat: pick(rnd, coats),
    style,
    stats: statsAround(rnd, 46, style, 8),
  }));
}

export function newCareer(horse, seed = Date.now()) {
  const rnd = seeded(seed ^ 0x5bd1e995);
  const rivalStyle = Math.floor(rnd() * 4);
  return {
    v: 1,
    seed,
    horse: { ...horse, stats: { ...horse.stats } },
    // 宿敵: 毎レースに出てきて、こちらと一緒に強くなる
    rival: {
      name: horseName(rnd, new Set([horse.name])),
      coat: pick(rnd, Object.keys(COATS)),
      style: rivalStyle,
      stats: statsAround(rnd, 42, rivalStyle, 6),
    },
    cls: 0,
    giIndex: 0,
    races: 0,
    wins: 0,
    money: 0,
    cond: 2,
    history: [],
    next: null,
    retired: false,
    // 所属 (美浦 = 関東 / 栗東 = 関西)。反対側と北海道へのレースは遠征になる
    home: rnd() < 0.5 ? "美浦" : "栗東",
    slump: 0, // 掲示板 (5 着以内) を外した連続回数
    warned: false, // オーナーから「次も負けたら乗り替わり」と言われている
    subNext: false, // 次のレースは乗り替わり (ほかの騎手が乗る)
    skillOffer: null, // 覚えられるスキルの候補 (2 つ)
    notes: [], // 厩舎に出すお知らせ
  };
}

const EAST = ["東京", "中山", "福島", "新潟"];
const WEST = ["京都", "阪神", "中京", "小倉"];
/** 遠征か (所属と反対の地区・北海道) */
export const isTrip = (c, course) =>
  !(c.home === "栗東" ? WEST : EAST).includes(course);
/** レース当日の調子: 遠征は半分の確率で輸送の疲れが出て 1 段下がる */
export const raceCond = (c, race) =>
  Math.max(0, c.cond - (race.tripTired ? 1 : 0));

/** スキルを覚える (候補から選ぶ)。1 頭 4 つまで */
export function learnSkill(c, name) {
  if (!c.skillOffer?.includes(name)) return false;
  c.horse.skills = [...(c.horse.skills ?? []), name].slice(0, 4);
  c.skillOffer = null;
  return true;
}

/** 天気と馬場状態 (同じ seed なら同じ)。雨なら渋り、晴れでも前日の雨で稍重が残ることがある */
export function weatherOf(seed) {
  const rnd = seeded(seed * 131 + 17);
  const w = rnd();
  const weather = w < 0.55 ? "晴" : w < 0.8 ? "曇" : "雨";
  const g = rnd();
  const going =
    weather === "雨"
      ? g < 0.3
        ? "稍重"
        : g < 0.7
          ? "重"
          : "不良"
      : g < (weather === "曇" ? 0.75 : 0.88)
        ? "良"
        : "稍重";
  return { weather, going };
}

/** 宿敵の騎手のひとこと (パドックで出す) */
export const RIVAL_LINES = [
  "今日こそ前には行かせない",
  "直線で並んだら、最後は根性勝負だ",
  "その馬の脚、もう見切った",
  "勝つのはこっちだ。ついて来られるか",
  "ここで負けたら、次はない",
];

/** 次のレースの条件 (同じ career・同じレース数なら毎回同じ) */
export function nextRace(c) {
  const rnd = seeded(c.seed + c.races * 7919);
  const cls = CLASSES[c.cls];
  if (c.cls === CLASSES.length - 1) {
    const g = GI_SERIES[c.giIndex];
    return withTrip(c, {
      ...g,
      cls: c.cls,
      className: "GI",
      n: cls.n,
      prize: cls.prize,
      seed: c.seed + c.races,
      ...weatherOf(c.seed + c.races),
    });
  }
  const course = pick(rnd, COURSES);
  const distance = pick(
    rnd,
    c.cls < 2 ? [1200, 1400, 1600, 1800] : [1200, 1600, 1800, 2000, 2200, 2400],
  );
  const surface = c.cls >= 5 || rnd() < 0.65 ? "芝" : "ダート";
  const name =
    c.cls <= 1
      ? `2歳${cls.name}`
      : c.cls <= 4
        ? `${course.name}${pick(rnd, RACE_WORDS)}`
        : `${course.name}${pick(rnd, ["記念", "ステークス", "カップ"])} (${cls.name})`;
  return withTrip(c, {
    name,
    course: course.name,
    distance,
    surface,
    cls: c.cls,
    className: cls.name,
    n: cls.n,
    prize: cls.prize,
    seed: c.seed + c.races,
    ...weatherOf(c.seed + c.races),
  });
}
function withTrip(c, race) {
  const trip = !!c.home && isTrip(c, race.course);
  return { ...race, trip, tripTired: trip && seeded(race.seed * 13 + 5)() < 0.5 };
}

/**
 * 出走表を作る: プレイヤー + 宿敵 + ライバル。各馬に調子と人気 (単勝オッズ) を付ける。
 * player は { name, coat, style, stats } と cond (0〜4)。
 */
export function buildField(race, player, rival) {
  const rnd = seeded(race.seed * 31 + 7);
  const cls = CLASSES[race.cls];
  const taken = new Set([player.name, rival?.name]);
  const coats = Object.keys(COATS);
  const rivals = [];
  if (rival) {
    // 宿敵は「クラスの平均」より少し強く、こちらの成長にもついてくる
    const st = Object.fromEntries(
      Object.entries(rival.stats).map(([k, v]) => [k, Math.max(v, cls.ai + 3)]),
    );
    rivals.push({
      ...rival,
      stats: st,
      cond: Math.floor(rnd() * 5),
      isRival: true,
      // 重賞からは宿敵も勝負根性を見せる
      skills: race.cls >= 6 ? ["根性"] : [],
    });
  }
  while (rivals.length < race.n - 1) {
    const style = Math.floor(rnd() * 4);
    rivals.push({
      name: horseName(rnd, taken),
      coat: pick(rnd, coats),
      style,
      stats: statsAround(rnd, cls.ai, style),
      cond: Math.floor(rnd() * 5),
    });
  }
  const field = [{ ...player, isPlayer: true }, ...rivals];
  // 枠順はランダム
  for (let i = field.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [field[i], field[j]] = [field[j], field[i]];
  }
  // 人気: 能力の合計 (距離が長いほどスタミナを重く見る) と調子から
  const w =
    race.distance >= 2400
      ? { spd: 1, sta: 1.4, pow: 1, guts: 0.6 }
      : race.distance <= 1400
        ? { spd: 1.4, sta: 0.6, pow: 1, guts: 0.6 }
        : { spd: 1.1, sta: 1, pow: 1, guts: 0.6 };
  const power = field.map(
    (f) =>
      Object.entries(w).reduce((a, [k, x]) => a + f.stats[k] * x, 0) *
      condFactor(f.cond) ** 8,
  );
  const ex = power.map((p) => Math.exp((p - Math.max(...power)) / 12));
  const sum = ex.reduce((a, b) => a + b);
  const order = [...field.keys()].sort((a, b) => power[b] - power[a]);
  return field.map((f, i) => ({
    ...f,
    num: i + 1,
    waku: wakuOf(i + 1, field.length),
    pop: order.indexOf(i) + 1,
    odds: Math.min(
      999.9,
      Math.max(1.1, Math.round((0.8 / (ex[i] / sum)) * 10) / 10),
    ),
  }));
}

/** 馬番 → 枠番 (JRA と同じ割り振り) */
export function wakuOf(num, count) {
  if (count <= 8) return num;
  const base = Math.floor(count / 8),
    extra = count % 8;
  let n = 0;
  for (let w = 1; w <= 8; w++) {
    n += base + (w > 8 - extra ? 1 : 0);
    if (num <= n) return w;
  }
  return 8;
}
/** 枠の色 (帽子の色) */
export const WAKU_COLORS = [
  "#f4f4f4",
  "#1d1d1f",
  "#d0312d",
  "#1f63c6",
  "#f2c200",
  "#1d8a3a",
  "#f08a24",
  "#f08bb0",
];

/** 賞金 (万円) */
export const prizeFor = (race, place) =>
  Math.round((race.prize * (PLACE_SHARE[place - 1] ?? 0)) / 10) * 10;

/**
 * レースを終えたあと: 賞金・成長・昇級を反映して、何が起きたかを返す。
 * 成長はレース経験で全能力 +1、勝つとさらに +1。
 */
export function finishRace(c, race, place, n, extra = {}) {
  const prize = prizeFor(race, place);
  c.money += prize;
  c.races++;
  if (place === 1) c.wins++;
  for (const k of Object.keys(c.horse.stats))
    c.horse.stats[k] = clamp(c.horse.stats[k] + 1 + (place === 1 ? 1 : 0));
  // 宿敵も少しずつ強くなる
  if (c.rival)
    for (const k of Object.keys(c.rival.stats))
      c.rival.stats[k] = clamp(c.rival.stats[k] + 2.4);
  c.history.push({
    name: race.name,
    className: race.className,
    course: race.course,
    distance: race.distance,
    surface: race.surface,
    going: race.going,
    place,
    n,
    prize,
    ...extra,
  });
  let promoted = false,
    retired = false;
  if (c.cls === CLASSES.length - 1) {
    c.giIndex++;
    if (c.giIndex >= GI_SERIES.length) retired = true;
  } else if (place === 1) {
    c.cls++;
    promoted = true;
  }
  c.retired = retired;
  c.trained = false;
  const events = retired ? [] : careerEvents(c, place, promoted);
  c.notes = events;
  return {
    prize,
    promoted,
    retired,
    events,
    triple:
      retired &&
      c.history.slice(-3).every((h) => h.className === "GI" && h.place === 1),
  };
}

// スキルを覚えられる昇級 (2勝クラス・オープン・GII へ上がったとき)
const SKILL_AT = [3, 5, 7];

/**
 * レースのあとのできごと (同じ career・同じレース数なら毎回同じ)。
 * ケガ (5%)・乗り替わりの警告と乗り替わり (GI は除く)・スキル習得。返り値はお知らせの文
 */
function careerEvents(c, place, promoted) {
  const rnd = seeded(c.seed * 3 + c.races * 104729);
  const out = [];
  c.slump = place > 5 ? (c.slump ?? 0) + 1 : 0;
  if (c.warned) {
    c.warned = false;
    if (place > 5 && c.cls < CLASSES.length - 1) {
      c.subNext = true;
      c.slump = 0;
      out.push("乗り替わり: オーナーの判断で、次のレースはほかの騎手が乗ることになった");
    } else if (place <= 5) out.push("オーナー「よし、この調子で頼む」乗り替わりの話は消えた");
  } else if (c.slump >= 3 && c.cls < CLASSES.length - 1) {
    c.warned = true;
    out.push("オーナー「次も掲示板 (5着以内) を外したら、乗り替わりだ」");
  }
  if (rnd() < 0.05) {
    for (const k of Object.keys(c.horse.stats))
      c.horse.stats[k] = clamp(c.horse.stats[k] - 3);
    c.cond = 0;
    c.trained = true; // 休養中は調教できない
    out.push("ケガ: 脚を痛めて休養。能力が少し落ち、今回は調教できない");
  }
  if (promoted && SKILL_AT.includes(c.cls)) {
    const left = Object.keys(SKILLS).filter((k) => !c.horse.skills?.includes(k));
    const a = left.splice(Math.floor(rnd() * left.length), 1)[0];
    const b = left[Math.floor(rnd() * left.length)];
    c.skillOffer = [a, b].filter(Boolean);
    out.push("昇級のごほうび: スキルを 1 つ覚えられる");
  }
  return out;
}

/**
 * 乗り替わりのレース: ほかの騎手 (AI) が自分の馬に乗り、結果だけが記録される。
 * 返り値は finishRace の結果に place を足したもの
 */
export function subRace(c) {
  const race = nextRace(c);
  const field = buildField(race, { ...c.horse, cond: raceCond(c, race) }, c.rival);
  const course = courseOf(race.course);
  const sim = createRace({
    track: new Track(course.straight, course.turn),
    distance: race.distance,
    surface: race.surface,
    going: race.going,
    seed: race.seed,
    field: field.map((f) => ({ ...f, isPlayer: false, cond: condFactor(f.cond) })),
  });
  while (!sim.done) step(sim, 1 / 30, {});
  const me = field.findIndex((f) => f.isPlayer);
  const place = results(sim).findIndex((r) => r.index === me) + 1;
  c.subNext = false;
  const out = finishRace(c, race, place, field.length, { sub: true, pop: field[me].pop });
  c.notes = [`乗り替わりのレース (${race.name}) は ${place}着。次からまたあなたが乗る`, ...out.events];
  return { ...out, place, race };
}

/** 調教の種類。gain = 伸びる能力、cond = 調子の変化 */
export const TRAININGS = [
  { id: "spd", name: "坂路で併せ馬", desc: "スピードを鍛える", stat: "spd" },
  { id: "sta", name: "ウッドで長め", desc: "スタミナを鍛える", stat: "sta" },
  { id: "pow", name: "ゲート・ダッシュ", desc: "瞬発力を鍛える", stat: "pow" },
  { id: "guts", name: "プールと坂路", desc: "根性を鍛える", stat: "guts" },
  {
    id: "rest",
    name: "放牧でリフレッシュ",
    desc: "調子を上げる (能力は伸びない)",
    stat: null,
  },
];

/** 調教する。返り値 { gain, condDelta } */
export function train(c, id, rnd = Math.random) {
  const t = TRAININGS.find((x) => x.id === id);
  let gain = 0,
    condDelta = 0;
  if (t.stat) {
    gain = Math.round(6 + rnd() * 3);
    c.horse.stats[t.stat] = clamp(c.horse.stats[t.stat] + gain);
    const r = rnd();
    condDelta = r < 0.25 ? -1 : r > 0.8 ? 1 : 0;
  } else condDelta = 2;
  c.cond = Math.max(0, Math.min(4, c.cond + condDelta));
  c.trained = true;
  return { gain, condDelta, stat: t.stat };
}

// --- セーブ (ブラウザの localStorage。使えない環境では何もしない) ---
const KEY = "jockey-road-save";
const HALL = "jockey-road-hall";
const store = () => {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
};
export function save(c) {
  try {
    store()?.setItem(KEY, JSON.stringify(c));
  } catch {}
}
export function load() {
  try {
    const c = JSON.parse(store()?.getItem(KEY) || "null");
    return c?.v === 1 ? c : null;
  } catch {
    return null;
  }
}
export function clearSave() {
  try {
    store()?.removeItem(KEY);
  } catch {}
}
/** 殿堂 (引退した馬の記録) */
export function hall() {
  try {
    return JSON.parse(store()?.getItem(HALL) || "[]");
  } catch {
    return [];
  }
}
export function addHall(c, triple) {
  const list = hall();
  list.unshift({
    name: c.horse.name,
    coat: c.horse.coat,
    races: c.races,
    wins: c.wins,
    money: c.money,
    triple,
    gi: c.history
      .filter((h) => h.className === "GI" && h.place === 1)
      .map((h) => h.name),
    at: new Date().toISOString().slice(0, 10),
  });
  try {
    store()?.setItem(HALL, JSON.stringify(list.slice(0, 30)));
  } catch {}
}

// --- ゴースト (コース・馬場・距離ごとの自己ベストの走り。操作の記録とレースの条件) ---
const GHOSTS = "jockey-road-ghosts";
export const ghostKey = (race) => `${race.course}-${race.surface}-${race.distance}`;
function ghostMap() {
  try {
    return JSON.parse(store()?.getItem(GHOSTS) || "{}");
  } catch {
    return {};
  }
}
export const ghostFor = (key) => ghostMap()[key] ?? null;
/** 自己ベストなら保存して true を返す (古いものから消し、30 コースぶんまで) */
export function saveGhost(key, data) {
  const m = ghostMap();
  if (m[key] && m[key].time <= data.time) return false;
  m[key] = { ...data, at: Date.now() };
  const keep = Object.entries(m).sort((a, b) => b[1].at - a[1].at).slice(0, 30);
  try {
    store()?.setItem(GHOSTS, JSON.stringify(Object.fromEntries(keep)));
  } catch {}
  return true;
}

// --- 通信対戦 ---
/**
 * 部屋から配られたシードで、全員が同じレースと出走表を作る (同じシードなら必ず同じ)。
 * 人間の馬は全員同じ能力 (腕で勝負)。名前の違いで出走表が変わらないよう、作るときは仮の名前にして後で差し替える
 */
export function versusRace(seed, myName) {
  const rnd = seeded(seed * 7 + 3);
  const course = pick(rnd, COURSES);
  const distance = pick(rnd, [1200, 1600, 2000, 2400]);
  const surface = rnd() < 0.75 ? "芝" : "ダート";
  const race = { name: `${course.name} ${surface}${distance}m`, course: course.name, distance, surface, cls: 5, className: "通信対戦", n: 12, prize: 0, seed, ...weatherOf(seed) };
  const me = { name: "あなた", coat: "鹿毛", style: 1, stats: { spd: 66, sta: 66, pow: 66, guts: 66 }, cond: 2 };
  const field = buildField(race, me, null).map((f) => (f.isPlayer ? { ...f, name: myName } : f));
  return { race, field, night: seeded(seed)() < 0.25 };
}

// ==================================================================================
// physics.js — レースの中身 (速さ・スタミナ・位置取り・ライバルの作戦)
// ==================================================================================
// three.js を使わない純粋な計算だけを置く。Node でもそのまま動くので tests/ から検証できる。
// 3D の描画 (race3d.js) は、ここで決まった位置 (d, lane) を毎フレーム写すだけ。
//
// 単位: 距離 m、速さ m/秒、時間 秒。
//   d    … スタートからの走行距離 (0 〜 D)
//   lane … 内ラチからの距離 (1.0 が最内)
//
// ゲームの手触りを決める式は 1 か所 (下の定数) にまとめてある。調整するときはここを触る。

export const TRACK_W = 24; // コース幅
export const HORSE_LEN = 2.5; // 馬の体長
export const LANE_STEP = 1.3; // 1 回の進路変更で動く幅 (馬 1 頭分)
const LANE_MIN = 1.0;
const LANE_MAX = TRACK_W - 1.5;

// 走り方 (mode) ごとの巡航速度に対する倍率と、スタミナの消費 (毎秒)
const MODE_FACTOR = { hold: 0.975, cruise: 1.0, push: 1.03 };
const DRAIN = { hold: 0.4, cruise: 0.58, push: 1.0, spurt: 1.3 };
const SPURT_ZONE = 700; // 残りこの距離から「押す」= スパート (脚ためで伸びが変わる)
const DRAFT_SAVE = 0.75; // 風よけ (前の馬の真後ろ) にいると消費がこの倍率になる
const WHIP_COST = 3;
const WHIP_TIME = 1.3;
export const WHIPS = 4;
// 馬場状態: v = 巡航速度の倍率、drain = スタミナ消費の倍率。芝は渋るほど遅く重い。
// ダートは湿ると締まって少し速くなる (脚抜きがいい) が、不良まで行くと消耗が増える
export const GOINGS = ["良", "稍重", "重", "不良"];
const GOING = {
  芝: { 良: [1, 1], 稍重: [0.99, 1.06], 重: [0.975, 1.12], 不良: [0.96, 1.2] },
  ダート: {
    良: [1, 1],
    稍重: [1.005, 1.02],
    重: [1.01, 1.05],
    不良: [1.005, 1.1],
  },
};
// 追い比べ: 直線の残り DUEL_ZONE m で横に馬体を併せると、根性のぶんだけ伸びる
const DUEL_ZONE = 400;
const duelBoost = (guts) => 0.1 + guts * 0.004;
// スキル: キャリアで覚える特技。効き目はここ (step の中) だけで決める
export const SKILLS = {
  末脚: "スパートの伸びが 15% 増える",
  好位追走: "風よけの効きがよくなり、脚もたまりやすい",
  根性: "追い比べで 1.6 倍伸びる",
  先手必勝: "スタートの加速が鋭く、好スタートの受付が長い",
  不屈: "スタミナが切れても失速が小さい",
  道悪巧者: "渋った馬場 (稍重〜不良) を苦にしない",
};

/** 能力 (0〜100 くらい) → 巡航速度 (m/秒)。ダートは少し遅い */
export const cruiseSpeed = (stats, surface) =>
  (surface === "ダート" ? 14.8 : 15.3) + stats.spd * 0.022;
/** スタミナの最大値 */
export const staminaMax = (stats) => 70 + stats.sta * 0.8;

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
 * field: [{ name, stats: {spd, sta, pow, guts}, style (0 逃げ / 1 先行 / 2 差し / 3 追込), cond (調子の倍率), isPlayer }]
 */
export function createRace({
  track,
  distance,
  surface = "芝",
  going = "良",
  field,
  seed = 1,
}) {
  const rnd = seeded(seed);
  const [goV, goDrain] = (GOING[surface] ?? GOING.芝)[going] ?? [1, 1];
  const has = (f, k) => !!f.skills?.includes(k);
  const n = field.length;
  const gap = Math.min(TRACK_W - 3, 1.35 * n) / n;
  const race = {
    track,
    D: distance,
    surface,
    going,
    goDrain,
    t: 0,
    rnd,
    startS: track.finish - distance,
    runners: [],
    finishOrder: [],
    events: [],
    done: false,
    leader: -1,
    flags: {},
  };
  field.forEach((f, i) => {
    const mud = has(f, "道悪巧者");
    const vc =
      cruiseSpeed(f.stats, surface) * (f.cond ?? 1) * (mud ? Math.max(1, goV) : goV);
    race.runners.push({
      ...f,
      index: i,
      vc,
      d: 0,
      lane: 1.2 + i * gap,
      laneTarget: 1.2 + i * gap,
      v: 0,
      stamina: staminaMax(f.stats),
      staminaMax: staminaMax(f.stats),
      charge: 0.2,
      whips: WHIPS,
      whipT: 0,
      whipCd: 0,
      mode: "cruise",
      blocked: false,
      drafting: false,
      duel: null, // 追い比べの相手の index
      sk: Object.fromEntries(Object.keys(SKILLS).map((k) => [k, has(f, k)])),
      goDrain: mud ? 1 : goDrain,
      tired: false,
      finished: false,
      finishT: null,
      // プレイヤーは「押す」を押した瞬間に飛び出す。ライバルは 0〜0.3 秒のばらつき
      startDelay: f.isPlayer ? null : rnd() * 0.3,
      ai: f.isPlayer
        ? null
        : {
            spurtAt: [520, 580, 660, 720][f.style ?? 1] + (rnd() - 0.5) * 160,
            nextThink: 0,
            whipGap: 0.9 + rnd() * 1.2,
            nextWhip: 0,
          },
    });
  });
  return race;
}

const emit = (race, type, data = {}) =>
  race.events.push({ type, t: race.t, ...data });
export const remaining = (race, r) => race.D - r.d;
/** 最後の直線に入ったか (直線コースは残り 400m から) */
export const inFinalStraight = (race, r) =>
  race.track.straightOnly
    ? remaining(race, r) <= 400
    : remaining(race, r) <= race.track.finish;
/** 現在の順位 (0 が先頭)。ゴールした馬はゴール順で固定 */
export function standings(race) {
  const done = race.finishOrder.map((i) => race.runners[i]);
  const running = race.runners
    .filter((r) => !r.finished)
    .sort((a, b) => b.d - a.d);
  return [...done, ...running];
}

/** 横に並んでいる馬がいて、その進路に入れないか */
function laneOccupied(race, r, lane, ahead = HORSE_LEN * 1.05) {
  return race.runners.some(
    (o) =>
      o !== r &&
      !o.finished &&
      o.d - r.d < ahead &&
      r.d - o.d < HORSE_LEN * 1.05 &&
      Math.abs(o.lane - lane) < 1.15,
  );
}

// --- ライバルの作戦 ---
// 脚質ごとに序盤・中盤の走り方を決め、残り spurtAt m から「押す」。直線ではときどきムチ。
// スタミナが残りの距離に対して足りなくなりそうなら抑える。
// 進路は「なるべく内、ただし前が詰まっていたら外へ」を 0.4 秒ごとに考える。
function think(race, r) {
  const ai = r.ai,
    u = r.d / race.D,
    rem = remaining(race, r);
  const style = r.style ?? 1;
  let mode;
  if (rem < ai.spurtAt) mode = "push";
  else if (u < 0.25) mode = ["push", "cruise", "hold", "hold"][style];
  else if (u < 0.6) mode = ["cruise", "cruise", "hold", "hold"][style];
  else mode = ["cruise", "cruise", "cruise", "hold"][style];
  // 体力の配分: 残り距離の割に減りすぎていたら抑える
  if (rem > ai.spurtAt && r.stamina / r.staminaMax < (rem / race.D) * 0.75)
    mode = "hold";
  r.mode = mode;

  if (race.t >= ai.nextThink) {
    ai.nextThink = race.t + 0.4;
    const wantFaster = r.blocked || mode === "push";
    let best = r.laneTarget;
    for (let cand = LANE_MIN; cand <= LANE_MAX; cand += LANE_STEP) {
      // 遠くへは一度に動かない (外を回りすぎない)
      if (cand > r.lane + LANE_STEP * 2.2) break;
      if (!laneOccupied(race, r, cand, wantFaster ? 7 : HORSE_LEN * 1.05)) {
        best = cand;
        break;
      }
    }
    r.laneTarget = best;
  }
  if (
    inFinalStraight(race, r) &&
    r.whips > 0 &&
    race.t >= ai.nextWhip &&
    rem < 420
  ) {
    ai.nextWhip = race.t + ai.whipGap;
    whip(race, r);
  }
}

function whip(race, r) {
  if (r.whips <= 0 || r.whipCd > 0 || !inFinalStraight(race, r) || r.finished)
    return false;
  r.whips--;
  r.whipT = WHIP_TIME;
  r.whipCd = 0.6;
  r.stamina = Math.max(0, r.stamina - WHIP_COST);
  emit(race, "whip", { index: r.index });
  return true;
}

/**
 * 時間を dt 秒進める。input はプレイヤーの操作:
 *   mode: "hold" | "cruise" | "push"、lane: -1 (内へ) / +1 (外へ) / 0、whip: true ならムチ
 * lane と whip は 1 回分の操作で、呼び出し側は送ったら消す。
 */
export function step(race, dt, input = {}) {
  if (race.done) return;
  race.t += dt;
  const player = race.runners.find((r) => r.isPlayer);
  // プレイヤーのスタート: 押した瞬間 (遅くても 1.2 秒で自動で出る)
  if (
    player &&
    player.startDelay == null &&
    (input.mode === "push" || race.t > 1.2)
  ) {
    player.startDelay = race.t;
    const good = player.sk.先手必勝 ? 0.35 : 0.25;
    const kind =
      race.t < good ? "goodStart" : race.t > 0.7 ? "lateStart" : "start";
    if (kind === "goodStart") player.v = 5;
    emit(race, kind, { index: player.index, reaction: race.t });
  }

  for (const r of race.runners) {
    r.whipT = Math.max(0, r.whipT - dt);
    r.whipCd = Math.max(0, r.whipCd - dt);
    if (r.finished) {
      r.v += (7 - r.v) * Math.min(1, dt * 0.6);
      r.d += r.v * dt;
      continue;
    }
    if (r.isPlayer) {
      r.mode = input.mode ?? "cruise";
      if (input.lane) {
        const want = Math.min(
          LANE_MAX,
          Math.max(LANE_MIN, r.laneTarget + input.lane * LANE_STEP),
        );
        if (want !== r.laneTarget) {
          if (laneOccupied(race, r, want))
            emit(race, "sideBlocked", { index: r.index });
          else r.laneTarget = want;
        }
      }
      if (input.whip && !whip(race, r))
        emit(race, "noWhip", { index: r.index });
    } else think(race, r);

    const rem = remaining(race, r);
    let target = r.vc * MODE_FACTOR[r.mode];
    const spurt = r.mode === "push" && rem < SPURT_ZONE;
    if (spurt)
      target +=
        (0.3 + r.stats.pow * 0.012) * (0.3 + 1.2 * r.charge) * (r.sk.末脚 ? 1.15 : 1);
    if (r.whipT > 0) target += 0.9 + r.stats.guts * 0.008;
    // 追い比べ: 横 1〜3m・前後半馬身以内に並ぶ相手がいたら、根性で伸びる (詰まっている馬は除く)
    let duel = null;
    if (inFinalStraight(race, r) && rem < DUEL_ZONE && r.stamina > 0) {
      for (const o of race.runners) {
        if (o === r || o.finished) continue;
        const side = Math.abs(o.lane - r.lane);
        if (Math.abs(o.d - r.d) < HORSE_LEN * 0.6 && side > 1.0 && side < 3) {
          duel = o;
          break;
        }
      }
    }
    if (duel) target += duelBoost(r.stats.guts) * (r.sk.根性 ? 1.6 : 1);
    if (r.isPlayer && duel && r.duel !== duel.index)
      emit(race, "duel", { index: r.index, other: duel.index });
    r.duel = duel ? duel.index : null;
    if (r.stamina <= 0) {
      target = r.vc * ((r.sk.不屈 ? 0.9 : 0.84) + r.stats.guts * 0.0007);
      if (!r.tired) {
        r.tired = true;
        emit(race, "tired", { index: r.index });
      }
    }
    // 前が詰まっていたら、前の馬より速くは走れない
    let ahead = null,
      draft = false;
    for (const o of race.runners) {
      if (o === r || o.finished) continue;
      const gap = o.d - r.d,
        side = Math.abs(o.lane - r.lane);
      if (
        gap > 0 &&
        gap < HORSE_LEN * 1.3 &&
        side < 1.1 &&
        (!ahead || o.d < ahead.d)
      )
        ahead = o;
      if (gap > 0 && gap < 6 && side < 1.4) draft = true;
    }
    const wasBlocked = r.blocked;
    r.blocked = !!ahead && target > ahead.v;
    if (r.blocked) target = ahead.v;
    if (r.blocked && !wasBlocked && r.isPlayer && rem < SPURT_ZONE)
      emit(race, "blocked", { index: r.index });
    r.drafting = draft;
    if (r.startDelay == null || race.t < r.startDelay) target = 0;

    const acc = (0.55 + r.stats.pow * 0.006) * (r.sk.先手必勝 && r.d < 200 ? 1.4 : 1);
    r.v += (target - r.v) * Math.min(1, dt * acc);
    // 前が詰まって抑えさせられている間は「抑える」と同じだけしか疲れない
    const drain = r.blocked ? DRAIN.hold : spurt ? DRAIN.spurt : DRAIN[r.mode];
    if (r.startDelay != null && race.t >= r.startDelay)
      r.stamina = Math.max(
        0,
        r.stamina -
          drain * r.goDrain * (draft ? (r.sk.好位追走 ? 0.62 : DRAFT_SAVE) : 1) * dt,
      );

    // 脚ため: 中盤に抑えるか風よけにいるとたまり、早く押すと減る
    const u = r.d / race.D;
    if (u > 0.08 && rem > SPURT_ZONE) {
      const gain =
        { hold: 0.016, cruise: 0.006, push: -0.02 }[r.mode] +
        (draft ? (r.sk.好位追走 ? 0.012 : 0.008) : 0);
      r.charge = Math.min(1, Math.max(0, r.charge + gain * dt));
    }

    // 横の移動 (毎秒 2m まで)。コーナーで外を回ると、そのぶん進みが遅い
    const dl = r.laneTarget - r.lane;
    r.lane += Math.sign(dl) * Math.min(Math.abs(dl), 2 * dt);
    const s = race.startS + r.d;
    const curve = race.track.inCurve(s)
      ? race.track.R / (race.track.R + r.lane - LANE_MIN)
      : 1;
    const prev = r.d;
    r.d += r.v * dt * curve;
    if (r.d >= race.D) {
      r.finished = true;
      r.finishT = race.t - (dt * (r.d - race.D)) / Math.max(1e-6, r.d - prev);
      race.finishOrder.push(r.index);
      emit(race, "finish", { index: r.index, place: race.finishOrder.length });
    }
  }

  // 重なり防止: 横に並んで重なったら、外側の馬 (プレイヤー以外) を外へ
  for (const a of race.runners) {
    for (const b of race.runners) {
      if (a === b || a.finished || b.finished) continue;
      if (
        Math.abs(a.d - b.d) < HORSE_LEN * 0.95 &&
        Math.abs(a.lane - b.lane) < 1.0
      ) {
        const outer = a.lane >= b.lane ? a : b;
        const mover = outer.isPlayer ? (outer === a ? b : a) : outer;
        const dir = mover === outer ? 1 : -1;
        mover.lane = Math.min(
          LANE_MAX,
          Math.max(LANE_MIN, mover.lane + dir * 1.5 * dt),
        );
        if (!mover.isPlayer) mover.laneTarget = mover.lane;
      }
    }
  }

  // 実況のきっかけ
  const order = standings(race);
  const lead = order[0];
  if (lead && lead.index !== race.leader && race.t > 3)
    emit(race, "leader", { index: lead.index });
  if (lead) race.leader = lead.index;
  const f = race.flags,
    leadRem = lead ? remaining(race, lead) : 0;
  if (
    !race.track.straightOnly &&
    !f.corner &&
    leadRem < race.track.finish + Math.PI * race.track.R * 0.5 &&
    leadRem > race.track.finish
  ) {
    f.corner = true;
    emit(race, "finalCorner");
  }
  if (!f.straight && lead && inFinalStraight(race, lead)) {
    f.straight = true;
    emit(race, "straight");
  }
  if (!f.r200 && leadRem < 200) {
    f.r200 = true;
    emit(race, "remain200");
  }
  if (race.finishOrder.length === race.runners.length) {
    race.done = true;
    emit(race, "done");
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

const MODES = ["hold", "cruise", "push"];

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

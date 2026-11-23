// node --test tests/  で実行
import test from "node:test";
import assert from "node:assert/strict";
import { runRace } from "./bots.mjs";
import { margin, Track, createRace, step } from "../js/physics.js";

const avgPlace = (opts) => {
  let sum = 0;
  for (let seed = 1; seed <= 30; seed++) sum += runRace({ ...opts, seed }).place;
  return sum / 30;
};

test("全頭がゴールし、勝ちタイムが現実的 (芝 2000m で約 2 分)", () => {
  const { race, time } = runRace({ bot: "smart", seed: 7 });
  assert.equal(race.finishOrder.length, race.runners.length);
  assert(time > 110 && time < 130, `勝ちタイム ${time}`);
});

test("同じシードなら同じ結果", () => {
  const a = runRace({ bot: "smart", seed: 11 }), b = runRace({ bot: "smart", seed: 11 });
  assert.deepEqual(a.race.finishOrder, b.race.finishOrder);
});

test("2000m では、ずっと押すより「ためて最後に伸ばす」ほうが強い", () => {
  assert(avgPlace({ bot: "smart" }) + 3 < avgPlace({ bot: "pushAll" }));
});

test("何もしない (巡航のまま) では勝てない", () => {
  assert(avgPlace({ bot: "idle" }) > 7);
});

test("能力差は効く: 相手が格上なら負け、格下なら勝つ", () => {
  assert(avgPlace({ bot: "smart", aiBase: 64 }) > 8);
  assert(avgPlace({ bot: "smart", aiBase: 40 }) < 1.5);
});

test("コーナーは外を回るほど遠回り", () => {
  const t = new Track(500, "右");
  assert(t.inCurve(t.S + 10) && !t.inCurve(10));
});

test("着差の表記", () => {
  assert.equal(margin(0.1), "ハナ");
  assert.equal(margin(0.6), "クビ");
  assert.equal(margin(3.6), "1 1/2馬身");
  assert.equal(margin(40), "大差");
});

test("芝の不良馬場は良馬場より時計がかかる", () => {
  const t = (going) => runRace({ bot: "smart", seed: 3, going }).time;
  assert(t("不良") > t("良") + 3, `良 ${t("良")} 不良 ${t("不良")}`);
});

test("追い比べ: 直線で並んだら根性の強いほうが前に出る", () => {
  const field = [50, 90].map((guts, i) => ({ name: `G${guts}`, stats: { spd: 50, sta: 50, pow: 50, guts }, style: 1, isPlayer: i === 0 }));
  const race = createRace({ track: new Track(525.9, "左"), distance: 1000, field, seed: 1 });
  // 残り 380m・横 2m で並べてから、同じ操作で走らせる
  race.runners.forEach((r, i) => Object.assign(r, { d: 620, v: 16, lane: 1.2 + i * 2, laneTarget: 1.2 + i * 2, startDelay: 0 }));
  Object.assign(race.runners[1].ai, { spurtAt: 9999, nextWhip: Infinity, nextThink: Infinity }); // 相手も押すだけ・ムチなし・進路そのまま
  const duels = [];
  for (let k = 0; k < 60 * 30 && !race.done; k++) {
    step(race, 1 / 60, { mode: "push" });
    duels.push(...race.events.splice(0).filter((e) => e.type === "duel"));
  }
  assert.equal(race.finishOrder[0], 1);
  assert(duels.length >= 1);
});

test("スキル: 末脚・道悪巧者は効き、覚えていない馬は変わらない", () => {
  const avg = (opts) => {
    let sum = 0;
    for (let seed = 1; seed <= 30; seed++) sum += runRace({ bot: "smart", seed, aiBase: 54, ...opts }).place;
    return sum / 30;
  };
  assert(avg({ skills: ["末脚"] }) < avg({}), "末脚で着順が上がる");
  assert(avg({ skills: ["道悪巧者"], going: "不良" }) < avg({ going: "不良" }), "道悪巧者は不良で強い");
  assert.equal(runRace({ bot: "smart", seed: 5, skills: [] }).time, runRace({ bot: "smart", seed: 5 }).time);
});

test("リプレイ: 記録した操作を流し直すと、まったく同じレースになる", async () => {
  const { InputLog } = await import("../js/physics.js");
  const { BOTS } = await import("./bots.mjs");
  const make = () => runRace({ bot: "idle", seed: 9 }).race; // 同じ条件の新しいレース (走り終えたものは使わない)
  const field = make().runners.map((r) => ({ name: r.name, stats: r.stats, style: r.style, isPlayer: r.isPlayer }));
  const fresh = () => createRace({ track: new Track(525.9, "左"), distance: 2000, field, seed: 9 });
  const a = fresh(), rec = new InputLog();
  for (let k = 0; !a.done; k++) {
    const i = BOTS.smart(a, a.runners[0]);
    rec.record(k, i);
    step(a, 1 / 120, i);
  }
  const b = fresh(), play = new InputLog(JSON.parse(JSON.stringify(rec.log)));
  for (let k = 0; !b.done; k++) step(b, 1 / 120, play.at(k));
  assert.deepEqual(b.finishOrder, a.finishOrder);
  assert.equal(b.runners[0].finishT, a.runners[0].finishT);
});

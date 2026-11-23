import test from "node:test";
import assert from "node:assert/strict";
import {
  candidates,
  newCareer,
  nextRace,
  buildField,
  finishRace,
  train,
  CLASSES,
  condFactor,
  courseOf,
  wakuOf,
  weatherOf,
  raceCond,
  subRace,
  learnSkill,
  isTrip,
} from "../js/career.js";
import { Track, createRace, step, results, seeded } from "../js/physics.js";
import { BOTS } from "./bots.mjs";

/** ボット (smart) でキャリアを最後まで遊ぶ */
export function playCareer(seed) {
  const c = newCareer(candidates(seed)[1], seed);
  const rnd = seeded(seed);
  while (!c.retired && c.races < 200) {
    if (c.skillOffer) learnSkill(c, c.skillOffer[0]);
    if (c.subNext) {
      subRace(c);
      continue;
    }
    const race = nextRace(c);
    const field = buildField(race, { ...c.horse, cond: raceCond(c, race) }, c.rival);
    const course = courseOf(race.course);
    const sim = createRace({
      track: new Track(course.straight, course.turn),
      distance: race.distance,
      surface: race.surface,
      going: race.going,
      seed: race.seed,
      field: field.map((f) => ({ ...f, cond: condFactor(f.cond) })),
    });
    const me = sim.runners.find((r) => r.isPlayer);
    while (!sim.done) step(sim, 1 / 30, BOTS.smart(sim, me));
    const place = results(sim).findIndex((r) => r.isPlayer) + 1;
    finishRace(c, race, place, field.length);
    // いちばん低い能力を鍛える (調子が悪ければ休む)
    if (c.cond <= 0) train(c, "rest", rnd);
    else
      train(
        c,
        Object.entries(c.horse.stats).sort((a, b) => a[1] - b[1])[0][0],
        rnd,
      );
  }
  return c;
}

test("出走表: 頭数・枠・人気がそろう", () => {
  const c = newCareer(candidates(1)[0], 1);
  const race = nextRace(c);
  const f = buildField(race, { ...c.horse, cond: 2 }, c.rival);
  assert.equal(f.length, CLASSES[0].n);
  assert.equal(f.filter((x) => x.isPlayer).length, 1);
  assert.deepEqual(
    f.map((x) => x.pop).sort((a, b) => a - b),
    f.map((_, i) => i + 1),
  );
  assert.equal(wakuOf(18, 18), 8);
  assert.equal(wakuOf(1, 18), 1);
});

test("ボットでもキャリアを最後 (GI 3 戦) までやり切れて、長すぎない", () => {
  const counts = [1, 2, 3].map((s) => playCareer(s).races);
  console.log("引退までのレース数", counts);
  for (const n of counts) assert(n >= 12 && n <= 60, `${n} レース`);
});

test("天気と馬場: 同じ seed なら同じ、雨なら渋る", () => {
  const all = Array.from({ length: 300 }, (_, i) => weatherOf(i));
  assert.deepEqual(weatherOf(42), weatherOf(42));
  assert(all.every((w) => w.weather !== "雨" || w.going !== "良"));
  assert(
    all.some((w) => w.going === "不良") && all.some((w) => w.going === "良"),
  );
});

test("イベント: 乗り替わり・スキル・遠征が起き、同じ seed なら同じ", () => {
  const runs = [1, 2, 3, 4, 5, 6].map((s) => playCareer(s));
  assert(runs.every((c) => (c.horse.skills ?? []).length >= 1), "昇級でスキルを覚える");
  assert.deepEqual(playCareer(4).history, playCareer(4).history);
  const c = newCareer(candidates(1)[0], 1);
  c.home = "美浦";
  assert(isTrip(c, "阪神") && isTrip(c, "札幌") && !isTrip(c, "東京"));
  // 3 回続けて掲示板を外すと警告、次も外すと乗り替わり → AI が乗って 1 戦が記録される
  for (let i = 0; i < 3; i++) finishRace(c, nextRace(c), 9, 9);
  assert(c.warned);
  finishRace(c, nextRace(c), 9, 9);
  assert(c.subNext);
  const out = subRace(c);
  assert(!c.subNext && c.history.at(-1).sub && out.place >= 1);
});

test("通信対戦: 同じシードなら名前が違っても同じレース・同じ相手", async () => {
  const { versusRace } = await import("../js/career.js");
  const a = versusRace(12345, "たろう"), b = versusRace(12345, "サクラボルト");
  assert.equal(a.race.course, b.race.course);
  assert.deepEqual(a.field.map((f) => f.isPlayer ? "me" : f.name), b.field.map((f) => f.isPlayer ? "me" : f.name));
  assert.deepEqual(a.field.map((f) => f.stats), b.field.map((f) => f.stats));
  assert.equal(a.field.find((f) => f.isPlayer).name, "たろう");
});

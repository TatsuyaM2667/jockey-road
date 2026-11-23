// ボット同士でレースを回して、操作の上手さと能力差が着順にどう効くかを見る (調整用)
import { Track, createRace, step, standings, remaining, inFinalStraight, results } from "../js/physics.js";

export const BOTS = {
  // 中盤は抑えて風よけ、残り 650m から押し、直線でムチ、詰まったら外へ
  smart(race, me) {
    const rem = remaining(race, me), u = me.d / race.D;
    const input = { mode: rem < 650 ? "push" : u < 0.1 ? "push" : "hold" };
    const settled = Math.abs(me.lane - me.laneTarget) < 0.2;
    if (settled && me.blocked && rem < 800) input.lane = 1;
    else if (settled && !me.blocked && me.lane > 1.5 && rem > 800) input.lane = -1;
    // 長距離は体力に合わせて仕掛けを遅らせる
    if (rem < 650 && me.stamina < rem / 17 * 1.3 * 0.8) input.mode = "cruise";
    if (inFinalStraight(race, me) && rem < 450 && me.whipCd <= 0) input.whip = true;
    return input;
  },
  pushAll: () => ({ mode: "push" }),
  idle: () => ({ mode: "cruise" }),
};

export function runRace({ bot, seed, n = 10, aiBase = 50, me = { spd: 50, sta: 50, pow: 50, guts: 50 }, distance = 2000, straight = 525.9, turn = "左", surface = "芝", going = "良", skills = [] }) {
  const rnd = (k) => ((Math.sin(seed * 97 + k * 13.7) + 1) / 2);
  const field = Array.from({ length: n }, (_, i) => i === 0
    ? { name: "あなた", stats: me, style: 2, isPlayer: true, skills }
    : { name: `R${i}`, stats: Object.fromEntries(["spd", "sta", "pow", "guts"].map((k, j) => [k, aiBase + (rnd(i * 4 + j) - 0.5) * 16])), style: i % 4 });
  const race = createRace({ track: new Track(straight, turn), distance, surface, going, field, seed });
  let guard = 0;
  while (!race.done && guard++ < 60 * 400) step(race, 1 / 60, BOTS[bot](race, race.runners[0]));
  const res = results(race);
  return { place: res.findIndex((x) => x.isPlayer) + 1, time: res[0].time, race };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const [bot, aiBase] of [["smart", 50], ["pushAll", 50], ["idle", 50], ["smart", 58], ["smart", 66], ["smart", 42]]) {
    for (const distance of [1200, 2000, 3000]) {
      const places = [], times = [];
      for (let seed = 1; seed <= 60; seed++) { const r = runRace({ bot, seed, aiBase, distance }); places.push(r.place); times.push(r.time); }
      const avg = places.reduce((a, b) => a + b) / places.length;
      console.log(bot.padEnd(8), "AI", aiBase, String(distance).padStart(4) + "m", "平均", avg.toFixed(2), "勝率", (places.filter((p) => p === 1).length / places.length * 100).toFixed(0) + "%", "3着内", (places.filter((p) => p <= 3).length / places.length * 100).toFixed(0) + "%", "勝ちタイム", (times.reduce((a, b) => a + b) / times.length).toFixed(1));
    }
  }
}

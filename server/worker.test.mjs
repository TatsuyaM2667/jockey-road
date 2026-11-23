// node --test server/  で実行 (D1 は使わず、入力チェックだけ確かめる)
import test from "node:test";
import assert from "node:assert/strict";
import { validate } from "./worker.js";

test("ランキングの入力チェック", () => {
  const ok = { jockey: "たろう", horse: "サクラボルト", races: 15, wins: 6, money: 52000, triple: true, gi: ["皐月賞", "日本ダービー", "菊花賞"] };
  assert.deepEqual(validate(ok), ok);
  assert.equal(validate({ ...ok, wins: 16 }), null);
  assert.equal(validate({ ...ok, money: -1 }), null);
  assert.equal(validate({ ...ok, jockey: "  " }), null);
  assert.equal(validate({ ...ok, gi: ["皐月賞"] }).triple, false);
  assert.equal(validate({ ...ok, jockey: "a\u0000b".repeat(10) }).jockey.length, 12);
});

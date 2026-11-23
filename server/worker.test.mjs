// node --test server/  で実行 (D1 は使わず、入力チェックだけ確かめる)
import test from "node:test";
import assert from "node:assert/strict";
import { validate, readMessage, cleanName, MAX_PLAYERS } from "./check.js";

test("ランキングの入力チェック", () => {
  const ok = { jockey: "たろう", horse: "サクラボルト", races: 15, wins: 6, money: 52000, triple: true, gi: ["皐月賞", "日本ダービー", "菊花賞"] };
  assert.deepEqual(validate(ok), ok);
  assert.equal(validate({ ...ok, wins: 16 }), null);
  assert.equal(validate({ ...ok, money: -1 }), null);
  assert.equal(validate({ ...ok, jockey: "  " }), null);
  assert.equal(validate({ ...ok, gi: ["皐月賞"] }).triple, false);
  assert.equal(validate({ ...ok, jockey: "a\u0000b".repeat(10) }).jockey.length, 12);
});

test("通信対戦のメッセージの確かめ", () => {
  assert.deepEqual(readMessage(JSON.stringify({ t: "pos", d: 100, lane: 3, v: 16, junk: "x" })), { t: "pos", d: 100, lane: 3, v: 16 });
  assert.equal(readMessage(JSON.stringify({ t: "pos", d: "1e9", lane: 3, v: 16 })), null);
  assert.equal(readMessage(JSON.stringify({ t: "pos", d: 1e9, lane: 3, v: 16 })).d, 5000);
  assert.deepEqual(readMessage(JSON.stringify({ t: "finish", time: 118.2 })), { t: "finish", time: 118.2 });
  assert.equal(readMessage("{bad json"), null);
  assert.equal(readMessage("x".repeat(400)), null);
  assert.equal(readMessage(JSON.stringify({ t: "go", seed: 1 })), null); // シードを配れるのは部屋だけ
  assert.equal(cleanName("  <b>名前\u0000</b>ながすぎるなまえだよね  "), "b名前/bながすぎるなま");
  assert.equal(cleanName(""), "騎手");
  assert.equal(MAX_PLAYERS, 8);
});

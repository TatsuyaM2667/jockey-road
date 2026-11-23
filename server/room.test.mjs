// 通信対戦の部屋 (room.js) を、Cloudflare なしで確かめる (WebSocket と ctx は代役)
import test from "node:test";
import assert from "node:assert/strict";
import { Room } from "./room.js";

function fakeRoom() {
  const sockets = [];
  const ctx = { acceptWebSocket: (ws) => sockets.push(ws), getWebSockets: () => sockets.filter((w) => !w.closed) };
  return new Room(ctx, {});
}
function fakeWs() {
  let att = null;
  const ws = {
    got: [],
    closed: false,
    send: (t) => ws.got.push(JSON.parse(t)),
    close: () => (ws.closed = true),
    serializeAttachment: (a) => (att = structuredClone(a)),
    deserializeAttachment: () => att,
    last: (t) => ws.got.filter((m) => m.t === t).at(-1),
  };
  return ws;
}

test("部屋: 最初に入った人がホスト。スタートはホストだけ、全員に同じシード", async () => {
  const room = fakeRoom(), a = fakeWs(), b = fakeWs();
  room.join(a, "たろう");
  room.join(b, "はなこ<script>");
  assert.equal(b.last("room").players.length, 2);
  assert.equal(b.last("room").host, a.last("room").you);
  assert.equal(b.last("room").players[1].name, "はなこscript"); // < > は消す
  await room.webSocketMessage(b, JSON.stringify({ t: "start" }));
  assert.equal(a.last("go"), undefined);
  await room.webSocketMessage(a, JSON.stringify({ t: "start" }));
  assert.ok(a.last("go").seed > 0);
  assert.equal(a.last("go").seed, b.last("go").seed);
});

test("部屋: 位置とゴールは本人以外へ流し、おかしなメッセージは捨てる。抜けたら知らせる", async () => {
  const room = fakeRoom(), a = fakeWs(), b = fakeWs();
  room.join(a, "A");
  room.join(b, "B");
  const aid = a.last("room").you;
  await room.webSocketMessage(a, JSON.stringify({ t: "pos", d: 100, lane: 2, v: 16 }));
  await room.webSocketMessage(a, JSON.stringify({ t: "finish", time: 118.2 }));
  await room.webSocketMessage(a, "garbage");
  await room.webSocketMessage(a, JSON.stringify({ t: "go", seed: 1 })); // シードを配れるのは部屋だけ
  assert.deepEqual(b.last("pos"), { t: "pos", d: 100, lane: 2, v: 16, id: aid });
  assert.deepEqual(b.last("finish"), { t: "finish", time: 118.2, id: aid });
  assert.equal(b.got.filter((m) => m.t === "go").length, 0);
  assert.equal(a.last("pos"), undefined); // 自分には返さない
  a.closed = true;
  await room.webSocketClose(a);
  assert.equal(b.last("left").id, aid);
  assert.equal(b.last("room").players.length, 1);
  assert.equal(b.last("room").host, b.last("room").you); // 残った人がホストになる
});

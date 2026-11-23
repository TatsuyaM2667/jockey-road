// 通信対戦の部屋 (Cloudflare Durable Objects。無料プランで使える SQLite 版)。
// 部屋番号 (数字 4 桁) ごとに 1 つ。WebSocket でつながった人どうしの話を中継するだけで、レースの計算はしない:
//   ホストが「スタート」→ 部屋がシード (乱数の種) を配る → 全員が同じシードで同じレースを手元で走らせる。
//   走っている間は自分の馬の位置を 1 秒に 10 回ほど送り、部屋はそれをほかの人へ流す。ゴールしたらタイムを送る。
// WebSocket は hibernation API で受けるので、話のない間は部屋が眠って課金されない。

import { DurableObject } from "cloudflare:workers";

import { MAX_PLAYERS, cleanName, readMessage } from "./check.js";

export class Room extends DurableObject {
  async fetch(req) {
    if (req.headers.get("Upgrade") !== "websocket") return new Response("WebSocket で接続してください", { status: 426 });
    const players = this.players();
    if (players.length >= MAX_PLAYERS) return new Response("満員です", { status: 409 });
    const pair = new WebSocketPair();
    this.join(pair[1], new URL(req.url).searchParams.get("name"));
    return new Response(null, { status: 101, webSocket: pair[0] });
  }

  /** 人を部屋に入れる。入った順番 (いちばん早い人がホスト) と名前は、眠っても消えないよう WebSocket 自体に持たせる */
  join(ws, name) {
    this.ctx.acceptWebSocket(ws);
    ws.serializeAttachment({ id: crypto.randomUUID().slice(0, 8), name: cleanName(name), joined: (this.seq = (this.seq ?? Date.now()) + 1) });
    this.broadcastRoom();
  }

  /** いまいる人 (入った順) */
  players() {
    return this.ctx
      .getWebSockets()
      .map((ws) => ({ ws, ...ws.deserializeAttachment() }))
      .filter((p) => p.id)
      .sort((a, b) => a.joined - b.joined);
  }

  send(ws, msg) {
    try {
      ws.send(JSON.stringify(msg));
    } catch {}
  }

  /** 部屋のようす (誰がいて、誰がホストか) を全員へ。you = 受け取る人自身の id */
  broadcastRoom() {
    const ps = this.players();
    const list = ps.map((p) => ({ id: p.id, name: p.name }));
    for (const p of ps) this.send(p.ws, { t: "room", you: p.id, host: ps[0]?.id, players: list });
  }

  async webSocketMessage(ws, text) {
    const me = ws.deserializeAttachment();
    const m = readMessage(text);
    if (!me?.id || !m) return;
    const ps = this.players();
    if (m.t === "start") {
      if (ps[0]?.id !== me.id) return; // スタートできるのはホストだけ
      const seed = (crypto.getRandomValues(new Uint32Array(1))[0] % 999_999_937) + 1;
      for (const p of ps) this.send(p.ws, { t: "go", seed });
      return;
    }
    // 位置とゴールは、送った本人以外へそのまま流す
    for (const p of ps) if (p.id !== me.id) this.send(p.ws, { ...m, id: me.id });
  }

  async webSocketClose(ws) {
    const me = ws.deserializeAttachment();
    ws.serializeAttachment({});
    try {
      ws.close(1000, "bye");
    } catch {}
    if (me?.id) for (const p of this.players()) this.send(p.ws, { t: "left", id: me.id });
    this.broadcastRoom();
  }

  async webSocketError(ws) {
    await this.webSocketClose(ws);
  }
}

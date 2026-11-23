// Durable Object の代役 (テスト用): ctx に WebSocket の出入りだけを持たせる
export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}

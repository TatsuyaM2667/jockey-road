// ==================================================================================
// online.js — オンラインのランキング (Cloudflare Workers + D1。サーバーは server/)
// ==================================================================================
// 送るのは「騎手名・馬名・戦績」だけ。通信できなくてもゲームは止めない (失敗は例外で返し、画面で知らせる)。
// shortcut: スコアはブラウザから送るので改ざんできてしまう。本気の大会にするならサーバーでレースを検証する

export const API = "https://jockey-road-ranking.miuranosuketatsuya06.workers.dev";

async function call(path, opts = {}) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 8000);
  try {
    const res = await fetch(API + path, { ...opts, signal: ctl.signal, headers: { "content-type": "application/json" } });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `通信に失敗しました (${res.status})`);
    return body;
  } finally {
    clearTimeout(timer);
  }
}

/** 上位 (獲得賞金の多い順) */
export const top = () => call("/api/scores?limit=50").then((b) => b.scores ?? []);

/** 引退した馬の成績を送る。entry = { jockey, horse, races, wins, money, triple, gi } */
export const submit = (entry) => call("/api/scores", { method: "POST", body: JSON.stringify(entry) });

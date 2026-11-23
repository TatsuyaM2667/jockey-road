// ジョッキーロードのランキング API (Cloudflare Workers + D1)
//   GET  /api/scores?limit=50  … 獲得賞金の多い順
//   POST /api/scores           … { jockey, horse, races, wins, money, triple, gi } を登録し、順位を返す
// ゲームは静的サイト・アプリのどこからでも呼ぶので CORS は全許可 (読み書きするのは公開のランキングだけ)。

const GI = ["皐月賞", "日本ダービー", "菊花賞"];
const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, OPTIONS",
  "access-control-allow-headers": "content-type",
};
const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...CORS } });

// 制御文字・前後の空白を除き、長さを制限する
const clean = (v, max) =>
  typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max) : "";
const int = (v, lo, hi) => (Number.isInteger(v) && v >= lo && v <= hi ? v : null);

/** 送られてきた成績を確かめる。おかしければ null */
export function validate(b) {
  if (!b || typeof b !== "object") return null;
  const jockey = clean(b.jockey, 12), horse = clean(b.horse, 20);
  const races = int(b.races, 1, 200), wins = int(b.wins, 0, 200), money = int(b.money, 0, 2_000_000);
  const gi = Array.isArray(b.gi) ? [...new Set(b.gi.filter((g) => GI.includes(g)))] : [];
  if (!jockey || !horse || races == null || wins == null || money == null || wins > races) return null;
  const triple = b.triple === true && gi.length === 3;
  return { jockey, horse, races, wins, money, triple, gi };
}

async function ipHash(req) {
  const ip = req.headers.get("cf-connecting-ip") || "";
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("jockey-road:" + ip));
  return [...new Uint8Array(d)].slice(0, 12).map((x) => x.toString(16).padStart(2, "0")).join("");
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
    if (url.pathname !== "/api/scores") return json({ error: "見つかりません" }, 404);

    if (req.method === "GET") {
      const limit = Math.min(100, Math.max(1, parseInt(url.searchParams.get("limit") || "50", 10) || 50));
      const { results } = await env.DB.prepare(
        "SELECT jockey, horse, races, wins, money, triple, gi, created_at FROM scores ORDER BY money DESC, created_at ASC LIMIT ?",
      ).bind(limit).all();
      return json({ scores: results.map((r) => ({ ...r, triple: !!r.triple, gi: JSON.parse(r.gi) })) });
    }

    if (req.method === "POST") {
      if ((req.headers.get("content-length") | 0) > 2000) return json({ error: "大きすぎます" }, 413);
      const entry = validate(await req.json().catch(() => null));
      if (!entry) return json({ error: "成績の形が正しくありません" }, 400);
      const ip = await ipHash(req), now = Date.now();
      // 連投よけ: 同じ回線から 1 分に 3 件まで
      const recent = await env.DB.prepare("SELECT COUNT(*) AS n FROM scores WHERE ip_hash = ? AND created_at > ?")
        .bind(ip, now - 60_000).first("n");
      if (recent >= 3) return json({ error: "少し時間をおいてから送ってください" }, 429);
      await env.DB.prepare(
        "INSERT INTO scores (jockey, horse, races, wins, money, triple, gi, ip_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(entry.jockey, entry.horse, entry.races, entry.wins, entry.money, entry.triple ? 1 : 0, JSON.stringify(entry.gi), ip, now).run();
      const rank = (await env.DB.prepare("SELECT COUNT(*) AS n FROM scores WHERE money > ?").bind(entry.money).first("n")) + 1;
      return json({ ok: true, rank });
    }
    return json({ error: "使えないメソッドです" }, 405);
  },
};

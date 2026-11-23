// 外から来るデータの確かめ (ランキングの成績・通信対戦のメッセージ)。Cloudflare に依存しないので Node でテストできる

const GI = ["皐月賞", "日本ダービー", "菊花賞"];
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


export const MAX_PLAYERS = 8;
const MAX_MSG = 300; // 1 通の最大の長さ (文字)

/** 名前を安全な形に (制御文字を消して 12 文字まで、空なら「騎手」) */
export const cleanName = (v) =>
  (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f<>]/g, "").trim().slice(0, 12) : "") || "騎手";
const num = (v, lo, hi) => (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : null);

/**
 * 受け取った 1 通を確かめて、ほかの人へ流してよい形にする。おかしければ null。
 * pos = 位置 (d: 走った距離、lane: 内ラチからの距離、v: 速さ)、finish = ゴールのタイム (秒)
 */
export function readMessage(text) {
  if (typeof text !== "string" || text.length > MAX_MSG) return null;
  let m;
  try {
    m = JSON.parse(text);
  } catch {
    return null;
  }
  if (m?.t === "pos") {
    const d = num(m.d, -50, 5000), lane = num(m.lane, 0, 30), v = num(m.v, 0, 40);
    return d == null || lane == null || v == null ? null : { t: "pos", d, lane, v };
  }
  if (m?.t === "finish") {
    const time = num(m.time, 10, 600);
    return time == null ? null : { t: "finish", time };
  }
  if (m?.t === "start") return { t: "start" };
  return null;
}


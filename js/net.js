// ==================================================================================
// net.js — 通信対戦の部屋につなぐ (サーバーは server/room.js)
// ==================================================================================
// 部屋は数字 4 桁。WebSocket で JSON を 1 通ずつやり取りする:
//   受け取る: room (いる人とホスト) / go (シード。これでレースを始める) / pos (ほかの人の位置) / finish (ほかの人のタイム) / left
//   送る    : start (ホストだけ) / pos / finish
import { API } from "./online.js";

// 開発用: ?api=http://127.0.0.1:8787 で手元の wrangler dev につなげる
const base = () => (new URLSearchParams(location.search).get("api") || API).replace(/^http/, "ws");

/** 部屋番号を作る (数字 4 桁) */
export const newCode = () => String(Math.floor(1000 + Math.random() * 9000));

/**
 * 部屋につなぐ。on(msg) に受け取ったメッセージ、onClose(reason) に切れたときの理由。
 * 返り値の send(msg) で送り、close() で抜ける
 */
export function join(code, name, { on, onClose }) {
  const ws = new WebSocket(`${base()}/api/room/${code}?name=${encodeURIComponent(name)}`);
  let opened = false, closedByMe = false;
  ws.onopen = () => (opened = true);
  ws.onmessage = (e) => {
    try {
      on(JSON.parse(e.data));
    } catch (err) {
      console.error(err);
    }
  };
  ws.onclose = (e) => {
    if (closedByMe) return;
    onClose(opened ? "通信が切れました。もう一度部屋に入ってください" : e.code === 1006 ? "部屋に入れませんでした (満員か、通信できない環境です)" : `部屋に入れませんでした (${e.code})`);
  };
  return {
    send: (msg) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(msg)),
    close: () => {
      closedByMe = true;
      ws.close();
    },
  };
}

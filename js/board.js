// ==================================================================================
// board.js — 競馬場の着順掲示板のような 7 セグメントのランプ数字
// ==================================================================================
// 消えているセグメントもうっすら見せる (本物の掲示板と同じ)。色は CSS の --lamp / --lamp-off。

// セグメント a〜g の位置 (幅 12・高さ 20 の枠の中、少し斜めにする)
const SEGS = {
  a: "M3 1.2h6.4l-1.2 1.6H4.2z",
  b: "M9.8 1.8l.9 1.2-.7 6.4-1.4.9-.4-1.2.6-6z",
  c: "M9.5 10.7l.9.9-.7 6.6-1 .9-.8-1.3.6-6.1z",
  d: "M2.2 17.4h6l1 1.4H1.1z",
  e: "M1.6 10.7l1.1.9-.6 6.1-1.1 1.3-.6-1 .6-6.4z",
  f: "M2.1 1.8l1.3 1.3-.6 6-.9 1.3-1-.8.6-6.6z",
  g: "M2.6 9.3h6.5l.7.8-.9.8H2.4l-.7-.8z",
};
const DIGITS = {
  0: "abcdef", 1: "bc", 2: "abdeg", 3: "abcdg", 4: "bcfg",
  5: "acdfg", 6: "acdefg", 7: "abc", 8: "abcdefg", 9: "abcdfg", "-": "g", " ": "",
};

/** 文字列 (数字と "-") を、ランプの数字の SVG にする。label は読み上げ用 */
export function seg(text, label = text) {
  const chars = [...String(text)];
  const w = 13;
  const body = chars
    .map((ch, i) => {
      const on = DIGITS[ch] ?? "";
      return Object.entries(SEGS)
        .map(([k, d]) => `<path transform="translate(${i * w} 0)" class="${on.includes(k) ? "on" : "off"}" d="${d}"/>`)
        .join("");
    })
    .join("");
  return `<svg class="seg" viewBox="0 0 ${chars.length * w - 1} 20" role="img" aria-label="${label}">${body}</svg>`;
}

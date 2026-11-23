// ゲーム (リポジトリ直下の index.html + js/ + css/ + wasm/ + models/) を 1 つの HTML にまとめ、
// アプリが WebView に渡せる JS モジュール (src/gameHtml.js) として書き出す。
// WebView ではファイルを相対パスで読めないので、CSS・JS・計算エンジン (wasm)・馬のモデル (glb) をすべて中に埋め込む。
// JS のまとめ方は公開版のビルド (../../scripts/build.mjs) と同じものを使う。
//   node scripts/bundle-game.mjs   (npm start などの前に自動で走る)
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { bundleJs, root } from "../../scripts/build.mjs";

const app = join(root, "app");
const read = (p) => readFileSync(join(root, p), "utf8");

let js = await bundleJs();
// 馬のモデルは data: URL にして埋め込む (GLTFLoader は fetch で読むので data: でも動く)
const glb = readFileSync(join(root, "models/horse.glb")).toString("base64");
const n = js.split('"models/horse.glb"').length - 1;
if (n !== 1) throw new Error(`models/horse.glb の参照が ${n} 個見つかった (1 個のはず)`);
js = js.replace('"models/horse.glb"', JSON.stringify(`data:model/gltf-binary;base64,${glb}`));
// 計算エンジン (wasm) は base64 で渡す。physics.js は __ENGINE_WASM__ があればそれを使う
const wasm = readFileSync(join(root, "wasm/engine.wasm")).toString("base64");

let html = read("index.html");
const swap = (from, to) => {
  if (!html.includes(from)) throw new Error(`index.html に ${from} が見つからない`);
  html = html.replace(from, () => to);
};
swap('<link rel="stylesheet" href="css/game.css">', `<style>${read("css/game.css")}</style>`);
html = html.replace(/\s*<!-- 開発時はビルドなし[^>]*-->\s*<script type="importmap">[\s\S]*?<\/script>/, "");
swap(
  '<script type="module" src="js/main.js"></script>',
  `<script>globalThis.__ENGINE_WASM__ = "${wasm}";</script>\n  <script type="module">${js.replace(/<\/script/gi, "<\\/script")}</script>`,
);

mkdirSync(join(app, "src"), { recursive: true });
writeFileSync(join(app, "src/gameHtml.js"), `// 自動生成 (scripts/bundle-game.mjs)。手で直さない\nexport default ${JSON.stringify(html)};\n`);
console.log(`src/gameHtml.js を書き出しました (${(html.length / 1024 / 1024).toFixed(2)} MB)`);

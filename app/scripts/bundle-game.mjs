// ゲーム (リポジトリ直下の index.html + js/ + css/ + models/) を 1 つの HTML にまとめ、
// アプリが WebView に渡せる JS モジュール (src/gameHtml.js) として書き出す。
// WebView ではファイルを相対パスで読めないので、CSS・JS・馬のモデル (glb) をすべて中に埋め込む。
//   node scripts/bundle-game.mjs   (npm start などの前に自動で走る)
import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const app = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(app, "..");
const read = (p) => readFileSync(join(root, p), "utf8");

// 1. JS をまとめる ("three" は vendor の three.js に向ける。main.js はトップレベル await を使うので ESM のまま)
const out = await build({
  entryPoints: [join(root, "js/main.js")],
  bundle: true,
  format: "esm",
  target: "es2022",
  minify: true,
  write: false,
  alias: { three: join(root, "vendor/three.module.min.js") },
  logLevel: "warning",
});
let js = out.outputFiles[0].text;

// 2. 馬のモデルは data: URL にして埋め込む (GLTFLoader は fetch で読むので data: でも動く)
const glb = readFileSync(join(root, "models/horse.glb")).toString("base64");
const n = js.split('"models/horse.glb"').length - 1;
if (n !== 1) throw new Error(`models/horse.glb の参照が ${n} 個見つかった (1 個のはず)`);
js = js.replace('"models/horse.glb"', JSON.stringify(`data:model/gltf-binary;base64,${glb}`));

// 3. HTML に CSS と JS を流し込む
let html = read("index.html");
const swap = (from, to) => {
  if (!html.includes(from)) throw new Error(`index.html に ${from} が見つからない`);
  html = html.replace(from, () => to);
};
swap('<link rel="stylesheet" href="css/game.css">', `<style>${read("css/game.css")}</style>`);
html = html.replace(/<script type="importmap">[\s\S]*?<\/script>\s*/, "");
swap('<script type="module" src="js/main.js"></script>', `<script type="module">${js.replace(/<\/script/gi, "<\\/script")}</script>`);

mkdirSync(join(app, "src"), { recursive: true });
writeFileSync(join(app, "src/gameHtml.js"), `// 自動生成 (scripts/bundle-game.mjs)。手で直さない\nexport default ${JSON.stringify(html)};\n`);
console.log(`src/gameHtml.js を書き出しました (${(html.length / 1024 / 1024).toFixed(2)} MB)`);

// 公開用のビルド: dist/ に「縮めて 1 つにまとめた JS」とファイル一式を書き出す (Cloudflare Pages にそのまま上げる)。
//   npm run build     → dist/
//   npm run deploy    → ビルドして Cloudflare Pages へ
// 開発中はビルドせず、index.html の importmap でそのまま動かす (npm start)。
// three.js は使っている部分だけが残る (tree shaking) ので、開発時の 4MB → 公開版は 1MB 前後になる。
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = join(dirname(fileURLToPath(import.meta.url)), "..");

// "three" "three/webgpu" "three/tsl" "three/addons/..." を vendor/ のファイルへ (index.html の importmap と同じ対応)
const threeResolver = {
  name: "three-vendor",
  setup(b) {
    b.onResolve({ filter: /^three(\/.*)?$/ }, ({ path }) => {
      if (path === "three" || path === "three/webgpu") return { path: join(root, "vendor/three.webgpu.js") };
      if (path === "three/tsl") return { path: join(root, "vendor/three.tsl.js") };
      if (path.startsWith("three/addons/")) return { path: join(root, "vendor/addons", path.slice("three/addons/".length)) };
      return null;
    });
  },
};

/** ゲームの JS を 1 つにまとめて縮めた文字列を返す (アプリ版の app/scripts/bundle-game.mjs も使う) */
export async function bundleJs() {
  const out = await build({
    entryPoints: [join(root, "js/main.js")],
    bundle: true,
    format: "esm", // main.js・physics.js はトップレベル await を使う
    target: "es2022",
    minify: true,
    write: false,
    legalComments: "none",
    external: ["node:*"], // physics.js の Node 用の読み込み (ブラウザでは通らない)
    plugins: [threeResolver],
    logLevel: "warning",
  });
  return out.outputFiles[0].text;
}

/**
 * オフライン用の service worker。ページ (index.html) は通信を優先して新しい版を取り、つながらなければ保存した版。
 * ほかのファイルは名前にハッシュが付いているので、保存したものをそのまま使う。ランキング (別のサイト) には触らない
 */
const serviceWorker = (cache, files) => `const CACHE = ${JSON.stringify(cache)};
const FILES = ${JSON.stringify(files)};
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(FILES)));
  self.skipWaiting();
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))));
  self.clients.claim();
});
self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET" || new URL(req.url).origin !== location.origin) return;
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put("./", copy));
          return res;
        })
        .catch(() => caches.match("./")),
    );
    return;
  }
  e.respondWith(caches.match(req).then((hit) => hit || fetch(req)));
});
`;

const hash = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 10);

async function main() {
  const dist = join(root, "dist");
  rmSync(dist, { recursive: true, force: true });
  for (const d of ["js", "css", "wasm", "models"]) mkdirSync(join(dist, d), { recursive: true });

  // 名前に中身のハッシュを付ける (更新したら必ず新しいファイルが読まれ、変わらなければ長くキャッシュできる)
  const js = await bundleJs();
  const jsName = `js/app-${hash(js)}.js`;
  writeFileSync(join(dist, jsName), js);
  const css = (await build({ entryPoints: [join(root, "css/game.css")], minify: true, write: false, logLevel: "warning" })).outputFiles[0].text;
  const cssName = `css/game-${hash(css)}.css`;
  writeFileSync(join(dist, cssName), css);
  // wasm と馬のモデルは JS の中から決まった名前で読むので、名前はそのまま
  copyFileSync(join(root, "wasm/engine.wasm"), join(dist, "wasm/engine.wasm"));
  copyFileSync(join(root, "models/horse.glb"), join(dist, "models/horse.glb"));

  let html = readFileSync(join(root, "index.html"), "utf8");
  const swap = (from, to) => {
    if (!html.includes(from)) throw new Error(`index.html に ${from} が見つからない`);
    html = html.replace(from, to);
  };
  swap('<link rel="stylesheet" href="css/game.css">', `<link rel="stylesheet" href="${cssName}">`);
  html = html.replace(/\s*<!-- 開発時はビルドなし[^>]*-->\s*<script type="importmap">[\s\S]*?<\/script>/, "");
  swap('<script type="module" src="js/main.js"></script>', `<script type="module" src="${jsName}"></script>`);
  writeFileSync(join(dist, "index.html"), html);

  // ホーム画面に追加 (PWA) の部品と、オフラインでも遊べるようにする service worker
  mkdirSync(join(dist, "icons"), { recursive: true });
  copyFileSync(join(root, "manifest.webmanifest"), join(dist, "manifest.webmanifest"));
  const icons = ["icons/icon-180.png", "icons/icon-192.png", "icons/icon-512.png"];
  for (const f of icons) copyFileSync(join(root, f), join(dist, f));
  const files = ["./", jsName, cssName, "wasm/engine.wasm", "models/horse.glb", "manifest.webmanifest", ...icons];
  const cache = `jockey-road-${hash(files.join() + readFileSync(join(root, "wasm/engine.wasm")).length)}`;
  writeFileSync(join(dist, "sw.js"), serviceWorker(cache, files));

  // Cloudflare Pages のヘッダー: ハッシュ付きのファイルは 1 年、wasm とモデルは 1 日キャッシュ
  writeFileSync(
    join(dist, "_headers"),
    `/js/*\n  Cache-Control: public, max-age=31536000, immutable\n/css/*\n  Cache-Control: public, max-age=31536000, immutable\n/wasm/*\n  Cache-Control: public, max-age=86400\n/sw.js\n  Cache-Control: no-cache\n/models/*\n  Cache-Control: public, max-age=86400\n/*\n  X-Content-Type-Options: nosniff\n  Referrer-Policy: strict-origin-when-cross-origin\n`,
  );
  const kb = (n) => `${(n / 1024).toFixed(0)}KB`;
  console.log(`dist/ を書き出しました: ${jsName} ${kb(js.length)}、${cssName} ${kb(css.length)}、engine.wasm ${kb(readFileSync(join(root, "wasm/engine.wasm")).length)}`);
}

if (import.meta.url === `file://${process.argv[1]}`) await main();

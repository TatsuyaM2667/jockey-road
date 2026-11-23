# ジョッキーロード (アプリ版 / Expo)

ブラウザ版のゲーム (リポジトリ直下) を、そのまま WebView に入れたスマホアプリです。
ゲームは 1 つの HTML にまとめてアプリに同梱するので、通信なしで遊べます (ランキングだけは通信します)。

## 動かす

```sh
cd app
npm install
npm start        # ゲームをまとめてから (npm run bundle-game) Expo の開発サーバーを起動
```

- スマホの **Expo Go** で QR コードを読むと動きます (WebView・読み上げ・振動はどれも Expo Go に入っている)
- 起動時のネイティブのスプラッシュ (`assets/splash-icon.png`) は Expo Go では出ません (SDK 52 からアプリのアイコンが出る)。確かめるには開発ビルドかリリースビルドで:
  `npx expo run:android` / `npx expo run:ios`、または `npx eas-cli@latest build`

## しくみ

| ファイル | 役割 |
|---|---|
| `scripts/bundle-game.mjs` | `../index.html` `../js/` `../css/` `../models/horse.glb` を 1 つの HTML にまとめ、`src/gameHtml.js` に書き出す (esbuild。生成物は git に入れない) |
| `App.js` | WebView でゲームを表示。実況の読み上げ (speechSynthesis) を expo-speech に、振動 (navigator.vibrate) を expo-haptics に橋渡しする。ゲームの読み込みが終わったらネイティブのスプラッシュを消し、ゲーム側のスプラッシュアニメーションに引き継ぐ |
| `app.json` | アプリ名・アイコン・スプラッシュ・向き (縦横どちらも可) |

ゲームを直したら `npm run bundle-game` (npm start でも自動で走る) で取り込み直します。

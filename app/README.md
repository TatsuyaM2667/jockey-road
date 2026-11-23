# ジョッキーロード (アプリ版 / Expo)

ブラウザ版のゲーム (リポジトリ直下) を、そのまま WebView に入れたスマホアプリです。
ゲームは 1 つの HTML にまとめてアプリに同梱するので、通信なしで遊べます (ランキングだけは通信します)。

## 動かす

```sh
cd app
npm install
npm start        # ゲームをまとめてから (npm run bundle-game)、トンネル経由で Expo の開発サーバーを起動
npm run start:lan   # 同じ Wi-Fi の中で直接つなぐ (速いが、端末どうしの通信を止めている Wi-Fi ではつながらない)
```

- スマホの **Expo Go** で QR コードを読むと動きます (WebView・読み上げ・振動はどれも Expo Go に入っている)
- `npm start` はトンネル (`--tunnel`) で動きます。PC とスマホのどちらも **外向きに Expo のサーバー (https) へつなぐだけ** なので、
  学校や会社の Wi-Fi のように「スマホ → PC」の通信がファイアウォールで止められていても使えます。
  URL は `https://….on.expo.app` の形 (起動ごとに変わる)。初回は少し時間がかかります
- それでもつながらないときは、スマホをモバイル回線 (Wi-Fi を切る) にして QR を読み直す (PC 側が外へ出られれば、スマホはどの回線でもよい)
- 起動時のネイティブのスプラッシュ (`assets/splash-icon.png`) は Expo Go では出ません (SDK 52 からアプリのアイコンが出る)。確かめるには開発ビルドかリリースビルドで:
  `npx expo run:android` / `npx expo run:ios`、または `npx eas-cli@latest build`

## Android 用の APK を作る (無料)

```sh
cd app
npx eas-cli@latest build -p android --profile preview
```

- Expo のクラウド (EAS Build) で組み立てます。この PC に Android の開発環境は要りません (無料枠: 月に数十回)
- 終わると APK のダウンロード URL と QR が出ます。Android でそれを開いて入れる (「提供元不明のアプリ」を許可)
- クラウドのビルド機は app/ しか `npm install` しないので、`eas-build-post-install` でゲーム本体の esbuild を入れてから `bundle-game` を走らせています
- 署名の鍵 (keystore) は Expo のサーバーに保存されています (`npx eas-cli credentials` で確認・ダウンロード)

## iPhone・iPad で遊ぶ (無料)

App Store に出さずに iPhone へネイティブのアプリを入れるには、有料の Apple Developer (年 99 ドル) か、
Mac と無料の Apple ID で 7 日ごとに入れ直す方法しかありません。そこで iPhone・iPad では **ホーム画面に追加する Web アプリ (PWA)** にしています。

1. Safari で https://jockey-road.miuranosuketatsuya06.workers.dev を開く
2. 共有ボタン → 「ホーム画面に追加」
3. ホーム画面のアイコンから起動すると、全画面のアプリとして動き、一度開けばオフラインでも遊べる

(Expo Go を入れれば、開発中のアプリ版も iPhone で動かせます。`npm start` の QR をカメラで読む)

## しくみ

| ファイル | 役割 |
|---|---|
| `scripts/bundle-game.mjs` | `../index.html` `../js/` `../css/` `../models/horse.glb` を 1 つの HTML にまとめ、`src/gameHtml.js` に書き出す (esbuild。生成物は git に入れない) |
| `App.js` | WebView でゲームを表示。実況の読み上げ (speechSynthesis) を expo-speech に、振動 (navigator.vibrate) を expo-haptics に橋渡しする。ゲームの読み込みが終わったらネイティブのスプラッシュを消し、ゲーム側のスプラッシュアニメーションに引き継ぐ |
| `app.json` | アプリ名・アイコン・スプラッシュ・向き (縦横どちらも可) |

ゲームを直したら `npm run bundle-game` (npm start でも自動で走る) で取り込み直します。

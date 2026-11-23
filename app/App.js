// ジョッキーロードのアプリ版: ゲーム本体 (ブラウザ版と同じもの) を WebView で動かす。
// ゲームは scripts/bundle-game.mjs が 1 つの HTML (src/gameHtml.js) にまとめたものを使う (通信なしで遊べる)。
// アプリだけの仕事:
//   - 起動時のスプラッシュ (ネイティブ) → ゲームの読み込みが終わったら、ゲーム側のスプラッシュアニメーションへ引き継ぐ
//   - 実況の読み上げは端末の音声 (expo-speech)、振動は expo-haptics に橋渡しする (WebView では使えないことがあるため)
import { useRef } from "react";
import { StyleSheet, View } from "react-native";
import { StatusBar } from "expo-status-bar";
import { WebView } from "react-native-webview";
import * as SplashScreen from "expo-splash-screen";
import * as Speech from "expo-speech";
import * as Haptics from "expo-haptics";
import gameHtml from "./src/gameHtml";

SplashScreen.preventAutoHideAsync();
SplashScreen.setOptions({ duration: 500, fade: true });

// WebView の中で、ゲームより先に動かす。読み上げと振動をアプリ側へ送る形に差し替える
const BRIDGE = `
(function () {
  var post = function (m) { window.ReactNativeWebView.postMessage(JSON.stringify(m)); };
  var speaking = false;
  window.__speechDone = function () { speaking = false; };
  // window.speechSynthesis は読み取り専用のことがあるので、代入ではなく defineProperty で差し替える
  var define = function (name, value) { Object.defineProperty(window, name, { value: value, configurable: true, writable: true }); };
  define("SpeechSynthesisUtterance", function (text) { this.text = text; this.lang = "ja-JP"; this.rate = 1; this.pitch = 1; });
  define("speechSynthesis", {
    get speaking() { return speaking; },
    getVoices: function () { return []; },
    cancel: function () { speaking = false; post({ t: "stop" }); },
    speak: function (u) { speaking = true; post({ t: "speak", text: String(u.text), rate: u.rate || 1, pitch: u.pitch || 1 }); },
  });
  navigator.vibrate = function (p) {
    var ms = Array.isArray(p) ? Math.max.apply(null, p) : Number(p) || 0;
    post({ t: "buzz", ms: ms });
    return true;
  };
})();
true;
`;

export default function App() {
  const web = useRef(null);

  const onMessage = (e) => {
    let m;
    try {
      m = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (m.t === "speak" && typeof m.text === "string") {
      Speech.stop();
      Speech.speak(m.text.slice(0, 200), {
        language: "ja-JP",
        rate: Math.min(2, Math.max(0.5, Number(m.rate) || 1)),
        pitch: Math.min(2, Math.max(0.5, Number(m.pitch) || 1)),
        onDone: () => web.current?.injectJavaScript("window.__speechDone && window.__speechDone(); true;"),
        onStopped: () => web.current?.injectJavaScript("window.__speechDone && window.__speechDone(); true;"),
      });
    } else if (m.t === "stop") Speech.stop();
    else if (m.t === "buzz") {
      Haptics.impactAsync(m.ms >= 50 ? Haptics.ImpactFeedbackStyle.Heavy : m.ms >= 30 ? Haptics.ImpactFeedbackStyle.Medium : Haptics.ImpactFeedbackStyle.Light);
    }
  };

  return (
    <View style={styles.root}>
      <StatusBar hidden />
      <WebView
        ref={web}
        style={styles.root}
        source={{ html: gameHtml, baseUrl: "https://jockey-road.app/" }}
        originWhitelist={["*"]}
        injectedJavaScriptBeforeContentLoaded={BRIDGE}
        onMessage={onMessage}
        onLoadEnd={() => SplashScreen.hide()}
        javaScriptEnabled
        domStorageEnabled
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        bounces={false}
        overScrollMode="never"
        scrollEnabled={false}
        setSupportMultipleWindows={false}
        allowsBackForwardNavigationGestures={false}
        webviewDebuggingEnabled={__DEV__}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: "#070d0b" },
});

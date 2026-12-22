// 音声入力。ブラウザの音声認識を使い、聞き取った文を渡すだけで、送信はしない。

const MESSAGES = {
  "not-allowed": "マイクを使えません。ブラウザの設定でマイクを許可するか、キーボードのマイクを使ってください。",
  "service-not-allowed": "この画面では音声認識を使えません。キーボードのマイクを使ってください。",
  "audio-capture": "マイクが見つかりません。",
  "no-speech": "聞き取れませんでした。もう一度話すか、キーボードのマイクを使ってください。",
  network: "音声認識に接続できませんでした。通信を確認するか、キーボードのマイクを使ってください。",
};

export const findRecognition = (scope = globalThis) => scope.SpeechRecognition || scope.webkitSpeechRecognition || null;

/** onText(文): 聞き取った全文（途中も含む）。onState(聞き取り中か)。onError(案内文)。 */
export function createVoice({ Recognition, onText, onState, onError }) {
  let current = null; // 聞き取り中のもの。止めた後に届く結果は捨てる

  function end(recognition, message = "") {
    if (current !== recognition) return;
    current = null;
    onState(false);
    if (message) onError(message);
  }

  return {
    get active() { return current !== null; },
    start() {
      if (current) return;
      const recognition = new Recognition();
      let heard = false;
      Object.assign(recognition, {
        lang: "ja-JP", interimResults: true, continuous: false,
        onresult(event) {
          if (current !== recognition) return;
          const text = Array.from(event.results, (r) => r[0].transcript).join("").trim();
          if (!text) return;
          heard = true;
          onText(text);
        },
        onerror: (event) => end(recognition, event.error === "aborted" ? ""
          : MESSAGES[event.error] || "音声入力を使えませんでした。キーボードのマイクを使ってください。"),
        onend: () => end(recognition, heard ? "" : MESSAGES["no-speech"]),
      });
      current = recognition;
      onState(true);
      try { recognition.start(); } catch { end(recognition, MESSAGES["service-not-allowed"]); }
    },
    /** すぐに止める。ここまでに聞き取った文は残る。 */
    stop() {
      const recognition = current;
      if (!recognition) return;
      end(recognition);
      try { recognition.abort(); } catch { /* 始まる前なら何もしない */ }
    },
  };
}

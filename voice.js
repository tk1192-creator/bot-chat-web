// 音声入力。ブラウザの音声認識を使い、聞き取った文を渡すだけで、送信はしない。

const MESSAGES = {
  "not-allowed": "マイクを使えません。ブラウザの設定でマイクを許可するか、キーボードのマイクを使ってください。",
  "service-not-allowed": "この画面では音声認識を使えません。キーボードのマイクを使ってください。",
  "audio-capture": "マイクが見つかりません。",
  "no-speech": "聞き取れませんでした。もう一度話すか、キーボードのマイクを使ってください。",
  network: "音声認識に接続できませんでした。通信を確認するか、キーボードのマイクを使ってください。",
};

const AGAIN = "聞き取りを始められませんでした。もう一度マイクのボタンを押してください。";

export const findRecognition = (scope = globalThis) => scope.SpeechRecognition || scope.webkitSpeechRecognition || null;

const LIMITS = {
  ready: 1500,   // 音を拾い始めた通知が来ないブラウザで、始まったとみなすまで
  final: 1200,   // 文が確定してから、続きがなければ終えるまで
  release: 700,  // 前の聞き取りが終わるのを待つ上限
  retry: 300,    // 始められなかったとき、もう一度試すまで
};

/** iPhone と iPad か。iPad は Mac と名乗るので、タッチの有無でも見分ける。 */
export const isAppleMobile = ({ userAgent = "", maxTouchPoints = 0 } = globalThis.navigator || {}) =>
  /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);

/** onText(文): 聞き取った全文（途中も含む）。onState("preparing" | "listening" | "")。onError(案内文)。 */
export function createVoice({ Recognition, onText, onState, onError, limits = LIMITS }) {
  let session = null; // 聞き取り中のもの。止めた後に届く結果は捨てる
  let closing = null; // 止めたが、終わった通知がまだ来ていないもの。残っている間に次を始めると失敗する

  function finish(s, message = "") {
    session = null;
    clearTimeout(s.timer);
    if (s.recognition) closing = s.recognition;
    onState("");
    if (message) onError(message);
  }

  /** 始まらなかったときは 1 回だけやり直す。 */
  function retry(s, message) {
    if (s.heard || s.retried) return finish(s, s.heard ? "" : message);
    if (s.recognition) closing = s.recognition;
    Object.assign(s, { recognition: null, retried: true, listening: false });
    onState("preparing");
    clearTimeout(s.timer);
    s.timer = setTimeout(() => launch(s), limits.retry);
  }

  function launch(s) {
    if (session !== s) return;
    clearTimeout(s.timer);
    s.waiting = Boolean(closing);
    if (s.waiting) {
      s.timer = setTimeout(() => { closing = null; launch(s); }, limits.release);
      return;
    }
    const recognition = new Recognition();
    const live = () => session === s && s.recognition === recognition;
    // マイクが動く前に話すと、始めの言葉が抜ける。音を拾い始めてから「聞き取り中」にする。
    const ready = () => {
      if (!live() || s.listening) return;
      s.listening = true;
      clearTimeout(s.timer);
      onState("listening");
    };
    Object.assign(recognition, {
      lang: "ja-JP", interimResults: true, continuous: false,
      onaudiostart: ready,
      onstart() {
        if (live() && !s.listening) s.timer = setTimeout(ready, limits.ready);
      },
      onresult(event) {
        if (!live()) return;
        ready();
        const results = Array.from(event.results);
        const text = results.map((r) => r[0].transcript).join("").trim();
        if (!text) return;
        s.heard = true;
        clearTimeout(s.timer);
        // 確定しても終わらないブラウザがあるので、続きがなければこちらから終える。
        if (results.every((r) => r.isFinal)) s.timer = setTimeout(() => stop("stop"), limits.final);
        onText(text);
      },
      onerror({ error }) {
        if (!live()) return;
        if (error === "aborted") retry(s, AGAIN);
        else finish(s, MESSAGES[error] || "音声入力を使えませんでした。キーボードのマイクを使ってください。");
      },
      onend() {
        if (closing === recognition) {
          closing = null;
          if (session?.waiting) launch(session);
        }
        if (!live()) return;
        s.recognition = null;
        if (s.listening) finish(s, s.heard ? "" : MESSAGES["no-speech"]);
        else retry(s, AGAIN);
      },
    });
    s.recognition = recognition;
    try { recognition.start(); } catch {
      s.recognition = null;
      retry(s, MESSAGES["service-not-allowed"]);
    }
  }

  /** 止める。ここまでに聞き取った文は残る。 */
  function stop(how = "abort") {
    const s = session;
    if (!s) return;
    finish(s);
    try { s.recognition?.[how](); } catch { /* 始まる前なら何もしない */ }
  }

  return {
    get active() { return session !== null; },
    start() {
      if (session) return;
      session = { recognition: null, heard: false, listening: false, retried: false, waiting: false, timer: 0 };
      onState("preparing");
      launch(session);
    },
    stop: () => stop(),
  };
}

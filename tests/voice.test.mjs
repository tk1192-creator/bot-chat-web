import test from "node:test";
import assert from "node:assert/strict";
import { createVoice, findRecognition } from "../voice.js";

function setup() {
  const log = [];
  const made = [];
  class Recognition {
    constructor() { made.push(this); }
    start() { log.push("start"); }
    abort() { log.push("abort"); this.onerror({ error: "aborted" }); this.onend(); }
    say(...parts) { this.onresult({ results: parts.map((transcript) => [{ transcript }]) }); }
  }
  const voice = createVoice({ Recognition, onText: (t) => log.push(["text", t]),
    onState: (on) => log.push(["state", on]), onError: (m) => log.push(["error", m]) });
  return { voice, log, made };
}

test("聞き取った文を、途中も含めて渡す", () => {
  const { voice, log, made } = setup();
  voice.start();
  voice.start(); // 二重に始めない
  assert.equal(made.length, 1);
  assert.equal(made[0].lang, "ja-JP");
  made[0].say("今週の");
  made[0].say("今週の", "予定は");
  made[0].onend();
  assert.deepEqual(log, [["state", true], "start", ["text", "今週の"], ["text", "今週の予定は"], ["state", false]]);
});

test("止めた後に届いた結果は捨てる", () => {
  const { voice, log, made } = setup();
  voice.start();
  voice.stop();
  made[0].say("遅れて届いた");
  assert.deepEqual(log, [["state", true], "start", ["state", false], "abort"]);
  assert.equal(voice.active, false);
});

test("使えないときは案内を 1 回だけ出す", () => {
  const { voice, log, made } = setup();
  voice.start();
  made[0].onerror({ error: "not-allowed" });
  made[0].onend();
  assert.equal(log.filter(([kind]) => kind === "error").length, 1);
  voice.start();
  made[1].onend();
  assert.match(log.at(-1)[1], /聞き取れませんでした/);
});

test("音声認識がないブラウザを見分ける", () => {
  assert.equal(findRecognition({}), null);
  assert.equal(findRecognition({ webkitSpeechRecognition: Number }), Number);
});

import test from "node:test";
import assert from "node:assert/strict";
import { createVoice, findRecognition, isAppleMobile } from "../voice.js";

function setup() {
  const log = [];
  const made = [];
  class Recognition {
    constructor() { made.push(this); }
    start() { log.push("start"); }
    stop() { log.push("stop"); }
    abort() { log.push("abort"); this.onerror({ error: "aborted" }); this.onend(); }
    say(...parts) { this.onresult({ results: parts.map((transcript) => [{ transcript }]) }); }
  }
  const voice = createVoice({ Recognition, onText: (t) => log.push(["text", t]),
    onState: (on) => log.push(["state", on]), onError: (m) => log.push(["error", m]), limits: { ready: 20, final: 20, release: 20, retry: 5 } });
  return { voice, log, made };
}

test("聞き取った文を、途中も含めて渡す", () => {
  const { voice, log, made } = setup();
  voice.start();
  voice.start(); // 二重に始めない
  assert.equal(made.length, 1);
  assert.equal(made[0].lang, "ja-JP");
  made[0].onstart();
  assert.deepEqual(log, [["state", "preparing"], "start"]); // まだ話さない
  made[0].onaudiostart();
  made[0].say("今週の");
  made[0].say("今週の", "予定は");
  made[0].onend();
  assert.deepEqual(log, [["state", "preparing"], "start", ["state", "listening"], ["text", "今週の"], ["text", "今週の予定は"], ["state", ""]]);
});

test("止めた後に届いた結果は捨てる", () => {
  const { voice, log, made } = setup();
  voice.start();
  voice.stop();
  made[0].say("遅れて届いた");
  made[0].onaudiostart();
  assert.deepEqual(log, [["state", "preparing"], "start", ["state", ""], "abort"]);
  assert.equal(voice.active, false);
});

test("音を拾い始めた通知がなくても、少し待てば聞き取り中になる", async () => {
  const { voice, log, made } = setup();
  voice.start();
  made[0].onstart();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(log.at(-1), ["state", "listening"]);
  voice.stop();
  voice.start();
  made[1].onstart();
  voice.stop();
  const count = log.length;
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(log.length, count); // 止めた後に赤くならない
});

const later = () => new Promise((resolve) => setTimeout(resolve, 60));

test("文が確定したら終わり、2 回目は前の終了を待って始める", async () => {
  const { voice, log, made } = setup();
  voice.start();
  made[0].onaudiostart();
  made[0].onresult({ results: [Object.assign([{ transcript: "1回目" }], { isFinal: true })] });
  await later();
  assert.equal(voice.active, false); // 終わった通知がなくても、押せる状態に戻る
  assert.equal(log.at(-1), "stop");
  voice.start();
  assert.equal(made.length, 1); // 前のものが残っている間は始めない
  made[0].onend();
  assert.equal(made.length, 2);
  made[1].say("2回目");
  assert.deepEqual(log.at(-1), ["text", "2回目"]);
  voice.stop();
});

test("前の終了の通知が来なくても、2 回目を始める", async () => {
  const { voice, made } = setup();
  voice.start();
  made[0].abort = () => {};
  voice.stop();
  voice.start();
  await later();
  assert.equal(made.length, 2);
  voice.stop();
});

test("開始を取り消されたら 1 回だけやり直し、だめなら案内する", async () => {
  const { voice, log, made } = setup();
  voice.start();
  for (const i of [0, 1]) {
    made[i].onerror({ error: "aborted" });
    made[i].onend();
    await later();
  }
  assert.equal(made.length, 2);
  assert.equal(voice.active, false);
  assert.match(log.at(-1)[1], /もう一度/);
});

test("使えないときは案内を 1 回だけ出す", () => {
  const { voice, log, made } = setup();
  voice.start();
  made[0].onerror({ error: "not-allowed" });
  made[0].onend();
  assert.equal(log.filter(([kind]) => kind === "error").length, 1);
  voice.start();
  made[1].onaudiostart();
  made[1].onend();
  assert.match(log.at(-1)[1], /聞き取れませんでした/);
});

test("iPhone と iPad を見分ける", () => {
  assert.ok(isAppleMobile({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7)", maxTouchPoints: 5 }));
  assert.ok(isAppleMobile({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)", maxTouchPoints: 5 }));
  assert.ok(!isAppleMobile({ userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X)", maxTouchPoints: 0 }));
  assert.ok(!isAppleMobile({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)", maxTouchPoints: 10 }));
});

test("音声認識がないブラウザを見分ける", () => {
  assert.equal(findRecognition({}), null);
  assert.equal(findRecognition({ webkitSpeechRecognition: Number }), Number);
});

import test from "node:test";
import assert from "node:assert/strict";
import * as c from "../core.js";
import { createClient } from "../webex.js";

const BOT = "demo@webex.bot";

test("週の範囲（平日・日曜・年またぎ）", () => {
  assert.equal(c.weekRange(new Date(2026, 11, 22)), "12/21〜12/25");
  assert.equal(c.weekRange(new Date(2026, 11, 22), 1), "12/28〜1/1");
  assert.equal(c.weekRange(new Date(2026, 11, 27)), "12/21〜12/25");
});

test("宛先は webex.bot だけ", () => {
  assert.ok(c.isBotAddress(BOT));
  for (const bad of ["a@example.com", "a@webex.bot.example.com", "a@webex.bot,b@example.com", ""]) assert.ok(!c.isBotAddress(bad));
});

test("途中経過の判定", () => {
  const yes = ["", "考え中", "🔍 A → 30件\n🔍 B → 10件", "🔍 A → 30件\n「勉強会」を検索中..."];
  const no = ["本文です\n検索履歴:\n🔍 A → 30件", "はい、調査中の案件は次の2件です。担当者と期限をそれぞれ一覧にまとめましたのでご確認ください。"];
  for (const text of yes) assert.ok(c.isInProgress({ text }), text);
  for (const text of no) assert.ok(!c.isInProgress({ text }), text);
  assert.ok(!c.isInProgress({ attachments: [{}] }));
});

test("送信より後の Bot の発言だけを拾う", () => {
  const at = (s) => `2026-01-01T00:00:0${s}.000Z`;
  const all = [{ id: "old", personEmail: BOT, created: at(0) }, { id: "q", personEmail: "me@example.com", created: at(1) },
    { id: "a", personEmail: BOT, created: at(2) }, { id: "me2", personEmail: "me@example.com", created: at(3) }];
  assert.deepEqual(c.answersAfter(all, BOT, all[1]).map((m) => m.id), ["a"]);
});

test("Markdown の解析", () => {
  const types = c.parseBlocks("## 見出し\n本文1\n本文2\n\n---\n- a\n  - b\n1. c\n> 引用\n```\n<b>\n```\n| x | y |\n|---|---|\n| 1 | 2 |").map((b) => b.type);
  assert.deepEqual(types, ["heading", "paragraph", "rule", "item", "item", "item", "quote", "code", "table"]);
  assert.deepEqual(c.parseInline("見て **太字 `x`** [記事](https://example.com/a)。"), [
    { type: "text", text: "見て " }, { type: "bold", children: [{ type: "text", text: "太字 " }, { type: "code", text: "x" }] },
    { type: "text", text: " " }, { type: "link", text: "記事", href: "https://example.com/a" }, { type: "text", text: "。" }]);
});

test("https 以外はリンクにしない", () => {
  for (const s of ["[x](javascript:alert(1))", "[x](http://example.com)", "[x](data:text/html,a)"]) {
    assert.ok(c.parseInline(s).every((p) => p.type === "text"), s);
  }
});

test("カードの文字", () => {
  assert.deepEqual(c.cardLines({ type: "AdaptiveCard", body: [{ type: "TextBlock", text: "見出し" },
    { type: "FactSet", facts: [{ title: "状態", value: "正常" }] }], actions: [{ type: "Action.OpenUrl", title: "詳細", url: "https://example.com" }] }),
  ["見出し", "状態: 正常", "[ボタン] 詳細 https://example.com"]);
});

const reply = (status, body = {}, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const client = (responses, calls = [], waits = []) => createClient({ token: "SECRET", bot: BOT,
  fetchFn: async (...a) => { calls.push(a); const r = responses.shift(); if (r instanceof Error) throw r; return r; },
  sleep: async (ms) => { waits.push(ms); } });

test("送信の内容と 429 の待機", async () => {
  const calls = [], waits = [];
  await client([reply(429, {}, { "Retry-After": "7" }), reply(200, { id: "1" })], calls, waits).send("質問");
  assert.deepEqual(waits, [7000]);
  assert.equal(calls[1][0], "https://webexapis.com/v1/messages");
  assert.deepEqual(JSON.parse(calls[1][1].body), { toPersonEmail: BOT, text: "質問" });
});

test("401・その他のエラー・通信断", async () => {
  await assert.rejects(client([reply(401)]).list(), { kind: "auth" });
  await assert.rejects(client([reply(500, { m: "Bearer SECRET" })]).list(), (e) => e.kind === "http" && e.message.includes("500") && !e.message.includes("SECRET"));
  const calls = [];
  await assert.rejects(client([new TypeError("x"), reply(200)], calls).send("q"), { kind: "network" });
  assert.equal(calls.length, 1, "通信断では自動で送り直さない");
});

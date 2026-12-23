import test from "node:test";
import assert from "node:assert/strict";
import * as c from "../core.js";
import { WebexError, createClient } from "../webex.js";

import { createHash } from "node:crypto";

const BOT = "demo@webex.bot";
const allowed = createHash("sha256").update(BOT).digest("hex");

test("週の範囲（平日・日曜・年またぎ）", () => {
  assert.equal(c.weekRange(new Date(2026, 11, 22)), "12/21〜12/25");
  assert.equal(c.weekRange(new Date(2026, 11, 22), 1), "12/28〜1/1");
  assert.equal(c.weekRange(new Date(2026, 11, 27)), "12/21〜12/25");
});

test("定型の質問の日付", () => {
  const today = new Date(2026, 11, 31);
  assert.equal(c.expandTemplate("{今日}と{明日}、{今週}、｛来週｝、{昨日}", today), "12/31（木）と1/1（金）、12/28〜1/1、1/4〜1/8、{昨日}");
});

test("保存した定型の質問が壊れていても動く", () => {
  assert.deepEqual(c.readTemplates('[{"name":"a","text":"b","x":1},{"name":"","text":"b"},null,3]'), [{ name: "a", text: "b" }]);
  for (const bad of [null, "", "{}", "xx"]) assert.deepEqual(c.readTemplates(bad), []);
});

test("宛先は webex.bot だけ", () => {
  assert.ok(c.isBotAddress(BOT));
  for (const bad of ["a@example.com", "a@webex.bot.example.com", "a@webex.bot,b@example.com", ""]) assert.ok(!c.isBotAddress(bad));
});

test("途中経過の判定", () => {
  const yes = ["", "考え中", "🔍 A → 30件\n🔍 B → 10件", "🔍 A → 30件\n「勉強会」を検索中..."];
  const no = ["本文です\n検索履歴:\n🔍 A → 30件", "はい、調査中の案件は次の2件です。担当者と期限をそれぞれ一覧にまとめましたのでご確認ください。", "その件は担当者が確認中です。"];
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
    { type: "text", text: " " }, { type: "link", text: "記事", href: "https://example.com/a", host: "example.com" }, { type: "text", text: "。" }]);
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

test("URL の範囲と、紛らわしいリンク", () => {
  const link = (text) => c.parseInline(text).find((p) => p.type === "link");
  assert.equal(link("申込は https://example.com/reg?id=1からお願いします").href, "https://example.com/reg?id=1");
  for (const end of [".", "！", "】", "*"]) assert.equal(link(`見て https://example.com/a${end}`).href, "https://example.com/a");
  assert.equal(link("[資料](https://example.com/a_(b))").href, "https://example.com/a_(b)");
  assert.equal(link("[https://good.example](https://evil.example/x)").host, "evil.example");
  assert.equal(link("https://good.example@evil.example/"), undefined);
});

test("箇条書きの深さと表", () => {
  assert.deepEqual(c.parseBlocks("- a\n    - b\n        - c\n- d").map((b) => b.depth), [0, 1, 2, 0]);
  const table = (s) => c.parseBlocks(s)[0];
  assert.deepEqual(table("a | b\n---|---\n1 | 2").rows, [["1", "2"]]);
  assert.deepEqual(table("| a | b |\n|---|---|\n| x \\| y | `p|q` |").rows, [["x | y", "`p|q`"]]);
});

test("細工した長い文でも固まらない", () => {
  const n = 7000;
  const texts = [`|a|\n${" ".repeat(n / 3)}${"-".repeat(n / 1.5)}x`, "[".repeat(n), "[a".repeat(n / 2), "[a](https://".repeat(n / 12),
    "**".repeat(n / 2), "**a".repeat(n / 3), "`|".repeat(n / 2), "https://".repeat(n / 8), `https://${".".repeat(n)}`, "https://a(".repeat(n / 10)];
  for (const text of texts) {
    const start = performance.now();
    c.isInProgress({ text });
    for (const b of c.parseBlocks(text)) for (const l of b.lines || [b.text || ""]) c.parseInline(l);
    const ms = performance.now() - start;
    assert.ok(ms < 500, `${text.slice(0, 12)}… ${Math.round(ms)}ms`);
  }
});

test("届いたか不明な質問を、送信前より後の自分の発言から探す", () => {
  const at = (s) => `2026-01-01T00:00:0${s}.000Z`;
  const mine = (id, s) => ({ id, personEmail: "me@example.com", created: at(s), text: "質問 A" });
  const sent = { text: "質問\nA", after: at(3) };
  assert.equal(c.findSent([mine("前", 1), mine("今", 5)], BOT, sent).id, "今");
  assert.equal(c.findSent([mine("前", 1)], BOT, sent), undefined);
});

test("close の後は、429 の待機中だった送信もしない", async () => {
  const calls = [];
  const target = createClient({ getToken: async () => "T", bot: BOT, allowed, sleep: async () => target.close(),
    fetchFn: async (...a) => { calls.push(a); return new Response("{}", { status: calls.length === 1 ? 429 : 200 }); } });
  await assert.rejects(target.send("q"), { kind: "closed" });
  assert.equal(calls.length, 1);
});

const reply = (status, body = {}, headers = {}) => new Response(JSON.stringify(body), { status, headers });
const client = (responses, calls = [], waits = []) => createClient({ getToken: async (rejected) => { if (rejected) throw new WebexError("auth", "x"); return "SECRET"; }, bot: BOT, allowed,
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

test("決めた Bot 以外とは、読み取りも送信もしない", async () => {
  const calls = [];
  const other = createClient({ getToken: async () => "T", bot: "other@webex.bot", fetchFn: async (...a) => { calls.push(a); return reply(200); } });
  await assert.rejects(other.list(), { kind: "bot" });
  await assert.rejects(other.send("q"), { kind: "bot" });
  assert.equal(calls.length, 0);
});

test("メモの検索は、全角半角と大文字小文字を区別しない", () => {
  const find = (text, query) => c.matches(text, c.searchWords(query));
  assert.ok(find("ＡＢＣ会議　資料", "abc 資料"));
  assert.ok(find("ｶﾀｶﾅ", "カタカナ"));
  assert.ok(!find("ABC会議", "abc 資料"));
  assert.ok(find("なんでも", "　 "));
});

test("長い文は、上限に収まる件に分ける", () => {
  assert.deepEqual(c.splitMessage("短い\n文"), [{ text: "短い\n文", start: 0 }]);
  assert.equal(c.splitMessage("あ".repeat(2479)).length, 1);
  const flag = "👨‍👩‍👧‍👦";
  const samples = ["あ".repeat(2480), "あ".repeat(9000), "a".repeat(5401), "a".repeat(20000), flag.repeat(900), "e" + "\u0301".repeat(30000),
    `${"行の文字です。".repeat(9)}\n`.repeat(200), "文です。".repeat(3000), `  - 字下げ ${"x".repeat(70)}\r\n`.repeat(300), "\n".repeat(9000) + "x"];
  for (const text of samples) {
    const parts = c.splitMessage(text);
    for (const part of parts) {
      assert.ok(part.text && c.fitsMessage(`（10/20）\n${part.text}`));
      assert.ok(text.startsWith(part.text, part.start));
    }
    const plain = (s) => s.replace(/[\r\n]/g, "");
    assert.equal(plain(parts.map((p) => p.text).join("")), plain(text), "文字が欠けない");
    // 途中から分け直しても同じ切れ目になる（送信を続きから行うため）
    if (parts.length > 2) assert.deepEqual(c.splitMessage(text.slice(parts[1].start)).map((p) => p.text), parts.slice(1).map((p) => p.text));
  }
  assert.ok(c.splitMessage(flag.repeat(900)).every((p) => p.text.length % flag.length === 0), "絵文字の途中で切らない");
  assert.ok(c.splitMessage("文です。".repeat(3000)).every((p) => p.text.endsWith("。")));
  assert.ok(c.splitMessage(`  - 字下げ\n`.repeat(900)).every((p) => p.text.startsWith("  - ")), "行の途中で切らず、字下げを残す");
});

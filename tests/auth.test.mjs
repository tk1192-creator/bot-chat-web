import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as a from "../auth.js";
import { createClient } from "../webex.js";

const DAY = 86400000;
const NOW = Date.parse("2026-01-01T00:00:00Z");
const base = { clientId: "ID", clientSecret: "SEC", access: "A1", accessUntil: NOW + 14 * DAY, refresh: "R1" };
const ok = (body) => new Response(JSON.stringify(body), { status: 200 });
const fresh = () => ok({ access_token: "A2", expires_in: 14 * 86400, refresh_token: "R1" });

function setup(stored, respond) {
  const box = { stored, calls: [], now: NOW };
  box.get = a.createTokenSource({ load: () => box.stored, save: (v) => { box.stored = v; }, now: () => box.now,
    fetchFn: async (url, init) => { box.calls.push([url, Object.fromEntries(init.body)]); return respond(box); } });
  return box;
}

test("期限に余裕があれば更新しない", async () => {
  const box = setup(base, fresh);
  assert.equal(await box.get(), "A1");
  assert.equal(box.calls.length, 0);
});

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("期限が近づいたら、待たせずに裏で 1 回だけ更新し、保存する", async () => {
  const box = setup(base, fresh);
  box.now += 8 * DAY;
  assert.deepEqual(await Promise.all([box.get(), box.get(), box.get()]), ["A1", "A1", "A1"]);
  await settle();
  assert.equal(await box.get(), "A2");
  assert.deepEqual(box.calls, [["https://webexapis.com/v1/access_token",
    { grant_type: "refresh_token", client_id: "ID", client_secret: "SEC", refresh_token: "R1" }]]);
  assert.deepEqual(box.stored, { ...base, access: "A2", accessUntil: box.now + 14 * DAY });
});

test("更新の一時的な失敗では、期限内のトークンを使い続ける", async () => {
  for (const respond of [() => { throw new TypeError("x"); }, () => new Response("", { status: 503 }),
    () => new Response("<html>", { status: 200 }), () => new Response("<html>", { status: 400 }), () => new Response("{}", { status: 403 })]) {
    const box = setup(base, respond);
    box.now += 10 * DAY;
    assert.equal(await box.get(), "A1");
    await settle();
    assert.equal(await box.get(), "A1");
    assert.equal(box.calls.length, 1); // すぐには繰り返さない
    box.now += 5 * DAY;
    await assert.rejects(box.get(), (e) => e.kind === "network" || e.kind === "http");
    assert.equal(box.stored.refresh, "R1");
    const count = box.calls.length;
    await assert.rejects(box.get());
    assert.equal(box.calls.length, count); // 失敗の直後は要求を繰り返さない
    box.now += 16000;
    await assert.rejects(box.get());
    assert.equal(box.calls.length, count + 1);
  }
});

test("取り消されていたら、ログインし直しを求める", async () => {
  const box = setup({ ...base, accessUntil: NOW }, () => new Response('{"error":"invalid_grant SEC"}', { status: 400 }));
  await assert.rejects(box.get(), (e) => e.kind === "auth" && !e.message.includes("SEC"));
  assert.deepEqual(box.stored, { clientId: "ID", clientSecret: "SEC" });
});

test("更新中に接続を解除したら、書き戻さない", async () => {
  const box = setup({ ...base, accessUntil: NOW }, (b) => { b.stored = null; return fresh(); });
  await assert.rejects(box.get(), { kind: "closed" });
  assert.equal(box.stored, null);
});

test("更新が無応答でも、期限内のトークンはすぐ使える", async () => {
  let answer;
  const box = setup(base, () => new Promise((resolve) => { answer = resolve; }));
  box.now += 10 * DAY;
  assert.equal(await box.get(), "A1");
  await settle();
  assert.equal(await box.get(), "A1");
  answer(fresh()); // 更新の順番待ちを、次のテストに残さない
  await settle();
  assert.equal(await box.get(), "A2");
});

test("更新中に別のタブがログインし直したら、新しいログインを使い、消さない", async () => {
  const next = { ...base, access: "B1", refresh: "R9" };
  for (const respond of [() => new Response('{"error":"x"}', { status: 400 }), fresh]) {
    const box = setup({ ...base, accessUntil: NOW }, (b) => { b.stored = next; return respond(); });
    assert.equal(await box.get(), "B1");
    assert.equal(box.stored, next);
  }
});

test("401 なら更新して 1 回だけやり直す", async () => {
  const bot = "demo@webex.bot";
  const allowed = createHash("sha256").update(bot).digest("hex");
  const run = async (status2) => {
    const box = setup(base, fresh);
    const used = [];
    const client = createClient({ getToken: box.get, bot, allowed, fetchFn: async (_, init) => {
      used.push(init.headers.Authorization);
      return new Response('{"id":"1"}', { status: used.length === 1 ? 401 : status2 });
    } });
    return { used, result: await client.send("q").catch((e) => e) };
  };
  assert.deepEqual(await run(200), { used: ["Bearer A1", "Bearer A2"], result: { id: "1" } });
  const failed = await run(401);
  assert.equal(failed.used.length, 2);
  assert.equal(failed.result.kind, "auth");
  // トークンを用意できなかったときは、未送信と分かる。
  const stuck = createClient({ bot, allowed, fetchFn: () => assert.fail("送ってはいけない"),
    getToken: async () => { throw new TypeError("x"); } });
  await assert.rejects(stuck.send("q"), { unsent: true });
});

test("ログインの state を確かめる", () => {
  const saved = JSON.stringify({ state: "abc", at: NOW });
  assert.ok(a.isExpectedState("abc", saved, NOW + 60000));
  for (const [state, json, now] of [["x", saved, NOW], [null, saved, NOW], ["abc", null, NOW], ["abc", saved, NOW + 16 * 60000], [undefined, "{}", NOW]]) {
    assert.ok(!a.isExpectedState(state, json, now));
  }
  assert.notEqual(a.newState(), a.newState());
});

test("ログインの URL と、コードの交換", async () => {
  const url = new URL(a.authorizeUrl({ clientId: "ID", redirectUri: "https://example.com/app/", state: "s" }));
  assert.equal(url.origin + url.pathname, "https://webexapis.com/v1/authorize");
  assert.deepEqual(Object.fromEntries(url.searchParams), { client_id: "ID", response_type: "code",
    redirect_uri: "https://example.com/app/", scope: "spark:messages_read spark:messages_write spark:kms", state: "s" });
  const auth = await a.exchangeCode({ clientId: "ID", clientSecret: "SEC", code: "C", redirectUri: "https://example.com/app/" },
    { now: () => NOW, fetchFn: async () => ok({ access_token: "A1", expires_in: 14 * 86400, refresh_token: "R1" }) });
  assert.deepEqual(auth, base);
});

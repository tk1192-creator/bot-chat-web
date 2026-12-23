import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULTS, buildText, missing, outdatedKeys, previousKey } from "../report/format.js";

const daily = { load: "3.0", tStart: "10:00", tEnd: "18:30", absence: "", place: "自宅", body: "●案件A\n・作業\n  -補足\n\n" };

test("出社・退社・深夜残業の文面", () => {
  assert.equal(buildText("start", "2026-10-02", daily, DEFAULTS),
    "10/02(金)の業務予定です。\n稼働負荷：3.0 (1~5段階)\n時間：10:00 - 18:30\n不在：\n勤務場所：自宅\n業務内容：\n●案件A\n・作業\n  -補足");
  assert.ok(buildText("end", "2026-10-02", daily, DEFAULTS).startsWith("10/02(金)の業務実績です。\n"));
  const ot = { tStart: "22:00", tEnd: "24:00", place: "自宅", body: "作業1\n\n 作業2 " };
  assert.equal(buildText("ot", "2026-10-02", ot, { ...DEFAULTS, otTo: "○○さん" }),
    "○○さん\n本日深夜作業させていただきます。\n深夜残業日時 : 10/ 2(金)22:00~24:00\n・場所：自宅\n・業務内容：作業1\n　　　　　作業2");
});

test("足りない項目", () => {
  assert.deepEqual(missing("start", "2026-10-02", daily), []);
  assert.deepEqual(missing("start", "", { ...daily, place: " ", body: "" }), ["日付", "勤務場所", "業務内容"]);
  assert.deepEqual(missing("ot", "2026-10-02", { ...daily, tEnd: "24時" }), ["時間（22:00 の形）"]);
});

test("前回の記録は、前の日の退社を優先する", () => {
  const keys = ["2026-10-01:start", "2026-10-01:end", "2026-10-02:start", "2026-10-02:end", "2026-09-30:ot"];
  assert.equal(previousKey(keys, "2026-10-02", "start"), "2026-10-01:end");
  assert.equal(previousKey(keys, "2026-10-02", "ot"), "2026-09-30:ot");
  assert.equal(previousKey(keys, "2026-10-01", "start"), "");
});

test("古い記録だけを消す", () => {
  const keys = Array.from({ length: 31 }, (_, i) => `2026-08-${String(i + 1).padStart(2, "0")}:end`);
  assert.deepEqual(outdatedKeys([...keys, "2020-01-01:ot"]), ["2026-08-01:end"]);
});

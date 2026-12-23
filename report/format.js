// 業務連絡の文面づくりと、前回の記録の探し方。画面や保存には触れない。

export const MODES = { start: "出社", end: "退社", ot: "深夜残業申請" };
export const DEFAULTS = {
  headStart: "{date}の業務予定です。", headEnd: "{date}の業務実績です。",
  tStart: "10:00", tEnd: "18:30", place: "", places: "自宅\n客先",
  otTo: "", otMsg: "本日深夜作業させていただきます。", otStart: "22:00", otEnd: "24:00", otPlace: "自宅",
};
const OT_INDENT = "　".repeat(5); // 業務内容 2 行目以降の字下げ
const KEEP = 30;                  // 種類ごとに残す記録の数

/** pad: "0" → 10/02(金)、" " → 10/ 2(金) */
export function formatDate(iso, pad = "0") {
  const [y, m, d] = iso.split("-").map(Number);
  if (!y || !m || !d) return "";
  return `${String(m).padStart(2, pad)}/${String(d).padStart(2, pad)}(${"日月火水木金土"[new Date(y, m - 1, d).getDay()]})`;
}

export function buildText(mode, date, r, settings) {
  if (mode === "ot") {
    const items = r.body.split("\n").map((s) => s.trim()).filter(Boolean);
    return [settings.otTo, settings.otMsg].filter(Boolean).concat(
      `深夜残業日時 : ${formatDate(date, " ")}${r.tStart}~${r.tEnd}`,
      `・場所：${r.place}`,
      `・業務内容：${items[0] || ""}`,
      items.slice(1).map((s) => OT_INDENT + s),
    ).join("\n");
  }
  return [
    (mode === "start" ? settings.headStart : settings.headEnd).replace("{date}", formatDate(date)),
    `稼働負荷：${r.load} (1~5段階)`,
    `時間：${r.tStart} - ${r.tEnd}`,
    `不在：${r.absence}`,
    `勤務場所：${r.place}`,
    "業務内容：",
    r.body.trimEnd(),
  ].join("\n");
}

/** 足りない項目の名前。 */
export function missing(mode, date, r) {
  const time = mode === "ot" ? /^\d{1,2}:\d{2}$/ : /./;
  return [[date, "日付"], [time.test(r.tStart) && time.test(r.tEnd), "時間（22:00 の形）"],
    [r.place.trim(), mode === "ot" ? "場所" : "勤務場所"], [r.body.trim(), "業務内容"]]
    .filter(([ok]) => !ok).map(([, name]) => name);
}

// 記録の名前は「2026-01-05:start」の形。
const sameGroup = (a, b) => (a === "ot") === (b === "ot");
const order = (key) => key.replace(":start", ":1").replace(":end", ":2"); // 同じ日なら退社の方が新しい
const newestFirst = (keys) => [...keys].sort((a, b) => (order(a) < order(b) ? 1 : -1));

/** その日より前で、いちばん新しい記録の名前。出社と退社は互いに引き継ぐ。 */
export function previousKey(keys, date, mode) {
  return newestFirst(keys).find((key) => {
    const [d, m] = key.split(":");
    return d < date && sameGroup(m, mode);
  }) || "";
}

/** 残す数を超えた、古い記録の名前。 */
export function outdatedKeys(keys) {
  return ["start", "ot"].flatMap((mode) => newestFirst(keys.filter((key) => sameGroup(key.split(":")[1], mode))).slice(KEEP));
}

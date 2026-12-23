// 出社・退社の連絡を作り、確認画面を経て、選んだ 1 つのスペースへ投稿する。深夜残業申請はコピーだけ。

import { fitsMessage } from "../core.js";
import { createSpacePicker, loadAuth } from "../space.js";
import { DEFAULTS, MODES, buildText, formatDate, missing, outdatedKeys, previousKey } from "./format.js";

const KEY_SPACE = "bot-chat:space"; // 投稿先 { id, title }。post/ と共通
const PREFIX = "bot-chat:report:";  // localStorage。下書き（rec:）、投稿の記録（posted:）、設定
const KEY_VIEW = PREFIX + "view";   // sessionStorage。ログインから戻ったときに同じ画面を出す
const FREE = "\n自由記載";          // 選択肢の名前と重ならない値

const $ = (id) => document.getElementById(id);
const all = (selector) => document.querySelectorAll(selector);
const FIELDS = { load: "load", tStart: "t-start", tEnd: "t-end", absence: "absence", place: "place", body: "work" };

function read(key) {
  try { return JSON.parse(localStorage.getItem(PREFIX + key)); } catch { return null; }
}
const write = (key, value) => localStorage.setItem(PREFIX + key, JSON.stringify(value));
const recordKeys = () => Object.keys(localStorage).filter((k) => k.startsWith(`${PREFIX}rec:`)).map((k) => k.slice(PREFIX.length + 4));

const settings = { ...DEFAULTS, ...read("settings") };
let mode = "start";
let openedOn = "";  // 日付を自動で入れた日
let space = null;   // Webex で名前を確かめた投稿先
let report = null;  // 確認中の連絡 { text, key }
let posting = false;
let flow = 0;       // 画面を戻ったとき、前の処理の続きを止めるための番号

function today() {
  const d = new Date();
  return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");
}
const recordKey = () => `${$("date").value}:${mode}`;

function say(text, isError = false, state = isError ? "error" : "") {
  $("status").textContent = text;
  if (state) $("status").dataset.state = state;
  else delete $("status").dataset.state;
}

function show(id) {
  for (const name of ["login", "space", "write", "confirm", "done"]) $(name).hidden = name !== id;
  $("buttons").hidden = id !== "write";
  document.querySelector("main").scrollTop = 0;
}

const picker = createSpacePicker({ storageKey: KEY_SPACE, back: "report", show, say, onPick: openConfirm });

// ---------- 入力 ----------

const collect = () => Object.fromEntries(Object.entries(FIELDS).map(([name, id]) => [name, $(id).value]));

function setPlace(value) {
  const places = settings.places.split("\n").map((s) => s.trim()).filter(Boolean);
  $("place-list").replaceChildren(...[["", "選んでください"], ...places.map((p) => [p, p]), [FREE, "自由記載"]]
    .map(([v, text]) => new Option(text, v)));
  $("place-list").value = !value || places.includes(value) ? value : FREE;
  $("place").hidden = $("place-list").value !== FREE;
  $("place").value = value;
}

function fill(r = {}) {
  const ot = mode === "ot";
  $("load").value = r.load || "3.0";
  $("t-start").value = r.tStart || (ot ? settings.otStart : settings.tStart);
  $("t-end").value = r.tEnd || (ot ? settings.otEnd : settings.tEnd);
  $("absence").value = r.absence || "";
  setPlace(r.place ?? (ot ? settings.otPlace : settings.place));
  $("work").value = r.body || "";
}

function renderPreview() {
  $("preview").textContent = buildText(mode, $("date").value, collect(), settings);
}

function save() {
  if (!$("date").value) return;
  write(`rec:${recordKey()}`, collect());
  for (const key of outdatedKeys(recordKeys())) {
    localStorage.removeItem(`${PREFIX}rec:${key}`);
    localStorage.removeItem(`${PREFIX}posted:${key}`);
  }
}

const note = (text) => { $("note").textContent = text; };
const describe = (key) => { const [date, m] = key.split(":"); return `${formatDate(date)} ${MODES[m]}`; };

/** 日付と種類に合う内容を出す。 */
function load() {
  const date = $("date").value;
  const ot = mode === "ot";
  sessionStorage.setItem(KEY_VIEW, JSON.stringify({ mode, date }));
  for (const button of all("[data-mode]")) button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
  for (const el of all(".daily")) el.hidden = ot;
  $("use-plan").hidden = mode !== "end";
  $("place-label").textContent = ot ? "場所" : "勤務場所";
  // 深夜は 24:00 を超える時刻も書くため、文字で入力する。
  for (const id of ["t-start", "t-end"]) $(id).type = ot ? "text" : "time";
  $("next").hidden = ot;
  $("work").placeholder = ot ? "1 行に 1 件。2 行目以降は自動で字下げします。" : "";

  const saved = read(`rec:${recordKey()}`);
  const plan = mode === "end" && read(`rec:${date}:start`);
  const previous = previousKey(recordKeys(), date, mode);
  if (saved) {
    fill(saved);
    note("保存済みの内容です。");
  } else if (plan) {
    fill(plan);
    note("今日の出社時の内容を読み込みました。実績に直してください。".replace("今日", formatDate(date)));
  } else if (!ot && previous) {
    fill({ ...read(`rec:${previous}`), absence: "" });
    note(`前回（${describe(previous)}）の内容を読み込みました。`);
  } else {
    fill();
    note(ot ? "申請文はコピーして使います。" : "");
  }
  renderPreview();
  showPosted();
}

const postedText = (p) => (p.unsure ? `この連絡は ${p.at} に投稿した可能性があります。Webex で確かめてください。` : `この連絡は ${p.at} に投稿済みです。`);

function showPosted() {
  const posted = mode !== "ot" && read(`posted:${recordKey()}`);
  say(posted ? postedText(posted) : "", Boolean(posted?.unsure));
}

function changed() {
  note("");
  save();
  renderPreview();
  showPosted(); // 未入力の注意を消す
}

/** 業務内容だけを、別の記録のもので置き換える。 */
function useWork(key, name) {
  const record = key && read(`rec:${key}`);
  if (!record) return note(`${name}の記録がありません。`);
  if ($("work").value.trim() && $("work").value !== record.body
    && !confirm(`業務内容を、${name}（${describe(key)}）の内容で置き換えます。よろしいですか？`)) return;
  $("work").value = record.body || "";
  changed();
  note(`${name}（${describe(key)}）の業務内容を読み込みました。`);
}

/** カーソルがある行の先頭に記号を入れる。 */
function insertMark(mark) {
  const field = $("work");
  const at = field.selectionStart;
  const head = field.value.lastIndexOf("\n", at - 1) + 1;
  field.value = field.value.slice(0, head) + mark + field.value.slice(head);
  field.focus();
  field.setSelectionRange(at + mark.length, at + mark.length);
  changed();
}

/** 日をまたいで開いたままなら、今日の日付に直す。自分で選んだ日付は変えない。 */
function followToday() {
  if (openedOn === today() || $("write").hidden || $("date").value !== openedOn) return;
  openedOn = $("date").value = today();
  load();
}

// ---------- 投稿 ----------

function next() {
  const lack = missing(mode, $("date").value, collect());
  if (lack.length) return say(`${lack.join("、")}を入力してください。`, true);
  const text = buildText(mode, $("date").value, collect(), settings);
  if (!fitsMessage(text)) return say("文面が長すぎます。短くしてください。", true);
  save();
  report = { text, key: recordKey(), date: $("date").value };
  openConfirm();
}

/** 投稿先の今の名前を Webex で確かめてから、確認画面を出す。 */
async function openConfirm() {
  const mine = ++flow;
  space = null;
  if (!loadAuth()?.refresh) { say(""); return picker.showLogin(); }
  const saved = picker.saved();
  if (!saved) return picker.choose();
  $("next").disabled = true;
  say("投稿先を確認しています…", false, "wait");
  try {
    const { id, title } = await picker.client.space(saved.id);
    if (mine !== flow) return;
    space = { id, title };
  } catch (error) {
    if (mine !== flow) return;
    if (error.status !== 404) return picker.fail(error);
    show("space");
    return say("前回の投稿先が見つかりません。スペースを選び直してください。", true);
  } finally {
    $("next").disabled = false;
  }
  const posted = read(`posted:${report.key}`);
  const warnings = [report.date !== today() && `日付が今日ではありません（${formatDate(report.date)}）。`, posted && postedText(posted)].filter(Boolean);
  $("warning").textContent = warnings.join("\n");
  $("warning").hidden = !warnings.length;
  $("target").textContent = space.title;
  $("text").textContent = report.text;
  $("post").disabled = false;
  say("");
  show("confirm");
}

function back() {
  if (posting) return;
  flow++;
  report = null;
  show("write");
  showPosted();
}

async function post() {
  if (posting || !space || !report) return;
  posting = true;
  for (const button of all("#confirm button")) button.disabled = true;
  say("投稿しています…", false, "wait");
  const record = (unsure) => write(`posted:${report.key}`, { at: new Date().toLocaleString("ja-JP"), unsure });
  let retry = false;
  try {
    await picker.client.send(space.id, report.text);
    record(false);
    say("");
    $("done-space").textContent = `「${space.title}」に届きました。`;
    show("done");
    $("done-title").focus();
  } catch (error) {
    if (!error.unsent && (error.kind === "network" || error.status >= 500)) {
      record(true); // 届いた可能性があるので、この確認画面からは送り直せない
      say("投稿できたか確認できませんでした。Webex を開いて、届いているか確かめてください。", true);
    } else if (error.kind === "auth") picker.fail(error);
    else {
      retry = true;
      say(`投稿できませんでした。\n${error.message}`, true);
    }
  } finally {
    posting = false;
    for (const button of all("#confirm button")) button.disabled = false;
    $("post").disabled = !retry;
  }
}

async function copy() {
  const lack = missing(mode, $("date").value, collect());
  try {
    await navigator.clipboard.writeText($("preview").textContent);
    say(lack.length ? `コピーしました。${lack.join("、")}が未入力です。` : "コピーしました。", false, "done");
  } catch {
    say("コピーできませんでした。文面を長押しか選択してコピーしてください。", true);
  }
}

// ---------- 開始 ----------

function start() {
  for (let v = 1; v <= 5; v += 0.5) $("load").append(new Option(v.toFixed(1)));
  openedOn = today();
  let view = null;
  try { view = JSON.parse(sessionStorage.getItem(KEY_VIEW)); } catch { /* 最初の画面を出す */ }
  if (Object.hasOwn(MODES, view?.mode)) mode = view.mode;
  $("date").value = openedOn;

  for (const id of Object.values(FIELDS)) $(id).addEventListener("input", changed);
  $("place-list").addEventListener("change", () => {
    const free = $("place-list").value === FREE;
    $("place").hidden = !free;
    $("place").value = free ? "" : $("place-list").value;
    if (free) $("place").focus();
    changed();
  });
  $("date").addEventListener("change", load);
  for (const button of all("[data-mode]")) button.addEventListener("click", () => { mode = button.dataset.mode; load(); });
  for (const button of all("[data-mark]")) button.addEventListener("click", () => insertMark(button.dataset.mark));
  $("use-previous").addEventListener("click", () => useWork(previousKey(recordKeys(), $("date").value, mode), "前回"));
  $("use-plan").addEventListener("click", () => useWork(`${$("date").value}:start`, "出社時"));
  $("copy").addEventListener("click", copy);
  $("next").addEventListener("click", next);
  $("change").addEventListener("click", () => { space = null; picker.choose(); });
  $("post").addEventListener("click", post);
  for (const button of all(".back")) button.addEventListener("click", back);

  $("open-settings").addEventListener("click", () => {
    for (const name of Object.keys(DEFAULTS)) $(`s-${name}`).value = settings[name];
    $("settings").showModal();
  });
  $("settings").addEventListener("input", () => {
    for (const name of Object.keys(DEFAULTS)) settings[name] = $(`s-${name}`).value;
    write("settings", settings);
  });
  $("settings").addEventListener("close", () => { if (!$("write").hidden) load(); });
  $("erase").addEventListener("click", () => {
    if (!confirm("この端末にある、過去の業務連絡の内容と投稿の記録を消します。元に戻せません。よろしいですか？")) return;
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(`${PREFIX}rec:`) || key.startsWith(`${PREFIX}posted:`)) localStorage.removeItem(key);
    }
    $("settings").close();
  });
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") followToday(); });
  window.addEventListener("pageshow", followToday);
  load();
}

if (window.top === window.self) start();
else document.body.replaceChildren("このページは枠の中では使えません。");

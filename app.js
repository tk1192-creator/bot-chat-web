import {
  MAX_BYTES, answersAfter, byteLength, fingerprint, isBotAddress, isInProgress, isTokenShape,
  messageSource, parseBlocks, parseInline, quickQuestions, sortMessages,
} from "./core.js";
import { createClient } from "./webex.js";

const POLL_MS = 3000;       // 確認の間隔
const SETTLE_MS = 10000;    // この時間変化がなければ完了とみなす
const TIMEOUT_MS = 300000;  // 最大待ち時間
const SHOW_LAST = 20;

// 同じ github.io の別ページと重ならないように、名前に接頭辞を付ける。
const KEY_BOT = "bot-chat:bot";          // localStorage（端末に残る）
const KEY_TOKEN = "bot-chat:token";      // sessionStorage（タブを閉じると消える）
const KEY_PENDING = "bot-chat:pending";  // sessionStorage

const $ = (id) => document.getElementById(id);
const demo = new URLSearchParams(location.search).get("demo") === "1";

let bot = "";
let client = null;
let pending = null; // 回答待ちの質問 { id, created, until, print, changedAt }
let busy = false;
let timer = 0;
let shown = "";

/** state: "wait" | "done" | "error" | ""（左に出す信号旗） */
function setStatus(text, state = "") {
  const node = $("status");
  if (node.textContent !== text) node.textContent = text;
  if (state) node.dataset.state = state;
  else delete node.dataset.state;
}

// ---------- 表示（HTML 文字列は使わず、必ず文字として入れる） ----------

function el(tag, options = {}, ...children) {
  const node = Object.assign(document.createElement(tag), options);
  node.append(...children);
  return node;
}

function inlineNodes(parts) {
  return parts.map((part) => {
    if (part.type === "code") return el("code", { textContent: part.text });
    if (part.type === "bold") return el("strong", {}, ...inlineNodes(part.children));
    if (part.type === "link") {
      return el("a", { textContent: part.text, href: part.href, target: "_blank", rel: "noopener noreferrer" });
    }
    return document.createTextNode(part.text);
  });
}

const inline = (text) => inlineNodes(parseInline(text));

const withBreaks = (lines) => lines.flatMap((line, i) => (i ? [el("br"), ...inline(line)] : inline(line)));

function blockNode(block) {
  switch (block.type) {
    case "heading": return el("h3", {}, ...inline(block.text));
    case "rule": return el("hr");
    case "code": return el("pre", { textContent: block.text });
    case "quote": return el("blockquote", {}, ...withBreaks(block.lines));
    case "item": return el("div", { className: block.deep ? "item deep" : "item" },
      el("span", { textContent: block.mark }), el("span", {}, ...inline(block.text)));
    case "table": return el("div", { className: "table" }, el("table", {},
      el("tr", {}, ...block.head.map((c) => el("th", {}, ...inline(c)))),
      ...block.rows.map((row) => el("tr", {}, ...row.map((c) => el("td", {}, ...inline(c)))))));
    default: return el("p", {}, ...withBreaks(block.lines));
  }
}

const isBot = (m) => (m.personEmail || "").toLowerCase() === bot.toLowerCase();

function messageNode(message) {
  const when = new Date(message.created).toLocaleString("ja-JP",
    { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const source = messageSource(message);
  const body = el("div", { className: "body" });
  // 自分の質問は、書いたとおりに見せる。
  if (isBot(message)) body.append(...parseBlocks(source).map(blockNode));
  else body.append(el("p", {}, ...source.split("\n").flatMap((l, i) => (i ? [el("br"), l] : [l]))));
  return el("article", { className: isBot(message) ? "message" : "message mine" },
    el("p", { className: "meta", textContent: `${isBot(message) ? "Bot" : "自分"}　${when}` }), body);
}

function render(messages) {
  const print = fingerprint(messages);
  if (print === shown) return;
  const first = !shown;
  shown = print;
  const log = $("log");
  const top = log.scrollTop;
  const nodes = messages.map(messageNode);
  log.replaceChildren(...(nodes.length ? nodes
    : [el("p", { className: "empty", textContent: "質問を入力するか、下の定型の質問を選んでください。" })]));
  // 更新で読んでいる位置を動かさない。最初だけ最新の発言の先頭を見せる。
  if (first) nodes.at(-1)?.scrollIntoView({ block: "start" });
  else log.scrollTop = top;
}

function clearLog() {
  shown = "";
  $("log").replaceChildren();
}

// ---------- 読み込みと回答待ち ----------

function savePending() {
  if (demo) return;
  if (pending) sessionStorage.setItem(KEY_PENDING, JSON.stringify(pending));
  else sessionStorage.removeItem(KEY_PENDING);
}

function finish(text, state = "error") {
  pending = null;
  savePending();
  setStatus(text, state);
}

function judge(messages) {
  const now = Date.now();
  const answers = answersAfter(messages, bot, pending);
  const working = answers.some(isInProgress);
  const print = fingerprint(answers);
  if (answers.length && print !== pending.print) {
    pending.print = print;
    pending.changedAt = now;
  } else if (answers.length && !working && now - pending.changedAt >= SETTLE_MS) {
    return finish("回答が届きました。", "done");
  }
  if (now > pending.until) {
    return finish(answers.length ? "時間切れです。回答が途中の可能性があります。「更新」で確認してください。"
      : "時間内に回答がありませんでした。送り直さず「更新」で確認してください。");
  }
  setStatus(!answers.length ? "送信しました。回答を待っています…"
    : working ? "Bot が調べています…" : "回答を受信中です。続きがないか確認しています…", "wait");
}

async function refresh() {
  if (!client || busy) return;
  clearTimeout(timer);
  busy = true;
  const current = client;
  try {
    const messages = sortMessages(await current.list()).slice(-SHOW_LAST);
    if (current !== client) return;
    render(messages);
    if (pending) judge(messages);
    else if ($("status").textContent === "読み込み中…") setStatus("");
  } catch (error) {
    if (current !== client) return;
    if (error.kind === "auth") {
      disconnect();
      openSettings(error.message);
    } else if (error.kind === "network" && pending && Date.now() < pending.until) {
      setStatus("通信が途切れました。再試行しています…", "wait");
    } else if (pending) {
      finish(`${error.message}\n質問は送信済みです。送り直さず「更新」で確認してください。`);
    } else if (error.status === 404) {
      setStatus("この Bot とのやりとりが見つかりません。アドレスを確認してください。", "error");
    } else {
      setStatus(error.message, "error");
    }
  } finally {
    busy = false;
    updateButtons();
    if (pending && client) timer = setTimeout(refresh, POLL_MS);
  }
}

function updateButtons() {
  $("review").disabled = !client || Boolean(pending);
  for (const button of $("quick").children) button.disabled = !client || Boolean(pending);
  $("reload").disabled = !client;
}

// ---------- 送信 ----------

let reviewed = "";

function review() {
  const text = $("question").value.trim();
  if (!client || pending) return;
  if (!text) return setStatus("質問を入力してください。", "error");
  if (byteLength(text) > MAX_BYTES) return setStatus("質問が長すぎます。短くしてください。", "error");
  reviewed = text;
  $("confirm-to").textContent = bot;
  $("confirm-text").textContent = text;
  $("send").disabled = false;
  $("confirm").showModal();
}

async function send() {
  const text = reviewed;
  if (!text || !client || pending) return;
  reviewed = ""; // 二度押しで 2 通送らない
  $("send").disabled = true;
  $("confirm").close();
  $("review").disabled = true;
  setStatus("送信中…", "wait");
  const current = client;
  try {
    const sent = await current.send(text);
    if (current !== client) return;
    pending = { id: sent.id, created: sent.created, until: Date.now() + TIMEOUT_MS, print: "", changedAt: 0 };
    savePending();
    $("question").value = "";
    updateButtons();
    clearTimeout(timer);
    await refresh();
    $("log").scrollTop = $("log").scrollHeight;
  } catch (error) {
    if (current !== client) return;
    if (error.kind === "auth") {
      disconnect();
      openSettings(`${error.message}\n質問は送信されていません。`);
    } else {
      setStatus(error.kind === "network"
        ? "通信が途切れ、届いたかどうか分かりません。送り直す前に「更新」で確認してください。" : error.message, "error");
      updateButtons();
    }
  }
}

// ---------- 設定 ----------

function connect(newClient) {
  client = newClient;
  clearLog();
  setStatus("読み込み中…", "wait");
  updateButtons();
  refresh();
}

/** 接続を切り、トークンと表示中のやりとりを消す。 */
function disconnect() {
  clearTimeout(timer);
  client = null;
  pending = null;
  sessionStorage.removeItem(KEY_TOKEN);
  sessionStorage.removeItem(KEY_PENDING);
  clearLog();
  setStatus("接続していません。「設定」からトークンを入力してください。");
  updateButtons();
}

function openSettings(message = "") {
  $("settings-message").textContent = message;
  $("bot").value = bot || localStorage.getItem(KEY_BOT) || "";
  $("token").value = "";
  if ($("confirm").open) $("confirm").close();
  if (!$("settings").open) $("settings").showModal();
}

function saveSettings(event) {
  event.preventDefault();
  const address = $("bot").value.trim();
  const token = $("token").value.trim();
  if (!isBotAddress(address)) return openError("Bot のアドレスは「…@webex.bot」の形で入力してください。");
  if (!isTokenShape(token)) return openError("トークンを貼り付けてください。");
  if (demo) return $("settings").close();
  disconnect();
  bot = address;
  localStorage.setItem(KEY_BOT, bot);
  sessionStorage.setItem(KEY_TOKEN, token);
  $("token").value = "";
  $("settings").close();
  connect(createClient({ token, bot }));
}

const openError = (text) => { $("settings-message").textContent = text; };

// ---------- 開始 ----------

async function start() {
  for (const { label, text } of quickQuestions(new Date())) {
    $("quick").append(el("button", {
      type: "button", className: "plain", textContent: label,
      onclick: () => { $("question").value = text; review(); },
    }));
  }
  $("composer").addEventListener("submit", (e) => { e.preventDefault(); review(); });
  $("send").addEventListener("click", send);
  $("cancel").addEventListener("click", () => $("confirm").close());
  $("reload").addEventListener("click", () => { if (!pending) setStatus("読み込み中…", "wait"); refresh(); });
  $("open-settings").addEventListener("click", () => openSettings());
  $("close-settings").addEventListener("click", () => $("settings").close());
  $("settings-form").addEventListener("submit", saveSettings);
  $("clear-token").addEventListener("click", () => {
    if (demo) return $("settings").close();
    disconnect();
    openError("トークンを消しました。");
  });
  // iPhone では画面を閉じると確認が止まる。戻ったら待ち時間を取り直して続ける。
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !client) return;
    if (pending) pending.until = Date.now() + TIMEOUT_MS;
    refresh();
  });
  updateButtons();

  if (demo) {
    const { DEMO_BOT, createDemoClient } = await import("./demo.js");
    bot = DEMO_BOT;
    document.querySelector("h1").textContent = "Demo";
    return connect(createDemoClient());
  }
  bot = localStorage.getItem(KEY_BOT) || "";
  const token = sessionStorage.getItem(KEY_TOKEN) || "";
  if (!isBotAddress(bot) || !isTokenShape(token)) {
    disconnect();
    return openSettings();
  }
  try {
    pending = JSON.parse(sessionStorage.getItem(KEY_PENDING));
    if (pending) pending.until = Date.now() + TIMEOUT_MS;
  } catch { pending = null; }
  connect(createClient({ token, bot }));
}

// 他のサイトの枠の中では動かさない。
if (window.top === window.self) start();
else document.body.replaceChildren("このページは枠の中では使えません。");

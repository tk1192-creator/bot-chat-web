import {
  MAX_BYTES, MAX_TEMPLATES, answersAfter, byteLength, expandTemplate, findSent, fingerprint, isBotAddress,
  isInProgress, isTokenShape, messageSource, parseBlocks, parseInline, readTemplates, sortMessages,
} from "./core.js";
import { createClient, isAllowedBot } from "./webex.js";

const POLL_MS = 3000;       // 確認の間隔
const SETTLE_MS = 10000;    // この時間変化がなければ完了とみなす
const TIMEOUT_MS = 300000;  // 最大待ち時間
const STALL_MS = 90000;     // 途中経過のまま変化がないとき、待つのをやめる時間
const LOOKUP_MS = 15000;    // 届いたか不明な質問を探す時間
const FOLLOW_MS = 60000;    // 完了後も、書き換えに備えて確認を続ける時間
const FOLLOW_POLL_MS = 10000;
const GAP_MS = 60000;       // 確認がこれ以上あいたら、画面が止まっていたとみなす
const SHOW_LAST = 20;

// 同じ github.io の別ページと重ならないように、名前に接頭辞を付ける。
const KEY_BOT = "bot-chat:bot";          // localStorage（端末に残る）
const KEY_NAME = "bot-chat:name";        // localStorage
const KEY_ICON = "bot-chat:icon";        // localStorage
const KEY_TEMPLATES = "bot-chat:templates"; // localStorage
const KEY_TOKEN = "bot-chat:token";      // sessionStorage（タブを閉じると消える）
const KEY_PENDING = "bot-chat:pending";  // sessionStorage
const KEY_DRAFT = "bot-chat:draft";      // sessionStorage

const $ = (id) => document.getElementById(id);
const demo = new URLSearchParams(location.search).get("demo") === "1";

let bot = "";
let toolName = ""; // 設定で付けた名前。公開コードには書かない
let client = null;
// 回答待ちの質問。id が空の間は、Webex に届いたことを確認できていない。
// { id, created, text, after, until, lookUntil, print, changedAt }
let pending = null;
let sending = false;    // 送信の応答待ち
let loaded = false;     // この接続で 1 度は読み込めたか
let latest = "";        // 読み込んだ最後の発言の時刻（Webex 側の時計）
let busy = false;
let timer = 0;
let lastRun = 0;
let followUntil = 0;
let shown = "";
let scrollTo = "";     // 送った質問の id。表示できたら一番下まで動かす
let loadStatus = false; // 表示中の状態が、読み込みに関するものか

/** state: "wait" | "done" | "error" | ""（左に出す信号旗） */
function setStatus(text, state = "") {
  const node = $("status");
  if (node.textContent !== text) node.textContent = text;
  if (state) node.dataset.state = state;
  else delete node.dataset.state;
  loadStatus = false;
}

/** 読み込みの状態。次に読み込めたら消える。 */
function setLoadStatus(text, state) {
  setStatus(text, state);
  loadStatus = true;
}

// ---------- 表示（HTML 文字列は使わず、必ず文字として入れる） ----------

function el(tag, options = {}, ...children) {
  const node = Object.assign(document.createElement(tag), options);
  node.append(...children);
  return node;
}

function inlineNodes(parts) {
  return parts.flatMap((part) => {
    if (part.type === "code") return el("code", { textContent: part.text });
    if (part.type === "bold") return el("strong", {}, ...inlineNodes(part.children));
    if (part.type === "link") {
      const link = el("a", { textContent: part.text, href: part.href, target: "_blank", rel: "noopener noreferrer" });
      return part.host ? [link, el("span", { className: "host", textContent: `（${part.host}）` })] : link;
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
    case "item": return el("div", { className: `item depth${block.depth}` },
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
  const node = el("article", { className: isBot(message) ? "message" : "message mine" },
    el("p", { className: "meta", textContent: `${isBot(message) ? toolName || "Bot" : "自分"}　${when}` }), body);
  node.dataset.id = message.id;
  return node;
}

function render(messages) {
  const print = fingerprint(messages);
  if (print === shown) return;
  const log = $("log");
  const edge = log.getBoundingClientRect().top;
  // 読んでいる発言を覚え、更新後も同じ位置に保つ。最初だけ最新の発言の先頭を見せる。
  const reading = [...log.children].find((n) => n.getBoundingClientRect().bottom > edge + 1);
  const offset = reading ? reading.getBoundingClientRect().top - edge : 0;
  const first = !shown;
  shown = print;
  const nodes = messages.map(messageNode);
  log.replaceChildren(...(nodes.length ? nodes
    : [el("p", { className: "empty", textContent: "下の欄に質問を入力してください。" })]));
  const same = nodes.find((n) => n.dataset.id === reading?.dataset.id);
  if (scrollTo && nodes.some((n) => n.dataset.id === scrollTo)) {
    log.scrollTop = log.scrollHeight;
    scrollTo = "";
  }
  else if (first) nodes.at(-1)?.scrollIntoView({ block: "start" });
  else if (same) log.scrollTop += same.getBoundingClientRect().top - edge - offset;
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

/** 画面を閉じていた後などに、待ち時間を取り直す。 */
function extendPending() {
  if (!pending) return;
  pending.until = Date.now() + TIMEOUT_MS;
  if (!pending.id) pending.lookUntil = Date.now() + LOOKUP_MS;
}

function finish(text, state = "error") {
  pending = null;
  savePending();
  followUntil = Date.now() + FOLLOW_MS;
  setStatus(text, state);
}

/** 質問が Webex に届いたと確認できたとき。 */
function delivered({ id, created }) {
  const { text } = pending;
  Object.assign(pending, { id, created });
  scrollTo = id;
  savePending();
  if ($("question").value.trim() === text) setDraft(""); // 送信中に書いた次の質問は消さない
}

function judge(messages) {
  const now = Date.now();
  if (!pending.id) {
    const found = findSent(messages, bot, pending);
    if (found) delivered(found);
    else if (now > pending.lookUntil) {
      if (!$("question").value.trim()) setDraft(pending.text);
      return finish("質問は Webex に届いていないようです。もう一度「送信」を押してください。");
    } else return setStatus("質問が届いたか確認しています…", "wait");
  }
  const answers = answersAfter(messages, bot, pending);
  const working = answers.some(isInProgress);
  const print = fingerprint(answers);
  if (answers.length && print !== pending.print) {
    pending.print = print;
    pending.changedAt = now;
  } else if (answers.length && !working && now - pending.changedAt >= SETTLE_MS) {
    return finish("回答が届きました。", "done");
  } else if (answers.length && now - pending.changedAt >= STALL_MS) {
    return finish("回答の更新が止まりました。途中に見えるときは「更新」で確認してください。", "done");
  }
  if (now > pending.until) {
    return finish(answers.length ? "時間切れです。回答が途中の可能性があります。「更新」で確認してください。"
      : "時間内に回答がありませんでした。送り直さず「更新」で確認してください。");
  }
  setStatus(!answers.length ? "送信しました。回答を待っています…"
    : working ? `${toolName || "Bot"} が調べています…` : "回答を受信中です。続きがないか確認しています…", "wait");
}

function onLoadError(error) {
  const transient = error.kind === "network" || error.status === 429 || error.status >= 500;
  if (error.kind === "auth" || error.kind === "bot") {
    disconnect({ keepPending: error.kind === "auth" });
    openSettings(error.message);
  } else if (error.status === 404 && (sending || (pending && !pending.id))) {
    if (!sending) judge([]); // 最初の 1 通がまだ届いていない
  } else if (pending && transient && Date.now() < pending.until) {
    if (!sending) setStatus("通信が途切れました。再試行しています…", "wait");
  } else if (pending && !sending) {
    finish(`${pending.id ? "質問は送信済みです。" : "質問が届いたか確認できていません。"}`
      + `送り直さず「更新」で確認してください。\n${error.message}`);
  } else if (error.status === 404) {
    loaded = true;
    setLoadStatus("この Bot とのやりとりはまだありません。初めてでなければ、アドレスを確認してください。", "error");
  } else if (!sending) {
    setLoadStatus(error.message, "error");
  }
}

async function refresh() {
  if (!client || busy) return;
  clearTimeout(timer);
  if (lastRun && Date.now() - lastRun > GAP_MS) extendPending();
  lastRun = Date.now();
  busy = true;
  const current = client;
  try {
    const messages = sortMessages(await current.list());
    if (current !== client) return;
    loaded = true;
    latest = messages.at(-1)?.created || "";
    render(messages.slice(-SHOW_LAST));
    if (pending && !sending) judge(messages);
    else if (loadStatus) setStatus("");
  } catch (error) {
    if (current !== client) return;
    if (Date.now() - lastRun > GAP_MS) extendPending();
    onLoadError(error);
  } finally {
    busy = false;
    lastRun = Date.now();
    updateButtons();
    if (client && current !== client) refresh(); // 待っている間に接続が変わった
    else if (client && pending) timer = setTimeout(refresh, POLL_MS);
    else if (client && Date.now() < followUntil) timer = setTimeout(refresh, FOLLOW_POLL_MS);
  }
}

const ready = () => Boolean(client && loaded && !pending && !sending);

function updateButtons() {
  $("send").disabled = !ready();
  for (const button of $("quick").querySelectorAll(".pennant")) button.disabled = !ready();
  $("reload").disabled = !client;
}

// ---------- 送信 ----------

function setDraft(text) {
  $("question").value = text;
  if (demo) return;
  if (text) sessionStorage.setItem(KEY_DRAFT, text);
  else sessionStorage.removeItem(KEY_DRAFT);
}

async function send(source) {
  const text = source.trim();
  if (!ready()) return; // 二度押しや、回答待ちの間は送らない
  if (!text) return setStatus("質問を入力してください。", "error");
  if (byteLength(text) > MAX_BYTES) return setStatus("質問が長すぎます。短くしてください。", "error");
  sending = true;
  // 応答の前にページが閉じても追えるよう、送る前に記録する。
  pending = { id: "", created: "", text, after: latest, until: Date.now() + TIMEOUT_MS, lookUntil: 0, print: "", changedAt: 0 };
  savePending();
  updateButtons();
  setStatus("送信中…", "wait");
  const current = client;
  try {
    const sent = await current.send(text);
    if (current !== client) return;
    delivered(sent);
  } catch (error) {
    if (current !== client) return;
    if (error.kind === "auth" || error.kind === "bot") {
      if (!$("question").value.trim()) setDraft(text);
      disconnect();
      openSettings(`${error.message}\n質問は送信されていません。`);
    } else if (error.kind === "network" || error.status >= 500) {
      pending.lookUntil = Date.now() + LOOKUP_MS; // 届いた可能性があるので、送り直さずに探す
      setStatus("質問が届いたか確認しています…", "wait");
    } else {
      if (!$("question").value.trim()) setDraft(text);
      finish(`送信できませんでした。\n${error.message}`);
    }
  } finally {
    if (current === client) {
      sending = false;
      updateButtons();
      refresh();
    }
  }
}

// ---------- よく使う質問 ----------

let templates = [];
let editing = -1; // 編集中の番号。-1 は新規

function renderQuick() {
  $("quick").replaceChildren(
    ...templates.map(({ name, text }) => el("button", {
      type: "button", className: "pennant", textContent: name,
      onclick: () => send(expandTemplate(text, new Date())), // 日付は押した時点で決める
    })),
    el("button", {
      type: "button", className: "plain", id: "open-templates",
      textContent: templates.length ? "編集" : "よく使う質問を登録", onclick: openTemplates,
    }));
  updateButtons();
}

function storeTemplates() {
  if (!demo) localStorage.setItem(KEY_TEMPLATES, JSON.stringify(templates));
  renderQuick();
  renderTemplateList();
}

function renderTemplateList() {
  $("template-list").replaceChildren(...templates.map(({ name, text }, i) => el("li", {},
    el("div", {}, el("strong", { textContent: name }), el("p", { textContent: text })),
    el("button", { type: "button", className: "plain", textContent: "編集", ariaLabel: `${name}を編集`,
      onclick: () => editTemplate(i) }),
    el("button", { type: "button", className: "plain danger", textContent: "削除", ariaLabel: `${name}を削除`,
      onclick: () => {
        const [removed] = templates.splice(i, 1);
        storeTemplates();
        editTemplate(-1, removed, `「${removed.name}」を削除しました。戻すときは「登録」を押してください。`);
      } }))));
}

function editTemplate(index, values = templates[index] || { name: "", text: "" }, message = "") {
  editing = index;
  $("template-heading").textContent = index < 0 ? "新しく登録" : "登録内容を編集";
  $("save-template").textContent = index < 0 ? "登録" : "保存";
  $("template-name").value = values.name;
  $("template-text").value = values.text;
  showTemplateMessage(message);
  if (index >= 0) $("template-form").scrollIntoView({ block: "start" });
}

function showTemplateMessage(text, isError = false) {
  $("template-message").textContent = text;
  $("template-message").className = isError ? "error" : "note";
  if (text) $("template-message").scrollIntoView({ block: "center" });
}

function openTemplates() {
  renderTemplateList();
  editTemplate(-1, { name: "", text: $("question").value.trim() }); // 書きかけの質問をそのまま登録できる
  $("templates").showModal();
  $("templates").scrollTop = 0;
}

function saveTemplate(event) {
  event.preventDefault();
  const name = $("template-name").value.trim();
  const text = $("template-text").value.trim();
  if (!name || !text) return showTemplateMessage("ボタンの名前と質問文を入力してください。", true);
  if (byteLength(text) > MAX_BYTES - 100) return showTemplateMessage("質問文が長すぎます。短くしてください。", true);
  if (templates.some((t, i) => t.name === name && i !== editing)) {
    return showTemplateMessage("同じ名前が登録されています。別の名前にしてください。", true);
  }
  if (editing < 0 && templates.length >= MAX_TEMPLATES) {
    return showTemplateMessage(`登録できるのは${MAX_TEMPLATES}件までです。`, true);
  }
  const done = editing < 0 ? "登録" : "保存";
  if (editing < 0) templates.push({ name, text });
  else templates[editing] = { name, text };
  storeTemplates();
  editTemplate(-1, undefined, `「${name}」を${done}しました。`);
}

// ---------- 設定 ----------

function setToolName(name) {
  toolName = name;
  $("title").textContent = name || "Bot Chat";
  document.title = name || "Bot Chat"; // ホーム画面に追加するときの名前にもなる
}

const DEFAULT_ICON = "icon.png";
const ICON_SIZE = 180; // iPhone のホーム画面用の大きさ

/** 画面とホーム画面用のアイコンを切り替える。 */
function setIcon(source) {
  const custom = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(source || "");
  const url = custom ? source : DEFAULT_ICON;
  for (const img of document.querySelectorAll(".app-icon")) img.src = url;
  // 書き換えではなく差し替える。ブラウザに新しいアイコンとして読ませるため。
  for (const link of document.querySelectorAll('link[rel~="icon"], link[rel="apple-touch-icon"]')) {
    link.replaceWith(el("link", { rel: link.rel, href: url }));
  }
  $("reset-icon").hidden = !custom;
}

/** 選んだ画像を小さな正方形にして、この端末にだけ保存する。 */
async function pickIcon() {
  const [file] = $("icon-file").files;
  $("icon-file").value = "";
  if (!file) return;
  try {
    const image = await createImageBitmap(file);
    const canvas = el("canvas", { width: ICON_SIZE, height: ICON_SIZE });
    const draw = canvas.getContext("2d");
    draw.fillStyle = "#fff";
    draw.fillRect(0, 0, ICON_SIZE, ICON_SIZE);
    draw.imageSmoothingQuality = "high";
    const scale = ICON_SIZE / Math.max(image.width, image.height);
    const [w, h] = [image.width * scale, image.height * scale];
    draw.drawImage(image, (ICON_SIZE - w) / 2, (ICON_SIZE - h) / 2, w, h);
    const url = canvas.toDataURL("image/png");
    if (!demo) localStorage.setItem(KEY_ICON, url);
    setIcon(url);
    showSettingsMessage("");
  } catch {
    showSettingsMessage("この画像は使えません。PNG か JPEG の画像を選んでください。");
  }
}

function connect(newClient) {
  client = newClient;
  clearLog();
  setLoadStatus("読み込み中…", "wait");
  updateButtons();
  refresh();
}

const webexClient = (token) => createClient({ token, bot,
  onWait: (seconds) => setLoadStatus(`Webex が混み合っています。約${seconds}秒待って再試行します…`, "wait") });

/** 接続を切り、トークンと表示中のやりとりを消す。待機中の送信も止める。 */
function disconnect({ keepPending = false } = {}) {
  clearTimeout(timer);
  client?.close?.();
  client = null;
  sending = false;
  loaded = false;
  latest = "";
  followUntil = 0;
  if (!keepPending) pending = null;
  sessionStorage.removeItem(KEY_TOKEN);
  savePending();
  clearLog();
  setStatus("接続していません。「設定」からトークンを入力してください。");
  updateButtons();
}

function openSettings(message = "") {
  if ($("templates").open) $("templates").close();
  if (!$("settings").open) {
    $("bot").value = bot || localStorage.getItem(KEY_BOT) || "";
    $("name").value = toolName;
    $("token").value = "";
    $("settings").showModal();
  }
  showSettingsMessage(message);
}

function showSettingsMessage(text) {
  $("settings-message").textContent = text;
  if (text) $("settings-message").scrollIntoView({ block: "center" });
}

async function saveSettings(event) {
  event.preventDefault();
  setToolName($("name").value.trim());
  if (!demo) localStorage.setItem(KEY_NAME, toolName);
  if (demo) return $("settings").close();
  const address = $("bot").value.trim();
  const token = $("token").value.trim();
  if (!isBotAddress(address)) return showSettingsMessage("Bot のアドレスは「…@webex.bot」の形で入力してください。");
  if (!(await isAllowedBot(address))) {
    return showSettingsMessage("この Bot とは通信できません。決められた Bot のアドレスを入力してください。");
  }
  if (!isTokenShape(token)) return showSettingsMessage("トークンを貼り付けてください。");
  disconnect({ keepPending: address === bot });
  extendPending();
  bot = address;
  localStorage.setItem(KEY_BOT, bot);
  sessionStorage.setItem(KEY_TOKEN, token);
  $("token").value = "";
  $("settings").close();
  connect(webexClient(token));
}

// ---------- 開始 ----------

async function start() {
  if (!demo) templates = readTemplates(localStorage.getItem(KEY_TEMPLATES));
  renderQuick();
  $("template-form").addEventListener("submit", saveTemplate);
  $("close-templates").addEventListener("click", () => $("templates").close());
  if (!demo) $("question").value = sessionStorage.getItem(KEY_DRAFT) || "";
  $("question").addEventListener("input", () => setDraft($("question").value));
  $("composer").addEventListener("submit", (e) => { e.preventDefault(); send($("question").value); });
  $("reload").addEventListener("click", () => { if (!pending && !busy) setLoadStatus("読み込み中…", "wait"); refresh(); });
  $("open-settings").addEventListener("click", () => openSettings());
  $("close-settings").addEventListener("click", () => $("settings").close());
  $("settings-form").addEventListener("submit", saveSettings);
  $("clear-token").addEventListener("click", () => {
    if (demo) return $("settings").close();
    const uncertain = sending;
    disconnect();
    setDraft("");
    showSettingsMessage(uncertain ? "トークンを消しました。送信中だった質問は、届いている可能性があります。" : "トークンを消しました。");
  });
  // iPhone では画面を閉じると確認が止まる。戻ったら待ち時間を取り直して続ける。
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible" || !client) return;
    extendPending();
    refresh();
  });
  $("pick-icon").addEventListener("click", () => $("icon-file").click());
  $("icon-file").addEventListener("change", pickIcon);
  $("reset-icon").addEventListener("click", () => {
    if (!demo) localStorage.removeItem(KEY_ICON);
    setIcon("");
  });
  if (!demo) setIcon(localStorage.getItem(KEY_ICON));
  updateButtons();

  if (demo) {
    const { DEMO_BOT, DEMO_TEMPLATES, createDemoClient } = await import("./demo.js");
    bot = DEMO_BOT;
    templates = DEMO_TEMPLATES;
    renderQuick();
    setToolName("Demo");
    return connect(createDemoClient());
  }
  setToolName(localStorage.getItem(KEY_NAME) || "");
  bot = localStorage.getItem(KEY_BOT) || "";
  const token = sessionStorage.getItem(KEY_TOKEN) || "";
  if (!isBotAddress(bot) || !isTokenShape(token)) {
    disconnect();
    return openSettings();
  }
  try { pending = JSON.parse(sessionStorage.getItem(KEY_PENDING)); } catch { pending = null; }
  extendPending();
  connect(webexClient(token));
}

// 他のサイトの枠の中では動かさない。
if (window.top === window.self) start();
else document.body.replaceChildren("このページは枠の中では使えません。");

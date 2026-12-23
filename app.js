import {
  MAX_BYTES, MAX_TEMPLATES, answersAfter, byteLength, expandTemplate, findSent, fingerprint, isBotAddress,
  isInProgress, isTokenShape, messageSource, parseBlocks, parseInline, readTemplates, sortMessages,
} from "./core.js";
import {
  SCOPES, authorizeUrl, createTokenSource, exchangeCode, isExpectedState, newState, readAuth,
} from "./auth.js";
import { createVoice, findRecognition, isAppleMobile } from "./voice.js";
import { WebexError, createClient, isAllowedBot } from "./webex.js";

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
const KEY_AUTH = "bot-chat:auth";        // localStorage（ログイン情報。接続を解除すると消える）
const KEY_LOGIN = "bot-chat:login";      // localStorage（ログイン中だけ。入力した Client ID と Secret も含む）
const KEY_TOKEN = "bot-chat:token";      // localStorage（個人用トークン。期限切れか、接続を解除すると消える）
const KEY_PENDING = "bot-chat:pending";  // sessionStorage
const KEY_DRAFT = "bot-chat:draft";      // sessionStorage
const KEY_MEMO_DRAFT = "bot-chat:memo-draft"; // sessionStorage（メモのページが使う）

const $ = (id) => document.getElementById(id);
const demo = new URLSearchParams(location.search).get("demo") === "1";

let bot = "";
let toolName = ""; // 設定で付けた名前。公開コードには書かない
let client = null;
let personal = false;  // 個人用トークンで接続しているか
let loggingIn = false; // ログインから戻り、トークンを受け取っている間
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
  // print には回答の本文が入るので、保存しない。
  if (pending) sessionStorage.setItem(KEY_PENDING, JSON.stringify({ ...pending, print: "" }));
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
      restoreDraft(pending.text);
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

let voice = null;

/**
 * iOS 27 には、音声認識が 1 回目しか働かない不具合がある（https://bugs.webkit.org/show_bug.cgi?id=326069）。
 * 影響を受けないキーボードのマイクへ案内する。
 */
function setupKeyboardVoice() {
  const guide = "キーボードのマイクを押して話してください。";
  const field = $("question");
  $("voice").hidden = false;
  $("voice").addEventListener("click", () => {
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
    setStatus(guide);
  });
  const clear = () => {
    if ($("status").textContent === guide) setStatus("");
  };
  field.addEventListener("input", clear);
  field.addEventListener("blur", clear);
}

/** 使えるブラウザでだけ、音声入力のボタンを出す。聞き取った文は入力欄に入れるだけで、送信はしない。 */
function setupVoice() {
  if (isAppleMobile()) return setupKeyboardVoice();
  const Recognition = findRecognition();
  if (!Recognition) return;
  let before = "";
  voice = createVoice({
    Recognition,
    onText: (text) => {
      storeDraft(before + text);
      $("question").scrollTop = $("question").scrollHeight;
    },
    onState: (state) => {
      $("voice").setAttribute("aria-pressed", String(state === "listening"));
      $("voice").classList.toggle("preparing", state === "preparing");
      $("voice").setAttribute("aria-label", state ? "音声入力を止める" : "音声入力");
      $("question").placeholder = { preparing: "マイクを準備中…", listening: "話してください…" }[state] || "質問を入力";
    },
    onError: (message) => setStatus(message, "error"),
  });
  $("voice").hidden = false;
  $("voice").addEventListener("click", () => {
    if (voice.active) return voice.stop();
    before = $("question").value;
    voice.start();
  });
}

/** 入力欄を書き換える。聞き取り中なら止める（後から届く文で上書きさせない）。 */
function setDraft(text) {
  voice?.stop();
  storeDraft(text);
}

function storeDraft(text) {
  $("question").value = text;
  if (demo) return;
  if (text) sessionStorage.setItem(KEY_DRAFT, text);
  else sessionStorage.removeItem(KEY_DRAFT);
}

/** 送れなかった質問を入力欄に戻す。書きかけの文があれば、その前に置く。 */
function restoreDraft(text) {
  const typed = $("question").value.trim();
  if (typed !== text) setDraft(typed ? `${text}\n\n${typed}` : text);
}

async function send(source) {
  const text = source.trim();
  voice?.stop();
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
      restoreDraft(text);
      disconnect();
      openSettings(`${error.message}\n質問は送信されていません。`);
    } else if (!error.unsent && (error.kind === "network" || error.status >= 500)) {
      pending.lookUntil = Date.now() + LOOKUP_MS; // 届いた可能性があるので、送り直さずに探す
      setStatus("質問が届いたか確認しています…", "wait");
    } else {
      restoreDraft(text);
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
  if ($("settings").open) showLoginState();
  refresh();
}

const loadAuth = () => readAuth(localStorage.getItem(KEY_AUTH));
const saveAuth = (auth) => localStorage.setItem(KEY_AUTH, JSON.stringify(auth));

/** 個人用トークンが保存されていればそれを、なければログインして得たトークンを使う。 */
function tokenSource() {
  const token = localStorage.getItem(KEY_TOKEN);
  personal = Boolean(token);
  const loginSource = createTokenSource({ load: loadAuth, save: saveAuth });
  if (!token) return loginSource;
  let expired = false;
  return async (rejected) => {
    if (expired) return loginSource(rejected);
    if (!rejected) return token;
    // 別のタブが新しいトークンを保存していたら、それは消さない。
    if (localStorage.getItem(KEY_TOKEN) === token) localStorage.removeItem(KEY_TOKEN);
    if (!loadAuth()?.refresh) throw new WebexError("auth", "トークン期限切れです。新しいトークンを設定してください。", 401);
    // ログインが残っていれば、そちらで続ける。
    expired = true;
    personal = false;
    return loginSource();
  };
}

const webexClient = () => createClient({ getToken: tokenSource(), bot,
  onWait: (seconds) => setLoadStatus(`Webex が混み合っています。約${seconds}秒待って再試行します…`, "wait") });

/** このタブの接続を切り、表示中のやりとりを消す。待機中の送信も止める。ほかのタブも使う認証情報には触らない。 */
function disconnect({ keepPending = false } = {}) {
  clearTimeout(timer);
  client?.close?.();
  client = null;
  sending = false;
  loaded = false;
  latest = "";
  followUntil = 0;
  if (!keepPending) pending = null;
  savePending();
  clearLog();
  setStatus("接続していません。「設定」から接続してください。");
  updateButtons();
  if ($("settings").open) showLoginState();
}

function openSettings(message = "") {
  if ($("templates").open) $("templates").close();
  if (!$("settings").open) {
    $("bot").value = bot || localStorage.getItem(KEY_BOT) || "";
    $("name").value = toolName;
    $("token").value = "";
    clearLoginFields();
    showLoginState(false);
    $("settings").showModal();
  }
  showSettingsMessage(message);
}

function clearLoginFields() {
  $("client-id").value = "";
  $("client-secret").value = "";
}

/** 接続の状態に表示を合わせる。editing: Client ID の入力欄を出すか。省くと今のまま。 */
function showLoginState(editing = !$("login-fields").hidden) {
  const auth = demo ? null : loadAuth();
  const loggedIn = Boolean(auth?.refresh);
  $("login-state").textContent = demo ? "デモの表示です。Webex には接続しません。"
    : client && personal ? "個人用トークンで接続中です。"
    : loggedIn ? "ログイン済みです。期限が近づくと自動で更新します。"
    : auth ? "Client ID と Client Secret は保存済みです。「Webex でログイン」を押すと接続できます。"
    : "一度ログインすると、期限が近づくたびに自動で更新します。90日ほど使わないと、ログインし直しになります。";
  $("login-fields").hidden = Boolean(auth) && !editing;
  $("change-client").hidden = !auth || editing;
  $("login").textContent = loggedIn ? "ログインし直す" : "Webex でログイン";
}

function showSettingsMessage(text, isError = true) {
  $("settings-message").textContent = text;
  $("settings-message").classList.toggle("error", isError);
  if (text) $("settings-message").scrollIntoView({ block: "center" });
}

function saveName() {
  setToolName($("name").value.trim());
  if (!demo) localStorage.setItem(KEY_NAME, toolName);
}

/** 名前と Bot のアドレスを確かめて保存する。続けてよければアドレスを返す。 */
async function saveProfile() {
  saveName();
  if (demo) {
    $("settings").close();
    return "";
  }
  const address = $("bot").value.trim();
  if (!isBotAddress(address)) showSettingsMessage("Bot のアドレスは「…@webex.bot」の形で入力してください。");
  else if (!(await isAllowedBot(address))) {
    showSettingsMessage("この Bot とは通信できません。決められた Bot のアドレスを入力してください。");
  } else return address;
  return "";
}

async function saveSettings(event) {
  event.preventDefault();
  const address = await saveProfile();
  if (!address) return;
  const token = $("token").value.trim();
  const typed = typedClient();
  if (token && loggingIn) return showSettingsMessage("ログインの処理中です。終わってから保存してください。");
  if (token && !isTokenShape(token)) return showSettingsMessage("トークンの形が正しくありません。もう一度貼り付けてください。");
  if (typed.clientId || typed.clientSecret) {
    if (!readAuth(JSON.stringify(typed))) return showSettingsMessage("Client ID と Client Secret の両方を入力してください。");
    // 使えるログインを、未確認の値で上書きしない。
    if (loadAuth()?.refresh) return showSettingsMessage("新しい Client ID は、「ログインし直す」を押してログインできたときに保存します。");
    saveAuth(typed);
    clearLoginFields();
    showLoginState(false);
  }
  localStorage.setItem(KEY_BOT, address);
  if (!token) {
    if (client) return $("settings").close();
    return showSettingsMessage("この端末に保存しました。接続するには「Webex でログイン」を押してください。", false);
  }
  disconnect({ keepPending: address === bot });
  extendPending();
  bot = address;
  localStorage.setItem(KEY_TOKEN, token);
  $("token").value = "";
  $("settings").close();
  connect(webexClient());
}

const typedClient = () => ({ clientId: $("client-id").value.trim(), clientSecret: $("client-secret").value.trim() });

const redirectUri = () => location.origin + location.pathname;

async function login() {
  const address = await saveProfile();
  if (!address) return;
  if (sending) return showSettingsMessage("質問を送信中です。終わってからログインしてください。");
  if (loggingIn) return showSettingsMessage("ログインの処理中です。少し待ってください。");
  if (!loadAuth()) showLoginState(); // 別のタブで解除されていたら、入力欄を出す
  const typed = typedClient();
  const auth = $("login-fields").hidden ? loadAuth() : typed;
  if (!isTokenShape(auth?.clientId || "") || !isTokenShape(auth?.clientSecret || "")) {
    return showSettingsMessage("Client ID と Client Secret を入力してください。");
  }
  // 使えるログインが残っていれば、新しいログインが成功するまで上書きしない。
  if (auth === typed && !loadAuth()?.refresh) saveAuth(typed);
  localStorage.setItem(KEY_BOT, address);
  const state = newState();
  localStorage.setItem(KEY_LOGIN, JSON.stringify({ state, at: Date.now(), clientId: auth.clientId, clientSecret: auth.clientSecret }));
  // ブラウザの「戻る」で、入力した値が見えないようにする。
  clearLoginFields();
  showLoginState(false);
  location.assign(authorizeUrl({ clientId: auth.clientId, redirectUri: redirectUri(), state }));
}

/** Webex のログイン画面から戻ってきたとき。失敗したら理由を返す。 */
async function finishLogin(params) {
  const saved = localStorage.getItem(KEY_LOGIN);
  if (!isExpectedState(params.get("state"), saved)) return "ログインを確認できませんでした。もう一度ログインしてください。";
  try {
    if (!params.get("code")) {
      return /denied/.test(params.get("error")) ? "ログインが許可されませんでした。自分で断った覚えがなければ、会社の管理者が連携アプリを制限している可能性があります。"
        : "ログインできませんでした。Integration の Redirect URI と Scopes を確認してください。";
    }
    const typed = readAuth(saved);
    if (!typed) return "Client ID と Client Secret を入力してください。";
    setStatus("ログインしています…", "wait");
    const auth = await exchangeCode({ clientId: typed.clientId, clientSecret: typed.clientSecret,
      code: params.get("code"), redirectUri: redirectUri() });
    // 待っている間に接続が解除されたら、保存しない。
    if (localStorage.getItem(KEY_LOGIN) !== saved) return "ログインを中止しました。";
    saveAuth(auth);
    localStorage.removeItem(KEY_TOKEN); // これからはログインの方を使う
    navigator.storage?.persist?.().catch(() => {}); // 自動で消されにくくする
    return "";
  } catch (error) {
    return error.message;
  } finally {
    if (localStorage.getItem(KEY_LOGIN) === saved) localStorage.removeItem(KEY_LOGIN);
  }
}

/** 途中でやめたログインの控えを消す。 */
function dropStaleLogin() {
  const saved = localStorage.getItem(KEY_LOGIN);
  let state;
  try { state = JSON.parse(saved)?.state; } catch { /* 壊れていれば消す */ }
  if (saved && !isExpectedState(state, saved)) localStorage.removeItem(KEY_LOGIN);
}

const canConnect = () => isBotAddress(bot)
  && Boolean(loadAuth()?.refresh || isTokenShape(localStorage.getItem(KEY_TOKEN) || ""));

// ---------- 開始 ----------

async function start() {
  // ログインの戻りで URL に付く値は、最初に消す。
  const params = new URLSearchParams(location.search);
  const returned = !demo && (params.has("code") || params.has("error"));
  if (returned) history.replaceState(null, "", location.pathname);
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
  // 別のタブでログインしたときなど、使える情報があれば接続する。
  $("settings").addEventListener("close", () => {
    if (demo || client || loggingIn) return;
    bot = localStorage.getItem(KEY_BOT) || "";
    if (!canConnect()) return;
    extendPending();
    connect(webexClient());
  });
  $("login").addEventListener("click", login);
  $("login-fields").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.isComposing || e.target.tagName !== "INPUT") return;
    e.preventDefault();
    login();
  });
  $("name").addEventListener("change", saveName);
  $("change-client").addEventListener("click", () => showLoginState(true));
  $("redirect-uri").textContent = redirectUri();
  $("scopes").textContent = SCOPES;
  $("clear-token").addEventListener("click", () => {
    if (demo) return $("settings").close();
    const uncertain = sending;
    localStorage.removeItem(KEY_AUTH);
    localStorage.removeItem(KEY_LOGIN);
    localStorage.removeItem(KEY_TOKEN);
    sessionStorage.removeItem(KEY_MEMO_DRAFT);
    disconnect();
    setDraft("");
    clearLoginFields();
    $("token").value = "";
    showSettingsMessage(uncertain ? "認証情報を消しました。送信中だった質問は、届いている可能性があります。" : "認証情報を消しました。", false);
  });
  $("erase-all").addEventListener("click", () => {
    if (demo) return $("settings").close();
    if (!confirm("この端末にある、ログイン情報、設定、よく使う質問、業務連絡の記録をすべて消します。元に戻せません。よろしいですか？")) return;
    disconnect();
    for (const storage of [localStorage, sessionStorage]) {
      for (const key of Object.keys(storage)) if (key.startsWith("bot-chat:")) storage.removeItem(key);
    }
    location.reload();
  });
  // iPhone では画面を閉じると確認が止まる。戻ったら待ち時間を取り直して続ける。
  setupVoice();
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") voice?.stop();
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
    $("pages").hidden = true;
    const { DEMO_BOT, DEMO_TEMPLATES, createDemoClient } = await import("./demo.js");
    bot = DEMO_BOT;
    templates = DEMO_TEMPLATES;
    renderQuick();
    setToolName("Demo");
    return connect(createDemoClient());
  }
  setToolName(localStorage.getItem(KEY_NAME) || "");
  bot = localStorage.getItem(KEY_BOT) || "";
  dropStaleLogin();
  loggingIn = returned;
  let back = "";
  try { back = JSON.parse(localStorage.getItem(KEY_LOGIN))?.back; } catch { /* なければこのページに残る */ }
  const problem = returned ? await finishLogin(params) : "";
  // メモや業務連絡のページから始めたログインなら、そちらへ戻る。
  if (returned && !problem && ["memo", "report"].includes(back)) return location.replace(`${back}/`);
  loggingIn = false;
  try { pending = JSON.parse(sessionStorage.getItem(KEY_PENDING)); } catch { pending = null; }
  if (!canConnect()) {
    disconnect({ keepPending: true });
    return openSettings(problem);
  }
  extendPending();
  connect(webexClient());
  // 知らないリンクから戻り値だけ付けて開かれても、今の接続は切らない。
  if (problem) openSettings(problem);
}

// 他のサイトの枠の中では動かさない。
if (window.top === window.self) start();
else document.body.replaceChildren("このページは枠の中では使えません。");

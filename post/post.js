// PC の業務連絡ツール（ローカルの HTML）から本文を受け取り、選んだ 1 つのスペースへ投稿する。
// 本文は window.postMessage で受け取り、URL にも端末にも残さない。

import { authorizeUrl, createTokenSource, newState, readAuth } from "../auth.js";
import { MAX_BYTES, byteLength } from "../core.js";
import { createSpaceClient } from "../webex.js";

const KEY_AUTH = "bot-chat:auth";
const KEY_LOGIN = "bot-chat:login";
const KEY_SPACE = "bot-chat:space"; // 投稿先 { id, title }
const ROOMS_SCOPE = "spark:rooms_read";
const SHOW_SPACES = 30;

const $ = (id) => document.getElementById(id);
const loadAuth = () => readAuth(localStorage.getItem(KEY_AUTH));
const saveAuth = (auth) => localStorage.setItem(KEY_AUTH, JSON.stringify(auth));

let report = null; // { nonce, text, postedAt }
let space = null;  // Webex で名前を確かめた投稿先
let state = "";    // "" | "posting" | "done"
const client = createSpaceClient({
  getToken: createTokenSource({ load: loadAuth, save: saveAuth }),
  onWait: (seconds) => say(`Webex が混み合っています。約${seconds}秒待って再試行します…`),
});

function say(text, isError = false) {
  $("message").textContent = text;
  if (isError) $("message").dataset.state = "error";
  else delete $("message").dataset.state;
}

function show(id) {
  for (const name of ["login", "space", "confirm", "done"]) $(name).hidden = name !== id;
  if (id === "login") $("client-fields").hidden = Boolean(loadAuth());
}

function fail(error) {
  if (error.kind === "auth" || error.status === 403) {
    show("login");
    say(error.status === 403 ? "スペースを確認する権限がありません。ログインすると使えるようになります。" : error.message, true);
  } else say(error.message, true);
}

const reply = (data) => window.opener?.postMessage({ ...data, nonce: report?.nonce }, "*"); // 本文は含めない

function savedSpace() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY_SPACE));
    return typeof saved?.id === "string" ? saved : null;
  } catch { return null; }
}

function showReport() {
  $("content").hidden = !report;
  if (!report) return;
  $("text").textContent = report.text;
  $("warning").hidden = !report.postedAt;
  $("warning").textContent = report.postedAt ? `この連絡は ${report.postedAt} に投稿済みか、投稿した可能性があります。` : "";
  $("post").disabled = state !== "" || !space;
}

/** 投稿先の今の名前を Webex で確かめてから、確認画面を出す。 */
async function openConfirm() {
  const saved = savedSpace();
  space = null;
  if (!loadAuth()?.refresh) { show("login"); return; }
  if (!saved) { show("space"); return searchSpaces(); }
  say("投稿先を確認しています…");
  try {
    const { id, title } = await client.space(saved.id);
    space = { id, title };
  } catch (error) {
    if (error.status !== 404) return fail(error);
    show("space");
    return say("前回の投稿先が見つかりません。スペースを選び直してください。", true);
  }
  $("target").textContent = space.title;
  show("confirm");
  say(report ? "" : "投稿先を保存しました。業務連絡ツールの「Webex に投稿」を押すと、ここに内容が出ます。");
  showReport();
}

async function searchSpaces() {
  $("search").disabled = true;
  say("スペースを読み込んでいます…");
  try {
    const keyword = $("keyword").value.trim().toLowerCase();
    const found = (await client.spaces()).filter(({ title }) => title.toLowerCase().includes(keyword));
    $("spaces").replaceChildren(...found.slice(0, SHOW_SPACES).map(({ id, title }) => {
      const button = Object.assign(document.createElement("button"), { type: "button", className: "plain", textContent: title });
      button.addEventListener("click", () => {
        localStorage.setItem(KEY_SPACE, JSON.stringify({ id, title }));
        openConfirm();
      });
      const item = document.createElement("li");
      item.append(button);
      return item;
    }));
    say(!found.length ? "見つかりません。名前の一部を変えて検索してください。"
      : found.length > SHOW_SPACES ? `${found.length}件のうち、最近使った${SHOW_SPACES}件です。名前で絞り込めます。` : "");
  } catch (error) {
    fail(error);
  } finally {
    $("search").disabled = false;
  }
}

async function post() {
  if (state || !space || !report) return;
  state = "posting";
  showReport();
  $("change").disabled = true;
  say("投稿しています…");
  try {
    await client.send(space.id, report.text);
    state = "done";
    reply({ type: "posted" });
    say("");
    $("done-space").textContent = `「${space.title}」に届きました。`;
    show("done");
    $("done-title").focus(); // 読み上げでも完了が伝わるようにする
  } catch (error) {
    const unsure = !error.unsent && (error.kind === "network" || error.status >= 500);
    if (unsure) {
      // 届いた可能性があるので、ここからは送り直せないようにする。
      state = "done";
      reply({ type: "unsure" });
      $("cancel").textContent = "閉じる";
      say("投稿できたか確認できませんでした。Webex を開いて、届いているか確かめてください。", true);
    } else {
      state = "";
      if (error.kind === "auth") fail(error);
      else say(`投稿できませんでした。\n${error.message}`, true);
    }
  } finally {
    $("change").disabled = state === "done";
    showReport();
  }
}

function login(event) {
  event.preventDefault();
  const auth = loadAuth() || readAuth(JSON.stringify({ clientId: $("client-id").value.trim(), clientSecret: $("client-secret").value.trim() }));
  if (!auth) return say("Client ID と Client Secret を入力してください。", true);
  const loginState = newState();
  localStorage.setItem(KEY_LOGIN, JSON.stringify({ state: loginState, at: Date.now(), back: "post",
    clientId: auth.clientId, clientSecret: auth.clientSecret }));
  $("client-secret").value = "";
  // 戻り先は、Integration に登録済みの親ページ。そこからこのページへ戻る。
  location.assign(authorizeUrl({ clientId: auth.clientId, redirectUri: new URL("../", location.href.split(/[?#]/)[0]).href,
    state: loginState, extra: ROOMS_SCOPE }));
}

window.addEventListener("message", ({ data, origin, source }) => {
  // 受け取るのは、このページを開いたローカルのファイル（origin は "null"）からだけ。
  if (origin !== "null" || !source || source !== window.opener || data?.type !== "report" || report) return;
  if (typeof data.text !== "string" || !data.text.trim() || typeof data.nonce !== "string") return;
  if (byteLength(data.text) > MAX_BYTES) return say("本文が長すぎます。短くしてください。", true);
  report = { nonce: data.nonce, text: data.text, postedAt: typeof data.postedAt === "string" ? data.postedAt.slice(0, 40) : "" };
  if (space) say("");
  showReport();
});

if (window.top === window.self) {
  $("login-form").addEventListener("submit", login);
  $("search-form").addEventListener("submit", (e) => { e.preventDefault(); searchSpaces(); });
  $("change").addEventListener("click", () => { space = null; show("space"); searchSpaces(); });
  $("post").addEventListener("click", post);
  $("cancel").addEventListener("click", () => window.close());
  $("close").addEventListener("click", () => window.close());
  window.opener?.postMessage({ type: "ready" }, "*");
  openConfirm();
} else document.body.replaceChildren("このページは枠の中では使えません。");

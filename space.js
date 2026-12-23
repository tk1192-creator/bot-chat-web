// 投稿先のスペースを選ぶ画面と、そのためのログイン。業務連絡の投稿（post/）とメモ（memo/）で共通に使う。

import { authorizeUrl, createTokenSource, newState, readAuth } from "./auth.js";
import { createSpaceClient } from "./webex.js";

const KEY_AUTH = "bot-chat:auth";
const KEY_LOGIN = "bot-chat:login";
const ROOMS_SCOPE = "spark:rooms_read";
const SHOW_SPACES = 30;

const $ = (id) => document.getElementById(id);
export const loadAuth = () => readAuth(localStorage.getItem(KEY_AUTH));
const saveAuth = (auth) => localStorage.setItem(KEY_AUTH, JSON.stringify(auth));

/**
 * storageKey: 投稿先 { id, title } の保存先。back: ログイン後に戻るページの名前。
 * show(id): 画面の切り替え。say(文, エラーか): 案内の表示。onPick: スペースを選んだとき。
 */
export function createSpacePicker({ storageKey, back, show, say, onPick }) {
  const client = createSpaceClient({
    getToken: createTokenSource({ load: loadAuth, save: saveAuth }),
    onWait: (seconds) => say(`Webex が混み合っています。約${seconds}秒待って再試行します…`),
  });

  function saved() {
    try {
      const space = JSON.parse(localStorage.getItem(storageKey));
      return typeof space?.id === "string" ? space : null;
    } catch { return null; }
  }

  function showLogin() {
    $("client-fields").hidden = Boolean(loadAuth());
    show("login");
  }

  function fail(error) {
    if (error.kind === "auth" || error.status === 403) {
      showLogin();
      say(error.status === 403 ? "スペースを確認する権限がありません。ログインすると使えるようになります。" : error.message, true);
    } else say(error.message, true);
  }

  async function search() {
    $("search").disabled = true;
    say("スペースを読み込んでいます…");
    try {
      const keyword = $("keyword").value.trim().toLowerCase();
      const found = (await client.spaces()).filter(({ title }) => title.toLowerCase().includes(keyword));
      $("spaces").replaceChildren(...found.slice(0, SHOW_SPACES).map(({ id, title }) => {
        const button = Object.assign(document.createElement("button"), { type: "button", className: "plain", textContent: title });
        button.addEventListener("click", () => {
          localStorage.setItem(storageKey, JSON.stringify({ id, title }));
          onPick();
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

  function login(event) {
    event.preventDefault();
    const auth = loadAuth() || readAuth(JSON.stringify({ clientId: $("client-id").value.trim(), clientSecret: $("client-secret").value.trim() }));
    if (!auth) return say("Client ID と Client Secret を入力してください。", true);
    const state = newState();
    localStorage.setItem(KEY_LOGIN, JSON.stringify({ state, at: Date.now(), back,
      clientId: auth.clientId, clientSecret: auth.clientSecret }));
    $("client-secret").value = "";
    // 戻り先は、Integration に登録済みの親ページ。そこから元のページへ戻る。
    location.assign(authorizeUrl({ clientId: auth.clientId, redirectUri: new URL("../", location.href.split(/[?#]/)[0]).href,
      state, extra: ROOMS_SCOPE }));
  }

  $("login-form").addEventListener("submit", login);
  $("search-form").addEventListener("submit", (e) => { e.preventDefault(); search(); });

  return { client, saved, showLogin, fail, choose: () => { show("space"); return search(); } };
}

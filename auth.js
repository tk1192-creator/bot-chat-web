// 「Webex でログイン」とトークンの自動更新。通信先は Webex の認証用 API だけ。

import { WebexError } from "./webex.js";

const API = "https://webexapis.com/v1";
// メッセージの読み取りと送信だけを求める。
export const SCOPES = "spark:messages_read spark:messages_write";
// 暗号化された本文を扱うのに必要。登録時は Webex が自動で加えるが、URL を自分で作るときは書く必要がある。
const KMS = "spark:kms";
const LOGIN_LIMIT_MS = 15 * 60000;  // ログイン画面から戻るまでの制限時間
const RENEW_BEFORE_MS = 7 * 86400000; // 期限の 7 日前から更新する
const RENEW_EVERY_MS = 5 * 60000;   // 裏での更新を試す間隔
const RETRY_AFTER_MS = 15000;      // 更新に失敗した後、次に試すまでの間隔
const USABLE_MS = 60000;            // 残りがこれより短いトークンは使わない
const LOCK_LIMIT_MS = 35000;        // 別のタブの更新を待つ時間

const isText = (v) => typeof v === "string" && v !== "";

export function readAuth(json) {
  try {
    const a = JSON.parse(json);
    return isText(a?.clientId) && isText(a?.clientSecret) ? a : null;
  } catch { return null; }
}

export function newState() {
  return [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** extra: 追加で求める権限。 */
export function authorizeUrl({ clientId, redirectUri, state, extra = "" }) {
  return `${API}/authorize?${new URLSearchParams({
    client_id: clientId, response_type: "code", redirect_uri: redirectUri, scope: `${SCOPES} ${KMS} ${extra}`.trim(), state })}`;
}

/** 戻ってきた state が、この端末で始めたログインのものか。 */
export function isExpectedState(state, savedJson, now = Date.now()) {
  try {
    const saved = JSON.parse(savedJson);
    return isText(state) && state === saved.state && now - saved.at >= 0 && now - saved.at < LOGIN_LIMIT_MS;
  } catch { return false; }
}

async function requestToken(fields, { fetchFn, now }) {
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 30000);
  let response;
  let body;
  try {
    response = await fetchFn(`${API}/access_token`, {
      method: "POST", body: new URLSearchParams(fields),
      credentials: "omit", cache: "no-store", redirect: "error", referrerPolicy: "no-referrer", signal: abort.signal,
    });
    body = await response.json().catch(() => null);
  } catch {
    throw new WebexError("network", "Webex に接続できませんでした。");
  } finally {
    clearTimeout(timer);
  }
  if (response.status === 429 || response.status >= 500) {
    throw new WebexError("http", `Webex のログイン処理でエラーが起きました（HTTP ${response.status}）。`, response.status);
  }
  // 途中の機器が返した画面などは、ログインの取り消しとみなさない。
  if (!body) throw new WebexError("network", "Webex の応答を読み取れませんでした。");
  if (response.status === 400 || response.status === 401) {
    // 応答の本文には入力値が含まれうるので、そのまま表示しない。
    const badClient = JSON.stringify(body || "").includes("invalid_client");
    throw new WebexError("auth", badClient ? "Client ID か Client Secret が正しくありません。"
      : "Webex のログインの期限が切れたか、取り消されました。もう一度ログインしてください。", response.status);
  }
  if (!response.ok || !isText(body.access_token)) {
    throw new WebexError("http", `Webex のログイン処理でエラーが起きました（HTTP ${response.status}）。`, response.status);
  }
  const at = (seconds, fallbackDays) => now() + (Number(seconds) || fallbackDays * 86400) * 1000;
  return {
    access: body.access_token,
    accessUntil: at(body.expires_in, 1),
    ...(isText(body.refresh_token) && { refresh: body.refresh_token }),
  };
}

export async function exchangeCode({ clientId, clientSecret, code, redirectUri },
  { fetchFn = (...a) => fetch(...a), now = Date.now } = {}) {
  const tokens = await requestToken({ grant_type: "authorization_code", client_id: clientId,
    client_secret: clientSecret, code, redirect_uri: redirectUri }, { fetchFn, now });
  if (!tokens.refresh) throw new WebexError("auth", "Webex から更新用の情報を受け取れませんでした。");
  return { clientId, clientSecret, ...tokens };
}

/** 同時に更新するのは 1 つのタブだけにする。待ち続けないよう、時間を区切る。 */
async function withLock(work) {
  if (!globalThis.navigator?.locks) return work();
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), LOCK_LIMIT_MS);
  try {
    return await navigator.locks.request("bot-chat:renew", { signal: abort.signal }, () => {
      clearTimeout(timer); // 区切るのは順番待ちだけ
      return work();
    });
  } catch (error) {
    clearTimeout(timer);
    if (error instanceof WebexError) throw error;
    throw new WebexError("network", "ログインの更新を始められませんでした。ほかのタブを閉じてください。");
  }
}

/**
 * 有効なトークンを返す関数を作る。期限が近ければ、今のトークンを使いながら裏で更新する。
 * load / save は保存場所の読み書き。別のタブが更新した内容も使えるよう、毎回読み直す。
 */
export function createTokenSource({ load, save, fetchFn = (...a) => fetch(...a), now = Date.now }) {
  let renewing = null;
  let nextTry = 0;
  let failed = null; // 最後の一時的な失敗 { error, until }

  const usable = (auth, except) => Boolean(auth?.access) && auth.access !== except && auth.accessUntil - now() > USABLE_MS;

  /** old: 替えたいトークン。待っている間に替わっていたら、それを使う。 */
  async function renew(old) {
    const auth = load();
    if (!auth?.refresh) throw new WebexError("auth", "Webex にログインしてください。");
    if (usable(auth, old)) return auth.access;
    let tokens;
    let failure;
    try {
      tokens = await requestToken({ grant_type: "refresh_token", client_id: auth.clientId,
        client_secret: auth.clientSecret, refresh_token: auth.refresh }, { fetchFn, now });
    } catch (error) { failure = error; }
    // 更新中に接続の解除やログインのやり直しがあれば、その結果を優先し、書き戻さない。
    const current = load();
    if (current?.refresh !== auth.refresh) {
      if (current?.refresh && usable(current, old)) return current.access;
      throw new WebexError("closed", "接続を切りました。");
    }
    if (failure) throw failure;
    save({ ...auth, ...tokens });
    return tokens.access;
  }

  const startRenewal = (old) => (renewing ||= withLock(() => renew(old)).finally(() => { renewing = null; }));

  /** rejected: Webex に拒否されたトークン。渡すと必ず別のものに替える。 */
  return async function getToken(rejected = "") {
    const auth = load();
    if (auth?.refresh && usable(auth, rejected)) {
      if (auth.accessUntil - now() <= RENEW_BEFORE_MS && now() >= nextTry) {
        nextTry = now() + RENEW_EVERY_MS;
        startRenewal(auth.access).catch(() => {}); // 失敗しても、期限までは今のトークンを使える
      }
      return auth.access;
    }
    if (failed && now() < failed.until) throw failed.error; // 混雑時に要求を繰り返さない
    try {
      return await startRenewal(rejected || auth?.access || "");
    } catch (error) {
      // 更新を断られたログインだけを消す。
      if (error.kind === "auth" && auth && load()?.refresh === auth.refresh) {
        save({ clientId: auth.clientId, clientSecret: auth.clientSecret });
      }
      if (error.kind === "network" || error.kind === "http") failed = { error, until: now() + RETRY_AFTER_MS };
      throw error;
    }
  };
}

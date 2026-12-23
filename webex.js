// Webex API との通信。すべての通信がここを通る。
// createClient は「1 つの Bot との 1 対 1 の会話」だけ、createSpaceClient は選んだスペースだけに使う。

const API = "https://webexapis.com/v1";
// 通信してよい Bot のアドレス（小文字）の SHA-256。公開コードにアドレスを書かないため、照合用の値だけを置く。
const ALLOWED_BOT = "5936d8411b314f7a7612a1d6640c095a20937d8060ec95ec7123454d46cb2918";
const MAX_RETRIES = 4;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class WebexError extends Error {
  /** kind: "auth" | "network" | "http" | "closed" | "bot" */
  constructor(kind, message, status = 0) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

export async function isAllowedBot(bot, allowed = ALLOWED_BOT) {
  const hash = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(bot.toLowerCase()));
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, "0")).join("") === allowed;
}

/** getToken(拒否されたトークン) は、有効なトークンを返す。更新できなければ例外を投げる。check は通信の前に毎回呼ぶ。 */
function createApi({ getToken, check = () => {}, fetchFn = (...a) => fetch(...a), sleep = wait, onWait = () => {} }) {
  const active = new Set(); // 通信中のもの。close() でまとめて止める
  let closed = false;

  /** ここでの失敗は、内容を送る前か、Webex が受け付けなかった後なので、未送信と断定できる。 */
  async function tokenFor(rejected) {
    try {
      return await getToken(rejected);
    } catch (error) {
      error.unsent = true;
      throw error;
    }
  }

  async function call(method, path, body) {
    await check();
    let token = await tokenFor();
    let renewed = false;
    for (let attempt = 0; ; attempt++) {
      if (closed) throw new WebexError("closed", "接続を切りました。");
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 30000);
      active.add(abort);
      let response;
      let bodyText;
      try {
        response = await fetchFn(API + path, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            ...(body && { "Content-Type": "application/json" }),
          },
          body: body && JSON.stringify(body),
          credentials: "omit",
          cache: "no-store",
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal: abort.signal,
        });
        bodyText = await response.text();
      } catch {
        if (closed) throw new WebexError("closed", "接続を切りました。");
        throw new WebexError("network", "Webex に接続できませんでした。");
      } finally {
        clearTimeout(timer);
        active.delete(abort);
      }
      if (response.status === 401 && !renewed) {
        // 401 は受け付けられていないので、更新して同じ内容を送っても二重にならない。
        renewed = true;
        token = await tokenFor(token);
        continue;
      }
      if (response.status === 401) {
        throw new WebexError("auth", "Webex に接続を拒否されました。もう一度ログインしてください。", 401);
      }
      if (response.status === 429 && attempt < MAX_RETRIES) {
        const seconds = Math.max(1, Number.parseInt(response.headers.get("Retry-After"), 10) || 5);
        onWait(seconds);
        await sleep(seconds * 1000);
        continue;
      }
      if (!response.ok) {
        const detail = bodyText.replaceAll(token, "***").slice(0, 500);
        throw new WebexError("http", `Webex のエラー（HTTP ${response.status}）\n${detail}`, response.status);
      }
      try {
        return JSON.parse(bodyText);
      } catch {
        throw new WebexError("network", "Webex の応答を読み取れませんでした。");
      }
    }
  }

  return {
    call,
    /** 通信と待機を止める。以後このトークンでは何も送らない。 */
    close() {
      closed = true;
      for (const abort of active) abort.abort();
    },
  };
}

export function createClient({ bot, allowed = ALLOWED_BOT, ...options }) {
  const { call, close } = createApi({ ...options, check: async () => {
    if (!(await isAllowedBot(bot, allowed))) {
      throw new WebexError("bot", "この Bot とは通信できません。設定のアドレスを確認してください。");
    }
  } });
  return {
    close,
    list: async () => (await call("GET", `/messages/direct?personEmail=${encodeURIComponent(bot)}`)).items || [],
    send: (text) => call("POST", "/messages", { toPersonEmail: bot, text }),
  };
}

/** 選んだスペース用。list でやりとりを読むのは、メモのページだけ。 */
export function createSpaceClient(options) {
  const { call } = createApi(options);
  return {
    spaces: async () => (await call("GET", "/rooms?type=group&sortBy=lastactivity&max=1000")).items || [],
    space: (id) => call("GET", `/rooms/${encodeURIComponent(id)}`),
    /** 新しい順。before: このメッセージより前を読む。 */
    list: async (roomId, { max, before }) => (await call("GET",
      `/messages?${new URLSearchParams({ roomId, max, ...(before && { beforeMessage: before }) })}`)).items || [],
    send: (roomId, text) => call("POST", "/messages", { roomId, text }),
  };
}

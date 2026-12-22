// Webex API との通信。宛先は 1 つの Bot だけ。

const API = "https://webexapis.com/v1";
const MAX_RETRIES = 4;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class WebexError extends Error {
  /** kind: "auth" | "network" | "http" */
  constructor(kind, message, status = 0) {
    super(message);
    this.kind = kind;
    this.status = status;
  }
}

export function createClient({ token, bot, fetchFn = (...a) => fetch(...a), sleep = wait }) {
  async function call(method, path, body) {
    for (let attempt = 0; ; attempt++) {
      let response;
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
          signal: AbortSignal.timeout(30000),
        });
      } catch {
        throw new WebexError("network", "Webex に接続できませんでした。");
      }
      if (response.status === 401) {
        throw new WebexError("auth", "トークン期限切れです。新しいトークンを設定してください。", 401);
      }
      if (response.status === 429 && attempt < MAX_RETRIES) {
        const seconds = Math.max(1, Number.parseInt(response.headers.get("Retry-After"), 10) || 5);
        await sleep(seconds * 1000);
        continue;
      }
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).replaceAll(token, "***").slice(0, 500);
        throw new WebexError("http", `Webex のエラー（HTTP ${response.status}）\n${detail}`, response.status);
      }
      try {
        return await response.json();
      } catch {
        throw new WebexError("network", "Webex の応答を読み取れませんでした。");
      }
    }
  }

  return {
    list: async () => (await call("GET", `/messages/direct?personEmail=${encodeURIComponent(bot)}`)).items || [],
    send: (text) => call("POST", "/messages", { toPersonEmail: bot, text }),
  };
}

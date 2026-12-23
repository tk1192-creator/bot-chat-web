// メモのスペースのやりとりを読み、表示と検索をする。読んだ内容は端末に保存しない。

import { matches, searchWords } from "../core.js";

const PAGE = 100;          // 1 回に読む件数
const SEARCH_STEP = 1000;  // 1 回の検索でさかのぼる件数

const $ = (id) => document.getElementById(id);
const make = (tag, props) => Object.assign(document.createElement(tag), props);
const pad = (n) => String(n).padStart(2, "0");

function when(iso, now = new Date()) {
  const d = new Date(iso);
  const year = d.getFullYear() === now.getFullYear() ? "" : `${d.getFullYear()}/`;
  return `${year}${d.getMonth() + 1}/${d.getDate()}（${"日月火水木金土"[d.getDay()]}）${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** 検索語に色を付ける。HTML としては解釈しない。 */
function body(text, words) {
  const box = make("div", { className: "body" });
  const lower = text.toLowerCase();
  let at = 0;
  while (words.length && lower.length === text.length) {
    let next = null;
    for (const word of words) {
      const i = lower.indexOf(word, at);
      if (i >= 0 && (!next || i < next.i)) next = { i, end: i + word.length };
    }
    if (!next) break;
    box.append(text.slice(at, next.i), make("mark", { textContent: text.slice(next.i, next.end) }));
    at = next.end;
  }
  box.append(text.slice(at));
  return box;
}

/** onError(error): 読めなかったとき。 */
export function createHistory({ client, onError }) {
  let roomId = "";
  let items = new Map(); // id → メッセージ
  let ended = false;     // いちばん古いメモまで読んだか
  let words = [];
  let run = 0;           // スペースの切り替えや新しい検索で、前の処理を止めるための番号
  let queue = Promise.resolve();

  const sorted = () => [...items.values()].sort((a, b) => Date.parse(a.created) - Date.parse(b.created));

  function render({ toEnd = false } = {}) {
    const main = document.querySelector("main");
    const fromEnd = main.scrollHeight - main.scrollTop;
    const all = sorted();
    const shown = all.filter(({ text }) => matches(text || "", words));
    const several = new Set(all.map((m) => m.personEmail).filter(Boolean)).size > 1;
    $("list").replaceChildren(...shown.map((m) => {
      const item = make("article", { className: "message mine" });
      const files = m.files?.length ? `（添付 ${m.files.length}件。Webex で開いてください）` : "";
      item.append(make("p", { className: "meta", textContent: when(m.created) + (several ? ` ${m.personEmail || ""}` : "") }),
        body([m.text, files].filter(Boolean).join("\n"), words));
      return item;
    }));
    main.scrollTop = toEnd ? main.scrollHeight : main.scrollHeight - fromEnd;
    return shown.length;
  }

  function state(text, more = "") {
    $("history-state").textContent = text;
    $("older").hidden = !more;
    if (more) $("older").textContent = more;
  }

  function describe(found) {
    if (words.length) {
      state(`${items.size}件を調べて、${found}件見つかりました。`, ended ? "" : "さらに前を探す");
    } else state(!items.size ? "メモはまだありません。" : ended ? "これより前のメモはありません。" : "", ended ? "" : "さらに前を表示");
  }

  /** 読み込みは 1 つずつ行う。before が空なら最新の分を読む。 */
  function read(older) {
    const id = roomId;
    const task = queue.then(async () => {
      if (id !== roomId || (older && ended)) return;
      const before = older ? sorted()[0]?.id : "";
      const page = await client.list(id, { max: PAGE, before });
      if (id !== roomId) return;
      if (!older && items.size && page.length && !page.some((m) => items.has(m.id))) {
        items = new Map(); // 間が抜けるほど新しいメモが増えていたら、読み直す
        ended = false;
      }
      const count = items.size;
      for (const m of page) items.set(m.id, m);
      // 1 回の件数が少なくても続きがありうるので、増えなくなるまでは終わりとみなさない。
      if ((older || !count) && items.size === count) ended = true;
    });
    queue = task.catch(() => {});
    return task;
  }

  async function guard(work) {
    const mine = ++run;
    try {
      await work(() => mine === run);
    } catch (error) {
      if (mine !== run) return;
      state("過去のメモを読み込めませんでした。", "もう一度読み込む");
      onError(error);
    }
  }

  const latest = (toEnd) => guard(async (current) => {
    if (!items.size) state("過去のメモを読み込んでいます…");
    await read(false);
    if (current()) describe(render({ toEnd }));
  });

  const older = () => guard(async (current) => {
    if (!items.size) {
      state("過去のメモを読み込んでいます…");
      await read(false);
    } else if (!words.length) {
      state("過去のメモを読み込んでいます…");
      await read(true);
    } else return find(current);
    if (current()) describe(render());
  });

  async function find(current) {
    const limit = items.size + SEARCH_STEP;
    let found = render({ toEnd: true });
    while (!ended && items.size < limit) {
      state(`${items.size}件を調べて、${found}件見つかりました。続けて探しています…`);
      await read(items.size > 0);
      if (!current()) return;
      found = render();
    }
    describe(found);
  }

  function search(query) {
    words = searchWords(query);
    $("clear").hidden = !words.length;
    if (words.length) return guard(find);
    run++; // 続いている検索を止める
    describe(render({ toEnd: true }));
  }

  $("finder").addEventListener("submit", (e) => { e.preventDefault(); $("query").blur(); search($("query").value); });
  $("clear").addEventListener("click", () => { $("query").value = ""; search(""); });
  $("older").addEventListener("click", older);

  return {
    /** スペースを開く。同じスペースなら、新しい分だけを足す。 */
    open(id) {
      if (id !== roomId) {
        roomId = id;
        items = new Map();
        ended = false;
        words = [];
        $("query").value = "";
        $("clear").hidden = true;
        render();
      }
      return latest(true);
    },
    refresh: () => (roomId && !words.length ? latest(false) : undefined),
    /** 送ったメモを足す。検索中なら、見えなくならないように検索をやめる。 */
    add(message) {
      items.set(message.id, message);
      $("query").value = "";
      search("");
    },
  };
}

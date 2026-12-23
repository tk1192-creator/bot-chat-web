// 画面にも通信にも依存しない処理。tests/core.test.mjs で確認する。

export const MAX_BYTES = 7439; // Webex の本文の上限（UTF-8）

const PROGRESS_END = /中\s*(?:\.{2,}|…+|・{2,})$/;
// 発言の全体が「考え中」などの決まり文句だけのとき。文の一部に含む回答は対象にしない。
const PLACEHOLDER = /^[^\p{L}\p{N}]*(?:(?:ただいま|只今|現在|少々|しばらく)[、\s]*)?(?:考え中|思考中|処理中|作成中|確認中|検索中|調査中|お待ち(?:ください|下さい)|thinking|processing|working on it|please wait)(?:です)?[^\p{L}\p{N}]*$/iu;

export const isBotAddress = (value) => /^[A-Za-z0-9._+-]+@webex\.bot$/.test(value);
export const isTokenShape = (value) => /^[A-Za-z0-9._~+/=-]+$/.test(value);
export const byteLength = (text) => new TextEncoder().encode(text).length;

/** 全角と半角、大文字と小文字を区別せずに探す。空白で区切ると、すべての語を含むものを探す。 */
const plain = (text) => text.normalize("NFKC").toLowerCase();
export const searchWords = (query) => plain(query).split(/\s+/).filter(Boolean);
export const matches = (text, words) => words.every((word) => plain(text).includes(word));

const MAX_CHARS = 5400;    // Webex アプリの 1 件の上限（文字数）
const NUMBER_ROOM = 20;    // 「（1/3）」を付けるための余裕
export const fitsMessage = (text, room = 0) => text.length <= MAX_CHARS - room && byteLength(text) <= MAX_BYTES - room;

/** 先頭から 1 件に収まる長さ。絵文字などの途中では切らない。 */
function fittingLength(text) {
  const head = text.slice(0, MAX_CHARS);
  let length = 0;
  let bytes = 0;
  for (const { segment } of new Intl.Segmenter("ja", { granularity: "grapheme" }).segment(head)) {
    bytes += byteLength(segment);
    if (bytes > MAX_BYTES - NUMBER_ROOM || length + segment.length > MAX_CHARS - NUMBER_ROOM) break;
    length += segment.length;
  }
  return length || 1000; // 1 文字だけで上限を超えるような壊れた文でも、必ず先へ進む
}

/** 切る場所。後ろ半分にある空行、改行、文の終わりの順に探し、なければ上限で切る。 */
function cutPosition(text) {
  const length = fittingLength(text);
  const half = length / 2;
  for (const mark of ["\n\n", "\n"]) {
    const at = text.lastIndexOf(mark, length);
    if (at > half) return at;
  }
  const end = Math.max(...["。", "！", "？", " ", "　"].map((mark) => text.lastIndexOf(mark, length - 1)));
  return end > half ? end + 1 : length;
}

/** 長い文を、1 件に収まる長さに分ける。start は元の文での開始位置。 */
export function splitMessage(text) {
  if (fitsMessage(text)) return [{ text, start: 0 }];
  const parts = [];
  let start = 0;
  while (!fitsMessage(text.slice(start), NUMBER_ROOM)) {
    const cut = start + cutPosition(text.slice(start, start + MAX_CHARS + 1));
    parts.push({ text: text.slice(start, cut), start });
    start = cut;
    while (/[\r\n]/.test(text[start] || "")) start++; // 切れ目の改行は、件の区切りが代わりになる
  }
  if (start < text.length) parts.push({ text: text.slice(start), start });
  return parts;
}

// ---------- 定型の質問 ----------

const md = (date) => `${date.getMonth() + 1}/${date.getDate()}`;

/** 月曜〜金曜の範囲。offset は 0=今週、1=来週。 */
export function weekRange(today, offset = 0) {
  const sinceMonday = (today.getDay() + 6) % 7;
  const day = (n) => new Date(today.getFullYear(), today.getMonth(),
    today.getDate() - sinceMonday + offset * 7 + n);
  return `${md(day(0))}〜${md(day(4))}`;
}

const dayName = (date) => `${md(date)}（${"日月火水木金土"[date.getDay()]}）`;

/** 定型の質問の中の {今日} などを、実際の日付に変える。 */
export function expandTemplate(text, today) {
  const values = {
    今日: () => dayName(today),
    明日: () => dayName(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1)),
    今週: () => weekRange(today, 0),
    来週: () => weekRange(today, 1),
  };
  return text.replace(/[{｛](今日|明日|今週|来週)[}｝]/g, (_, name) => values[name]());
}

export const MAX_TEMPLATES = 30;

/** 保存してある定型の質問を読む。壊れた内容は捨てる。 */
export function readTemplates(json) {
  try {
    return JSON.parse(json)
      .filter((t) => typeof t?.name === "string" && typeof t?.text === "string" && t.name.trim() && t.text.trim())
      .slice(0, MAX_TEMPLATES).map(({ name, text }) => ({ name, text }));
  } catch { return []; }
}

// ---------- 回答の判定 ----------

export function sortMessages(items) {
  return [...items].sort((a, b) => Date.parse(a.created) - Date.parse(b.created));
}

/** 送信した質問より後に届いた Bot の発言。 */
export function answersAfter(messages, bot, sent) {
  return messages.filter((m) => m.id !== sent.id
    && (m.personEmail || "").toLowerCase() === bot.toLowerCase()
    && Date.parse(m.created) > Date.parse(sent.created));
}

/** 「考え中」や検索の途中経過だけで、まだ回答本文がない発言か。 */
export function isInProgress(message) {
  if (message.attachments?.length || message.files?.length) return false;
  const text = (message.text || message.markdown || "").trim();
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!lines.length || PROGRESS_END.test(lines.at(-1))) return true;
  if (lines.every((l) => l.startsWith("🔍"))) return true;
  return text.length <= 60 && PLACEHOLDER.test(text);
}

const squash = (text) => (text || "").replace(/\s+/g, " ").trim();

/** 送信の応答を受け取れなかった質問を、送信前の最後の発言より後の自分の発言から探す。 */
export function findSent(messages, bot, { text, after }) {
  return messages.find((m) => (m.personEmail || "").toLowerCase() !== bot.toLowerCase()
    && Date.parse(m.created) > (after ? Date.parse(after) : 0)
    && squash(m.text) === squash(text));
}

export function fingerprint(messages) {
  return JSON.stringify(messages.map((m) =>
    [m.id, m.text, m.markdown, m.attachments, m.files?.length, m.updated]));
}

// ---------- 本文 ----------

/** Adaptive Card の中の文字を、上から順に取り出す。 */
export function cardLines(node) {
  if (Array.isArray(node)) return node.flatMap(cardLines);
  if (!node || typeof node !== "object") return [];
  const type = node.type || "";
  if (type === "RichTextBlock") {
    const text = (node.inlines || []).map((i) => (typeof i === "string" ? i : i.text || "")).join("");
    return text ? [text] : [];
  }
  if (type === "FactSet") return (node.facts || []).map((f) => `${f.title ?? ""}: ${f.value ?? ""}`);
  const lines = [];
  if (type.startsWith("Action.")) {
    if (node.title || node.url) lines.push(`[ボタン] ${node.title || ""}${node.url ? ` ${node.url}` : ""}`);
  } else {
    for (const key of ["label", "text", "title", "altText", "placeholder"]) {
      if (typeof node[key] === "string" && node[key]) lines.push(node[key]);
    }
  }
  for (const key of ["body", "items", "columns", "rows", "cells", "images", "choices", "actions", "card"]) {
    lines.push(...cardLines(node[key]));
  }
  return lines;
}

export function messageSource(message) {
  const parts = [];
  if (message.markdown || message.text) parts.push(message.markdown || message.text);
  for (const a of message.attachments || []) {
    parts.push(`[カード]\n${cardLines(a.content).join("\n") || "（文字なし）"}`);
  }
  if (message.files?.length) parts.push(`[添付ファイルあり: ${message.files.length}件]`);
  return parts.join("\n\n") || "（本文なし）";
}

// Markdown は HTML にせず、種類と文字だけのデータに変える。画面側は文字として表示する。

const INLINE = new RegExp([
  "`([^`]+)`",
  "\\*{2,3}(.+?)\\*{2,3}",
  "\\[((?:[^\\[\\]]|\\[[^\\[\\]]*\\])+)\\]\\((https:\\/\\/[^\\s()]*(?:\\([^\\s()]*\\)[^\\s()]*)*)(?:\\s+\"[^\"]*\")?\\)",
  // 裸の URL は URL に使う ASCII 文字だけ。文末の句読点や、続く日本語は含めない。
  "<?(https:\\/\\/[\\w\\-.~:/?#@!$&'*+,;=%]*[\\w\\-~/#@$&+=%])>?",
].join("|"), "g");

/** 行き先のホスト名。表示と行き先を紛らわしくできる URL は null。 */
export function linkHost(href) {
  try {
    const url = new URL(href);
    return url.protocol === "https:" && !url.username && !url.password ? url.host : null;
  } catch { return null; }
}

export function parseInline(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push({ type: "text", text: text.slice(last, m.index) });
    last = m.index + m[0].length;
    const href = m[4] || m[5];
    const host = href && linkHost(href);
    if (m[1]) out.push({ type: "code", text: m[1] });
    else if (m[2]) out.push({ type: "bold", children: parseInline(m[2]) });
    else if (!host) out.push({ type: "text", text: m[0] });
    // 名前付きのリンクは、本当の行き先が分かるようにホスト名を添える。
    else if (m[3]) out.push({ type: "link", text: m[3].replace(/\*\*/g, ""), href, host });
    else out.push({ type: "link", text: href, href });
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out;
}

/** 表の 1 行をセルに分ける。\\| とコードの中の | では分けない。 */
function cells(line) {
  const out = [""];
  let code = false;
  const body = line.trim().replace(/^\|/, "").replace(/(^|[^\\])\|$/, "$1");
  for (let i = 0; i < body.length; i++) {
    if (body[i] === "\\" && body[i + 1] === "|") { out[out.length - 1] += "|"; i++; continue; }
    if (body[i] === "`") code = !code && body.includes("`", i + 1);
    if (body[i] === "|" && !code) out.push("");
    else out[out.length - 1] += body[i];
  }
  return out.map((c) => c.trim());
}

const isTableRule = (line = "") => /^[\s:|-]+$/.test(line) && line.includes("-") && line.includes("|");

export function parseBlocks(source) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let open = null; // 続きの行をまとめる段落・引用
  let indents = []; // 箇条書きの字下げ。深さはこの数で決める
  const add = (block, keepOpen = false) => { blocks.push(block); open = keepOpen ? block : null; };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
    if (/^\S/.test(line) && !/^([-*+]|\d+[.)])\s/.test(line)) indents = [];
    if (/^\s*```/.test(line)) {
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      add({ type: "code", text: code.join("\n") });
    } else if (!line.trim()) {
      open = null;
    } else if (/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line)) {
      add({ type: "rule" });
    } else if ((m = line.match(/^\s*#{1,6}\s+(.*)/))) {
      add({ type: "heading", text: m[1] });
    } else if ((m = line.match(/^(\s*)([-*+]|\d+[.)])\s+(.*)/))) {
      while (indents.length && m[1].length < indents.at(-1)) indents.pop();
      if (!indents.length || m[1].length > indents.at(-1)) indents.push(m[1].length);
      add({ type: "item", depth: Math.min(indents.length - 1, 3), mark: /\d/.test(m[2]) ? m[2] : "・", text: m[3] });
    } else if (line.includes("|") && isTableRule(lines[i + 1])) {
      const rows = [];
      const head = cells(line);
      for (i += 2; i < lines.length && lines[i].includes("|"); i++) rows.push(cells(lines[i]));
      i--;
      add({ type: "table", head, rows });
    } else {
      const quote = line.match(/^\s*>\s?(.*)/);
      const type = quote ? "quote" : "paragraph";
      const text = quote ? quote[1] : line.trim();
      if (open?.type === type) open.lines.push(text);
      else add({ type, lines: [text] }, true);
    }
  }
  return blocks;
}

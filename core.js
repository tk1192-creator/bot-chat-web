// 画面にも通信にも依存しない処理。tests/core.test.mjs で確認する。

export const MAX_BYTES = 7439; // Webex の本文の上限（UTF-8）

const PROGRESS_END = /中\s*(?:\.{2,}|…+|・{2,})$/;
const PLACEHOLDER = /考え中|思考中|処理中|作成中|確認中|検索中|調査中|お待ち(?:ください|下さい)|thinking|processing|working on it|please wait/i;
const PLACEHOLDER_MAX_CHARS = 40;

export const isBotAddress = (value) => /^[A-Za-z0-9._+-]+@webex\.bot$/.test(value);
export const isTokenShape = (value) => /^[A-Za-z0-9._~+/=-]+$/.test(value);
export const byteLength = (text) => new TextEncoder().encode(text).length;

// ---------- 定型の質問 ----------

const md = (date) => `${date.getMonth() + 1}/${date.getDate()}`;

/** 月曜〜金曜の範囲。offset は 0=今週、1=来週。 */
export function weekRange(today, offset = 0) {
  const sinceMonday = (today.getDay() + 6) % 7;
  const day = (n) => new Date(today.getFullYear(), today.getMonth(),
    today.getDate() - sinceMonday + offset * 7 + n);
  return `${md(day(0))}〜${md(day(4))}`;
}

export function quickQuestions(today) {
  const ask = (when, offset) => `${when}（${weekRange(today, offset)}）開催される勉強会を教えてください。`
    + "日時、テーマ、参加方法（会議リンクや申込先）もお願いします。";
  return [
    { label: "今週の勉強会", text: ask("今週", 0) },
    { label: "来週の勉強会", text: ask("来週", 1) },
  ];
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
  return [...text].length <= PLACEHOLDER_MAX_CHARS && PLACEHOLDER.test(text);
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

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\((https:\/\/[^\s)]+)\)|<?(https:\/\/[^\s<>"'()（）「」、。]+)>?/g;

export function parseInline(text) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push({ type: "text", text: text.slice(last, m.index) });
    last = m.index + m[0].length;
    if (m[1]) out.push({ type: "code", text: m[1] });
    else if (m[2]) out.push({ type: "bold", children: parseInline(m[2]) });
    else if (m[3]) out.push({ type: "link", text: m[3], href: m[4] });
    else out.push({ type: "link", text: m[5], href: m[5] });
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out;
}

const cells = (line) => line.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function parseBlocks(source) {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  let open = null; // 続きの行をまとめる段落・引用
  const add = (block, keepOpen = false) => { blocks.push(block); open = keepOpen ? block : null; };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    let m;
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
      add({ type: "item", deep: m[1].length >= 2, mark: /\d/.test(m[2]) ? m[2] : "・", text: m[3] });
    } else if (line.trim().startsWith("|") && /^\s*\|?[\s:|-]*-[\s:|-]*$/.test(lines[i + 1] || "")
      && lines[i + 1].includes("|")) {
      const rows = [];
      const head = cells(line);
      for (i += 2; i < lines.length && lines[i].trim().startsWith("|"); i++) rows.push(cells(lines[i]));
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

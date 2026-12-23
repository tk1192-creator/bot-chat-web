// メモを、最初に選んだ 1 つのスペースへ送り、そのスペースの過去のメモを表示する。

import { splitMessage } from "../core.js";
import { createSpacePicker, loadAuth } from "../space.js";
import { createHistory } from "./history.js";

const KEY_SPACE = "bot-chat:memo-space"; // localStorage。送り先 { id, title }
const KEY_DRAFT = "bot-chat:memo-draft"; // sessionStorage

const MAX_PARTS = 20; // 一度に送る件数の上限

const $ = (id) => document.getElementById(id);
let sending = false;
let shownId = ""; // 画面に出している送り先
let rest = null; // 途中で止まった送信の残り { text, done }。番号を続きから付ける

function say(text, isError = false, state = isError ? "error" : "") {
  $("status").textContent = text;
  if (state) $("status").dataset.state = state;
  else delete $("status").dataset.state;
}

function show(id) {
  for (const name of ["login", "space", "write"]) $(name).hidden = name !== id;
  $("writer").hidden = $("finder").hidden = id !== "write";
  $("keep").hidden = !picker.saved();
}

/** 前後の空行だけを除く。行頭の字下げは残す。 */
const tidy = (text) => text.replace(/^(?:[^\S\n]*\n)+/, "").trimEnd();

function setDraft(text) {
  $("memo").value = text;
  if (!sending) {
    const count = splitMessage(tidy(text)).length;
    $("split").hidden = count === 1;
    $("split").textContent = count > MAX_PARTS ? `長すぎます（${count}件分）。${MAX_PARTS}件までに減らしてください。` : `長いので、${count}件に分けて送ります。`;
  }
  if (text) sessionStorage.setItem(KEY_DRAFT, text);
  else sessionStorage.removeItem(KEY_DRAFT);
}

const picker = createSpacePicker({ storageKey: KEY_SPACE, back: "memo", show, say, onPick: open });
const history = createHistory({ client: picker.client, onError: (error) => {
  if (sending) return; // 送信の案内を上書きしない
  if (error.kind === "auth") picker.fail(error);
  else say(error.status === 403 || error.status === 404 ? "このスペースを読めませんでした。「変更」から選び直してください。" : error.message, true);
} });

function open() {
  if (!loadAuth()?.refresh) return picker.showLogin();
  const space = picker.saved();
  if (!space) return picker.choose();
  $("target").textContent = space.title;
  shownId = space.id;
  show("write");
  say("");
  history.open(space.id);
}

function setSending(on) {
  sending = on;
  $("send").disabled = on;
  $("change").disabled = on;
  $("memo").readOnly = on; // 送信中に書き足した文を、完了時に消さないため
}

async function send(event) {
  event.preventDefault();
  const space = picker.saved();
  const text = tidy($("memo").value);
  if (sending) return;
  if (!space) return picker.choose();
  // 別のタブで送り先を変えていたら、画面に出ていないスペースへは送らない。
  if (space.id !== shownId) { // 同じ名前の別のスペースもあるので、id で比べる
    open();
    return say("送り先が変わっていました。確かめてから、もう一度送信してください。", true);
  }
  if (!text) return say("メモを入力してください。", true);
  const parts = splitMessage(text);
  if (parts.length > MAX_PARTS) return say("メモが長すぎます。短くしてください。", true);
  const before = rest?.text === text ? rest.done : 0;
  const total = before + parts.length;
  let done = 0;
  setSending(true);
  try {
    for (const part of parts) {
      const number = before + done + 1;
      say(total > 1 ? `送信しています…（${number}/${total}）` : "送信しています…", false, "wait");
      const body = total > 1 ? `（${number}/${total}）\n${part.text}` : part.text;
      const sent = await picker.client.send(space.id, body);
      done++;
      // 送れた分はすぐに消す。途中で止まっても、残りだけを送れる。
      const left = done < parts.length ? text.slice(parts[done].start) : "";
      rest = left ? { text: left, done: before + done } : null;
      setDraft(left);
      history.add({ ...sent, text: body, created: sent.created || new Date().toISOString() });
    }
    say(total > 1 ? `${total}件に分けて送信しました。` : "送信しました。", false, "done");
  } catch (error) {
    if (error.kind === "auth") picker.fail(error); // 書いた内容は残り、ログイン後に続きから送れる
    else if (!error.unsent && (error.kind === "network" || error.status >= 500)) {
      say("送信できたか確認できませんでした。もう一度送る前に、届いているか確かめてください。", true);
      history.refresh();
    } else if (error.status === 404 || error.status === 403) {
      say("このスペースには送れませんでした。「変更」から選び直してください。", true);
    } else say(`送信できませんでした。\n${error.message}`, true);
    if (before + done && error.kind !== "auth") {
      say(`${total}件のうち${before + done}件まで送信しました。残りは入力欄にあります。\n${$("status").textContent}`, true);
    }
  } finally {
    setSending(false);
    setDraft($("memo").value);
  }
}

if (window.top === window.self) {
  setDraft(sessionStorage.getItem(KEY_DRAFT) || "");
  $("memo").addEventListener("input", () => setDraft($("memo").value));
  $("composer").addEventListener("submit", send);
  $("change").addEventListener("click", picker.choose);
  $("keep").addEventListener("click", open);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !sending && !$("write").hidden) history.refresh();
  });
  open();
} else document.body.replaceChildren("このページは枠の中では使えません。");

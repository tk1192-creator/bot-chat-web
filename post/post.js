// PC の業務連絡ツール（ローカルの HTML）から本文を受け取り、選んだ 1 つのスペースへ投稿する。
// 本文は window.postMessage で受け取り、URL にも端末にも残さない。

import { MAX_BYTES, byteLength } from "../core.js";
import { createSpacePicker, loadAuth } from "../space.js";

const KEY_SPACE = "bot-chat:space"; // 投稿先 { id, title }

const $ = (id) => document.getElementById(id);

let report = null; // { nonce, text, postedAt }
let space = null;  // Webex で名前を確かめた投稿先
let state = "";    // "" | "posting" | "done"

function say(text, isError = false) {
  $("message").textContent = text;
  if (isError) $("message").dataset.state = "error";
  else delete $("message").dataset.state;
}

function show(id) {
  for (const name of ["login", "space", "confirm", "done"]) $(name).hidden = name !== id;
}

const picker = createSpacePicker({ storageKey: KEY_SPACE, back: "post", show, say, onPick: openConfirm });

const reply = (data) => window.opener?.postMessage({ ...data, nonce: report?.nonce }, "*"); // 本文は含めない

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
  const saved = picker.saved();
  space = null;
  if (!loadAuth()?.refresh) return picker.showLogin();
  if (!saved) return picker.choose();
  say("投稿先を確認しています…");
  try {
    const { id, title } = await picker.client.space(saved.id);
    space = { id, title };
  } catch (error) {
    if (error.status !== 404) return picker.fail(error);
    show("space");
    return say("前回の投稿先が見つかりません。スペースを選び直してください。", true);
  }
  $("target").textContent = space.title;
  show("confirm");
  say(report ? "" : "投稿先を保存しました。業務連絡ツールの「Webex に投稿」を押すと、ここに内容が出ます。");
  showReport();
}

async function post() {
  if (state || !space || !report) return;
  state = "posting";
  showReport();
  $("change").disabled = true;
  say("投稿しています…");
  try {
    await picker.client.send(space.id, report.text);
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
      if (error.kind === "auth") picker.fail(error);
      else say(`投稿できませんでした。\n${error.message}`, true);
    }
  } finally {
    $("change").disabled = state === "done";
    showReport();
  }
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
  $("change").addEventListener("click", () => { space = null; picker.choose(); });
  $("post").addEventListener("click", post);
  $("cancel").addEventListener("click", () => window.close());
  $("close").addEventListener("click", () => window.close());
  window.opener?.postMessage({ type: "ready" }, "*");
  openConfirm();
} else document.body.replaceChildren("このページは枠の中では使えません。");

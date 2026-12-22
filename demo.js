// ?demo=1 のときだけ使う架空のデータ。Webex とは通信しない。

export const DEMO_BOT = "demo@webex.bot";
export const DEMO_TEMPLATES = [
  { name: "今週の予定", text: "今週（{今週}）の予定を教えてください。" },
  { name: "明日の会議室", text: "明日{明日}に空いている会議室を教えてください。" },
];

export function createDemoClient() {
  const ago = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
  const items = [
    { id: "d1", personEmail: "me@example.com", created: ago(60), text: "会議室の予約方法を教えてください。" },
    { id: "d2", personEmail: DEMO_BOT, created: ago(59.9), markdown:
      "予約方法は次のとおりです。\n\n## 手順\n1. ポータルを開く\n2. **会議室予約** を選ぶ\n3. 日時を選んで登録する\n\n"
      + "| 部屋 | 定員 |\n|---|---|\n| 会議室A | 8名 |\n| 会議室B | 20名 |\n\n> 当日の変更は総務へ連絡してください。\n\n"
      + "詳細: [予約の手引き](https://example.com/guide)" },
  ];
  let asked = 0;

  const answer = () => {
    const seconds = (Date.now() - asked) / 1000;
    if (seconds < 2) return "考え中...";
    if (seconds < 5) return "🔍 記事「予定」 → 9件\n記事の本文を読み取り中...";
    return "予定は2件です。\n\n---\n\n### ① 架空製品 説明会\n- **日時：** 4/7 10:00〜10:30\n"
      + "- **参加方法：** https://example.com/meet/1\n\n### ② ネットワーク定例会\n- **日時：** 4/8 15:00〜16:00\n"
      + "- **問い合わせ：** `info@example.com`\n\n---\n**検索履歴:**\n🔍 記事「予定」 → 9件";
  };

  return {
    async list() {
      return items.map((m) => (m.live ? { ...m, markdown: answer(), text: answer() } : m));
    },
    async send(text) {
      asked = Date.now();
      for (const m of items) if (m.live) { m.live = false; m.markdown = "（前のデモの回答）"; }
      const sent = { id: `q${asked}`, personEmail: "me@example.com", created: new Date(asked).toISOString(), text };
      items.push(sent, { id: `a${asked}`, personEmail: DEMO_BOT, created: new Date(asked + 1).toISOString(), live: true });
      return sent;
    },
  };
}

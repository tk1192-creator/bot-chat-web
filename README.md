# Bot Chat

Webex の Bot に、iPhone や PC のブラウザから質問するための個人用ページです。
サーバーはなく、ブラウザが Webex API と直接やりとりします。

## 使い方

1. <https://developer.webex.com/my-apps/new/integration> で、自分用の Integration を作る。
   Redirect URI にはこのページの URL（末尾の `/` を含む）、Scopes には `spark:messages_read` と `spark:messages_write` を指定する（`spark:kms` は Webex が自動で加える）。
2. ページの「設定」に Bot のアドレス（`…@webex.bot`）、Client ID、Client Secret を入力し、「Webex でログイン」を押す。
   トークンは期限の 7 日前から自動で更新する。90 日ほど使わないと、ログインし直しになる。
   Integration を作れないときは、個人用トークン（約12時間）を貼り付けて接続できる。
3. 質問を入力するか、登録した「よく使う質問」を選ぶ。マイクのボタンで音声入力もできる。PC ではボタンが赤くなってから話す。iPhone では、キーボードのマイクを使う（送信はされないので、文を確かめてから送る）。
4. 「送信」を押す。登録したボタンは、押すとすぐに送信する。

「よく使う質問」は画面から登録・編集・削除できます。質問文に `{今日}` `{明日}` `{今週}` `{来週}` と書くと、使うときの日付に変わります。

`?demo=1` を付けると、架空のデータで画面を試せます（Webex とは通信しません）。

## PC の業務連絡ツールから投稿する

`post/` は、PC にある業務連絡ツール（ローカルの HTML）から本文を受け取り、選んだスペースへ投稿するページです。
投稿の前に、スペース名と本文を確認する画面を出します。Integration の Scopes に `spark:rooms_read` の追加が必要です。
本文は画面の間で直接受け渡し、保存しません。

## データの扱い

| データ | 置き場所 |
|---|---|
| Client ID、Client Secret、ログインで得たトークン | ブラウザ（localStorage）。「接続を解除」で消える |
| 貼り付けた個人用トークン | ブラウザ（localStorage）。期限切れか「接続を解除」で消える |
| ツールの名前、アイコン、Bot のアドレス、よく使う質問 | ブラウザ（localStorage） |
| 投稿先のスペース | ブラウザ（localStorage） |
| 書きかけの質問、回答待ちの質問 | 開いているタブの中（sessionStorage）。「接続を解除」でも消える |
| 回答 | 画面に表示するだけで、保存しない |

- 質問のページがやりとりする Bot は `webex.js` の `ALLOWED_BOT`（アドレスの SHA-256）で 1 つに固定しています。ほかのアドレスでは通信しません。
- 通信先は CSP で `https://webexapis.com` だけに制限しています。外部の部品は使っていません。
- 音声入力はブラウザの音声認識を使います。音声が Apple や Google などのサーバーに送られることがあります。
- 回答は HTML として解釈せず、文字として表示します。リンクにするのは `https://` だけで、名前付きのリンクには行き先のホスト名を添えます。
- 同じ `github.io` に置いた自分の別ページからは、上の保存データを読めます。信頼できないコードを同じ場所に置かないでください。
- 端末を紛失したら、<https://idbroker.webex.com/idb/profile#/tokens> でトークンを取り消し、Webex の開発者サイトで Integration を削除してください。会社の窓口にも連絡してください。
- iPhone では、Safari とホーム画面に追加したアプリで保存データが別になります。使う方で設定してください。
- Client Secret、トークン、実在の Bot のアドレス、実際の質問や回答を、このリポジトリに入れないでください。

## 別の Bot で使うとき

`ALLOWED_BOT` を、小文字のアドレスの SHA-256 に書き換えます。

```
python -c "import hashlib; print(hashlib.sha256(input().strip().lower().encode()).hexdigest())"
```

## 開発

```
python -m http.server 8000 --bind 127.0.0.1
node --test tests/*.test.mjs
```

<http://127.0.0.1:8000/?demo=1> を開きます。

| ファイル | 役割 |
|---|---|
| `app.js` | 画面の動き |
| `core.js` | 回答の完了判定、本文の解析 |
| `webex.js` | Bot との会話の読み書き |
| `auth.js` | ログインとトークンの自動更新 |
| `voice.js` | 音声入力 |
| `post/` | 業務連絡の投稿 |
| `demo.js` | デモ用の架空データ |

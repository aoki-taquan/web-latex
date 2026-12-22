# web-latex

Cloudflare Containers を活用した、ブラウザで動く LaTeX 共同編集環境（Overleaf 風）。

- **リアルタイム共同編集** — URL を共有するだけ。相手のカーソル、誰がどのファイルを開いているかが見え、アバターをクリックするとその人の位置へ移動します（Yjs / CRDT）
- **Cloudflare Access でサインイン** — 表示名も Access から取得。プロジェクト一覧はユーザーごとにサーバー側で保持
- **制限の緩い LaTeX** — TeX Live フル、`-shell-escape` 有効、コンテナからのネットワークアクセス可、タイムアウト 5 分（変更可）
- **エンジン** — pdfLaTeX / LuaLaTeX / XeLaTeX / upLaTeX / pLaTeX（dvipdfmx）/ プロジェクトの `latexmkrc` に従う
- **latexmk** による自動再実行（BibTeX / Biber / 索引など）と差分ビルド
- **PDF ⇄ ソースの相互ジャンプ（SyncTeX）** — PDF をダブルクリックで該当行へ、`Ctrl/⌘ + J` でカーソル位置を PDF に表示
- **エディタ** — `\cite` / `\ref` / ファイル名 / パッケージ名の補完、`\begin` の自動クローズ、エラー行のマーカーと日本語のヒント、画像の貼り付け・ドロップで自動アップロード、アウトライン、`Ctrl/⌘ + P` でファイルを開く、`Ctrl/⌘ + Shift + F` でプロジェクト内検索
- **権限と共有** — オーナー / 編集 / 閲覧のみ。リンクの権限と、メールアドレス単位の招待
- **チャットとコメント** — プロジェクト内チャット（未読バッジ）と、選択した文字へのコメントスレッド（返信・解決。編集や名前変更に追従）
- **変更の記録（Track Changes）** — オンの間の編集を提案として残し、追加・削除を 1 件ずつ、またはまとめて承認・却下できる
- **ビジュアル表示** — 見出し・太字・斜体・箇条書き・数式・図・表を整形して表示（中身は LaTeX のまま、カーソルを置くとソースに戻る）。表はセルをその場で編集でき、行・列の追加と削除もできる
- **ゴミ箱** — 削除したプロジェクトは 30 日間ゴミ箱に残り、オーナーが復元または完全に削除できる
- **挿入メニュー** — 表（大きさをマス目で選ぶ）・図（アップロード済みの画像から）・リスト・数式・相互参照・文献の引用・リンクを挿入
- **名前付きの版** — 履歴の版に名前を付けて残せる（自動整理の対象外）
- **履歴** — コンパイル時などに自動でスナップショットを保存。差分を見てファイル単位で復元
- ファイルツリー（ドラッグで移動、矢印キー / F2 / Delete で操作）、画像などバイナリのアップロード、ZIP インポート / エクスポート、ホーム画面で ZIP からプロジェクトを作成
- PDF プレビュー（pdf.js、テキスト選択可）、自動コンパイル、保存状態・オフライン表示
- ライト / ダークテーマ（切り替え可）、エディタの文字サイズ・折り返し・スペルチェックの設定、モバイル表示
- オフラインでも編集を続けられる（編集内容はブラウザにも保存され、タブを閉じても次に開いたときに同期される）
- プロジェクトの複製
- 記号パレット、Vim / Emacs キー操作、「最初のエラーで停止」オプション
- 文字数カウント、PDF の `Ctrl/⌘ + ホイール`（ピンチ）ズーム
- スクリーンリーダー向けのラベルとランドマーク、キーボードだけでの操作、十分なコントラスト（axe で検査）

## 構成

```
ブラウザ ──HTTP/WebSocket──▶ Worker ──▶ ProjectRoom (Durable Object, プロジェクトごと)
 CodeMirror 6 + Yjs                      ├─ Y.Doc を SQLite に保存、WebSocket (hibernation) で中継
 pdf.js                                  ├─ バイナリファイルと最新の PDF / ログを保存
                                         └─▶ LatexCompiler (Container, プロジェクトごと)
                                              TeX Live + latexmk を実行する小さな HTTP サーバー
```

| パス | 役割 |
| --- | --- |
| `src/worker/index.ts` | ルーティング、プロジェクト作成 |
| `src/worker/access.ts` | Cloudflare Access の JWT 検証とユーザー名の取得 |
| `src/worker/room.ts` | `ProjectRoom`: 共同編集の同期・永続化・コンパイル制御 |
| `src/worker/compiler.ts` | `LatexCompiler`: コンテナのライフサイクル |
| `src/worker/directory.ts` | `UserDirectory`: ユーザーごとのプロジェクト一覧 |
| `container/` | コンテナイメージ（`Dockerfile`）とコンパイルサーバー（`server/server.mjs`） |
| `src/client/` | フロントエンド（Vite + TypeScript、フレームワークなし） |
| `src/shared/protocol.ts` | Worker とブラウザで共有する定義 |

プロジェクト全体は 1 つの Y.Doc です。テキストファイルは `Y.Text`、バイナリは Durable Object の SQLite に保存し Y.Doc からは ID で参照します。コンパイル結果の状態も Y.Doc に書くので、誰かがコンパイルすると全員の PDF が更新されます。

コンテナはプロジェクトごとに 1 つ起動し、ビルドディレクトリを保持するので 2 回目以降は差分ビルドになります。15 分コンパイルが無いとスリープします（スリープ後の最初のコンパイルはフルビルド）。編集権限のある人がプロジェクトを開いた時点でコンテナを先に起動しておくので、最初のコンパイルが起動待ちになりにくくしてあります。

## デプロイ

必要なもの: Workers 有料プラン（Containers の利用条件）、ローカルの Docker（イメージのビルド用）、Node.js 22+。

```bash
npm install
```

```bash
npx wrangler login
```

```bash
npm run deploy
```

手元に Docker がない場合は、GitHub Actions からもデプロイできます。リポジトリの Settings → Secrets and variables → Actions で、シークレット `CLOUDFLARE_API_TOKEN`・`CLOUDFLARE_ACCOUNT_ID` と、変数 `ACCESS_TEAM_DOMAIN`・`ACCESS_AUD` を登録し、Actions タブの「Deploy」を手動で実行します。

初回はイメージ（TeX Live フルで数 GB）のビルドとプッシュに時間がかかります。デプロイ直後はコンテナのプロビジョニングに数分かかることがあります。

### 設定（`wrangler.jsonc`）

| 項目 | 既定値 | 説明 |
| --- | --- | --- |
| `vars.COMPILE_TIMEOUT_SEC` | `300` | 1 回のコンパイルの上限秒数 |
| `containers[0].instance_type` | `standard-2` | 1 vCPU / 6 GiB / ディスク 12 GB。フルイメージにはこのディスクサイズが必要です |
| `containers[0].max_instances` | `10` | 同時にコンパイルできるプロジェクト数の上限 |

イメージを小さくしたい場合は `container/Dockerfile` の `TEXLIVE_IMAGE` を `texlive/texlive:latest-medium` などに変えてください（その分使えるパッケージは減ります。日本語には `latest-full` が無難です）。

### Cloudflare Access（必須）

サインインは Cloudflare Access に任せています。Worker は Access が付ける JWT（`Cf-Access-Jwt-Assertion` ヘッダーまたは `CF_Authorization` クッキー）の署名・発行元・AUD・有効期限を検証し、通らないリクエストは API を一切使えません。未設定のままデプロイすると API は 503 を返します。

1. Zero Trust ダッシュボードで **Access → Applications → Add an application → Self-hosted** を選び、この Worker のドメイン（カスタムドメインまたは `*.workers.dev`）全体を対象にして、許可するユーザーのポリシーを作る。
2. 作成したアプリケーションの **Application Audience (AUD) Tag** と、チーム名（`<チーム名>.cloudflareaccess.com`）を `wrangler.jsonc` の `vars` に書く。

   ```jsonc
   "ACCESS_TEAM_DOMAIN": "myteam",
   "ACCESS_AUD": "<AUD タグ>",
   ```

3. `npm run deploy` で反映する。

表示名（カーソル、アバター、「◯◯ がコンパイル中」）は Access から取得します。ID プロバイダーが返す名前（Access の `get-identity`）を使い、無ければメールアドレスの `@` より前になります。ユーザーが自分で名前を変えることはできません。

### プロジェクトごとの権限

プロジェクトを作った人がオーナーです。「共有」から次を設定できます（判定はサーバー側で行い、閲覧のみの人の編集は WebSocket でも拒否します）。

- **リンクでのアクセス** — リンクを知っている人は「編集できる」（既定）/「閲覧のみ」/「招待した人だけ」
- **個別に招待** — Access にログインするメールアドレスごとに「編集」か「閲覧のみ」

閲覧のみの人は、ソースと PDF・履歴の閲覧、ダウンロードができます。編集、アップロード、コンパイルはできません。共有設定の変更とプロジェクトの削除はオーナーだけができます。変更は接続中の人にもすぐ反映されます。
開いたプロジェクトはユーザーごとの一覧（ホーム画面）に追加され、どの端末からでも同じ一覧が見えます。

## 開発

ローカルでは Access を通らないので、`.dev.vars` に `AUTH_DISABLED=true` を書いて認証を無効にします（本番には絶対に設定しないでください）。

Docker がある場合（本番と同じくコンテナでコンパイル）:

```bash
echo 'AUTH_DISABLED=true' > .dev.vars
```

```bash
npm run dev
```

Docker 無しで動かす場合は、ローカルに TeX Live + latexmk を入れ、コンパイルサーバーを直接起動します。

```bash
printf 'COMPILER_URL=http://127.0.0.1:8080\nAUTH_DISABLED=true\n' > .dev.vars
```

```bash
WORK_ROOT=/tmp/web-latex-work npm run dev:compiler
```

```bash
npm run dev:local
```

その他:

```bash
npm run typecheck
```

```bash
npm test
```

## LaTeX 環境について

- 作業ディレクトリはプロジェクトのルート。`latexmk` を `-interaction=nonstopmode -file-line-error -synctex=1 -f -shell-escape` で実行します。エラーがあっても可能な限り PDF を出力します。
- `openin_any` / `openout_any` は `a`（制限なし）。minted、gnuplot、`\write18` などが使えます。
- プロジェクトに `latexmkrc`（または `.latexmkrc`）を置くと読み込まれます。エンジンで「latexmkrc に従う」を選ぶと、エンジン指定も `latexmkrc` に任せます。
- 1 ファイルあたりのアップロード上限は 95 MB です。

コンテナはプロジェクト単位のサンドボックスですが、同じプロジェクトの編集者は互いに任意コマンドを実行できる前提です。信頼できる相手とだけ URL を共有してください。

## Overleaf との機能差

中核の機能（共同編集、コンパイル、PDF プレビュー、SyncTeX、履歴、共有と権限、チャット、コメント、ZIP 入出力、テンプレート、複製）はあります。次のものはありません。

| 機能 | 状況 |
|---|---|
| Git / GitHub / Dropbox との同期 | なし（公開 GitHub リポジトリからの取り込みと、ZIP の入出力はあり） |
| Zotero / Mendeley 連携 | なし（`.bib` をアップロード） |
| テンプレートギャラリー、ジャーナルへの投稿 | なし（テンプレートは 8 種類：論文・レポート・スライド・手紙など） |
| 招待メールの送信 | なし（オーナーの移譲はあり） |
| TeX Live のバージョン選択 | なし（イメージの版に固定） |
| 言語別の辞書によるスペルチェック | ブラウザ内蔵のものを使用 |

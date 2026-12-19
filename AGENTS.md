# Taskrono

個人用のタスク実行ツール。1日のタスクをセクション（時間帯）ごとに並べ、タイマーで実績を測る。
ビルド工程なしの静的サイトで、GitHub Pages で配信し、データは Dropbox に同期する。
フレームワークは使わず、素の ES Modules + Tailwind CDN + 自前 CSS。

## ファイル構成

- `index.html` — 本体。タブ（今日／リピート／プロジェクト／分析リンク）とモーダル群
- `analysis.html` — 分析ページ（単独ページ。`./analysis` から開く。SW のプリキャッシュ対象外）
- `css/main.css` — 自前スタイル。Tailwind で足りない分とモバイル表示
- `js/main.js` — 起動、描画統括、イベント、ドラッグ&ドロップ、スワイプ、FAB
- `js/state.js` — 状態オブジェクトと localStorage 保存/読込
- `js/tasks.js` — タスク操作（追加・開始・完了・中断・延期など）
- `js/dropbox.js` — Dropbox 同期、inbox / commands 処理、月次ログ、ファビコン切替
- `js/sections.js` / `js/projects.js` / `js/repeat.js` — セクション／プロジェクト／リピートタスク
- `js/modals.js` — 編集モーダル群
- `js/keyboard.js` — キーボードショートカット
- `js/render/` — 一覧描画（renderToday / renderRepeat / renderProjects / renderTaskPlayer）
- `js/utils.js` — 日付・時刻・名前整形などの小物
- `sw.js` — Service Worker。`manifest.json` と合わせて PWA

モジュール間は循環 import を避けるためコールバック注入方式
（`taskCallbacks`、`modalCallbacks`、`renderTodayCallbacks` など）。
実体は main.js の初期化時に代入される。新しい連携を足すときもこの形に合わせる。

## データと同期

Dropbox のアプリフォルダ直下に置く（パスは dropbox.js の定数）。

- `DailyTaskListData.json` — 本体データ
- `ArchiveData.json` — アーカイブ済みタスク
- `inbox.txt` — 外部から1行1タスクで投入する入口。取り込み後に空になる
- `commands.json` — 外部連携用コマンド。拡張子に反して JSON Lines（1行1コマンド）。
  処理後に空ファイルで上書きされる。対応 type:
  `memo`（text、taskId 任意）、`set_memo`（taskId、text）、
  `complete_current`、`start_next`、
  `start_task` / `complete_task`（taskId）、
  `add_and_start`（name、estimatedTime 任意、taskId 任意）
- `logs/YYYY-MM.md` — 月次マークダウンログ

localStorage には `dtl_<キー>` で state を保存する。
ただし dailyTasks は容量対策で直近35日分＋実行中タスクのある日だけを保存する
（メモリ上と Dropbox には全履歴が残る）。保存はキーごとに例外を捕まえ、
1キーの失敗で描画まで止めないこと。過去に容量超過で完了が巻き戻る事故があった。

## ドメインルール

- タスクの状態は時刻から導出する：開始+終了=完了、開始のみ=実行中、どちらも無し=未着手。
  `status` フィールドはその写しで、`updateTaskStatus`（main.js）が同期と再配置を行う。
  状態を変えるときは status を直接書かず、時刻を変えて updateTaskStatus を通すこと。
  直接書くと再配置が走らず、並び位置がずれる（実際に起きた不具合）。
- 開始時は、タスクのセクションを現在時刻のセクションに移し、
  そのセクションの完了済みタスクの下（未着手の先頭）に再配置する。
  完了時は同セクションの未完了の直前に再配置する。
- 開始の経路は2つある：一覧からは `toggleTimer`（tasks.js）、
  プレイヤーからは `toggleTimerForDate`（日付指定版）。片方だけ直すと挙動がずれる。
- タスク追加の挿入位置は、対象セクション内の未着手の先頭
  （実行中タスクがあればその直下）。未着手が無ければセクション末尾。
  他セクションの未着手は関係しない。割り込み追加だけ例外で、その日の未完了先頭に入る。
- 現在セクションは「開始時刻が現在時刻以前の最後のセクション」。
  どのセクションより前なら最後のセクションにフォールバックする。
- 日付の境界は深夜4時（`getFormattedDate` の既定値）。4時前は前日扱い。
- フォーカス選択は 実行中 → 最初の未完了 → 最後 の優先順（`pickFocusTaskId`）。

## UI

- ブレークポイント：1200px以上はサイドバー付き2カラム、769〜1199pxは1カラム、
  768px以下はカード表示＋下部プレイヤー＋ボトムナビ。プレイヤーはモバイル専用。
- 実行中タスクがあるとファビコンが緑版（`taskrono_running.ico`）に切り替わる。
- ドラッグ&ドロップ（PC）とロングタップ移動（スマホ）は同じ HTML5 DnD 実装。
  挿入位置はポインタが対象の上半分／下半分のどちらかで決まり、青いラインで示す。
- 見た目の基調：ページ背景 #f3f4f6、白い表、アクセント青 #2563eb。
  ダークモードは使わない（対応コードを足さない）。

## 変更時の注意

- `sw.js` は JS モジュールをネットワーク優先、それ以外（index.html、css/main.css、
  アイコン等）をキャッシュ優先で配信する。
  **HTML/CSS/アイコンを変えたら `CACHE_NAME` の版数を上げること。**
  上げないと PWA が古いファイルを出し続ける。JS だけの変更なら再読み込みで反映される。
- 新しい JS モジュールを足したら sw.js の `JS_MODULES` にも追加する。
- アイコンは `taskronoicon.png`（512）、`icon-192.png`（192）、
  `taskrono.ico` / `taskrono_running.ico`（16/32/48入り）。
  差し替えたら manifest の宣言サイズと実寸を合わせる。
- コミットは main に直接。ブランチや PR は使わない。

## 検証

テストスイートはない。ロジックを変えたら、Node で実モジュールを import し、
コールバックや DOM をスタブして結果を assert する形で確認する
（`js/state.js` はトップレベルが import 安全）。
最低限、全 JS の構文チェック（`node --check`）と import 先の存在確認は行う。
実機確認は所有者が行うので、配信確認と実機確認を混同しないこと。

# KakuDraft

KakuDraft はブラウザで動作する日本語向け執筆アプリです。本文、メモ、AI支援を一体で扱います。

本バージョン（v2）は **Node.js サーバー + SQLite** でセルフホスト可能です。
GitHub 連携・USSP 連携を廃止し、ユーザーごとの執筆状態をサーバー側 (SQLite) に保存します。

## 主な機能
- 章（話）ごとの執筆
- 各話 / タグ / 全体メモ
- 添付ファイル（画像・音声・動画・テキスト）
- AIチャット / 校閲 (OpenRouter / Groq / Google)
- サーバー保存（ユーザーごとに SQLite へ自動保存）
- PWAインストール（ホーム画面追加）とオフライン起動
- /admin 管理パネル（管理者ユーザーのみ）

## セットアップ

### 1. 依存関係のインストール
```bash
npm install
```

### 2. 環境変数の設定
`.env.example` をコピーして `.env` を作成し、必要に応じて編集します。

```bash
cp .env.example .env
```

主な設定項目:

| 項目 | 説明 |
|------|------|
| `PORT` | サーバー待受ポート (既定 3000) |
| `PUBLIC_BASE_URL` | 外部からアクセスする際のベースURL (OAuth redirect_uri 生成に使用) |
| `SESSION_SECRET` | セッション署名用秘密鍵（**必ず変更してください**） |
| `ADMIN_USERNAME` | `/admin` 管理パネルにアクセスできる管理者ユーザー名 |
| `DATABASE_FILE` | SQLite データベースファイルパス (既定 `./data/kakudraft.sqlite`) |

### OAuth 2.0 認証（任意）
外部の OAuth / OIDC プロバイダ（GitHub, Google, Keycloak など）を使う場合、`.env` で以下を有効化します。

```
OAUTH_ENABLED=true
OAUTH_PROVIDER=generic
OAUTH_CLIENT_ID=...
OAUTH_CLIENT_SECRET=...
OAUTH_SCOPE=openid profile email
OAUTH_AUTHORIZATION_URL=...
OAUTH_TOKEN_URL=...
OAUTH_USERINFO_URL=...
```

`OAUTH_ENABLED=false` の場合は、ログイン画面から任意のユーザー名でログインできる簡易モードになります。

### 3. サーバー起動
```bash
npm start
# または
node server.js
```

`http://localhost:3000/` にアクセスします。未ログイン時は `/login` へリダイレクトされます。

## データ保存について
- ログイン後、編集状態はサーバー (SQLite) の `user_state` テーブルにユーザーごとに保存されます。
- GitHub 連携・USSP 連携は廃止されました。バックアップ/復元は JSON エクスポート・インポート、またはサーバー保存をご利用ください。
- 添付ファイルはブラウザ側 (IndexedDB) に保持されます。

## 管理パネル (/admin)
`.env` の `ADMIN_USERNAME` で指定したユーザー名でログインすると `/admin` にアクセスできます。
- ユーザー一覧・話数・文字数の閲覧
- ユーザー状態の取得 / 上書き保存
- ユーザー削除（管理者自身は削除不可）

## ディレクトリ構成
```
server.js          # Node.js + Express バックエンド
public/            # フロントエンド (HTML/JS/CSS)
  index.html
  app-auth.js      # 認証・API通信
  app-core.js      # グローバル状態・サーバー保存
  app-storage.js   # IndexedDB(添付) + サーバー連携
  app-editor.js    # エディタ
  app-ai.js        # AI連携
  app-ui.js        # UI・初期化
  app-github.js    # (GitHub連携廃止済スタブ)
views/admin.html   # 管理パネル
data/              # SQLite データベース (自動作成)
.env               # 環境変数 (自作)
```

## ライセンス
特になし（個人・セルフホスト利用を想定）

<p align="center">
  <img src="packages/website/public/logo.svg" width="64" height="64" alt="Alp logo">
</p>

<h1 align="center">Alp</h1>

<p align="center">
  <a href="README.md">English</a> ·
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="README.ja.md">日本語</a> ·
  <a href="README.ko.md">한국어</a>
</p>

<p align="center">
  <a href="https://github.com/phucanh08/alp/releases">
    <img src="https://img.shields.io/github/v/release/phucanh08/alp?style=flat&logo=github" alt="Latest Alp release">
  </a>
  <a href="LICENSE">
    <img src="https://img.shields.io/badge/license-Apache--2.0-555" alt="Apache-2.0 license">
  </a>
</p>

<p align="center">Claude Code、Codex、Copilot、OpenCode、Pi のエージェントを、ひとつのインターフェースで。</p>

<p align="center">
  <img src="https://paseo.sh/hero-mockup.png" alt="Paseo アプリのスクリーンショット" width="100%">
  <br><sub>スクリーンショットは Paseo のものです。</sub>
</p>

> [!NOTE]
> Alp は、Mohamed Boudra 氏が開発する [Paseo](https://github.com/getpaseo/paseo) の個人フォークです。アプリ、デーモン、CLI の大部分は Paseo に由来します。Alp は独立して管理されており、Paseo とは提携関係にありません。
>
> Alp では UtraCode オーケストレーション、ワークフロー、プロジェクトメモリ、Bot を追加しています。詳細は[英語版 README](README.md) をご覧ください。Alp の問題は[このリポジトリ](https://github.com/phucanh08/alp/issues)に報告してください。

自分のマシンでエージェントを並列実行。スマートフォンからでもデスクからでも、開発を進めてリリースできます。

- **セルフホスト:** エージェントはあなたのマシン上で動作し、完全な開発環境を使用します。自分のツール・設定・スキルをそのまま活用できます。
- **マルチプロバイダー:** Claude Code、Codex、Copilot、OpenCode、Pi を同一のインターフェースで利用。タスクに合ったモデルを選べます。
- **音声コントロール:** 音声モードでタスクを口述したり問題を話し合ったりできます。ハンズフリーが必要なときに便利です。
- **クロスデバイス:** デスクトップ、Web、CLI に対応。iOS と Android では Paseo アプリから接続できます。机で作業を始め、スマートフォンで確認し、ターミナルから自動化できます。
- **プライバシー優先:** Alp にはテレメトリー・トラッキング・強制ログインは一切ありません。

## はじめかた

Alp はコーディングエージェントを管理するローカルサーバー（デーモン）を起動します。デスクトップアプリ・モバイルアプリ・Web アプリ・CLI などのクライアントがこのデーモンに接続します。

### 前提条件

エージェント CLI をひとつ以上インストールし、認証情報を設定しておく必要があります。

- [Claude Code](https://docs.anthropic.com/en/docs/claude-code)
- [Codex](https://github.com/openai/codex)
- [GitHub Copilot](https://github.com/features/copilot/cli/)
- [OpenCode](https://github.com/anomalyco/opencode)
- [Pi](https://pi.dev)

### デスクトップアプリ（推奨）

macOS、Windows、Linux 版の Alp は[リリースページ](https://github.com/phucanh08/alp/releases)からダウンロードできます。アプリは同梱のデーモンを起動します。macOS 版は公証されていないため、初回起動時に許可を求められることがあります。

自分でビルドする場合は、`npm ci` と `npm run build:desktop` を実行してください。

スマートフォンから接続するには、Settings 画面に表示される QR コードをスキャンしてください。

### CLI / ヘッドレス

CLI をインストールして Alp を起動します。

```bash
npm ci
npm run build:server
node packages/cli/bin/alp
```

ターミナルに QR コードが表示されます。どのクライアントからでも接続できます。サーバーやリモートマシンでの利用に適しています。

詳しいセットアップと設定については以下を参照してください。

- [ドキュメント](https://paseo.sh/docs)
- [設定リファレンス](https://paseo.sh/docs/configuration)

## CLI

アプリでできることはすべてターミナルからも実行できます。

```bash
alp run --provider claude/opus-4.6 "implement user authentication"
alp run --provider codex/gpt-5.4 --worktree feature-x "implement feature X"

alp ls                           # 実行中のエージェントを一覧表示
alp attach abc123                # ライブ出力をストリーミング
alp send abc123 "also add tests" # 追加タスクを送信

# リモートデーモンで実行
alp --host workstation.local:6868 run "run the full test suite"
```

詳細は[完全な CLI リファレンス](https://paseo.sh/docs/cli)を参照してください。

## スキル

スキルはエージェントに Alp を使って他のエージェントをオーケストレーションする方法を教えます。

```bash
npx skills add phucanh08/alp
```

どのエージェントとの会話でも使用できます。

- `/alp-handoff` — エージェント間で作業を引き継ぎます。たとえば、Claude で計画し、Codex に実装を引き継げます。
- `/alp-advisor` — 単一のエージェントをアドバイザーとして起動し、作業を委任せずにセカンドオピニオンを得ます。
- `/alp-committee` — 対照的な2つのエージェントで委員会を構成し、一歩引いた視点で根本原因を分析して計画を作成します。

## 開発

モノレポのパッケージ構成：

- `packages/server`: Alp デーモン（エージェントプロセスのオーケストレーション、WebSocket API、MCP サーバー）
- `packages/app`: Expo クライアント（iOS、Android、Web）
- `packages/cli`: デーモンおよびエージェントワークフロー向け `alp` CLI
- `packages/desktop`: Electron デスクトップアプリ
- `packages/relay`: リモート接続用リレーパッケージ
- `packages/website`: マーケティングサイトとドキュメント（`paseo.sh`）

よく使うコマンド：

```bash
# すべてのローカル開発サービスを起動
npm run dev

# 個別のサービスを起動
npm run dev:server
npm run dev:app
npm run dev:desktop
npm run dev:website

# サーバースタックをビルド
npm run build:server

# リポジトリ全体のチェック
npm run typecheck
```

## 関連プロジェクト

- [getpaseo/paseo](https://github.com/getpaseo/paseo) — Alp のフォーク元
- [getpaseo/paseo-relay](https://github.com/getpaseo/paseo-relay) — Elixir 製の公式分散リレー
- [paseo-vscode](https://marketplace.visualstudio.com/items?itemName=hinnes.paseo-vscode) — VS Code 拡張機能

## ライセンス

Apache-2.0。Paseo の著作権は Mohamed Boudra 氏に帰属します。[LICENSE](LICENSE) をご覧ください。

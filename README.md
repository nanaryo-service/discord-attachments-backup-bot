# discord-attachments-backup-bot

Discord のチャンネルに投稿された画像を、Cloudflare R2 にバックアップする Cloudflare Worker です。保存した画像は [discord-attachments-backup-viewer](https://github.com/nanaryo-service/discord-attachments-backup-viewer) で見られます。

## 仕組み

- 10 分ごとの cron（`wrangler.jsonc` の `triggers.crons`）で起動します。HTTP の入口はありません（`workers.dev` とプレビュー URL は無効）。
- D1（`PROGRESS`）の `backup_state` テーブルに、チャンネルごとの「最後に処理したメッセージ ID」を持っています。起動するたびに、その続きのメッセージを 1 件取得します。
- 画像の添付ファイルだけを R2（`BUCKET`）に `チャンネルID/メッセージID/添付ID-ファイル名` で保存します。

## 開発

```bash
npm install
npm run typecheck
npx vitest run       # テスト（npm test はウォッチモード）
npm run dev          # wrangler dev
```

## リリース（CI/CD）

`main` で開発し、**`release` ブランチへの Pull Request をマージすると GitHub Actions で自動デプロイ**されます（viewer と同じ流れです）。

1. `package.json` の `version` を上げる（同じバージョンのタグがあると失敗します）
2. `main` → `release` の Pull Request を作成（CI で型チェック・テスト・`wrangler deploy --dry-run` が走ります）
3. マージすると `.github/workflows/release.yml` が実行されます
   - **Check**: 型チェック・テスト・`wrangler deploy --dry-run`
   - **Deploy to Cloudflare**: `wrangler deploy` → 確認（`scripts/smoke-test.sh`：新しいバージョンが 100% のトラフィックを受けているか、`wrangler.jsonc` の cron が Cloudflare 側で有効か）
   - **GitHub Release**: `v<version>` タグとリリースノートを作成

Actions のタブから手動実行（workflow_dispatch）もできます。

デプロイの経路は GitHub Actions だけです。Cloudflare の Workers Builds（Git 連携）はつながないでください。つなぐと同じコミットが二重にデプロイされます。

必要な設定（GitHub → Settings → Secrets and variables → Actions）:

| 種類 | 名前 | 内容 |
| --- | --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` | Cloudflare の API トークン（テンプレート「Edit Cloudflare Workers」など、この Worker を編集できるもの） |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare のアカウント ID |

`DISCORD_BOT_TOKEN` は Worker 側のシークレットなのでデプロイで消えません。変更するときは手元で `npx wrangler secret put DISCORD_BOT_TOKEN` を実行します。

D1 のマイグレーション（`migrations/`）はワークフローでは適用しません。スキーマを変えるときは手元で `npx wrangler d1 migrations apply discord-attachments-backup-progress --remote` を実行します。

手元から直接デプロイする場合:

```bash
npx wrangler login
npm run deploy
```

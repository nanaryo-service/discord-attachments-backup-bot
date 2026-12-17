#!/usr/bin/env bash
# Post-deploy check used by the Release workflow.
# Usage: smoke-test.sh <worker-name> <expected-version-id>
# Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in the environment.
set -uo pipefail

WORKER_NAME=$1
VERSION_ID=$2
# wrangler.jsonc allows comments and trailing commas; strip whole-line comments and
# trailing commas before parsing (the file has neither today).
EXPECTED_CRON=$(node -e "
  const src = require('fs').readFileSync('wrangler.jsonc', 'utf8')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/,(\s*[}\]])/g, '\$1');
  const crons = JSON.parse(src).triggers?.crons ?? [];
  if (crons.length === 0) throw new Error('no triggers.crons in wrangler.jsonc');
  console.log(crons.join('\n'));
") || { echo "::error::Could not read triggers.crons from wrangler.jsonc"; exit 1; }

# 1. The deployed version must be the one serving 100% of traffic.
status=$(npx wrangler deployments status 2>&1)
echo "$status"
if ! grep -q "100%.*$VERSION_ID" <<<"$status"; then
  echo "::error::Version $VERSION_ID is not the active deployment"
  exit 1
fi

# 2. The bot has no public route: it only runs on its cron schedule. Make sure
#    Cloudflare has the schedules from wrangler.jsonc.
schedules=$(curl -sS --fail-with-body \
  -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/scripts/$WORKER_NAME/schedules")
if [ $? -ne 0 ]; then
  echo "::error::Could not read the cron schedules of $WORKER_NAME"
  echo "$schedules"
  exit 1
fi
actual=$(node -e "
  const r = JSON.parse(process.argv[1]);
  console.log((r.result?.schedules ?? []).map(s => s.cron).join('\n'));
" "$schedules")
echo "Cron schedules on Cloudflare:"
echo "$actual"
while IFS= read -r cron; do
  [ -z "$cron" ] && continue
  if ! grep -qxF "$cron" <<<"$actual"; then
    echo "::error::Cron \"$cron\" from wrangler.jsonc is not active on $WORKER_NAME"
    exit 1
  fi
done <<<"$EXPECTED_CRON"

echo "Smoke test passed"

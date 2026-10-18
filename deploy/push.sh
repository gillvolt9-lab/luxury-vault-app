#!/bin/sh
# Deploy (or update) Luxury Vault on your server from this Mac. Sends only committed source + deploy/.env — never the
# whole project, never the Keychain. Usage:  deploy/push.sh ubuntu@<server-ip>
set -eu
HOST="${1:?usage: deploy/push.sh ubuntu@<server-ip>}"
cd "$(dirname "$0")/.."
[ -f deploy/.env ] || { echo "deploy/.env missing — copy deploy/.env.example and fill it in"; exit 1; }
git diff --quiet HEAD || echo "note: uncommitted changes are NOT deployed (only HEAD is)"
git archive --format=tar.gz -o /tmp/luxury-vault-src.tgz HEAD
scp /tmp/luxury-vault-src.tgz "$HOST:/opt/luxury-vault/src.tgz"
scp deploy/.env "$HOST:/opt/luxury-vault/.env.upload"
ssh "$HOST" 'set -e; cd /opt/luxury-vault && mkdir -p app && tar -xzf src.tgz -C app && rm src.tgz \
  && install -m 600 .env.upload app/deploy/.env && rm .env.upload \
  && cd app/deploy && docker compose up -d --build && docker compose ps'
rm -f /tmp/luxury-vault-src.tgz
echo "Deployed. Check: https://$(grep ^LV_DOMAIN= deploy/.env | cut -d= -f2)/api/ready"

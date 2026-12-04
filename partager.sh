#!/bin/bash
# Lance K4B00M Studio protégée par mot de passe + lien public temporaire (Cloudflare Tunnel).
# Usage : ./partager.sh [motdepasse]
cd "$(dirname "$0")" || exit 1
command -v cloudflared >/dev/null || { echo "cloudflared n'est pas installé."; exit 1; }
export K4B00M_PASSWORD="${1:-$(head -c 6 /dev/urandom | base32 | tr -d '=' | tr 'A-Z' 'a-z')}"
fuser -k 5174/tcp 3002/tcp >/dev/null 2>&1; sleep 1
echo "Mot de passe à donner : $K4B00M_PASSWORD  (identifiant : n'importe lequel)"
npm run dev &
sleep 6
cloudflared tunnel --url http://localhost:5174

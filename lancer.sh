#!/bin/bash
# Lance K4B00M Studio et ouvre l'interface dans le navigateur.
cd "$(dirname "$0")" || exit 1
# libère les ports si une ancienne instance tourne encore
fuser -k 5174/tcp 3002/tcp >/dev/null 2>&1
sleep 1
( sleep 4 && xdg-open http://localhost:5174 >/dev/null 2>&1 ) &
npm run dev

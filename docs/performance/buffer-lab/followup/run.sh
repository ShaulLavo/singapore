set -eu
bun run prepare:lab
node followup/prepare.mjs
WIDTH=32 FAN=16 bun run test:cross
node follow-run.mjs adaptive.jsonl avl,avl-adaptive:obj:32:16 typing,eight-cursors,age,age-history 6
node follow-run.mjs matched.jsonl avl-bulk,b-cold-bulk:obj:32:16 medium,replace-all 3

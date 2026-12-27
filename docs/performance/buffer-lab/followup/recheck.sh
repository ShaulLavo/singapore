set -eu
node followup/reader.mjs
node follow-run.mjs reader.jsonl avl,avl-shared queries 6
node follow-run.mjs aging.jsonl avl,b-bulk:obj:32:16::fast,b-bulk:num:32:16::fast,b-cold-bulk:obj:32:16 age,age-history 4

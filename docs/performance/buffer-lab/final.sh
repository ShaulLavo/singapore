set -eu
bun run prepare:lab
PACK=obj WIDTH=32 FAN=16 FAST=1 bun run test
cold=b-cold-bulk:obj:32:16::fast
bun run bench primary.jsonl avl,$cold typing,typing-history,source,random,eight-cursors,hot,fixed-cursors,medium 6
bun run bench jsc.jsonl avl,$cold typing,source,random,eight-cursors,medium 6 bun
bun run bench stress.jsonl avl,$cold replace-all,fragmented,fragmented-history,queries 6

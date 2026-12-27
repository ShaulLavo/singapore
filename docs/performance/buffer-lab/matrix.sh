set -eu
bun run prepare:lab
for pack in obj f64 num; do
  for width in 8 16 32; do
    PACK=$pack WIDTH=$width FAN=8 FAST=1 bun run test
  done
  PACK=$pack KIND=binary FAST=1 bun run test
done
PACK=obj FAN=16 WIDTH=32 FAST=1 BULK=1 bun run test
PACK=num FAN=16 WIDTH=32 FAST=1 BULK=1 bun run test
PACK=obj COPY=1 bun run test
PACK=obj FULL=1 bun run test

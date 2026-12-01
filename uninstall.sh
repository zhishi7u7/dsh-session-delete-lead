#!/usr/bin/env bash
# 卸载 dsh-session-delete-lead
#
#   ./uninstall.sh            # 从 desktop profile 卸载
#   ./uninstall.sh web        # 从指定 profile 卸载
set -euo pipefail

PROFILE="${1:-desktop}"
DSH_HOME_DIR="${DSH_HOME:-$HOME/.dsh}"
PROFILE_DIR="$DSH_HOME_DIR/profiles/$PROFILE"
PKG_NAME="dsh-session-delete-lead"

[ -d "$PROFILE_DIR" ] || { printf '错误：找不到 profile 目录 %s\n' "$PROFILE_DIR" >&2; exit 1; }

PKG_PATH="$PROFILE_DIR/package.json" PKG_NAME="$PKG_NAME" node --input-type=module <<'NODE'
import fs from 'node:fs'

const { PKG_PATH, PKG_NAME } = process.env
const pkg = JSON.parse(fs.readFileSync(PKG_PATH, 'utf8'))

if (pkg.dependencies) delete pkg.dependencies[PKG_NAME]
const bundles = pkg.dsh?.profile?.bundles
if (Array.isArray(bundles)) {
  const index = bundles.indexOf(PKG_NAME)
  if (index >= 0) bundles.splice(index, 1)
}

fs.writeFileSync(PKG_PATH, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
console.log(`→ 已从 ${PKG_NAME} 的 dependencies 与 bundles 中移除`)
NODE

rm -rf "${PROFILE_DIR:?}/node_modules/$PKG_NAME"
printf '→ 已删除 %s\n' "$PROFILE_DIR/node_modules/$PKG_NAME"
printf '\n完成。完全退出 DSH 再打开。\n'
printf '（会话数据不会被恢复；需要保留请自行备份 ~/.dsh/sessions）\n'

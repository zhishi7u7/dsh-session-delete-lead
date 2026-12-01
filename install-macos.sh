#!/usr/bin/env bash
# dsh-session-delete-lead —— macOS / Linux 安装脚本
#
# 用法：
#   ./install-macos.sh                 # 装进默认 profile: desktop
#   ./install-macos.sh web             # 装进指定 profile
#   DSH_HOME=/path ./install-macos.sh  # 非默认 DSH_HOME
#
# 做的事（全部幂等，可反复执行）：
#   1. 把本目录打成本地 tarball，放进 $DSH_HOME/plugins/
#   2. 在 profile 的 package.json 写入 dependencies（file: 说明符）与 dsh.profile.bundles
#   3. 用 DSH 自带的 pnpm 真正安装（这一步不能省，见下方注释）
#
# 为什么必须用 file: 说明符 + pnpm install：
#   写注册表式版本号（"dsh-session-delete-lead": "0.1.1"）会让 pnpm 去 npm
#   解析；这个包不在 npm 上，解析失败后 DSH 的 profile 管理器会回滚
#   package.json 并 prune 掉 node_modules 里的插件 —— 表现为"装完重启就没"。
#   指向本地 tarball 既避开了 registry，也让 pnpm 的 prune 认这个目录。
set -euo pipefail

PROFILE="${1:-desktop}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DSH_HOME_DIR="${DSH_HOME:-$HOME/.dsh}"
PROFILE_DIR="$DSH_HOME_DIR/profiles/$PROFILE"
PKG_NAME="dsh-session-delete-lead"
PLUGINS_DIR="$DSH_HOME_DIR/plugins"

say()  { printf '→ %s\n' "$*"; }
warn() { printf '警告：%s\n' "$*" >&2; }
die()  { printf '错误：%s\n' "$*" >&2; exit 1; }

VERSION="$(node -p "require('$HERE/package.json').version")"
TARBALL="$PLUGINS_DIR/$PKG_NAME-$VERSION.tgz"

say "DSH_HOME : $DSH_HOME_DIR"
say "profile  : $PROFILE"
say "版本     : $VERSION"

[ -d "$PROFILE_DIR" ] || die "找不到 profile 目录 $PROFILE_DIR
先启动一次 DSH 桌面版，让它生成 profile，再运行本脚本。"

command -v node >/dev/null 2>&1 || die "找不到 node，请先安装 Node.js 22.19+ 或 24+。"

# ── 1. 打包 ──────────────────────────────────────────────────────────────
mkdir -p "$PLUGINS_DIR"
rm -f "$TARBALL"
say "打包到 $TARBALL"
( cd "$HERE" && npm pack --pack-destination "$PLUGINS_DIR" >/dev/null 2>&1 ) \
  || die "npm pack 失败。请确认 npm 可用，且当前目录是完整的插件源码。"
[ -f "$TARBALL" ] || die "打包后没找到 $TARBALL"

# ── 2. 改 profile 的 package.json ────────────────────────────────────────
PKG_PATH="$PROFILE_DIR/package.json" \
PKG_NAME="$PKG_NAME" \
TARBALL_REL="../../plugins/$PKG_NAME-$VERSION.tgz" \
node --input-type=module <<'NODE'
import fs from 'node:fs'

const { PKG_PATH, PKG_NAME, TARBALL_REL } = process.env
const specifier = `file:${TARBALL_REL}`

const original = fs.readFileSync(PKG_PATH, 'utf8')
const pkg = JSON.parse(original)

// 只在第一次改动前留备份，反复安装不会把备份覆盖成"已改过"的版本。
const backup = `${PKG_PATH}.bak`
if (!fs.existsSync(backup)) fs.writeFileSync(backup, original, 'utf8')

pkg.dependencies ??= {}
pkg.dependencies[PKG_NAME] = specifier
pkg.dsh ??= {}
pkg.dsh.profile ??= {}
pkg.dsh.profile.bundles ??= []
if (!pkg.dsh.profile.bundles.includes(PKG_NAME)) pkg.dsh.profile.bundles.push(PKG_NAME)

fs.writeFileSync(PKG_PATH, JSON.stringify(pkg, null, 2) + '\n', 'utf8')
console.log(`→ dependencies.${PKG_NAME} = ${specifier}`)
console.log(`→ bundles 已包含 ${PKG_NAME}`)
NODE

# ── 3. pnpm install ─────────────────────────────────────────────────────
PNPM_CMD=""
if command -v pnpm >/dev/null 2>&1; then
  PNPM_CMD="pnpm"
elif [ -f "$DSH_HOME_DIR/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.mjs" ]; then
  PNPM_CMD="node $DSH_HOME_DIR/dsh-runtimes/dsh-primary-runtime/dependencies/pnpm/bin/pnpm.mjs"
else
  for candidate in "$HOME/.local/bin/pnpm"; do
    [ -x "$candidate" ] && PNPM_CMD="$candidate"
  done
fi

# pnpm 在重建 node_modules 前会要求确认；没有 TTY（脚本、CI、自动化）时它会直接中止，
# 报 ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY。这里显式声明非交互。
run_pnpm_install() {
  ( cd "$PROFILE_DIR" && CI=true $PNPM_CMD install --no-frozen-lockfile )
}

if [ -n "$PNPM_CMD" ]; then
  say "安装依赖（$PNPM_CMD install）"
  run_pnpm_install || {
    warn "pnpm install 失败。可在 $PROFILE_DIR 下手动执行：
      CI=true pnpm install --no-frozen-lockfile"
    exit 1
  }
else
  warn "没找到 pnpm，跳过依赖安装。DSH 下次启动会自己装；若插件没出现，请手动在
      $PROFILE_DIR 下执行 pnpm install"
fi

TARGET="$PROFILE_DIR/node_modules/$PKG_NAME"
if [ -f "$TARGET/package.json" ]; then
  say "已安装到 $TARGET"
else
  warn "还没看到 $TARGET —— 多半是 pnpm 尚未安装。启动一次 DSH 让它自己装。"
fi

cat <<EOF

完成。请完全退出 DSH（macOS 按 ⌘Q，不是只关窗口）再重新打开。

验证：
  1. 侧栏任意会话右键 → 菜单最下方出现红色「删除对话」
  2. 重启后日志 ~/.dsh/dsh-session-delete-lead.log 里有一行
     {"phase":"apply","package":"dsh-session-delete-lead",...}

卸载：在插件目录执行 ./uninstall.sh $PROFILE
EOF

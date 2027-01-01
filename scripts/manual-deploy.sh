#!/bin/bash
# 手动部署脚本 - 用于触发 GitHub Actions 部署
# 使用方法: 在本地运行此脚本，它会把「你已提交的 HEAD」推送到 main 触发部署
#
# 安全边界（不要放宽）：
#   - 工作树必须干净（含未跟踪文件），否则直接失败并列出脏文件，
#     绝不自动 git add / git commit，避免未审查改动混进发布；
#   - 只推送调用者已明确提交的 HEAD，不做任何强制推送；
#   - 非快进直接失败并提示先同步，由人决定如何合并。

set -euo pipefail

echo "================================================"
echo " 🎯 手动触发 GitHub Actions 部署"
echo "================================================"

cd "$(dirname "$0")/.."

die() { echo "❌ $*" >&2; exit 1; }

# 1. 工作树必须干净：未提交 / 未跟踪（含被忽略目录以外的实验目录）都拒绝
echo "📋 检查 Git 状态..."
DIRTY="$(git status --porcelain)"
if [ -n "$DIRTY" ]; then
  echo "❌ 工作树不干净，本次部署已拒绝（不会自动提交任何文件）：" >&2
  printf '%s\n' "$DIRTY" | sed 's/^/    /' >&2
  echo "" >&2
  echo "请自行审查后提交或清理上述文件，再重新运行本脚本。" >&2
  exit 1
fi
echo "✅ 工作树干净"

# 2. 只允许从 main 推送，避免误把其他分支的 HEAD 发布上线
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
[ "$BRANCH" = "main" ] || die "当前分支是 $BRANCH，只能从 main 触发部署"
HEAD_SHA="$(git rev-parse HEAD)"
git cat-file -e "$HEAD_SHA^{commit}" 2>/dev/null || die "拿不到当前 HEAD 提交"

# 3. 先看远端点，确认待推送的 HEAD 是远端 main 的后代（非快进一律拒绝）
echo "🔄 同步远端 main 状态..."
git fetch --quiet origin main || die "拉取 origin main 失败（检查网络 / 凭据）"
REMOTE_SHA="$(git rev-parse refs/remotes/origin/main)"
if [ "$HEAD_SHA" != "$REMOTE_SHA" ]; then
  if ! git merge-base --is-ancestor "$REMOTE_SHA" "$HEAD_SHA"; then
    echo "❌ 远端 main 有本地没有的提交（非快进），本次部署已拒绝：" >&2
    echo "    本地 HEAD：$HEAD_SHA" >&2
    echo "    远端 main：$REMOTE_SHA" >&2
    echo "" >&2
    echo "请先同步远端（git pull --rebase origin main / 合并后提交），再重新运行本脚本。" >&2
    exit 1
  fi
fi

# 4. 普通推送（无 --force），失败即失败，不做任何补救式强推
echo "🚀 推送已提交的 HEAD（$HEAD_SHA）到 origin main..."
if ! git push origin "$HEAD_SHA:refs/heads/main"; then
  echo "❌ 推送失败：远端可能已被其他提交推进（非快进）。" >&2
  echo "   请先 git fetch origin main 并同步后重试；本脚本不会强制推送。" >&2
  exit 1
fi

echo ""
echo "================================================"
echo " ✅ 部署已触发！"
echo "================================================"
echo ""
echo "请在 GitHub 仓库中查看 Actions 进度："
echo "  → https://github.com/jlbwl/promo-hub/actions"
echo ""
echo "💡 提示："
echo "  - 如果 GitHub Actions 未启用，请手动在仓库 Settings → Actions 中启用"
echo "  - 如果想手动触发，可以点击 'Run workflow' 按钮"
echo ""

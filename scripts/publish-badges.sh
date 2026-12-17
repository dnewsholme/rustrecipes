#!/usr/bin/env bash
set -euo pipefail

# Publish generated badge/report files to an orphan `badges` branch so CI
# never commits to main/master and never causes non-fast-forward push errors.
#
# Usage: publish-badges.sh <commit-message> <file1> [<file2> ...]

if [ "$#" -lt 2 ]; then
  echo "Usage: $0 <commit-message> <file1> [<file2> ...]" >&2
  exit 1
fi

COMMIT_MSG="$1"
shift

WT=$(mktemp -d)
cleanup() {
  git worktree remove --force "$WT" 2>/dev/null || rm -rf "$WT"
}
trap cleanup EXIT

git fetch origin badges:refs/remotes/origin/badges 2>/dev/null || true
if git show-ref --verify --quiet refs/remotes/origin/badges; then
  git worktree add -B badges "$WT" refs/remotes/origin/badges
else
  git worktree add --detach "$WT"
  (
    cd "$WT"
    git checkout --orphan badges
    git rm -rf --quiet . 2>/dev/null || true
    find . -mindepth 1 -maxdepth 1 ! -name '.git' -exec rm -rf {} +
  )
fi

copied=0
for src in "$@"; do
  if [ -f "$src" ]; then
    cp -f "$src" "$WT/$(basename "$src")"
    copied=$((copied + 1))
  fi
done

if [ "$copied" -eq 0 ]; then
  echo "No badge files found to publish."
  exit 0
fi

AUTHOR_HOST=$(echo "${GITHUB_SERVER_URL:-forgejo.local}" | sed -e 's|^https\?://||')
git -C "$WT" config user.name "${GITHUB_ACTOR:-forgejo-actions}"
git -C "$WT" config user.email "${GITHUB_ACTOR:-forgejo-actions}@users.noreply.${AUTHOR_HOST}"

git -C "$WT" add -A
if git -C "$WT" diff --cached --quiet; then
  echo "No badge changes to publish."
  exit 0
fi

git -C "$WT" commit -m "$COMMIT_MSG"

# Retry push with rebase in case parallel jobs (test & security) finish together.
for attempt in 1 2 3; do
  if git -C "$WT" push origin badges; then
    exit 0
  fi
  echo "Push attempt $attempt failed, rebasing onto origin/badges..."
  git -C "$WT" pull --rebase origin badges || true
done

echo "Failed to push to badges branch after 3 attempts." >&2
exit 1

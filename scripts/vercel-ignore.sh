#!/bin/sh
# Vercel Ignored Build Step for VibePeep (Outza).
#
# Skip the build ONLY when every file changed since the baseline commit is
# documentation or repo meta that cannot affect the built site:
#   - docs/**            programme documentation (incl. images/demo/qa assets)
#   - *.md anywhere      README/AGENTS/STYLE_GUIDE and nested notes
#                        (except public/** and app/** - see below)
#   - .github/**         GitHub Actions / dependabot config (CI only)
#   - .gitignore
# Anything else - app code, config, dependencies, prisma, public assets,
# this script itself - builds. When in doubt, build.
#
#   exit 0 = skip the build    exit 1 = build
#
# Baseline: VERCEL_GIT_PREVIOUS_SHA (last successful deployment of this
# branch) when it is set, well-formed and an ancestor of HEAD - it covers
# multi-commit pushes. If it is set but unusable, build rather than guess.
# Otherwise fall back to HEAD^ (the programme merges one squashed commit
# per PR, so HEAD^..HEAD is the whole change).

IGNORABLE='^(\.github/.*|docs/.*|\.gitignore|.*\.md)$'

BASE=""
if [ -n "${VERCEL_GIT_PREVIOUS_SHA:-}" ]; then
  case "${VERCEL_GIT_PREVIOUS_SHA}" in
    *[!0-9a-fA-F]*) exit 1 ;;
  esac
  if git cat-file -e "${VERCEL_GIT_PREVIOUS_SHA}^{commit}" 2>/dev/null \
     && git merge-base --is-ancestor "${VERCEL_GIT_PREVIOUS_SHA}" HEAD 2>/dev/null; then
    BASE="${VERCEL_GIT_PREVIOUS_SHA}"
  else
    exit 1
  fi
elif git rev-parse -q --verify "HEAD^" >/dev/null 2>&1; then
  BASE="HEAD^"
else
  exit 1
fi

CHANGED=$(git diff --no-renames --name-only "$BASE" HEAD 2>/dev/null) || exit 1
[ -n "$CHANGED" ] || exit 1

# A .md under public/ is a served static asset (public/local/CREDITS.md,
# public/local-tiles/CREDITS.md) and one under app/ could be a route or
# build input, so those always build even though *.md is ignorable
# elsewhere. No tracked .md is imported or parsed at build time (no
# .mdx, no content tree); when in doubt, build.
printf '%s\n' "$CHANGED" | grep -Eq '^(public|app)/.*\.md$' && exit 1

FILTERED=$(printf '%s\n' "$CHANGED" | grep -Ev "$IGNORABLE" || true)
[ -n "$FILTERED" ] && exit 1
exit 0

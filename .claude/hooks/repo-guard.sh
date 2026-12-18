#!/bin/bash
# Repo-wide PreToolUse hook for Bash (.claude/settings.json), for every session
# and every agent. The deny rules in settings.json match a command only in its
# plain form; this catches the variants (git -C dir commit, env git push,
# /usr/local/bin/cardano-cli, bash -c '…'). Exit 2 blocks and tells Claude why.
block() { echo "Blocked by .claude/hooks/repo-guard.sh: $1" >&2; exit 2; }
# Fail closed: a hook that cannot check, blocks.
source "${0%/*}/command-of.sh" 2>/dev/null && command -v grep >/dev/null 2>&1 || block "the hook cannot run its checks (command-of.sh or grep missing)."
cmd=$(command_of)

grep -Eq '(^|[^[:alnum:]_-])git([[:space:]]+[^|;&]*)?[[:space:]](commit|push)([^[:alnum:]_-]|$)' <<<"$cmd" \
  && block "only Matías commits and pushes. Propose a commit message instead."
grep -Eq 'cardano-cli' <<<"$cmd" \
  && block "no cardano-cli here: a person builds, signs and submits transactions."
grep -Eq '(02-offline-sign|03-online-submit)' <<<"$cmd" \
  && block "signing and submitting scripts are run by Matías, by hand."
grep -Eq '(\.alma/|\.skey|(^|[/[:space:]])\.keys/|(^|[/[:space:]"'\''])\.env([[:space:]"'\'';|&]|$))' <<<"$cmd" \
  && block "keys and secrets (.env, .alma/, *.skey, .keys/) are not read from a session."
exit 0

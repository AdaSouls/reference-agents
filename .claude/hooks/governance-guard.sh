#!/bin/bash
# PreToolUse hook of the governance agent only (.claude/agents/governance.md),
# on top of repo-guard.sh. The agent runs the analyst and reads; it does not
# change the repository, install anything, fetch from the web itself or run
# arbitrary shells (anchors and actions are untrusted data).
block() { echo "Blocked by .claude/hooks/governance-guard.sh: $1" >&2; exit 2; }
# Fail closed: a hook that cannot check, blocks.
source "${0%/*}/command-of.sh" 2>/dev/null && command -v grep >/dev/null 2>&1 || block "the hook cannot run its checks (command-of.sh or grep missing)."
cmd=$(command_of)
# Redirects that write nothing (>/dev/null, 2>&1) are fine; any other > is a file write.
cmd_writes=$(sed -E 's#[0-9]*>>?[[:space:]]*/dev/null##g; s#[0-9]*>&[0-9-]##g' <<<"$cmd")

grep -Eq '(^|[^[:alnum:]_-])git([[:space:]]+[^|;&]*)?[[:space:]](add|rm|mv|reset|restore|checkout|switch|stash|rebase|merge|cherry-pick|revert|tag|clean|apply|am|branch|config|remote|fetch|pull|clone|init)([^[:alnum:]_-]|$)' <<<"$cmd" \
  && block "the governance agent only reads git (status, diff, log, show)."
grep -Eq '(^|[^[:alnum:]_-])(curl|wget|nc|ssh|scp)([^[:alnum:]_-]|$)' <<<"$cmd" \
  && block "the governance agent reaches the network only through the analyst (npm start -- …)."
grep -Eq '(^|[^[:alnum:]_-])(npx|pnpm|yarn)([^[:alnum:]_-]|$)|(^|[^[:alnum:]_-])npm[[:space:]]+(i|install|ci|uninstall|update|exec|publish|link|run)([^[:alnum:]_-]|$)' <<<"$cmd" \
  && block "the governance agent does not install or run packages; use npm start -- <command>."
grep -Eq '(^|[^[:alnum:]_-])(rm|mv|cp|dd|chmod|chown|tee|sed[[:space:]]+-i|eval|exec|source[[:space:]]+[^~]|sh[[:space:]]+-c|bash[[:space:]]+-c|zsh[[:space:]]+-c|python3?|perl|ruby)([^[:alnum:]_-]|$)' <<<"$cmd" \
  && block "the governance agent does not write files or run interpreters; the analyst writes its own outputs."
grep -Eq '>' <<<"$cmd_writes" \
  && block "the governance agent does not write files or run interpreters; the analyst writes its own outputs."
exit 0

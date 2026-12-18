# Sourced by the hooks: prints the Bash command of the PreToolUse JSON on stdin.
# Without python3 it prints the whole JSON, which can only block more, never less.
command_of() {
  local input
  input=$(cat)
  if command -v python3 >/dev/null 2>&1; then
    printf '%s' "$input" | python3 -I -c 'import json,sys; print(json.load(sys.stdin).get("tool_input",{}).get("command",""))' 2>/dev/null && return
  fi
  printf '%s' "$input"
}

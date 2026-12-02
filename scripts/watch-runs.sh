#!/bin/zsh
# Watch the live benchmark runs in Claude Code's own interface. A view-only Claude Code window:
# its own profile (folder pre-trusted, no setup screens), the wa-runs viewer filling the window,
# and no model behind it, so nothing typed here is sent anywhere. Ctrl-C twice to quit.
EV="$HOME/Library/Application Support/whatsapp-code-evals"
PROFILE="$EV/scratch/watch-profile"; HERE="$EV/scratch/watch"
mkdir -p "$PROFILE" "$HERE"
REAL=$(cd "$HERE" && pwd -P)
[[ -f "$PROFILE/.claude.json" ]] || printf '{"hasCompletedOnboarding":true,"projects":{"%s":{"hasTrustDialogAccepted":true,"hasCompletedProjectOnboarding":true}}}\n' "$REAL" > "$PROFILE/.claude.json"
cd "$HERE"
unset CLAUDECODE CLAUDE_CODE_CHILD_SESSION CLAUDE_CODE_SESSION_ID CLAUDE_CODE_ENTRYPOINT ANTHROPIC_API_KEY
export CLAUDE_CONFIG_DIR="$PROFILE" ANTHROPIC_BASE_URL=http://127.0.0.1:9 ANTHROPIC_AUTH_TOKEN=view-only \
  ANTHROPIC_MODEL=meta-ai-whatsapp CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 WA_RUNS_FULL=1
exec claude --setting-sources '' --strict-mcp-config --mcp-config '{"mcpServers":{}}' --plugin-dir "$EV/source/tools/wa-runs"

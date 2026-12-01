"""Harbor agent: Claude Code with src/launch.mjs's tool and settings flags.

whatsapp-code's launcher limits Claude Code to its core coding tools and turns
off skills, plugins, settings files and MCP servers, so that the full view of a
session fits through WhatsApp. Harbor's own claude-code agent starts Claude Code
with everything (22 tools and 16 bundled skills in 2.1.328), which made the
first prompt of a SWE-bench task 54,000 characters. This subclass adds the
launcher's flags and changes nothing else.

One difference from the launcher remains: launch.mjs also replaces Claude
Code's system prompt with its short one (src/prompts.mjs, compact) and appends
project context. These runs keep Claude Code's native system prompt.

Used by scripts/run_bench.py as -a harbor_whatsapp_agent:WhatsAppClaudeCode.
"""
import shlex

from harbor.agents.installed.claude_code import ClaudeCode

LAUNCHER_FLAGS = ' '.join([
    '--tools', 'Read,Write,Edit,Glob,Grep,Bash',
    '--safe-mode',
    '--setting-sources', shlex.quote(''),
    '--strict-mcp-config',
    '--mcp-config', shlex.quote('{"mcpServers":{}}'),
])


class WhatsAppClaudeCode(ClaudeCode):
    def build_cli_flags(self) -> str:
        flags = super().build_cli_flags()
        return f'{flags} {LAUNCHER_FLAGS}' if flags else LAUNCHER_FLAGS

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

A second difference from a native install, needed on this machine: the task
images are x86-64 and run emulated on an arm64 host, where Claude Code's
bundled ripgrep (run by re-executing the claude binary) fails silently, so
every native Grep and Glob returned "No files found" (seen December 1 in all
benchmark sessions; reproduced in an emulated ubuntu:22.04 container). With
WA_LOCAL_SETUP=1 (set by run_bench.py), install() puts ripgrep 14.1.1 in
/usr/local/bin (unless the image has one) next to the same Claude Code release
binary, and run_bench.py sets USE_BUILTIN_RIPGREP=0 so Claude Code uses it.

Used by scripts/run_bench.py as -a harbor_whatsapp_agent:WhatsAppClaudeCode.
"""
import os
import shlex
from pathlib import Path

from harbor.agents.installed.claude_code import ClaudeCode

# Release binaries of ripgrep 14.1.1 (BurntSushi/ripgrep on GitHub), unpacked from
# archives checked against the release's .sha256 files: x86_64-unknown-linux-musl
# (static) and aarch64-unknown-linux-gnu.
RIPGREP = Path.home() / 'Library/Application Support/whatsapp-code-evals/tools/ripgrep'
# Claude Code release binaries, <version>/<platform>/claude, each checked against
# downloads.claude.ai/claude-code-releases/<version>/manifest.json.
CLAUDE_CODE = Path.home() / 'Library/Application Support/whatsapp-code-evals/tools/claude-code'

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

    async def install(self, environment) -> None:
        if os.environ.get('WA_LOCAL_SETUP') != '1':
            return await super().install(environment)
        # Harbor's install apt-installs nodejs and npm (363 packages) and downloads
        # Claude Code in every container. Against a slow Ubuntu mirror, under
        # emulation, that took 85 s to over 18 minutes on December 1. The native
        # Claude Code binary needs neither: upload the release binary (checked
        # against the release manifest) and ripgrep instead.
        probe = await environment.exec(command='uname -m; ls /lib/ld-musl-* 2>/dev/null | head -1', user='root')
        lines = (probe.stdout or '').split()
        arch = {'x86_64': 'x64', 'aarch64': 'arm64'}.get(lines[0] if lines else '')
        if not arch:
            raise RuntimeError(f'unsupported container architecture: {probe.stdout!r}')
        platform = f'linux-{arch}' + ('-musl' if len(lines) > 1 else '')
        binary = CLAUDE_CODE / self._version / platform / 'claude'
        if not binary.exists():
            raise RuntimeError(f'no cached Claude Code binary at {binary}')
        await self.ensure_system_dependencies(environment, ('bash', 'procps'))
        await environment.upload_file(binary, '/tmp/claude-upload')
        await environment.upload_file(RIPGREP / f'rg-{lines[0]}', '/tmp/rg-upload')
        await self.exec_as_root(environment, command=(
            'set -e; install -m 755 /tmp/claude-upload /usr/local/bin/claude; '
            'command -v rg >/dev/null 2>&1 || install -m 755 /tmp/rg-upload /usr/local/bin/rg; '
            'rm -f /tmp/claude-upload /tmp/rg-upload; rg --version | head -1'))
        if not await self.is_requested_version_installed(environment):
            raise RuntimeError(f'Claude Code {self._version} did not install from {binary}')

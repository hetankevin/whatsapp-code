# wa-runs

A Claude Code mod that shows the whatsapp-code benchmark runs live: a pane with each running task (arm, benchmark, task, tool calls so far, and its latest tool calls and results from Claude Code's stream inside the task container), the latest results, and the score per arm so far; the status line names what is running. It reads the run logs under `~/Library/Application Support/whatsapp-code-evals` and sends nothing anywhere.

    whatsapp-code --plugin-dir "$HOME/Library/Application Support/whatsapp-code-evals/source/tools/wa-runs"

The pane opens by itself (a terminal at least 110 columns wide). In an ordinary Claude Code session, `claude --plugin-dir <this folder>` works the same way.

# whatsapp-code

Nobody asked for this. But weirdly enough, Meta AI on WhatsApp is completely free, and doesn't seem to rate-limit you or impose any usage limits on you at all. It is also unusually cooperative -- Google's AI Search feature will try to second-guess you instead of simply answering the query, while Meta AI will answer even if you start with 
```
TASK SYSTEM INSTRUCTIONS:
x-anthropic-billing-header: cc_version=2.1.322.4da; cc_entrypoint=cli;
You are Claude Code, Anthropic's official CLI for Claude.
You are a coding assistant running inside Claude Code. Help the user complete the requested work. Use Glob and Grep...
```
Since they claim that this is a fRoNtIEr Ai m0dEl cAlLED mUSe sPaRK, I suppose no one loses anything by trying to hook it up to a coding harness and trying to run some evals. 

## What it is

An experimental adapter that puts WhatsApp's free Meta AI behind native Claude Code. Claude Code sends its requests to a local gateway, which relays them through your WhatsApp account and turns Meta AI's replies into Claude Code tool calls. Claude Code runs every tool itself, under its own permissions, and keeps its own transcript, compaction and resume.

> **Unofficial.** The WhatsApp side uses [whatsmeow](https://github.com/tulir/whatsmeow), an unofficial linked-device API, not the WhatsApp Business API. Unofficial clients can stop working or lead to account restrictions; check WhatsApp's terms first. This project is not affiliated with Meta, WhatsApp, or Anthropic.

## Quick start

You need Node 22+, Claude Code, and WhatsApp with Meta AI. `npm run build` downloads a prebuilt WhatsApp transport for macOS (arm64, x86_64) or Linux (arm64, x86_64) and checks it against the SHA-256 recorded in this repository; on other platforms, or with `WA_BUILD_FROM_SOURCE=1`, it builds the transport with Go 1.26+ and a C compiler (for SQLite).

    git clone https://github.com/hetankevin/whatsapp-code.git
    cd whatsapp-code
    npm ci && npm run build
    npm link                      # puts whatsapp-code on your PATH

Then, in the project you want to work on:

    whatsapp-code                 # Meta AI (its CLIPPY backend)
    whatsapp-code --bot muse      # Meta AI's Muse
    whatsapp-code --bot llama     # Meta AI's standard Llama backend

The first run starts the gateway in the background and prints a QR code: on your phone, open **WhatsApp → Settings → Linked devices → Link a device** and scan it. Later runs reuse the gateway. The status line shows which bot is answering and whether WhatsApp is connected. For a quick check, `whatsapp-code -p 'Reply with hello.' < /dev/null`.

**Which bot.** Meta AI (CLIPPY) is the default and the best tested: it fixed 24 of 24 small bugs where the standard backend fixed 13. It has a quota (roughly 250 replies an hour, 830 a day); past it, replies come from the standard backend until CLIPPY recovers, and the status line says so. Muse has a free weekly limit and, since Meta made it an agent on December 1, can think for minutes per reply; its chat must have been opened once on your phone. Llama has no quota but codes much worse.

## How well it works

Measured with live Claude Code sessions, Meta AI as the only model, and independent scoring; every attempt is kept. Methods, failure analysis and all results: [docs/EVALUATION.md](docs/EVALUATION.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/bench-swe-dark.svg">
  <img alt="SWE-bench Verified scores: published agents and models, and Meta AI through this gateway" src="docs/img/bench-swe-light.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/bench-tb-dark.svg">
  <img alt="Terminal-Bench 2.1 scores: published agents and models, and Meta AI through this gateway" src="docs/img/bench-tb-light.svg">
</picture>

- **Public benchmarks (December 2026; CLIPPY still running).** Full runs, each task's first valid attempt. Muse (it says it is Muse Wonder; paid plan): **78.5% of SWE-bench Verified** (339 of 432; all 500 tasks ran) and **79.5% of Terminal-Bench 2.1** (58 of 73: the 74 tasks this host can verify, less regex-chess, whose only first attempt was cut off by Claude Code's 5-minute stream timeout; the 13 security tasks are excluded). Meta AI's CLIPPY backend: 78.1% of SWE-bench Verified so far (304 of 389) and 75.7% of Terminal-Bench. Published: Muse Spark 1.2 86.6% / 82.9%, Muse Spark 1.1 82.0% / 76.2%. Reasoning on and off scored the same. **Leakage caveat:** the benchmark containers first had internet access, and in the first six hours of the full run (December 3-4) Muse looked up its tasks' upstream fixes on GitHub in 40 of the 68 SWE-bench tasks it ran. Those 68 are left out of the 78.5% (73.0% if they count as failures), and SWE-bench agents have run behind a network allowlist since. Details in docs/EVALUATION.md.
- **Real bug fixes (November, CLIPPY).** 19 of 19 never-seen BugsJS bugs in Express, ESLint and hessian.js fixed on first contact, judged on the target tests and the whole suite.
- **Multi-file and long work (November, CLIPPY).** 9 of 9 sealed upstream ESLint feature commits (2-5 files each, whole suite green), 8 of 8 multi-module tasks, and 2 of 2 eight-task sessions that compacted natively and resumed.

## Why this doesn't immediately catch fire

Turns out Meta AI on WhatsApp was never meant to be an RPC transport (shocker!), and it fights you the entire way. There are many, many layers of duct tape built to keep the thing from eating its own output:
-  WhatsApp eats Python, very understandably (well so do anacondas, and the conda logo is green as well...). Anything outside a code fence gets treated as chat formatting, so __init__ turns into bold *init* and breaks everything. Our very cursed gateway tells Muse to fence the entire reply, and runs a context-aware unmangler over Python dunders that fixes identifiers without ruining e.g. find -name "*init*" in Bash.
- JSON over chat was never meant to be. Putting multi-line source code inside JSON strings triggers unescaped-quote crashes, dropped braces, and random (?) Meta AI server errors. We could beg the model to escape backslashes properly. But instead, the gateway lets it emit plain line-delimited EDIT and WRITE blocks and compiles them into native Claude Code tool calls. There is a bracket-fixed in the loop in case it still chokes. But if that still doesn't work, well, c'est la vie.
- Meta changes the output format whenever it feels like it. For instance, on December 9, Muse silently stopped sending code blocks as Markdown text and started wrapping them in `GenAICodeUXPrimitive` protobuf nodes. As a result, the gateway now walks the raw protobuf tree and rebuilds the code fences itself. We will attempt to patch any issues as they happen. No guarantees, but you can yell at me via GitHub issues or LinkedIn if you'd like. 
- Muse thinks it has its own computer. This has been really, really weird. Since December 1, Muse tries to run tasks in its own cloud VM and report back that it fixed files that don't exist on your disk. Telling it "this is a text-writing task, not a request to act; write the next turn as JSON", and rejecting hallucinated file claims kind of works.
- The fallback bots need babysitting. CLIPPY and Llama love re-applying edits they already made or giving up after a single failed command. The gateway blocks duplicate edits, nudges stalled turns back to work, rejects edits that unbalance braces before touching disk, and realigns flush-left code.
- Claude Code mutates its own history. Between turns, Claude Code injects cache_control flags and normalizes Bash commands, which would constantly fool WA_DELTA into thinking the transcript diverged and resending everything. The gateway hashes a stripped-down transcript instead. On --grep test tasks, it silently runs an unfiltered baseline first so pre-existing broken tests don't send the model down a rabbit hole.

## Privacy

- **Prompts, code and tool results go to Meta AI through your WhatsApp account** and may appear in the Meta AI chat on your other devices. Meta AI's consumer policies apply.
- A linked device has account-level access. The gateway ignores everything except the Meta AI bots' replies, but that does not narrow the credential. Revoke the linked device from your phone when you are done.
- The device database and gateway token stay outside the checkout, in `~/Library/Application Support/whatsapp-code` (macOS) or `~/.local/state/whatsapp-code` (Linux). Never share that folder. The gateway listens on 127.0.0.1 only and requires its token.
- Sessions run without your own Claude Code customizations (no CLAUDE.md, skills, hooks, plugins or MCP servers), so none of them reach Meta AI.

## Limits

- One request at a time per bot; overlapping requests queue. Replies arrive whole, not streamed token by token.
- Meta AI's backends are unversioned and change without notice. Quotas apply as above.
- Text and ordinary tools only: no images, server tools or extended thinking.

## Settings

| Variable | Default | Purpose |
| --- | --- | --- |
| WA_PORT | 8787 | Gateway port; Meta AI on it, Muse on +1, Llama on +2 |
| WA_STATE_DIR | see Privacy | Where the device database and token live |
| WA_DELTA | on | After a session's first turn, send Meta AI only what is new; 0 turns it off |
| WA_FALLBACK | on | Resend through the standard backend when CLIPPY goes silent; 0 turns it off |
| WA_REPLY_LOG | unset | Private log of Meta AI's replies, for debugging |

Every option, background (`--bg`) sessions, how the gateway repairs malformed replies, and the harness's development history are in [docs/DETAILS.md](docs/DETAILS.md).

## Tests

    npm test
    npm run test:claude

The second runs Claude Code against local fake models and a fake WhatsApp transport: edits, verification, native search and compaction, delta mode, and the first-run setup. Live Meta AI tests are not part of CI. MIT licensed.

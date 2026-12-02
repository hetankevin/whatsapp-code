# whatsapp-code

Nobody asked for this. But weirdly enough, Meta AI on WhatsApp is completely free, and doesn't seem to rate-limit you or impose any usage limits on you at all. It is also unusually cooperative -- Google's AI Search feature will try to second-guess you instead of simply answering the query, while Meta AI will answer even if you start with 
```
TASK SYSTEM INSTRUCTIONS:
x-anthropic-billing-header: cc_version=2.1.322.4da; cc_entrypoint=cli;
You are Claude Code, Anthropic's official CLI for Claude.
You are a coding assistant running inside Claude Code. Help the user complete the requested work. Use Glob and Grep...
```
Since they claim that this is a fRoNtIEr Ai m0dEl cAlLED mUSe sPaRK, I suppose no one loses anything by trying to hook it up to a coding harness and trying to run some evals. 

## Description

An experimental adapter that uses WhatsApp's consumer Meta AI as the model behind Claude Code.

Claude Code sends Anthropic Messages requests to a local gateway. The gateway sends the request through WhatsApp, returns Meta AI's text answers or validates its structured tool calls. Claude Code executes tools under its own permission rules.

**Status:** usable for ordinary Claude Code coding sessions on Meta AI's CLIPPY backend, within its daily quota (about 830 replies per account per rolling 24 hours; a repository fix took a median of 8). Claude Code stays native throughout: it runs every tool under its own permissions and owns the transcript, compaction, and resume. In the November 2026 live evaluation ([docs/EVALUATION.md](docs/EVALUATION.md)) revision Z5 repaired 19 of 19 never-seen bugs on first contact in two pre-registered sealed groups (10 in ESLint; 9 across Express, hessian.js and ESLint; an earlier revision: 8 of 10), passed all 7 repository dev cases, passed 8 of 8 attempts at wider work (multi-module features and a refactor in JavaScript, fixes and a feature in Python), implemented real upstream ESLint feature commits (2-5 files each, in the full repository, judged against the whole suite) in 5 of 8 attempts on the first set and 9 of 9 on a sealed set of six more with the current revision, fixed 24 of 24 small realistic bugs (13 of 24 on Meta AI's standard backend), and finished long sessions that compacted natively and resumed. The current revision, Z12, adds turn-handling fixes on top of Z5 (Z7, adopted by a pre-registered matched comparison) and a repair for a new CLIPPY habit of answering on the first reply that the file tools are unavailable (dev cases and wider tasks 11 of 11 on Z12). Meta AI's backends are not versioned and can change without notice; past the quota, sessions continue on the much weaker standard backend. 104 unit tests and five Claude Code smoke paths pass. Since December 1 the current revision is Z13 (main): after a filtered test pass it runs the unfiltered test files itself, which fixed the neighbouring-test trap (Express 23: 2 of 2 against 0 of 2 on Z12). Meta AI's Muse bot works through the gateway, and an optional delta mode (`WA_DELTA=1`) sends Meta AI only what is new after the first turn of a session (in a matched comparison on Muse: 25 of 26 in both modes, 4.6 times less text sent, sessions about 25 percent faster).

The transport uses [whatsmeow](https://github.com/tulir/whatsmeow), an **unofficial linked-device API**, not the WhatsApp Business API. Unofficial clients can stop working or lead to account restrictions. Check WhatsApp's current terms before using it. This project is not affiliated with Meta, WhatsApp, or Anthropic.

## Evaluation results

All results come from live Claude Code sessions with Meta AI as the only model. Claude Code runs every tool natively. An independent scorer applies the session's diff to a fresh checkout. A pass requires all of the following: the target tests pass, the whole suite has no new failure, no test file is edited, and Claude Code ran the test after its last edit. "Sealed" means the cases were chosen by a fixed rule and never seen while the gateway was built; those numbers are first contact. Every attempt is listed in [docs/ATTEMPTS.md](docs/ATTEMPTS.md); methods and failure analysis are in [docs/EVALUATION.md](docs/EVALUATION.md).

### SWE-bench Verified and Terminal-Bench 2.1 (in progress)

Native Claude Code 2.1.328 runs inside each benchmark's own task container through harbor, with Meta AI in WhatsApp as its only model. The other bars are published results with their own harnesses on the full benchmarks; sources are in [docs/PUBLISHED.md](docs/PUBLISHED.md). These numbers are interim. Blocks are still running, and the plan pre-registers reruns on newer gateway revisions: a rerun replaces the earlier attempt on the same tasks, and every attempt is kept in `evals/bench-results.jsonl`.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/bench-tb-dark.svg">
  <img alt="Terminal-Bench 2.1 scores: published agents and models, Meta AI's Muse agent and Meta AI Llama through this gateway" src="docs/img/bench-tb-light.svg">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/img/bench-swe-dark.svg">
  <img alt="SWE-bench Verified scores: published agents and models, Meta AI's Muse and Meta AI Llama through this gateway" src="docs/img/bench-swe-light.svg">
</picture>

- **Subsets.** SWE-bench Verified uses a fixed 50-task selection; tasks whose agent setup failed before the model was called are not counted. Terminal-Bench 2.1 has run 30 of its 76 tasks after 13 security tasks were excluded. Each task keeps its own time limit.
- **Arms.**
  - *Meta AI Llama* is Meta AI's standard backend (LLAMA_PROD).
  - *Muse* is Meta AI's Muse bot. Meta turned Muse into an agent on December 1, so results before and after the change are separate arms.
  - Meta AI's CLIPPY backend has not run on these benchmarks yet.
- **Where it stands.**
  - Muse before the change solved 40 of 49 SWE-bench Verified tasks (82%), level with Meta's published 82.0% for Muse Spark 1.1.
  - On Terminal-Bench, 11 of the Muse agent's 15 failures ended on gateway errors that later revisions fix; those blocks are being rerun.
  - Meta AI Llama has solved none of its SWE-bench tasks. About half of its sessions end on the first reply, with prose about the issue instead of a tool call. Details are in [docs/EVALUATION.md](docs/EVALUATION.md#public-benchmarks-swe-bench-verified-and-terminal-bench-21-december-1-in-progress).

| Benchmark | What it tests | Result | Revision |
|---|---|---|---|
| **BugsJS, sealed bugs** | Real bug fixes in the Express, ESLint and hessian.js repositories (some across two files), judged on the target tests and the whole suite | **10/10** ESLint; **9/9** across three projects; 8/10 ESLint and hessian.js; 5/7 Express | Z5; Z5; Z2; S |
| **Upstream ESLint feature commits, sealed** | Implementing six real feature commits (2-5 files each) in the full repository, whole suite kept green | **9/9** (first contact 4/6; Z12 fixed both failures) | Z12 |
| Upstream ESLint feature commits, first set | Four harder commits (3-5 files each), two attempts each | 5/8 | Z5 and Z7 |
| **Multi-module tasks** | A JavaScript feature across four modules, a refactor into a shared module, Python fixes across modules, a Python feature across three modules; held-out judges | **8/8**; 4/4 again on later revisions | Z5; Z7, Z12 |
| **Long horizon** | Eight tasks handed over one per turn in one native session (a `--resume` each turn), held-out judge per task; earlier runs compacted natively once and finished | **2/2** (all eight judges each time); 2/2 on Z4 | Z12 |
| Six modules in one session, or one module per turn | One long task with a `--resume` follow-up, or six hand-offs | 2/2; 2/2 | Z12 |
| Neighbouring-test traps | A patch that passes the filtered target command but must not break nearby tests (router, flags, Express 23, ESLint 10, Express 17, two feature commits) | Z12 6/8 so far; candidate Z13 12/12 (comparison in progress) | Z12, Z13 |
| BugsJS dev cases | The regression set used while building the gateway | 7/7 | Z12 |
| Small realistic bug fixes | Six tasks, four rounds, matched against Meta AI's standard backend with the same gateway | **24/24** (standard backend 13/24) | CLIPPY vs LLAMA_PROD |
| Same gateway on the standard backend | BugsJS before the gateway reached CLIPPY | 1/138 dev; 0/21 held out | G-O |
| Meta AI's think-hard mode | A-B-B-A on Express 23, ESLint 12, ESLint 17 | 2/6 against 5/6 without it; left off | Z5 |
| Muse bot, first trial | Four dev cases; unsealed | 4/4 after two fixes (2/4 before) | branch `muse` |
| Plain Q&A; concurrency and cancellation | General and repository questions; three sessions at once, Ctrl-C while queued and mid-reply | 6/6; 17/17 | Z5 |

These are not SWE-bench or Terminal-Bench numbers. BugsJS is a published benchmark of real JavaScript bugs; the other tasks were built for this evaluation and are described in the report.

## Setup

You need Node 22+, Claude Code on PATH, and WhatsApp with Meta AI. Building the WhatsApp transport also needs Go 1.26+ and a C compiler (for SQLite); Go is not preinstalled on macOS, so install it or set GO_BINARY to a downloaded toolchain. Tested on macOS arm64 with Claude Code 2.1.322 through 2.1.328, Node 22.23.2 and Go 1.26.11.

    git clone https://github.com/hetankevin/whatsapp-code.git
    cd whatsapp-code
    npm ci && npm run build
    npm link                 # puts the whatsapp-code command on your PATH

Then, from the project you want to work on:

    whatsapp-code                 # Meta AI (its CLIPPY backend)
    whatsapp-code --bot muse      # Meta AI's Muse
    whatsapp-code --bot llama     # Meta AI's standard Llama backend

The first run starts the gateway in the background and prints a QR code. On your phone, open **WhatsApp → Settings → Linked devices → Link a device** and scan it. Later runs reuse the running gateway (its log is in the state directory). The status line at the bottom of Claude Code shows which bot is answering and whether WhatsApp is connected. To run the gateway in a terminal of your own instead, use `npm start` there first.

Which bot to use:

- **Meta AI (CLIPPY)**, the default: the strongest on small repository fixes in this evaluation (24 of 24 against 13 of 24 on the standard backend). It has an hourly and daily quota (roughly 250 replies an hour, about 830 a day); past it, replies come from the standard backend until CLIPPY answers again, and the status line says so.
- **Muse**: solved 40 of 49 SWE-bench Verified tasks before Meta made it an agent on December 1; as an agent it can think for minutes per reply. It has a free weekly limit (ask it in WhatsApp how much is left). It needs its chat to have been opened once on your phone.
- **Llama**: no quota, but much weaker at coding.

For a first check, or in scripts:

    whatsapp-code -p 'Reply with hello.' < /dev/null

To start an attachable Claude Code session in a trusted project, pass an initial task with `--bg`:

    whatsapp-code --bg -- 'Run the test suite.'
    claude attach <session-id>

Use the session ID printed by the launcher. Claude Code manages the background session and terminal interface. Claude Code only lets background sessions edit inside a git worktree, so in a git checkout the launcher adds `--worktree` and links an existing root `node_modules` into it through Claude Code's `worktree.symlinkDirectories` setting. Changes land under `.claude/worktrees/<name>`; review and merge them from there. Set WA_BG_WORKTREE=0 to disable this.

In scripts, `-p` waits about three seconds for piped stdin; pass `< /dev/null` when there is none. Claude Code prints an `unrecognized_model` notice for `meta-ai-whatsapp`; it is harmless.

The launcher uses a compact coding prompt, disables Claude Code session recaps for that launch, and requests the Read, Write, Edit, Glob, Grep, and Bash tools. Claude Code selects which tools appear in the request. The session runs without your own Claude Code customizations: no settings files (so no hooks, plugins or permission rules), no MCP servers, no skills or custom commands, and no CLAUDE.md or auto memory, so none of them reach Meta AI. The fixed-file verification modes use bare mode. The launcher supplies the actual working directory, a root file listing, and root AGENTS.md/CLAUDE.md contents to Meta AI; it does not read unrelated file contents. Global Claude Code settings are not changed. Interactive tool permissions remain with Claude Code; the adapter never executes commands itself.

## Data and access

**Prompts, code, and tool results are sent to Meta AI through your WhatsApp account**, and may appear in the Meta AI chat on other devices. Consumer Meta AI's policies apply. Do not assume ordinary person-to-person WhatsApp privacy protections apply to data sent to Meta AI.

WhatsApp grants a paired device account-level access. This implementation disables history downloads and ignores messages except replies from the selected Meta AI bot. That filter does not narrow the underlying credential's permissions.

The device database, gateway token, and pairing page stay in local application storage, outside the checkout: ~/Library/Application Support/whatsapp-code on macOS, or $XDG_STATE_HOME/whatsapp-code (default ~/.local/state/whatsapp-code) on Linux, with restrictive filesystem permissions. Never share that directory. Revoke the linked device from your phone when finished. The gateway listens on 127.0.0.1, requires its local token, and rejects browser-origin API requests. Do not expose it publicly.

## Limits

- The gateway sends one request to WhatsApp at a time and queues overlapping requests in arrival order. Streaming requests receive keepalives while they wait.
- The normal launcher uses Claude Code's native compaction. It defaults to a 50,000-token client window and a 2,048-token output setting; smaller windows compact again within a few reads after each compaction and stop. The gateway reports the size of Claude Code's whole transcript as usage, so Claude Code compacts on its own accounting, and sends the compaction request to Meta AI as text. Each WhatsApp prompt has a 60,000-character cap: for longer transcripts (compaction requests included) the gateway leaves out re-attached file contents and then the oldest tool outputs from the WhatsApp view only, with a note, and shortens one huge search or command output if needed.
- Recognized Claude Code background notification checks fall back to Claude Code’s local status heuristic. The gateway keeps those requests out of WhatsApp.
- Existing Meta AI chat history is not reset or deleted. Prompt instructions cannot guarantee isolation from Meta AI's existing memory.
- Text and ordinary client tools only. Unsupported media, server tools, extended thinking, and structured-output API settings are rejected.
- For coding requests with Read and Edit, Meta AI can reply with `FILE: path` followed by the original lines and the replacement lines as two code blocks; the gateway finds the original in the current Read output ignoring whitespace (it must match once) and sends Claude Code a native Edit with the file's exact text. Meta AI can also send literal source in a standalone EDIT frame with a short handle from the current Read snapshot and an inclusive line range. The matching WhatsApp turn supplies the request identity. Explicit INDENT frames remain supported. The gateway builds the exact match from the Read result and sends a regular Edit to Claude Code. In later WhatsApp prompts, that edit is shown as changed lines with the linked tool result. A fresh Read is required after a file mutation or shell command. The gateway matches the WhatsApp reply to its outbound turn and validates tool arguments before returning them to Claude Code. An explicit request ID must match.
- Meta AI's tool replies are often malformed. The gateway recovers specific observed shapes on the matched WhatsApp turn (missing closing brackets, repeated END lines, a code block glued inside an edit frame, bare tool arrays, JSON line edits) and still validates every call against the native tool schema and current Read snapshot.
- In the default coding mode, a line edit's changed lines become a fresh numbered excerpt with a new read_id, so the next edit needs no extra Read. Shell commands keep earlier excerpts; native Edit still checks the exact text. An edit of lines outside the current excerpt becomes a native Read of those lines first. Targeted Reads shorter than 40 lines are widened to 40 and Reads are capped at 400 lines, to keep the WhatsApp prompt under its limit and avoid compaction thrash.
- Flush-left replacement lines get their indentation back in brace languages (unchanged lines keep their original indentation; new lines follow brace depth). Indentation-sensitive files and anything with template literals are left as sent. A line edit that changes bracket balance gets one repair request first.
- If a turn ends in text after a failed command or after an untested edit, the model gets one reminder; a second text reply is accepted as final.
- Replies are buffered, then emitted as Anthropic SSE events. This is not native token streaming.
- Token counts are character-based estimates, not tokenizer or billing data.
- No model-version pinning, sampling controls, or enforceable output-token limit.
- A malformed reply, an explicit stale request ID, or an immediate repeat of a failed standalone test gets at most one repair request. A stale ID triggers a fresh copy of the current prompt and the stale content is discarded. For test retries, the repair includes the failing output. The guard uses the tool history and clears after a new user turn or a potentially mutating tool. No tool executes before the repaired reply passes validation. Unknown tools are rejected. An explicit Meta AI generation failure gets one resend with a new message ID and the original request deadline. Network failures and cancellations end the request.
- Known rich text/code fields are decoded. New binary formats or WhatsApp protocol changes may require updates.
- Discovery chooses a known Meta AI bot returned by the account, preferring Muse. Retired phone-number discovery results map to the current Meta AI bot address. Different bot addresses/surfaces need not use the same model.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| WA_PORT | 8787 | Base loopback port; set on server and launcher. With no bot configured the gateway serves Meta AI on it, Muse one port up and Meta AI's Llama backend two up; `whatsapp-code --bot clippy\|muse\|llama` picks one |
| WA_STATE_DIR | local application storage | Private runtime directory; set on server and launcher |
| WA_BOT_JID | unset | Serve one bot only (a known Meta AI address) instead of all three; set on server |
| WA_SNAPSHOT_CONTEXT | off | Set to 1 on the server to try single-file snapshot context |
| WA_EDIT_FILE | unset | Single file to edit with automatic Node test runs. Set on the launcher. |
| WA_EDIT_FILES | unset | JSON array of up to eight existing file paths for automatic verification. Set on the launcher. |
| WA_TEST_COMMAND | node --test in fixed-file mode | Run the exact command after each successful edit. Fixed-file mode also runs it before editing. In discovery mode, a successful search or read triggers a baseline test if the model has yet to run it. Claude Code applies its Bash permissions. |
| WA_EDIT_RANGES | unset | JSON array in edit target order. Use a one-based [offset, limit] pair to read a fixed excerpt or null to read the whole file. |
| WA_BG_WORKTREE | on | Set to 0 on the launcher to keep `--bg` sessions out of a native worktree |
| WA_BOT_CAPS | RICH_RESPONSE_UR_REASONING | Client capabilities declared to Meta AI on each message. The default routes replies to Meta AI's CLIPPY backend, which coded much better in the evaluation. Set to none for the older LLAMA_PROD backend. Set on the server. |
| WA_FALLBACK | on | Meta AI's default (CLIPPY) backend can stop answering for a while after heavy use. When a prompt gets no reply event for 60 s, the server resends it through the standard backend and stays there for 20 minutes, doubling up to 4 hours while the silences continue (a heavy day can exhaust it for hours); the launcher warns when a session starts on the standard backend, and /health shows which backend is in use. Set to 0 on the server to disable. |
| WA_BOT_MODE | unset | Set to think_hard on the server to request Meta AI's think-hard mode (experimental; see the evaluation notes) |
| WA_DELTA | on | Set to 0 on the server to turn it off. After a session's first turn, send Meta AI only what is new (its last reply as recorded, the new tool results, current read IDs and test state), relying on the bot chat's own memory. Falls back to the full view whenever the transcript no longer extends what the chat has seen. |
| WA_REPLY_LOG | unset | Absolute path on the server for a private, owner-only log of Meta AI replies and reply metadata. Contains source and prompts; keep it local. |
| GO_BINARY | go | Compiler for npm run build |

### The reasoning capability (how the gateway reaches CLIPPY)

Every WhatsApp message to a Meta AI bot can carry bot metadata (`MessageContextInfo.botMetadata`). One part of it, `capabilityMetadata`, lists what the client can display. The transport declares one capability on every message, `RICH_RESPONSE_UR_REASONING` (an enum value of `BotCapabilityMetadata.BotCapabilityType` in whatsmeow's `waAICommon` protobufs). With that capability declared, Meta AI answers from a backend that its reply metadata labels `CLIPPY`. Without it, the backend is labelled `LLAMA_PROD`. On the same gateway and tasks, CLIPPY passed 24 of 24 small realistic bug fixes against LLAMA_PROD's 13 of 24, and BugsJS repository repair went from about 1 percent to most cases (see the charts above).

- **Setting it.** `WA_BOT_CAPS` on the server takes a comma-separated list of capability names; unknown names are ignored. The default is `RICH_RESPONSE_UR_REASONING`. Use `none` to declare nothing and get LLAMA_PROD. The gateway's silence fallback (`WA_FALLBACK`) uses the same switch: when CLIPPY sends nothing for 60 s, the prompt is resent with no capabilities.
- **Seeing which backend answered.** `WA_REPLY_LOG` records each reply's bot metadata, including the backend label, model metadata and the server-side tools CLIPPY ran. `/health` shows whether the server is currently on the fallback.
- **Think-hard is a different field.** `WA_BOT_MODE=think_hard` sets `botModeSelectionMetadata` to `THINK_HARD_MODE`. On top of CLIPPY it scored 2 of 6 against 5 of 6 without it, so it stays off.
- **Muse ignores it.** whatsmeow clears the capability list when it encrypts a message for the Muse bot, so Muse never sees this flag. Muse's replies carry no backend label.
- **Unofficial and unversioned.** Neither the capability name nor the backend labels are documented by Meta. They come from whatsmeow's protobuf definitions and from observed reply metadata. Meta can change either at any time.

Supported explicit bot addresses are defined by whatsmeow: 1807055946647697@bot (Muse), 867051314767696@bot (Meta AI), and 13135550002@s.whatsapp.net (legacy). An override does not establish account eligibility.

The live test used 867051314767696@bot. The legacy phone address failed, and Muse required encryption state that was not present on the newly linked device. If you see “no active WASA root secret,” this is missing Muse session state, not a Claude Code error. Do not assume that pairing alone makes Muse available. Opening the Muse chat once on the phone syncs that state to linked devices. The gateway reads Muse's reply format, matches its replies to requests, and works around WhatsApp's rewriting of `*` and `_` outside code (see docs/EVALUATION.md).

## Tests

    npm test
    npm run test:claude

The second command runs Claude Code in a temporary directory against a local fake model. It checks a model-directed edit, automatic verification across one and two files, and native Glob, Grep, and automatic compaction. It does not establish live Meta AI compatibility. CI tests the protocol and Go build; live account tests are excluded.

Dependencies are pinned in package-lock.json and transport/go.sum. Original code is MIT licensed; dependencies retain their licenses.

## References

- [Claude Code gateway protocol](https://code.claude.com/docs/en/llm-gateway-protocol)
- [Claude Code gateway configuration](https://code.claude.com/docs/en/llm-gateway-connect)
- [whatsmeow API](https://pkg.go.dev/go.mau.fi/whatsmeow)
- [Meta AI on WhatsApp](https://ai.meta.com/learn/ai-basics/how-to-use-meta-ai-on-whatsapp/)

Existing checkouts from the initial version used .state/. Stop the gateway and move that directory to the platform storage location above, or set WA_STATE_DIR to its absolute path on both server and launcher. Keep credentials outside synced project folders.

## Coding-harness development

Select a prompt with --harness-prompt compact, --harness-prompt coding, or --harness-prompt native. Compact is the initial bootstrap prompt; coding supplies fuller project-inspection, edit, test, and permission guidance; native uses Claude Code's own default prompt. All three receive project context and the WhatsApp JSON protocol. Native may exceed the gateway context limit.

For a single-file task, start the gateway with `WA_SNAPSHOT_CONTEXT=1 npm start` to try sending less context. Each primary WhatsApp prompt includes the latest task, at most one current numbered Read snapshot, the latest test failure, and the status of the most recent tools. Claude Code keeps the full transcript and still handles tools and permissions. A shell command or edit invalidates the snapshot, so a fresh Read may be needed. This mode omits other tool output and is intended for experiments on bounded tasks.

For a single-file Node task, set `WA_EDIT_FILE` on the launcher from the project root:

    WA_EDIT_FILE=csv.mjs node /path/to/whatsapp-code/src/launch.mjs -p 'Fix empty fields in parseCSV.'

The gateway asks Claude Code to run `node --test` and read that file before the first proposal and after every successful edit. Meta AI receives the task, numbered source, and latest failure, and supplies replacement source. The gateway ties it to the current file snapshot and Claude Code checks the old text before editing. Claude Code still applies its normal permissions. The harness stops when the project tests pass or after five edits with failing tests. To run the live CSV fixture in this mode:

    python3 scripts/eval_coding.py --verify-edits --prompts compact --tasks csv

For a task that spans files, set `WA_EDIT_FILES` to a JSON array:

    WA_EDIT_FILES='["book-store.mjs","discount.mjs"]' node /path/to/whatsapp-code/src/launch.mjs -p 'Fix basket pricing.'

Meta AI selects one of those files per proposal. Claude Code tests and rereads all selected files before the next proposal. The same five-edit budget applies to the whole task.

Run the two-task Exercism pilot with:

    python3 -B scripts/eval_exercism.py

The runner downloads canonical cases from a pinned revision of [Exercism's problem specifications](https://github.com/exercism/problem-specifications/tree/7b49ec415e9169cce4aa0206d2b51ce66d98b9aa). It supplies some cases during the edit loop and reserves the rest for scoring. Book Store uses a two-file adaptation, with a separate test for the discount helper. In the first live run, Alphametics passed all cases in 10.5 seconds. Book Store changed both files but passed only five of seven visible tests within the five-edit budget. Its greedy grouping missed cases where two groups of four cost less than groups of five and three. Results are stored in ignored `.work/coding-evals-exercism`.

The live development exercises run with:

    python3 scripts/eval_coding.py --prompts compact coding native

This sends prompts and disposable example code through your paired WhatsApp account. It tests a TTL cache fix and CSV parsing against visible and held-out checks. A pass requires changes confined to the implementation file and a successful test command after the last edit. The runner records how many translated line edits Claude Code executed successfully. Results and traces stay under ignored .work/coding-evals. These are small development exercises, not a general coding benchmark.

The first three-prompt comparison completed one of six runs. Compact passed the cache task, and all three prompts failed CSV. Follow-up runs on the two tasks also failed. The observed problems include malformed tool replies, edits that differ from the file's exact whitespace, and ending a turn after a failed test. The compact prompt remains the default. These runs are too small to rank the prompts reliably.

With EditLines, the compact prompt applied two cache changes successfully. The deadline boundary test still failed when a later model reply could not be decoded. The CSV run read the file and ran the tests but made no edit before hitting the same reply error. Both runs failed the end-to-end criteria. The line-range translation itself passed the local Claude Code integration test.

The short EDIT header and test recovery guard produced one pair that passed the original fixture checks. A separate review found that its CSV patch missed a standalone quoted empty field. In the final rerun, cache passed in 35.1 seconds with one translated edit and a successful test run. CSV failed in 34.6 seconds when a reply could not be decoded, before any edit applied. Explicit indentation remains available in the repair format. The fixture runs still show variable live reliability.

The CSV fixture now requires a standalone quoted empty field in the visible tests and two such rows in the held-out tests. The decoder recovered the captured EDIT frames with literal newlines and quotes inside malformed JSON. In the expanded live run, three edits applied, then the model sent a stale request ID. It did not pass both the quoted-empty and final-newline tests on the same patch. A separate retry with a row-state hint also failed.

In the first live snapshot-mode CSV run, all visible tests passed, including the standalone quoted empty field. The held-out suite failed because the patch dropped a delimiter-only row. A retry with explicit fence-free edits and better syntax-error feedback ended on an undecodable reply before editing. Neither run met the full pass criteria.

With automatic verification and source-only proposals, a live CSV run passed all six visible tests and the held-out checks in 20.7 seconds. The first edit passed the quoted-empty test and failed the delimiter-only test. The harness supplied the failure and fresh source, and the second edit passed. A separate probe found the generated parser dropped unquoted whitespace.

The next run added a visible regression for spaces in unquoted fields and kept the quoted-empty and delimiter-only tests. The same automatic verification harness passed all seven visible tests and the held-out suite in 20.0 seconds.

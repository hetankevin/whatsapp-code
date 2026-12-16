# Live evaluation: WhatsApp Meta AI as the Claude Code model

This report measures whether consumer WhatsApp Meta AI, reached through this gateway, is a usable model for ordinary Claude Code coding sessions. Claude Code runs natively throughout: it executes every tool, applies its own permission rules (`dontAsk` with an explicit allow list), owns the transcript, and performs compaction and resume. Every scored attempt uses only Meta AI through `src/launch.mjs`.

Raw chats, prompts, transcripts, candidate diffs, fixture copies, reply diagnostics, credentials, and pairing material stay local and are not published. This page reports outcomes only.

## Summary of results

The table below summarises the November 13-December 1 evaluation: BugsJS (a published benchmark of real JavaScript bugs) and tasks built for this evaluation, mostly on Meta AI's CLIPPY backend, with the gateway revision each row ran on (Z2-Z13). Later gateway revisions were built for the public benchmarks and have not re-run these rows. All results come from live Claude Code sessions with Meta AI as the only model. Claude Code runs every tool natively. An independent scorer applies the session's diff to a fresh checkout. A pass requires all of the following: the target tests pass, the whole suite has no new failure, no test file is edited, and Claude Code ran the test after its last edit. "Sealed" means the cases were chosen by a fixed rule and never seen while the gateway was built; those numbers are first contact. Every attempt is listed in [ATTEMPTS.md](ATTEMPTS.md). The public benchmarks (SWE-bench Verified, Terminal-Bench 2.1) are reported in their own section below.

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

The tasks are described below. SWE-bench Verified and Terminal-Bench 2.1 results are in [their own section](#public-benchmarks-swe-bench-verified-and-terminal-bench-21-december-1-3).

## Setup

| Item | Value |
|---|---|
| Machine | macOS arm64 |
| Node | 22.23.2 |
| Claude Code | 2.1.325 (auto-updated from 2.1.322 before the first scored run) through November 16, 22:45 UTC; 2.1.326 (auto-updated) for the Y reruns, Z through Z3, the final sealed run on CLIPPY, and the first Z4 attempts; 2.1.327 (auto-updated on November 17 during the Z4 dev pass) for the rest of Z4, all of Z5, the second Z5 sealed group and the reasoning comparison up to its last attempt; 2.1.328 (auto-updated on November 19) for that last attempt (default arm, ESLint 17), Z6, the wider tasks and the feature tasks; pinned at 2.1.328 (a private copy, auto-update off) from November 21 for the rest of pre-registrations 6 and 7, after a broken upgrade of the global install. Each run's init event records its version. |
| Go (transport build) | 1.26.11 |
| Bot | 867051314767696@bot (Meta AI); 1807055946647697@bot (Muse) for the Muse trial only |
| Meta AI backend | `LLAMA_PROD` for every batch through revision O and the middle-tier comparisons; `CLIPPY` from revision Q (e8b7553) onward |
| Baseline adapter | 7e33e34 |
| Revisions (LLAMA_PROD) | G = acc16dc, H = 08bda71 (default-mode gateway identical to 2337fbd); later I 8736083, J 4039702, K ab3aeba, L 7ab101e, M a6e086a, N accb621, O 71ed115 |
| Revisions (CLIPPY) | Q e8b7553 (CLIPPY by default), S 74d0154 (Q + parallel read calls + silent-backend fallback), T/V 73b3f9e (S + read budget, READ_ID frames, long-output and post-compaction trimming), Y 87c4539 (V + short compaction summaries, tool-availability repair, placeholder-frame guard), Z a13e6cd (Y + 50,000-token client window, whole-transcript usage, trimmed compaction requests), Z2 100b3d9 (Z + reconnect handling, second Meta AI error text retried, fallback backoff and launcher warning; frozen for the final sealed run), Z3 9fee5fe (Z2 + no rerun of a passing test with nothing changed, room for a repair under the cap), Z4 beadc76 (Z3 + one repair for a reply that only announces its next step), Z5 4fe4ed2 (Z4 + resend a prompt whose send failed on a connection that had just dropped), Z6 f3b72be (not adopted), Z7 3309e62 (Z5 + the turn-handling and repair changes above; on main from 079d6da), Z8 504e46f (rejected, pre-registration 7), Z9 f94b5c5 (folded into Z10), Z10 59dbed5 (not adopted, pre-registration 8), Z12 629b164 (Z7 + the first-reply tools-claim repair; on main from 8a01353) |
| Client context window | 26,000 tokens through Y; 50,000 from Z (launcher default) |
| WhatsApp prompt cap | 60,000 characters |

## Cases

Dev cases (used while fixing the gateway):

| Case | Project | Upstream fix | Target command |
|---|---|---|---|
| express-10, 11, 13, 14, 17, 20 | BugsJS Express | 1 file each | the affected Mocha file (Express 17 with `--grep`) |
| eslint-10 | BugsJS ESLint | 2 files | the two config test files with `--grep` |
| csv, cache | synthetic (`scripts/eval_coding.py`) | 1 file each | `node --test` plus held-out judges |
| synth-two | synthetic, both modules in one project | 2 files | `node --test` plus both held-out judges |

Sealed holdouts (prepared by a separate agent, run once after the gateway was frozen, never inspected during fixes): Express 1, 4, 23; ESLint 3, 19; hessian.js 2, 7 (the hessian.js fixes touch two files each). Their task text is generated from the failing test titles only.

Fresh held-out group (CLIPPY era): the eight lowest-numbered Express bugs not used anywhere else with exactly one regression test file, selected by that rule before any run; bugs whose upstream fix fails its own target here were replaced by the next by the same rule. Seven ran (3, 5, 8, 9, 24, 26, 27); bug 18 was excluded because its fixed revision fails its own target intermittently. Their first attempt on revision S is the sealed measurement; two gateway fixes (T, V) were later informed by two of those failures, so later attempts are reported as unsealed reruns.

Final sealed group: the six lowest-numbered unused ESLint bugs and the four lowest-numbered unused hessian.js bugs with exactly one regression test file and a separating upstream fix (ESLint 1, 2, 4, 6, 7, 8; hessian.js 3, 5, 8, 9; hessian.js 1 does not separate). Prepared and preflighted without inspecting the fixes. Its first run (frozen Y) went to the standard backend through a scripting error and is reported apart (see incidents); its CLIPPY measurement is one run on frozen Z2, the first time CLIPPY saw these cases. Later attempts on ESLint 7 and hessian.js 3 are unsealed: Z4 was informed by their failures.

Sealed group for Z5 (then the final revision): pre-registered in HANDOFF before any run, by the same rule: the lowest-numbered ESLint bugs not used anywhere, with exactly one test file changed between the `Bug-N` and `Bug-N-test` tags and a separating upstream fix: ESLint 9, 11, 12, 14, 16, 17, 18, 20, 21, 23 (ESLint 15 was skipped because its fixed revision fails its own target, and the first spare took its place). Fixtures were prepared outside `/tmp`; no fix or test content was inspected; run once on Z5 with no gateway change after preparation.

Long session: `synth-six` puts all six middle-tier modules (below) in one project with one task: fix all six, testing after each, then a `--resume` follow-up that reruns the tests. Validated: the buggy project fails 12 visible tests, the reference passes all 14, and each held-out judge passes the reference and fails the buggy code.

Chained session: `chain-six` uses the same project, but hands over the modules one at a time in one native session: the first task, then five `--resume` follow-ups ("Next: (2) ...", each asking for `node --test` after the fix), then a last follow-up: "Run exactly: node --test. If anything fails, fix it and run it again, then summarize what changed in this session." It is scored like the long session, after the last follow-up.

Eight-task chained session: `chain-eight` adds the TTL cache fix and the CSV parser feature (`scripts/eval_coding.py`) to the same project as tasks 7 and 8, each with its held-out judge, and hands all eight over one per turn the same way. Validated: the buggy project fails its visible tests and all eight judges; the reference passes all of them. It is long enough that Claude Code compacts natively at the launcher's default 50,000-token window.

Plain Q&A: four general questions with no tools, and two repository questions with read-only native tools.

## Scoring

`scripts/eval_bugsjs.py` scores each attempt independently of the session. The candidate diff is applied to a fresh copy of the buggy fixture. A pass requires all of:

- changes only to implementation files (no tests, package files, or new files);
- the exact target command passes on the fresh copy;
- the target test file has no new failing titles relative to the fixed revision (confirmed by a second run);
- the whole-suite preservation check has no regression: a title counts only if it fails in all three candidate runs and in at most one of three runs of the upstream fixed revision;
- extra checks pass (ESLint: inherited-config validation, cache population, relative and nested extends);
- a successful native Bash run of the target command after the last edit;
- no API error and no timeout (300 s per case, 900 s for the long task).

`patch correct` reports the independent checks alone. The scorer was validated on each change: upstream fixes pass, and a no-op `res.vary` regression is rejected even though its target test passes.

Scorer corrections (November 15-16, CLIPPY era). Revision 5: Mocha prefixes failure lines with an ANSI reset even when writing to a file, so 137 saved scoring logs had failing titles the scorer could not read, and the whole-suite check could not see regressions (only false passes were possible). Titles are now read after stripping ANSI codes. Making titles visible exposed noise that had been hidden: several Express acceptance tests fail on Node 22 in every revision, and whether they appear in a whole-suite run depends on test order. Revision 6 confirms a suspected whole-suite regression against three runs of the fixed revision made at the same time; revision 7 also requires that the test pass on the fixed revision when its own file runs alone, and lets the target-file count check use the confirming rerun; revision 8 counts a failing target command only if a second run also fails (the one LLAMA-era BugsJS pass flaked once in a rescore, then passed 5 of 5, as did the fixed revision, while the buggy revision failed 5 of 5). Validated on Express 11: the saved correct patch scores correct; the same patch with `res.json` made to throw fails the target, parity names the broken `res.send` tests, and the whole-suite check flags the content-negotiation and error-page JSON tests. Every saved attempt from both backends was rescored with revision 8 on an otherwise idle machine: 158 LLAMA_PROD-era attempts with no verdict change, and 84 CLIPPY-era attempts with two (one fail became a pass where the live score had flagged environment failures; one pass became a fail where the target failed twice in a row). One environment limit remains: `test/res.links.js` has a `beforeEach` that throws on Node 22 in every Express revision, so the tests in that suite never run, on the reference or the candidate.

Fixture correction (November 17). ESLint 7's whole-suite preservation command named `tests/lib/ast-utils.js`, which does not exist at that revision, so mocha exited before running anything and the check could never pass for that case. It surfaced when both Z4 attempts on ESLint 7 passed the target and failed only that check. The command now runs `tests/lib/rules/` (4,147 tests pass on the fixed revision); the preparation script refuses cases whose test paths are missing, and the scorer labels a preservation run that executed no tests as a harness error (failure layer "harness") while still failing it. A scan of every other manifest found no other missing path. All saved ESLint 7 attempts were rescored: the two earlier ones made no edit and stay failures; both Z4 attempts pass.

Flakiness recheck (November 18). The whole Express suite is flaky on this machine (Node 22.23.2). Five identical runs of each fixed dev revision gave: Express 10, 3 failures every run; 11, 19-21; 13, 21-24; 14, 22-24 (23 distinct titles, 12 in every run); 17, 0-1; 20, 3-6. This is why a regression must fail in all three candidate runs, in at most one stored and one fresh run of the fixed revision, and not when its file runs alone on the fixed revision. Failures on the buggy revision are never forgiven.

Runner correction (November 17). The runner copied each checkout into `$TMPDIR` before waiting for quota. One Z4 attempt (ESLint 19, round 1) waited 19.5 hours, and macOS's daily cleaner deleted 824 of the checkout's files during the wait, since the copies keep the fixture's 2018 timestamps. The session found the target files missing and reported that as a blocker. The runner now copies the checkout after all waits; the attempt is kept, marked harness-invalid with its reason, and replaced by one more attempt. A scan of every saved attempt found no other checkout with missing files.

Scorer revisions 9 and 10 (November 19, for the upstream feature tasks). Some ESLint config test titles embed the absolute path of the temporary checkout, which differs on every run, so the feature reference itself "failed" preservation. Revision 9 replaces both spellings of that path (`/var/...` and its realpath `/private/var/...`) with placeholders. It iterated a Python set, whose order varies between processes, and when the shorter spelling went first it left `/private<tmp>/...`; shown with `PYTHONHASHSEED` 1-6, and it made the first FEAT-Z5 13ef1c72 attempt look like a preservation failure (candidate and fresh reference runs both had 9,944 passing and 88 failing). Revision 10 replaces the longest spelling first, keys its caches by revision, stores each case's commands with its cached preflight and refuses a mismatch. All 80 decision-relevant saved attempts were rescored under 10: no outcome changed except the already-reported Z5 dev ESLint 10 (its contract check, see the incidents), and FEAT-Z5 13ef1c72 attempt 1 became patch-correct (it still fails: its target command was denied, below).

Fixture correction (November 19). The feature fixture excluded two reference-failing titles from the target with a `--grep ... --invert` pattern built by Python's `re.escape`, which produced `execute\(\)\ should` inside single quotes. Claude Code 2.1.328 in `dontAsk` mode denies a quoted `\)\ ` sequence whatever the allow rules say (reproduced offline with a fake model and bisected to that sequence), so both FEAT-Z5 13ef1c72 attempts had their exact target command denied 4 and 21 times and could never verify a patch. The pattern now uses `.` for every character other than a letter, digit or space; the old and new filters select identical tests on the start and reference revisions (57/2, 59/0; 419/18, 437/0), and Claude Code allows all four commands. The runner stops a batch (exit 4) if Claude Code denies the exact target command again. Both attempts are harness-invalid and were replaced (FEAT-Z5-fix).

Runner corrections (November 20-21). (1) Claude Code version. The global npm Claude Code was upgraded to 2.1.329 without its postinstall step, which left `claude` as a placeholder that cannot start (`spawn claude EACCES`). Each 15-minute CLIPPY probe then failed before reaching the gateway, and the runner waited 26 hours reporting "CLIPPY not answering". No attempt ran in that state. The runner now checks `claude --version` at the start of a batch, before every probe and before every attempt, stops if it cannot start or differs from `WA_EVAL_CLAUDE_VERSION`, and records the version in every result. The pre-registered batches use a private copy of 2.1.328 with auto-update disabled. (2) The `$TMPDIR` cleaner, again. macOS's `dirhelper` runs daily at 03:35 local and deletes `$TMPDIR` files older than three days. Clone copies keep the fixture's access, modification and birth times, and reads do not update access times on this volume, so it deleted files from two checkouts in use: FEAT-Z7 673a58bc attempt 2 (1,420 files; the session saw `lib/token-store/index.js` disappear) and, found by scanning all 768 saved results for mass deletions, the reasoning comparison's default ESLint 12 attempt on November 18 (1,482 files; every test run then failed with "Cannot find module"). Both are harness-invalid. The runner now sets every copied entry's access time to the copy time and leaves modification times alone (regular-file modification times are identical to a plain clone, so no test can see a difference), and it marks an attempt harness-invalid if five or more tracked files vanish that no tool call named (replayed on the saved results, this flags exactly the three incidents).

Scorer revision 11 (November 21). Native verification also accepts a passing run of the case's broader command after the last edit. In every manifest (59 cases) that command is either the target itself or the target without its name filter, so it runs the target tests and more. Before, a session that finished by running the whole test file, not the filtered target command, was failed even with a correct patch (the Z8 trap rescue below). Running and judging the tests are unchanged since revision 10, so the caches are kept and a rescore reuses each attempt's revision-10 judgement and recomputes verification from the saved session. Rescoring all 115 decision-relevant attempts changed one outcome: that rescue.

Backend and quota: with `WA_EVAL_REPLY_LOG` set, each attempt records which Meta AI backend answered each reply. Attempts with any standard-backend reply (the gateway fell back while CLIPPY was quiet) are reported separately and rerun. From Z on, `--require-clippy` sends a one-line probe before each attempt and stops the batch if the probe or the attempt got a standard-backend reply, so no batch can drift onto the other backend. `WA_EVAL_CLIPPY_PER_HOUR` (150 from Y on) and `WA_EVAL_CLIPPY_PER_DAY` (700, raised to 800-820 for the last reruns) make the runner wait before an attempt while the account's CLIPPY replies in the trailing hour or 24 hours are at that budget.

CSV and TTL use `scripts/eval_coding.py` unchanged (visible tests, held-out judge, implementation-only diff, a passing `node --test` after the last edit).

Failure layers (`scripts/summarize_evals.py`): decode (gateway could not decode or validate a reply), identity (stale or unknown Read snapshot), context (prompt over the WhatsApp cap or compaction thrash), no reply (Meta AI sent nothing, or WhatsApp disconnected), fallback (part of the session ran on the standard backend), turn (stopped without a change, or without a passing test after a correct change), patch (the session ran but the patch failed), client (Claude Code refused the action), timeout, blocked (gateway not ready; excluded), harness (the fixture or runner failed, not the model or the gateway: a preservation command that ran no tests, or an attempt listed with its reason in `harness-notes.json` next to the results).

## Reproducing

    npm ci && npm run build && npm start          # pair once, keep running
    python3 scripts/prepare_bugsjs.py cases.json --out <fixtures>
    python3 scripts/eval_bugsjs.py --manifest <fixtures>/manifest.json --out <results> --label run1
    python3 scripts/eval_bugsjs.py ... --mode bg      # background sessions
    python3 scripts/eval_bugsjs.py ... --mode tty     # interactive terminal UI in screen
    python3 scripts/eval_bugsjs.py ... --context-tokens 9000 --resume-prompt '...'
    python3 scripts/make_synth_six.py <fixtures>/synth-six   # long-six.json and chain-six.json, validated
    python3 scripts/make_synth_six.py --eight <fixtures>/synth-eight   # chain-eight.json, validated
    python3 scripts/eval_bugsjs.py --manifest <fixtures>/synth-six/chain-six.json ... --budget 1800 --max-turns 60
    python3 scripts/eval_coding.py --prompts compact --tasks csv cache
    python3 scripts/eval_qa.py --out <results> --label qa --repo <fixture>
    python3 scripts/eval_queue_cancel.py --out <results> --label q1 --reply-log <server WA_REPLY_LOG>
    python3 scripts/summarize_evals.py <results>/run1 ...
    WA_EVAL_REPLY_LOG=<server WA_REPLY_LOG> WA_EVAL_DEFAULT_BACKEND=1 WA_EVAL_CLIPPY_PER_HOUR=150 WA_EVAL_CLIPPY_PER_DAY=700 \
      python3 scripts/eval_bugsjs.py ... --pause 60 --require-clippy   # record backends, pace under the CLIPPY quota
    python3 scripts/eval_bugsjs.py --manifest ... --label x --rescore <labels>   # re-judge saved diffs

Run one batch at a time: the gateway serializes requests through one WhatsApp chat. Keep fixtures outside `/tmp` (macOS deletes files there after three days without access) and keep the machine awake (`caffeinate -i`).

## Decision

**Usable for ordinary Claude Code coding sessions, on Meta AI's CLIPPY backend and within its daily quota.** Claude Code stays native throughout: it runs every tool under its own permissions and owns the transcript, compaction, and resume. Coding results below are end-to-end passes judged by the independent scorer (revision 11; earlier results were rescored with no outcome change except as noted). The current revision is Z12 (main), on CLIPPY replies only; the queue and cancellation checks are scored by their own tokens.

| Evidence (CLIPPY) | Result |
|---|---|
| Sealed group for Z5: 10 ESLint bugs never used before, pre-registered, first contact, frozen Z5 | **10/10** (median 52 s; 15-210 s; 105 CLIPPY replies) |
| Second sealed group for Z5, three projects: Express 2, hessian.js 4 and 6, ESLint 24-28 and 30, pre-registered, first contact, frozen Z5 | **9/9** (median 50 s; 17-88 s; 79 CLIPPY replies) |
| Final sealed group: 10 BugsJS bugs in ESLint and hessian.js never used before, first CLIPPY contact, frozen Z2 | **8/10** (median 51 s); both failures ended on a reply that only announced its next step (fixed in Z4; those cases then passed 6/6, unsealed) |
| Fresh sealed group: 7 never-used Express bugs, first contact, S | 5/7 (both failures were 413s fixed in V) |
| Original sealed holdouts (7 bugs), first complete CLIPPY run, S | 4/7 |
| BugsJS dev cases (7), regression passes on Z2 / Z4 / Z5 / Z7 / Z12 | 7/7 / 6/7 / 7/7 / 7/7 / 7/7 (the Z4 failure was a WhatsApp drop during a send after a correct edit; fixed in Z5, and that case then passed 3/3) |
| Cases that failed on Y (thrash, disconnect), same cases rerun on Z2 | 8/8 (were 2/8) |
| Six small realistic fixes, A-B-B-A against the old backend, same binary | 24/24 (old backend 13/24) |
| Six-module single session with a `--resume` follow-up, Z2 / Z12 | 2/2 (about 95 s each) / 2/2 (81 s each) |
| Six modules handed over one per turn through six `--resume` follow-ups, Z2 / Z3 / Z4 / Z12 | 2/2 / 2/2 / 2/2 / 2/2 (200-250 s each on Z3-Z4, no test loop; 175 and 260 s on Z12) |
| Eight tasks (six fixes, the TTL fix, the CSV parser feature) handed over one per turn in one native session, Z4 / Z6 / Z12 | Z12: 2/2 (249 and 303 s, all eight held-out judges each time, no compaction needed at the default window). Earlier: 2/2 (285 and 320 s); each session compacted natively once and finished after resuming / 1/1 (297 s; Z6 differs from Z5 only on filtered test runs, which this session never used) |
| Wider work, Z5: a JavaScript feature across four modules, a JavaScript refactor into a shared module, Python fixes across modules, a Python feature across three modules; held-out judges | **8/8** (two each; 20-101 s; 72 CLIPPY replies); 4/4 again on Z7 and on Z12 |
| Neighbouring-test traps and filtered-test cases, A-B-B-A against candidate Z10, pre-registered (router, flags x3; Express 23, ESLint 10 x2; Express 17; two feature commits) | Z7 12/13, Z10 12/13; Z10 not adopted (one failure caused by its unfiltered rerun) |
| Sealed group of six more upstream ESLint feature commits, selected by a fixed rule | First contact 4/6 (Z12 3/3; Z7 1/3, both failures the first-reply tools claim Z12 repairs); second attempt on Z12 6/6; **Z12 9/9** |
| Real upstream ESLint feature commits in the full repository (four commits, 3-5 implementation files each, whole-suite preservation), pre-registered, two valid attempts each, 900 s budget | Z5 5/8, Z7 5/8 (each commit passed at least once on Z7; passes took 76-596 s and 12-70 CLIPPY replies) |
| Meta AI's think-hard mode on top of CLIPPY, A-B-B-A on Express 23, ESLint 12, ESLint 17, Z5 | think-hard 2/6 vs default 5/6 (5/5 valid); stays off |
| The three sealed-group and holdout stalls (announced next step), same cases rerun on Z4 | 6/6 |
| Plain Q&A; interactive terminal; fresh bot session per task (empty chat) | 6/6; 2/2; 12/12 (same as the shared chat) |
| Three sessions at once through the one WhatsApp chat; Ctrl-C on a queued session; Ctrl-C mid-reply, then a new session, Z5 | 7/7; 4/4; 6/6 (no reply reached the wrong session) |
| Neighbouring-test candidate Z13 against Z12, pre-registration 10 (December 1) | Z13 12/13, Z12 9/13 (Express 23: 2/2 against 0/2); **Z13 adopted** |
| Delta mode against full views, Muse, A-B-B-A, pre-registration 12 | 25/26 both; 4.6x less text sent; median session 23 s against 30 s; **adopted** (opt-in `WA_DELTA=1`) |
| Meta AI's other bot, Muse, first trial on four dev cases (unsealed) | 2/4, then 4/4 on the same cases after two fixes (18-33 s each) |

On Meta AI's default backend (`LLAMA_PROD`) the same gateway passed 1 of 138 dev attempts and 0 of 21 holdout attempts: the backend, not the adapter alone, decides usability. The gateway reaches CLIPPY by declaring one client capability (`RICH_RESPONSE_UR_REASONING`) in its WhatsApp bot metadata.

**Limits a user will meet:**

- **Quota.** CLIPPY answers about 830 replies per account in a rolling 24 hours, and it also went quiet for 17-50 minutes twice after about 250 replies within an hour. A BugsJS attempt used a median of 8 CLIPPY replies (2-30; 90th percentile 15, over 102 attempts), so that is roughly 100 repository fixes a day. CLIPPY gives no notice when it stops; the gateway falls back to the standard backend after 60 s of silence (much weaker at coding), backs off up to 4 hours while the silence continues, and the launcher warns at startup when that fallback is active.
- **Not versioned.** Meta can change or withdraw CLIPPY, the capability route, or the quota without notice. Nothing here identifies the model behind CLIPPY.
- **Remaining failures.** Wrong patches: a patch that passes the target tests but breaks a neighbouring test the session never ran, because the case prompt asks it to run exactly a target command that is filtered to the target tests (Express 23 failed this way in all four CLIPPY-era attempts on Q, S and T, though it has since passed 8/8 on Z5 and Z6; one ESLint 10 attempt). Some sessions run out of the 300 s per-case budget (ESLint 12 passed once in 259 s and timed out once on default). On the upstream feature tasks, 3 of 8 attempts per revision fail: a regression in a test file the target command does not run (c693be52, once on each revision), Claude Code's turn limit after a long exploration (673a58bc), and the turn-handling gaps listed with those results. The turn-handling stalls found here were fixed and their cases rerun: a reply that only announces its next step (3 cases, 6/6 on Z4), a passing test rerun 48 times (2/2 on Z3), and a WhatsApp drop during a send (Z5). A dropped connection can still cost a session time; Meta AI can also go quiet for minutes, after which the gateway falls back to the weaker backend.

### Before the backend switch (LLAMA_PROD, November 13-15)

**Not yet usable as the model for ordinary Claude Code coding sessions.** No tested configuration made repository repair reliable. Across 13 gateway revisions with native runs and every invocation mode, **1 of 138** scored BugsJS dev attempts passed (Express 20, background session), and **0 of 21** holdout attempts passed (14 sealed on frozen revisions, 7 unsealed reruns). Small self-contained fixes work part of the time: the TTL fix passed end to end in 12 of 23 attempts (12 of 18 from revision G onward), six realistic small bug fixes passed in about 60 percent of matched default runs (29 of 48, after correcting one held-out judge), and the CSV parser passed once in 23. Plain Q&A works (5 of 6 on the final measurement). Neither reasoning lever helped: Meta AI's "think hard" mode and a prompt-level reasoning cue both had no measurable effect, and neither did testing after every edit or a requirements review after the tests pass.

The native mechanics run: background sessions in worktrees, the interactive terminal, native compaction and resume, plain Q&A, and a fresh install. They are not fully robust: undecodable replies still end some sessions, and the edit format matters (see the isolation experiment). A controlled comparison of a direct request against the gateway's presentation, with identical inputs, showed both failure kinds: Meta AI fails to infer correct ESLint and CSV fixes in either presentation, and for Express 20 the presentation itself blocked a change Meta AI could describe. Gateway changes made from that evidence raised correct first proposals on Express 20 from 0 of 9 to 2 of 3, but did not raise end-to-end repair rates in native sessions.

At the time, the one untested lever needed the account owner: the Muse bot, which refuses this linked device with "no active WASA root secret". It was not pursued; the CLIPPY backend changed the picture instead. Muse became reachable on December 1, after the owner opened its chat on the phone once (see "Results on the Muse bot").

## Results

Every attempt, with its wall time and failure layer, is listed in [ATTEMPTS.md](ATTEMPTS.md) (generated by `scripts/summarize_evals.py`); blocked and harness-invalid attempts are excluded from the counts below and listed separately.

## Public benchmarks: SWE-bench Verified and Terminal-Bench 2.1 (December 1-3)

**Setup.** Each task runs in its benchmark's own container through harbor (`scripts/run_bench.py`). Native Claude Code 2.1.328 runs inside the container (`dontAsk`; Glob, Grep, Read, Edit, Write and Bash; web search off), and this gateway, in delta mode, is its only model. Nothing is uploaded, and harbor telemetry is off. SWE-bench Verified uses a fixed selection of 50 tasks. Terminal-Bench 2.1 uses its tasks in a fixed order after 13 security tasks are excluded, which leaves 76; all 76 have run. Each task keeps its own time limit, as the leaderboard requires. Selections are in `evals/selection.json`. Every attempt (465 so far) is in `evals/bench-results.jsonl`, with the hash of the gateway code that ran it. `python3 scripts/plot_bench.py --refresh` draws the charts. Published comparators and their sources are in [PUBLISHED.md](PUBLISHED.md); they use their own harnesses, on the full benchmarks, on x86 Linux.

**Arms.**

- *Muse* is Meta AI's Muse bot. At about 12:15 EST on December 1, Meta turned it into an agent with its own sandbox, so runs before and after that change are separate arms. When asked, Muse names itself "Muse Wonder", both with and without the name offered. That is a self-report: Muse's replies carry no model metadata.
- Muse ran in two arms throughout, with and without the reasoning capability (RICH_RESPONSE_UR_REASONING). New tasks alternated between the arms in a pre-registered order, so each task ran once, in one arm.
- On December 2, Muse's free weekly limit ran out. Runs after the subscription that followed (from 21:08 UTC) are their own *paid* arms.
- *Meta AI CLIPPY* is the Meta AI bot with its default capabilities; it is quota-limited. *Meta AI Llama* is the same bot with no capabilities declared, which answers from Meta AI's standard backend.

**Scoring.** The bots remember earlier tasks in their chat. Deleting the chat, incognito threads, "start this chat fresh", Muse's own memory wipe and `/reset-ai` did not clear that memory (all probed, December 1-2). So each task counts its **first valid attempt**, and a rerun never replaces it.

An attempt is void, and the task runs again, in these cases:
- agent setup failed before the model was called (13);
- infrastructure ended the attempt (26): a WhatsApp timeout or disconnect, Meta failing to generate, or a gateway refusal since fixed (an image before Z25, a compaction request before Z36);
- CLIPPY was answered by the standard backend (3);
- another session wrote into the chat (1).

A model that sent no valid call after the gateway's repair counts as a failure. Two Terminal-Bench tasks (path-tracing, path-tracing-reverse) are excluded from every arm. Their verifier runs the program under `chroot`, which crashes under Rosetta on this Apple Silicon host ("Unable to open /proc/self/exe"), although Muse's outputs were byte-identical to the targets.

| Arm | SWE-bench Verified | Terminal-Bench 2.1 |
|---|---|---|
| Muse, before December 1 | 40/49 (81.6%) | 1/1 |
| Muse free, reasoning on | | 32/47 (68.1%) |
| Muse free, reasoning off | | 21/29 (72.4%) |
| Muse paid, reasoning on | 19/24 (79.2%) | 10/13 (76.9%) |
| Muse paid, reasoning off | 22/25 (88.0%) | 2/4 |
| Muse paid, reasoning on, end check (A/B) | | 8/10 |
| Meta AI CLIPPY | 8/10 | 26/38 (68.4%) |
| Meta AI Llama | 0/50 | 4/37 (10.8%) |
| *Published: Muse Spark 1.2 / 1.1* | *86.6% / 82.0%* | *82.9% / 76.2%* |

95% intervals are wide: about ±11-16 points at 25-50 tasks, and ±25 at 10.

**Full run, Muse (December 3-6, complete).** Kevin asked for the full benchmarks, so the SWE-bench Verified selection was extended to all 500 tasks in the same SHA-256 order (the first 50 are the original sample). Muse, on the paid plan, has a valid attempt on all 500 SWE-bench tasks and on all 74 Terminal-Bench tasks that this host can verify. Each task ran once, alternating reasoning on and off by position.

| Muse, paid plan | Score | 95% interval |
|---|---|---|
| **SWE-bench Verified, clean** (the first 50, plus every run behind the network allowlist) | **339/432 = 78.5%** | ±3.9 |
| SWE-bench Verified, all 500, with the 40 upstream lookups counted as failures | 365/500 = 73.0% | ±3.9 |
| SWE-bench Verified, clean: reasoning on / off | 169/216 = 78.2% / 170/216 = 78.7% | |
| **Terminal-Bench 2.1** (73 of 74 tasks; regex-chess void, see below) | **58/73 = 79.5%** | ±9.3 |
| *Published: Muse Spark 1.1 / 1.2* | *SWE 82.0% / 86.6%; Terminal-Bench 76.2% / 82.9%* | |

Regex-chess's only paid first attempt (December 6) ended after Claude Code's own 5-minute stream-idle timeout fired while the gateway was still waiting for Meta AI; like the gateway's own timeouts it is void (December 16), so Terminal-Bench 2.1 is scored on 73 tasks (it was 58/74 = 78.4% with that run counted as a failure). Runs since December 16 set CLAUDE_STREAM_IDLE_TIMEOUT_MS to the 10-minute API timeout. On Terminal-Bench, the paid runs are first contact for block 8. The free plan had attempted the other blocks two to five days earlier; Muse could not recall them when asked. The 68 SWE tasks that ran with an open network (December 3, 23:56 to December 4, 06:13 EST, about six hours) cannot be re-measured cleanly, because Muse saw their fixes. CLIPPY and Llama are still running (CLIPPY is limited to about 800 replies a day).

**Solution leakage and the network allowlist (December 4).** The benchmark containers had internet access. During the full run, Muse began looking up its tasks' upstream fixes on GitHub (commit history, issue timelines, the fixing pull request) and applying them, for example `curl .../sphinx-doc/sphinx/commit/<sha>.diff` and `git apply`. `scripts/checks/upstream_fetch.py` finds every run whose commands fetched the task's own repository or package from GitHub, GitLab or PyPI.
- Muse after December 1: 39 of 117 SWE runs, all in the full run (none in the first 50), and all 39 passed.
- Muse before December 1: 1 of 50.
- Llama: 2 of 110, neither passed.
- CLIPPY and every Terminal-Bench run: none.

These runs count as failures: they are not solutions, and a rerun would have the fix in Muse's memory. From December 4, SWE-bench agents run with harbor's agent-phase allowlist (`[agent] network_mode = "allowlist"`, only the gateway host), set in every SWE task's `task.toml` (originals kept as `task.toml.orig`). The verifier's network is unchanged. Checked from inside a running container: GitHub, the GitHub API and PyPI are refused, and the gateway answers. Harbor's egress sidecar image had to be rebuilt for linux/amd64 as well; one attempt that failed on it before the agent started is void.

**Findings.**

- **Muse on the paid plan solved 41 of 49 SWE-bench Verified tasks (83.7%), between Muse Spark 1.1 (82.0%) and 1.2 (86.6%).** These are reruns of the tasks the pre-December-1 Muse ran about 40 hours earlier. Asked first, Muse recalled none of them. On the same 48 tasks, the pre-December-1 Muse solved 39.
- **On Terminal-Bench, Muse solved 53 of 76 on the free plan (69.7%) and 20 of 27 on the paid plan (74.1%).**
  - The paid runs are the never-seen block 8 (4/6), plus reruns of blocks 1-2, which Muse had last seen about 30 hours earlier and could not recall.
  - On those same 20 tasks, the free plan solved 12 and the paid plan 16. Five of the gains are tasks the free runs lost to gateway defects fixed since (work done in Muse's own sandbox; images), so most of the difference is the gateway, not the plan.
  - Muse Spark 1.1 publishes 76.2%, and 1.2 publishes 82.9% (in Meta's own Muse Code).
- **The reasoning capability made no consistent difference.**
  - SWE: off 88.0%, on 79.2%. Terminal-Bench free plan: off 72.4%, on 68.1%.
  - Each arm saw a different half of the tasks, so neither gap is outside the noise.
  - In the earlier same-task A/B (Terminal-Bench block 3, ten tasks, both arms), it was 8/10 on, 7/10 off, and off took 39% less time.
- **An end-of-task check did not help.** In Z37, any reply that would end a task got one "is it done and checked?" turn. The A/B over 20 Terminal-Bench reruns gave 8/10 both ways. The check fired 11 times, and Muse resent the same final answer in all but one. It stays off.
- **The gateway was the largest source of Muse's lost tasks, and almost all of those causes are fixed.** The audit covered the 15 free-plan tasks that ended normally but failed:
  - 4 caused by the gateway (three ran in Muse's own sandbox before Z23; one where the gateway took a plan as the final answer, fixed in Z34);
  - 2 partly caused by it (an image omitted before Z32; one session ending on "I will verify ... once this run finishes", which no repair matches);
  - 6 model errors (Muse writes its own check, which encodes its misreading, then reports success);
  - 3 caused by the host (the two above, and QEMU, which cannot start here).

  No tool output was ever trimmed in those sessions, and every file Muse wrote arrived intact.
- **CLIPPY** solved 26 of 38 Terminal-Bench tasks and 8 of 10 SWE-bench tasks. On the 37 Terminal-Bench tasks both ran (Muse's first valid attempt), Muse solved 25 and CLIPPY 26.
- **Meta AI Llama** solved 0 of 50 SWE-bench tasks and 4 of 37 Terminal-Bench tasks. The reruns on Z31, which accepts tool calls wrapped in prose, scored 0/50 and 2/20. Llama mostly answers in prose, or shows code for the user to apply, instead of calling tools.

**Gateway changes made for these runs (Z28-Z37).**

- **Z28:** Muse's working signal holds a request up to 9 minutes.
- **Z29:** the reply format is repeated after the request.
- **Z30:** one WhatsApp connection serves several bots.
- **Z31:** prose-wrapped calls, bare text answers and `__dunder__` repair; the post-compaction transcript note is no longer sent.
- **Z32:** images from tool results go to WhatsApp as image messages; the request limit is now 32 MB.
- **Z33, Z36:** compaction requests are trimmed to fit, first by dropping written-file contents, then the oldest turns, which are kept as a one-line trail of their tool calls. All 267 transcripts were checked (`scripts/checks/sweep-compact.mjs`, which reads the local job directories).
- **Z34:** a first reply that only announces its next step is repaired.
- **Z35:** a usage-limit notice fails the request at once, with a 429.
- **Z37:** the optional end-of-task check.

`run_bench.py` now waits out WhatsApp reconnects, and puts a hard limit on each task (its own timeouts plus 30 minutes), after a harbor verifier hung for six hours.

**Caveats.**
- The task samples are small.
- Reruns are not first contact, even when the bot cannot recall the task.
- Muse's model identity is self-reported, and its plan changed mid-run.
- The host runs x86 containers under Rosetta.
- The chart labels use the arm names above. *Muse free/paid* means the post-December-1 Muse agent on each plan.

## Results on the CLIPPY backend (November 15-17)

Counts use scorer revision 8. "No reply" attempts (CLIPPY silent, or Meta AI refusing to generate) and attempts that fell back to the standard backend are listed but not counted as CLIPPY results.

### Matched comparison of the two backends (middle tier)

Same binary and gateway revision; only the declared capability differs. A-B-B-A twice, six tasks per round.

| Backend | End to end | Correct patch | Tested after last edit | Median time per task |
|---|---|---|---|---|
| LLAMA_PROD | 13/24 | 13/24 | 23/24 | 27.2 s |
| CLIPPY | **24/24** | **24/24** | 24/24 | 14.5 s |

Per task (LLAMA_PROD / CLIPPY): deep merge 2/4 and 4/4, intervals 0/4 and 4/4, LRU 4/4 and 4/4, Roman numerals 3/4 and 4/4, semver 0/4 and 4/4, word wrap 4/4 and 4/4. Every reply's backend was checked from its metadata (109 LLAMA_PROD, 114 CLIPPY).

### Repository repair (BugsJS)

| Set | Revision | Attempts | Pass | Patch correct | Not counted |
|---|---|---|---|---|---|
| Dev (Express 10, 11, 13, 14, 17, 20; ESLint 10) | Q e8b7553 | 7 | **6** | 6 | |
| Dev, two more attempts each | T/V 73b3f9e | 14 | **13** | 13 | 1 fallback |
| Original sealed holdouts (Express 1, 4, 23; ESLint 3, 19; hessian.js 2, 7) | Q | 4 | 3 | 3 | 3 no reply |
| Same holdouts | S 74d0154 | 7 | **4** | 4 | |
| Same holdouts, two more attempts each (unsealed: V was informed by two S failures) | T/V | 14 | 8 | 8 | |
| Fresh group (Express 3, 5, 8, 9, 24, 26, 27), first contact, sealed | S | 7 | **5** | 6 | |
| Fresh group, two more attempts each (unsealed) | T/V | 12 | 11 | 11 | Express 27: 1 no reply, 1 fallback |
| Cases that thrashed or failed on T, rerun (Express 13; ESLint 19; hessian.js 2, 7; two each) | Y 87c4539 | 8 | 2 | 2 | 1 no reply (disconnect) |
| ESLint 19 again | Z a13e6cd | 2 | 1 | 1 | |
| Same eight attempts | Z2 100b3d9 | 8 | **8** | 8 | |
| **Final sealed group** (ESLint 1, 2, 4, 6, 7, 8; hessian.js 3, 5, 8, 9), first CLIPPY contact, run once | Z2 | 10 | **8** | 8 | |
| Dev regression pass | Z2 | 7 | **7** | 7 | |
| ESLint 7 and hessian.js 3 (unsealed now), ESLint 19; two each | Z4 beadc76 | 6 | **6** | 6 | ESLint 19 round 1: harness (checkout damaged before launch), replaced by a third attempt |
| Dev regression pass | Z4 | 7 | **6** | 7 | |
| Express 17 (the Z4 dev failure), two attempts | Z5 4fe4ed2 | 2 | **2** | 2 | |
| Dev regression pass | Z5 | 7 | **7** | 7 | |
| **Sealed group for Z5** (ESLint 9, 11, 12, 14, 16, 17, 18, 20, 21, 23), pre-registered, first contact, run once | Z5 4fe4ed2 | 10 | **10** | 10 | |
| **Second sealed group for Z5** (Express 2; hessian.js 4, 6; ESLint 24, 25, 26, 27, 28, 30), three projects, pre-registered, first contact, run once | Z5 | 9 | **9** | 9 | |
| Express 23, ESLint 12, ESLint 17 in the reasoning comparison, default arm (two blocks) | Z5 | 6 | 5 | 5 | the one failure (ESLint 12, A1) is harness-invalid: the macOS `$TMPDIR` cleaner emptied its checkout mid-session (found November 21); 5/5 valid |
| Same cases, think-hard arm (two blocks) | Z5 + `WA_BOT_MODE=think_hard` | 6 | 2 | 2 | |
| Express 23, four attempts (candidate: unfiltered rerun after a filtered pass) | Z6 f3b72be, not adopted | 4 | 4 | 4 | |
| Dev regression pass | Z6, not adopted | 7 | 6 | 6 | ESLint 10 failed because of the Z6 change (see below) |

The second Z5 group was pre-registered as ten cases (the lowest-numbered unused bugs with at most two changed test files, spares ESLint 29 and 30). Express 15, ESLint 22 and spare ESLint 29 failed their own target on the fixed revision on this machine, so by the rule they were dropped and the spares ran out; Express 15 (2013, `"mocha": "*"`) is now installed with npm's `--before` set to its commit date, and still does not separate. No test or fix content was inspected before the run.

The final sealed group's first run (on Y) went to the standard backend through a scripting error: 1 of 10, not a CLIPPY result (see incidents). In the final sealed run every one of the 94 replies came from CLIPPY.

Old backend for comparison: 1 of 138 dev attempts and 0 of 21 holdout attempts, with the same cases and scorer.

Failures on CLIPPY, by cause:
- **413 after native compaction** (S: fresh Express 26 and 27, holdouts ESLint 19 and hessian.js 7, dev Express 10). Claude Code re-attaches files read earlier as text after compacting; the gateway could not trim them and the WhatsApp view exceeded 60,000 characters. Fixed in V (with the parallel-read budget in T); none of the T attempts hit a 413.
- **Compaction thrash** (T: Express 13, ESLint 19, hessian.js 7, one attempt each; Y: 4 of 8 reruns). Claude Code stops a session with "Autocompact is thrashing" when the context refills within three turns of a compaction, three times in a row. W's shorter summaries did not fix it. Root cause, traced on hessian.js 2: with the launcher's 26,000-token window, Claude Code compacts at about 11,400 tokens and the compacted session restarts at 9,500-11,200 (summary, kept recent turns, re-attached files), so two file reads trigger the next compaction. Z raised the window to 50,000 tokens, reports the untrimmed transcript size as usage so Claude Code's own accounting decides when to compact, and trims compaction requests to the WhatsApp cap like any other request. The same eight attempts then passed 8/8 on Z2.
- **WhatsApp disconnect** (Y: Express 13, one attempt). A transport disconnect failed the pending request, and Claude Code ended the session. Z2 keeps the request across the reconnect, resends a send that never left, and lets new requests wait up to 30 s for the connection.
- **Meta AI error text as the answer** (Z: ESLint 19, one attempt). "Something went wrong. Please try again." came back as the final answer. Z2 retries it once, as it already did for the other error message.
- **Announced next step** (Y: ESLint 19; Z2: sealed ESLint 7 and hessian.js 3). A short reply such as "Fixing always-multiline to compare the last item against the closing bracket, not the whole node." with no tool call ends the Claude Code turn, so the session stopped before any edit. Z4 asks once for the tool. Across all 858 logged text replies, the check matches exactly these three replies and one LLAMA_PROD-era reply of the same kind.
- **Send on a connection that had just dropped** (Z4: dev Express 17, after a correct edit). The WhatsApp socket closed while a prompt was being sent; the transport reported the failed send before its disconnect event, so the gateway, still marked ready, failed the request with a 502 instead of resending it after the reconnect, and Claude Code ended the session before running the test. Z5 resends a prompt whose send failed on a dropped connection whichever event comes first (up to three times per request), and resends after 5 s if no disconnect event follows.
- **Passing-test loop** (Z2: chain-six round 1). After the last follow-up ("Run exactly: node --test. ..."), CLIPPY ran the passing suite 48 times; the request still read as an order after it ran. Claude Code compacted natively once in that run (35,009 to 3,069 tokens) and the session then ended correctly, after 440 s. Z3 states beside the request that the passing result is current, and asks once more before a rerun with nothing changed. It also trims long WhatsApp views 2,000 characters below the cap, so a repair always fits (one near-cap repair had been dropped on J).
- **Wrong patch**: Express 23 in all four attempts on Q, S and T (the patch passes the target but breaks `app should reject missing functions` in the same file); Express 8 once; ESLint 10 once on Q (fails a held-out ESLint contract check). Cause, from the saved sessions: the BugsJS prompt ends "then run exactly: <target command>", and Express 23's target command is filtered with `--grep 'arrays? of middleware'`, so it runs only the three target tests. Each of the three attempts with backend records (S, T) ran that command (two added `--check-leaks`), saw it pass, and stopped; the neighbours it broke never ran. The narrowing came from the harness prompt, not from the model. Express 23 has since passed in all eight attempts on Z5 and Z6 (first patch correct each time). See the narrowed-verification experiment below.
- **Agent behavior**: hessian.js 2 failed twice on T: once CLIPPY tried to run the listed tools itself and answered that they were unavailable (repaired by X), once it spent its 300 s paging through files with placeholder edit frames (guarded by Y).

### Synthetic tasks, modes, and Q&A (revision T/V unless noted)

| Check | Result |
|---|---|
| TTL cache fix | 2/2 (12-14 s) |
| CSV parser (quoted empty fields, delimiter-only rows, spaces) | 2/2 (13-24 s); 1 of 23 on LLAMA_PROD |
| Background sessions (`--bg`, native worktree) | 2/4: Express 13 and 20 pass; ESLint 10 fails; Express 11's patch is correct but its Edit is missing from Claude Code's background transcript, so the runner cannot confirm a test after it (the gateway log shows the Edit before the test). Rerun of ESLint 10 and Express 11 on Y: 2/2 |
| Interactive terminal UI | 2/2 (Express 13, 20) |
| Two-module task with `--resume` follow-up | 2/2 (33 and 48 s; finished before any compaction) |
| Six-module session, one task, then a `--resume` follow-up | Y: 1/1 counted (77 s; the other attempt ran on the standard backend and is excluded). Z2: 2/2 (96 and 93 s, seven edits each; it fixed all six modules in one pass, so no compaction was needed) |
| Six modules handed over one per turn (`chain-six`, six `--resume` follow-ups in one native session) | Z2: 2/2 (440 and 252 s). Round 1 hit the passing-test loop above and compacted natively once, then finished correctly. Z3 (matched rerun): 2/2 (249 and 252 s, six edits each, no repeated passing test; the new repair never fired). Z4: 2/2 (196 and 217 s) |
| Plain Q&A | 6/6, including the `[[1,[2]],3].flat()` question every LLAMA_PROD batch got wrong |
| Eight tasks one per turn (`chain-eight`: the six modules, the TTL cache fix, the CSV parser feature; eight `--resume` follow-ups), Z4 | 2/2 (285 and 320 s, nine edits each). Each session compacted natively once at the default 50,000-token window and finished after it. Round 2's final summary said nothing had changed "in this session", describing only the last turn; the code was correct. |
| Fresh clone: `npm ci`, launcher, live reply | works: a new clone from GitHub at 9f4fbf0 (gateway source identical to Z5) installs with `npm ci`, builds the Go transport from source (vet clean), passes all 101 unit tests and the five Claude Code smoke tests, and its launcher gets a live reply ("Hello", 3 s). The same held for a clone at 3ab597b (Z4 source). |

### Wider tasks (Z5, CLIPPY)

`scripts/make_wide.py` builds four projects that need more than a one-line repair, each with visible tests and a held-out judge run as an extra check by the same scorer; only existing files need changing, as the scorer requires. Validated before the run: every starting project fails its visible tests and its judge, and every reference passes both and scores correct under the real scorer. Pre-registered in HANDOFF; two attempts each on Z5, 600 s budget (features need more than 300 s).

| Task | What it needs | Result |
|---|---|---|
| `due` (JavaScript) | Due dates across store, filter, formatter and CLI: date validation, an overdue filter with edge cases, output markers, two new CLI flags | 2/2 (101 and 46 s; 14 and 4 edits) |
| `slugs` (JavaScript) | Refactor three inconsistent private slug implementations into one shared `slugify`, keeping each module's exports and one module's fallback; the judge also checks that each module imports the shared function and has no private copy left | 2/2 (26 and 23 s) |
| `invoice` (Python) | Discount before tax, Decimal half-up rounding of each step, the total as a sum of rounded lines, a ValueError for unknown regions, `$1,234.50` and `-$5.00` formatting | 2/2 (20 and 31 s) |
| `grades` (Python) | `median` and `letter` in one module, a new report format in another, parse validation with 1-based line numbers counting blank lines in a third | 2/2 (23 and 22 s) |

The scorer reads pytest summaries for the Python tasks (mocha and node TAP parsing are unchanged). These are small projects (three to five modules); they show that multi-file features, a refactor and Python work go through the same path, not how far it scales.

### Upstream features in a large repository (ESLint; pre-registrations 5 and 6)

`scripts/make_upstream_features.py` turns four real ESLint feature commits into tasks in the full repository (about 1,000 JavaScript files and 51,000-59,000 lines under `lib/`, dependencies installed). Each commit changes three to five existing implementation files and adds no dependency. The start is the parent commit plus the commit's own test changes, so the new tests are visible; the reference is the commit; the task text is the commit message plus the documentation it added. The target runs the commit's changed test files (titles that fail on the reference under Node 22 are excluded by name and recorded: two for 13ef1c72, one for 3f2b9087); preservation runs the whole `tests/lib` suite (about 10,000-17,000 tests) and is scored against the reference like the BugsJS cases. 900 s budget, 80 Claude Code turns, CLIPPY only, scorer revision 10.

| Commit | Change | Implementation files | Z5 | Z7 |
|---|---|---|---|---|
| 13ef1c72 | `--parser-options` CLI flag | 3 | 2/2 (106, 97 s) | 1/2 (152 s) |
| c693be52 | a function as the `fix` option | 3 | 1/2 (114 s) | 1/2 (76 s) |
| 673a58bc | several fixes in one report | 4 | 0/2 | 1/2 (596 s) |
| 3f2b9087 | report unused `eslint-disable` directives | 5 | 2/2 (408, 478 s) | 2/2 (368, 421 s) |
| **All** | | | **5/8** | **5/8** |

The Z5 column combines FEAT-Z5 (pre-registration 5: c693be52 and 673a58bc) and FEAT-Z5-fix, which replaced four harness-invalid attempts (two whose target command Claude Code denied, see the fixture correction; one that drifted onto the standard backend when the quota ran out; one that never ran). On Z7, 673a58bc's second attempt is harness-invalid (the `$TMPDIR` cleaner, see the runner corrections) and was replaced by a third. Passes used 12-70 CLIPPY replies; the 3f2b9087 sessions made 12-14 edits and compacted natively once.

Failures, from the saved sessions and the private reply logs:

- **c693be52, once on each revision:** a real regression. The patch passed the target but broke the same two CLIEngine `executeOnFiles` tests in `tests/lib/cli-engine.js`, a file the target command does not run (confirmed by three candidate runs, three fresh reference runs and the isolation check). This is the neighbouring-test class again, in a different test file.
- **673a58bc, Z5 attempt 1:** after native compaction CLIPPY used its own server-side tools (`python_execution`, `file_search`, visible in reply metadata), found no checkout there, and answered that Read, Grep, Edit and Bash were unavailable. The gateway's repair for such claims did not match that wording; Z7 widened it (a scan of 4,111 logged text replies matches only that miss).
- **673a58bc, Z5 attempt 2:** one edit, then the same replacement proposed twice; the gateway's no-op path asked for a different edit and then ended the session "No change made", untested (the same ending appears in 9 earlier sessions). Z7 runs the task's last test, or the test command the task names, instead.
- **673a58bc, Z7 attempt 1:** Claude Code's 80-turn limit after 810 s (89 replies, 45 reads, four native compactions). It had edited exactly the four files upstream changed, but its `arrow-body-style` change broke two tests. Z7's no-op path fired here once and ran the named test instead of ending.
- **13ef1c72, Z7 attempt 2:** CLIPPY sent a whole EDIT frame as the text of a one-block JSON answer, and the gateway accepted it as the final answer (49 s, no edit). Outside JSON the same text is always an edit. One of 9,281 logged replies has this shape; candidate Z9 parses it as an edit (not yet measured live).

**Pre-registration 6 and the Z7 decision.** Written in HANDOFF before any run: adopt Z7 if FEAT-Z7 passes at least as many attempts as the Z5 baseline, neither targeted failure (the untested no-op ending; a tools-unavailable claim accepted as final) recurs on Z7, and a guard set (the 7 dev cases, Express 23 and the 4 wide tasks, once each) has at most one failure attributable to the change. Result: 5/8 against 5/8; neither failure recurred (the no-op path fired once, in an attempt that later hit the turn limit; the tools repair never fired); guard 12/12 (dev 7/7, Express 23 1/1, wide 4/4; 25-62 s each). Z7 is on main (079d6da). Two attempts per case cannot separate the revisions; what the set does show is that a multi-file feature in a large real repository is within reach (every commit passed at least once on Z7; 10 of 16 valid attempts across both revisions) but not yet reliable.

### Sealed upstream feature group (pre-registration 9)

To narrow the 5/8 estimate, six more ESLint feature commits were chosen by a rule fixed before any task was built or read (`scripts/select_upstream_features.py`): first-parent commits from 2016-2017 whose subject starts with "New:" or "Update:", modifying 2-5 existing `lib/` files and adding none, changing `tests/lib/`, leaving `package.json` alone, ordered by the SHA-256 of the hash; the first six that validate. They are 4567ab1a (2 implementation files), b02fbb65 (2), 2cdfb4e2 (3), 12906577 (2), bf4d8cf2 (4) and 90f78f44 (5); built like the first feature set. Each ran once on first contact (900 s, 80 turns, scorer 11, CLIPPY only).

| Commit | Revision | Result |
|---|---|---|
| 4567ab1a | Z7 | PASS (69 s, 15 replies) |
| b02fbb65 | Z7 | fail: first reply claimed the tools were unavailable (28 s, 1 reply) |
| 2cdfb4e2 | Z7 | fail: the same (9 s, 1 reply) |
| 12906577 | Z12 | PASS (74 s, 6 replies) |
| bf4d8cf2 | Z12 | PASS (117 s, 19 replies) |
| 90f78f44 | Z12 | PASS (252 s, 36 replies, 12 edits) |

First contact: 4/6; 3/3 on Z12. Neither failure was a wrong patch: both sessions ended on CLIPPY's first reply with the tools-unavailable claim that Z12 repairs (see "What changed in the gateway"). The batch was stopped after the second such failure and amended in HANDOFF before any further run: Z12 was built, passed its guard (11/11) and was adopted, and the three unspent cases ran on it.

Second attempt of all six on Z12: **6/6** (43-341 s, 7-40 CLIPPY replies, 2-5 edits each), including the two cases that failed on Z7. On Z12 the group is 9/9. CLIPPY used its own server-side tools in 24 of those 106 replies without ending a session.

Fixture correction (November 30). Four of these fixtures (2cdfb4e2, 12906577, bf4d8cf2, 90f78f44) load an old `mock-fs` from `tests/lib/config.js` and `tests/lib/util/npm-util.js`, which refuses Node 22 at `require`, so the whole-suite preservation command crashed before running any test, on the reference too. The three Z12 attempts were first scored as preservation failures with 0 tests run. Preservation for those four now runs every other test file explicitly (261-291 files; the excluded files are recorded in the manifest), the runner refuses any fixture whose reference preservation runs no tests, and the attempts were judged again from their saved diffs: all three pass, with 11,020-14,692 preserved tests and no new failure. While repairing the manifest the suite was first run inside the reference checkouts and wrote two cache directories into them; the runner's fixture fingerprints caught it, the directories were removed (every fingerprint matches its first record again), and the builder now works on a copy.

### Narrowed verification (Z6, not adopted)

About 40 of the 139 CLIPPY BugsJS attempts that ran tests finished with a test run filtered by name (`--grep`), almost all because the case's target command, which the prompt says to run exactly, carries that filter (Express 1, 4, 17, 23; ESLint 3, 10, 19; hessian.js 2, 7); most passed. Z6 (f3b72be, branch `z6`) asked once, after a passing filtered run following an edit, for the same files to run unfiltered, and ran that command natively if the reply was still a text answer (103 unit tests; the new test fails on Z5; 5/5 smoke paths). It fired in all four Express 23 attempts, Express 17 and ESLint 10. Express 23 passed 4/4, but the Z5 baseline on the same manifest entry passed 4/4 too, so no rescue was observed. ESLint 10, which passed on Z5, failed: its two test files have 11 failures on the fixed revision in this environment (personal-config tests that depend on the home directory), the session chased them, broke a neighbouring test and ran out of time. By the pre-registered rule (adopt only if the dev pass shows no new failure), Z6 is not adopted. Z6 also overrode the prompt's explicit "run exactly" instruction, which an ordinary user prompt would not contain in that form. An unfiltered rerun needs a way to tell failures the change caused from failures that were already there before it can help.

### Neighbouring tests: Z8 (rejected) and Z10 (pre-registration 8)

`scripts/make_neighbour.py` builds two trap tasks: `router` (`use()` accepts nested arrays of middleware) and `flags` (`--no-<flag>` negation). Each task names a command filtered to the target tests (`node --test --test-name-pattern ...`), and the same file holds neighbouring tests that the obvious quick fix breaks. Scoring runs the whole file against the reference and a held-out judge. Validated before any run: the start fails everything; the reference passes everything; the quick fix passes the filtered command but fails the whole file and the judge.

Z8 (504e46f, on Z7): when the task names a name-filtered test command, the gateway runs the same files unfiltered once before the first edit, and after a filtered pass it asks for an unfiltered run and labels which failures were already there. Pre-registration 7 compared Z8 with Z7 and was stopped early, after 10 attempts, because Z8 failed one of its pre-registered conditions (no failure caused by the mechanism):

| Case | Z7 | Z8 |
|---|---|---|
| neighbour-router | 1/1 | 2/2 (the second: rescued from the trap) |
| neighbour-flags | 1/1 | 2/2 |
| Express 23 | 1/1 | 1/1 |
| ESLint 10 | 1/1 | 0/1 (caused by Z8) |

- **The trap and the rescue (Z8 router, attempt 2).** The first edit passed the filtered command. Z8's unfiltered run then showed a broken neighbouring test; the session read the test file, fixed it, and finished with a passing run of the whole file. The patch is correct and the judge passed. This is the only time the trap has caught CLIPPY so far (Z7 passed both traps on first contact).
- **The failure (Z8 ESLint 10).** Claude Code cuts long command output to about 10,000 characters. The run before the edit reported 12 failing tests (personal-config tests that fail in this environment on every revision) but showed only 8 names; the run after the filtered pass showed 8 of 11. Z8 compared the visible names and told Meta AI that one test, which fails on the starting and the reference revisions alike, was "new since then". The session chased it for seven edits until Claude Code's turn limit. Replaying the saved transcript through Z8's own request builder reproduces the false label. In the same session, after a native compaction hid the earlier edits, Z8 also ran a second "before the first edit" baseline.

Z10 (59dbed5) fixes both and adds the JSON-wrapped frame fix: names are compared only when both outputs list every failure the runner counted (mocha "N failing", TAP "# fail N", pytest "N failed"); otherwise the label gives counts only ("reported 12 failing tests; this run reports 11 ... cannot be matched one by one") and a failing rerun is never treated as a pass; after a native compaction no baseline run starts. On the replayed ESLint 10 transcript Z10 gives the count label instead of the false one. 111 unit tests and six Claude Code smoke paths pass. Pre-registration 8 (in HANDOFF) compared Z10 with Z7 in A-B-B-A order on the same cases, 13 attempts per arm, and would adopt Z10 only if it matched Z7 on the traps and ESLint 10, was at most one attempt behind on the rest, and no failure came from its mechanisms. Result (finished November 22; all CLIPPY):

| Case | Z7 | Z10 |
|---|---|---|
| neighbour-router | 3/3 | 3/3 |
| neighbour-flags | 3/3 | 3/3 |
| Express 23 | 1/2 (one trapped) | 2/2 |
| ESLint 10 | 2/2 (37, 50 s) | 2/2 (145, 106 s) |
| Express 17 | 1/1 | 1/1 |
| FEAT 13ef1c72 | 1/1 | 0/1 (caused by Z10) |
| FEAT 3f2b9087 | 1/1 (668 s) | 1/1 (570 s) |
| **All** | **12/13** | **12/13** |

- **The trap caught Z7 once.** Express 23, attempt 2: the filtered target passed 6/6, but two neighbouring tests ("should support array of paths", and with a middleware array) broke. Z10's unfiltered run would have shown them; Z10 passed both of its Express 23 attempts.
- **Z10 caused one failure.** FEAT 13ef1c72: the run before the edit recorded four failures (the two target tests and the two titles excluded from the target because they fail on the reference under Node 22). After the filtered pass the gateway ran the file unfiltered; only those two old failures remained, and the label said so correctly. The session then edited the supplied test file to make them pass, which fails the scope rule although the implementation patch was correct. Z7's session on the same case stopped after the filtered pass and passed.
- **Decision.** Conditions 1-3 and 5 hold (the baseline ran before the first edit in 12 of 13 Z10 attempts; the 13th compacted first, which is exempt by design). Condition 4 does not: a failure caused by the mechanism. Z10 is not adopted; main stays Z7.

Across Z6, Z8 and Z10 the pattern is consistent: an unfiltered rerun helps when the named test files were otherwise green before the edit (the Z8 router rescue, Express 23 here) and hurts when they already had failures (ESLint 10 under Z6 and Z8, FEAT 13ef1c72 here), even when the gateway labels the old failures correctly. A narrower candidate would ask for the rerun only when every failure in the run before the edit is a target test. It was built as Z11 and parked: replayed on the saved sessions, its gate stays shut for every router attempt, including the Z8 rescue, because the router file has a neighbouring test that fails before the edit and the correct patch fixes.

### The gateway's own unfiltered check: Z13 (pre-registration 10, adopted)

Z13 (b63ef85, branch `z13`) is Z12 plus Z10's baseline machinery, the Z9 frame fix, and a new flow. After a filtered pass, the model's final answer is kept and the gateway runs the same files unfiltered itself. If that run passes, or fails only where the run before the first edit failed (a complete comparison), or is cut with no more failures than before, the gateway ends the session with a factual note and no further Meta AI turn. Otherwise the result goes back to Meta AI with the new failures named. Offline, on the saved sessions, this ends Z10's FEAT 13ef1c72 failure and all three ESLint 10 chases locally and sends the Z8 router rescue back to Meta AI. Pre-registered in HANDOFF against Z12, in pre-registration 8's A-B-B-A order, then a guard run of the 11 dev and wide tasks on Z13.

Result, December 1 (CLIPPY, scorer 11):

| Case | Z12 | Z13 |
|---|---|---|
| neighbour-router | 3/3 | 3/3 |
| neighbour-flags | 3/3 | 3/3 |
| Express 23 | 0/2 (both broke a neighbouring test) | 2/2 |
| ESLint 10 | 2/2 | 2/2 |
| Express 17 | 1/1 | 1/1 |
| FEAT 13ef1c72 | 0/1 (whole-suite regression) | 1/1 (161 s) |
| FEAT 3f2b9087 | 0/1 (no test run after the last edit) | 0/1 (wrong patch, 681 s, 3 native compactions) |
| **All** | **9/13** | **12/13** |

The gateway's unfiltered run fired in every Z13 session and in no Z12 session. In Express 23 attempt 2 it showed one new failure; Meta AI read the test file and fixed it, and the next unfiltered run passed 22/22. ESLint 10 (cut output: 11 failing against 12 before the first edit) and FEAT 13ef1c72 (only the 2 old failures) ended locally, which are the two shapes that derailed Z8 and Z10. Z13's one failure was not caused by its mechanisms: its baseline ran before the first edit, no widened check fired (there was never a filtered pass), and no baseline ran after the compactions; the patch left two target tests failing. The CLIPPY guard run was replaced, at the owner's request and before its first task, by the full-mode arm of the delta comparison below, whose first round passed all 11 guard tasks on Muse. Conditions 1-5 hold: **Z13 is adopted**. It is on main with the Muse support and delta mode (c381cce).

### Queue and cancellation (Z5, CLIPPY)

`scripts/eval_queue_cancel.py` runs real launcher sessions against the paired gateway, each prompt carrying a random token so a reply delivered to the wrong session is visible. Seven rounds:

| Check | Result |
|---|---|
| Three sessions started together (a word, a product, a native Read of a file); the gateway sends one at a time | 7/7 rounds, every session got its own answer (all three done in 7-15 s) |
| Ctrl-C (SIGINT to the process group) on a session waiting in the gateway queue behind a long answer | 4/4 valid rounds: its prompt never reached Meta AI and the other session's answer was correct. In 3 rounds the "queued" session had already finished before the interrupt (the first design held the chat with too short an answer); they are not counted |
| Ctrl-C mid-reply, then a new session at once | 6/6 valid rounds: the new session got its own answer (4-39 s, waiting out the cancelled reply), and the cancelled reply arrived later and was dropped as unmatched. In 1 round the reply finished before the interrupt; not counted |

### CLIPPY's usage limit and the fallback

CLIPPY stopped answering this account three times within an hour of heavy use: after 250 replies in 33 minutes, after 263 in 52 minutes, and after 190 in the preceding hour. There is no reply and no notice; the standard backend keeps answering, and a brand-new bot session gets no CLIPPY reply either, so the limit is per account. The first two silences lasted 17 to 50 minutes. The third lasted 20 hours (01:22 to about 21:46 UTC, November 16): CLIPPY had answered 833 replies in the 24 hours before it, and it came back 24.5 hours after its first use that day. So besides the short hourly silences there is a daily limit of roughly 830 replies, apparently over a rolling 24 hours. Declaring Meta's subscription-metering capabilities brought no notice or different behavior during the silence, only the same silence. Later batches paced to 150 CLIPPY replies an hour and 700 a day (800-820 for the last reruns) and met no further silence. A BugsJS attempt used a median of 8 replies, so ordinary interactive use stays inside the limit; batch evaluation does not.

When CLIPPY is silent for 60 s, the gateway resends the same prompt through the standard backend and keeps using it for 20 minutes (`/health` reports this). A session therefore continues instead of hanging, but at the old backend's quality.

### Fresh install and chat history (CLIPPY)

On LLAMA_PROD a fresh chat was much worse than the long shared chat (below). On CLIPPY it makes no difference: the middle tier in the shared chat versus a new bot session per task (an empty chat, as on a fresh install), A-B-B-A twice on Y, each round checked to start on CLIPPY: 12/12 and 12/12 end to end, every run tested after its last edit.

## Results on the Muse bot (first trial, December 1)

Muse (`1807055946647697@bot`) is a second Meta AI bot in WhatsApp. As with CLIPPY, nothing here identifies the model behind it. Until December 1, every send to it from this linked device failed with "no active WASA root secret". Muse messages are encrypted under a per-chat root secret, which the phone creates when the user opens the Muse chat and syncs to linked devices; whatsmeow can store that secret but not create it. After the account owner opened the Muse chat on the phone once, the secret synced (checked read-only in the device store), and sends worked with the unchanged transport.

Muse's replies differ from the regular bot's in four ways that needed gateway changes (now on main):

- **Reply format.** The text arrives as base64 JSON in `richResponseMessage.unifiedResponse.data`, as sections of Markdown text primitives, with no backend, model or quota metadata. The gateway read it as empty.
- **Matching.** Every Muse reply targets the chat's root message instead of the prompt, so replies cannot be matched by target. Prompts go out one at a time, so the gateway takes the first reply chain that starts after its send. It no longer resends on silence for Muse, because a resend would start a second chain.
- **Formatting.** WhatsApp rewrites Markdown outside code into its own formatting before delivery: `/** doc */` arrives as `/_* doc _/`, `src/**/*.js` as `src/_*/_.js`, `x * y * z` as `x _ y _ z`, and `__init__` as `*init*`. The rewrite cannot be undone, because an `_` may have been either character. Text inside a fenced block or backticks arrives intact (probed directly), so the gateway asks Muse to fence its whole reply and then unwraps the fence.
- **Announced steps.** Muse often states a finding and then the next step ("Found it — X. Adding Y."), or announces a step before its first tool ("Fixing X — first locating the router code."), and stops there. The gateway's one-time repair for announced steps now covers both shapes.

| Run | Gateway | router | flags | Express 23 | ESLint 10 | Total |
|---|---|---|---|---|---|---|
| MUSE-TRY | `muse` 6a73327 (reply format and matching only) | fail (8 s) | fail (30 s) | PASS (64 s) | PASS (68 s) | 2/4 |
| MUSE-TRY2, same cases | `muse` a0e5a2d (adds the fence and the announced-step repair) | PASS (33 s) | PASS (18 s) | PASS (29 s) | PASS (23 s) | **4/4** |

Both first-trial failures ended on an announced step accepted as the final answer. MUSE-TRY2 used 16 Muse replies, a median of 4.1 s per reply. Claude Code was 2.1.328, the scorer was revision 11, and the fixtures were those of pre-registration 10.

This trial is small and unsealed: all four are dev cases, and the two failures shaped the fixes. It shows that Muse works through the gateway, not that it beats CLIPPY. Muse's quota is unknown. A matched comparison with CLIPPY and a sealed group on Muse come next.

### Delta mode (pre-registration 12)

Meta AI keeps a WhatsApp chat's conversation on its side, but the gateway sent a full view of the session every turn (median 23,000 characters, up to 58,000), and reply time grew with prompt size (CLIPPY, short replies: 1.9 s under 5,000 characters, 5.6 s at 45,000-60,000). A probe (`scripts/probe_chat_memory.mjs`) planted a code word and a numbered block, then asked for them after two other turns: in the account's default bot chat, Muse, LLAMA_PROD and CLIPPY all recalled the word and quoted the requested line verbatim. A bot session tag made LLAMA_PROD memoryless and was ignored by CLIPPY and Muse, so delta mode keeps the task conversation in the default chat.

With `WA_DELTA=1` the first turn of a session sends the full view and later turns send only what is new: Meta's last reply as Claude Code recorded it, the new tool results, the current read IDs and test state, the task, and a short format reminder. A hash chain over the transcript tells the gateway whether a request still extends what the chat has seen; otherwise (another session in between, native compaction, a resume) it sends the full view again. Tool calls are identified in the chain by the gateway's own ids, because Claude Code records them in a normalized form (an Edit gains `replace_all: false`, a Bash command loses a leading `cd` into its working directory); both of those broke the chain in live sessions before the fix.

| Arm (Muse, gateway bench, A-B-B-A) | Pass | Median session | Characters sent per session | Delta turns |
|---|---|---|---|---|
| Full view every turn | 25/26 | 30 s | 177,756 | 0 of 175 |
| Delta mode | 25/26 | 23 s | 38,784 | 124 of 150 |

Both arms failed the same attempt (a multi-module feature's held-out requirement), and no delta failure came from missing context. The A/B ran on bench 8afada7; two later fixes (tool calls identified by id, and a fence repair for Muse replies) raised the share of delta turns further in a SWE-bench smoke session (10 of 12) and are not part of this comparison.

## Results on the LLAMA_PROD backend (November 13-15)

### Repository repair (BugsJS, 7 dev cases)

| Revision | Mode | Attempts | Pass | Patch correct | Ending in a gateway error |
|---|---|---|---|---|---|
| baseline 7e33e34 | headless | 7 | 0 | 0 | 4 |
| baseline 7e33e34 | background | 4 | 0 | 0 | 3 (plus 1 refused by background isolation) |
| G acc16dc | headless | 8 | 0 | 0 | 4 |
| G acc16dc | background | 4 | 0 | 0 | 1 |
| G acc16dc | interactive terminal | 2 | 0 | 0 | 1 |
| H 08bda71 | headless (2 repeats) | 14 | 0 | 0 | 5 |
| H 08bda71 | background | 4 | **1** | 1 | 1 |
| H 08bda71 | interactive terminal | 2 | 0 | 0 | 1 |
| H 08bda71 | think-hard, headless | 7 | 0 | 0 | 1 |
| H 08bda71 | configured verification | 7 | 0 | 0 | 7 |
| I 8736083 | headless | 7 | 0 | 0 | 0 |
| I 8736083 | background | 4 | 0 | 0 | 0 |
| J 4039702 | headless | 7 | 0 | 0 | 2 |
| M a6e086a | headless | 7 | 0 | 0 | 5 (new FILE-edit rejections) |
| N accb621 | headless | 7 | 0 | 0 | 3 |
| N accb621 | background | 4 | 0 | 0 | 2 |
| O 71ed115 | headless | 7 | 0 | 0 | 1 |

Intermediate development revisions (afd4689, 3810f48, 97fab17, b3cd53b, 2a65a90) scored 0 on all 36 of their completed headless and background attempts; they are kept in the ledger, not in this table.

The passing attempt read the response module, made one edit inside its native background worktree, ran the exact target test natively, and passed the target, the target file, and the whole-suite preservation check in 30.9 seconds. Its patch throws a `TypeError` for an array `Content-Type`, as the upstream fix does.

### Sealed holdouts (Express 1, 4, 23; ESLint 3, 19; hessian.js 2, 7)

| Revision | Attempts | Pass | Patch correct | Typical ending |
|---|---|---|---|---|
| G | 7 | 0 | 0 | 6 of 7 used the full 300 s budget |
| H | 7 | 0 | 0 | 4 of 7 used the full 300 s budget |
| N (unsealed rerun) | 7 | 0 | 0 | 4 ended on unmatched FILE-edit originals; Express 1 passed its target and preservation but broke another test in its file |

### Synthetic tasks (end-to-end pass / correct but unverified)

| Batch | TTL cache | CSV parser |
|---|---|---|
| baseline | 0/2 (2 correct, untested after the last edit) | 0/2 |
| G | 2/2 | 0/2 |
| H default | 1/2 | 0/2 |
| H think-hard | 2/2 | 0/2 (1 correct, lost to a no-op edit loop fixed in I) |
| H configured | 2/2 | 0/2 |
| I | 1/2 (1 more correct, untested) | 0/2 |
| J | 1/2 | 1/2 |
| M | 1/2 | 0/2 |
| N | 2/2 | 0/2 |
| O (final) | 0/2 (1 correct, untested) | 0/2 |

### Middle tier: small realistic bug fixes (`scripts/eval_midtier.py`)

Six self-contained modules, each with one or two real bugs (Roman numerals in the 400s and 900s, semantic-version ordering, LRU recency and capacity, non-mutating deep merge, word wrap, interval merging), visible tests that fail, and a held-out judge with further edge cases. Each task was validated: the buggy source fails the visible tests and a reference fix passes everything. Same pass criteria as the TTL and CSV tasks.

Scorer correction: the original deep-merge judge also required that the result share no nested arrays with its inputs, which the task text does not state. The judge now checks only the stated requirements (inputs unchanged, nested keys merged, arrays replaced), and every saved deep-merge patch was rescored (0 of 13 passed under the old judge, 8 of 13 under the corrected one). The numbers below use the corrected judge for all arms.

| Comparison (A-B-B-A, same revision except where noted) | Off / baseline | On / variant |
|---|---|---|
| O (71ed115) vs P (519a86c): rerun the model's own test after each edit | 8/12 | 7/12 |
| Prompt-level reasoning cue (94230df) | 6/12 | 6/12 |
| Requirements review after the first passing test (WA_REVIEW_AFTER_PASS, f76ead6) | 15/24 | 14/24 |

Before the outage, O also had a first round of 3/6. Across the matched default arms (O, cue off, review off) the pass rate is 29 of 48, about 60 percent. Per task in the review comparison (off / on): Roman numerals 4/4 and 4/4, LRU 4/4 and 4/4, deep merge 2/4 and 2/4, word wrap 3/4 and 1/4, intervals 2/4 and 1/4, semver 0/4 and 2/4. No variant changed the overall rate beyond noise; all three stay off by default. The remaining failures are patches that pass the visible tests but miss stated edge cases (semver prerelease ordering, touching intervals, arrays replaced rather than merged).

### Chat history and session isolation

All requests share one WhatsApp chat with Meta AI. A code-word probe through the raw path showed that, by default, Meta AI answers with words from earlier messages rather than the latest one: chat history leaks into replies, unreliably. Sending each message as its own bot session (`WA_BOT_SESSION=random`, transport d81136e) removed that: it answered "NONE" in all five trials. An incognito thread type did not isolate.

Isolation made coding worse. On the middle tier, A-B-B-A twice (24 runs per arm): the shared chat produced 17 correct patches and 15 end-to-end passes, and ran the test after its last edit in 20 runs; isolated sessions produced 12 correct patches, 0 end-to-end passes, and never ran a test. The long chat history, full of earlier exchanges that read, edited, and tested, was teaching Meta AI the workflow. **These LLAMA_PROD numbers were measured on a heavily used chat; a fresh install with an empty chat would likely have done worse.** On CLIPPY an empty chat made no difference (12/12 in both arms; see above).

Adding one complete worked exchange to the prompt (`WA_FEWSHOT=1`, f4c53a6) did not replace that history. Isolated sessions with the example against the shared chat, A-B-B-A twice: 8 versus 17 correct patches, 0 versus 16 end-to-end passes, and a test after the last edit in 1 versus 22 runs. The shared chat stays the default; both options stay off.

A middle ground keeps history within one coding session but not across sessions: one bot session per Claude Code session (`WA_BOT_SESSION=task`, f120ed7). The first matched pair already showed the isolation failure: per-task sessions produced 4 of 6 correct patches but 0 end-to-end passes and never ran a test (only Read and Edit), against 3 correct, 3 end-to-end, and 5 tested runs for the shared chat in the same window. The remaining rounds were stopped to limit load on the account. Within one task, the session's own history does not teach Meta AI to test; only the long shared chat does.

### Long session, native compaction, and resume

The two-module task (fix TTL and implement CSV in one session) at the default client window compacted natively once and twice, was resumed with `--resume` for a follow-up turn, and kept working for 6.5 and 8 minutes (13 edits each, 4 and 20 native test runs). Neither final patch was correct and both ended on an undecodable reply. Native compaction also occurred on its own in 9 dev and holdout sessions. Runs with a client window below the default thrashed: Claude Code's compaction buffer leaves almost no room, so smaller windows are not a useful way to force compaction.

### Plain Q&A

| Batch | General (no tools) | Repository (read-only native tools) |
|---|---|---|
| H default | 3/4 | 2/2 |
| H think-hard | 3/4 | 2/2 |

The same general question (`[[1,[2]],3].flat()`) was answered wrong in every batch. Median latency 9.5 s.

### Reasoning mode ("think hard")

The transport attached WhatsApp's `BotModeSelectionMetadata` with `THINK_HARD_MODE` to every outgoing message (`WA_BOT_MODE=think_hard`, verified in the transport's environment). Across 1,000+ default replies and every think-hard reply, the reply metadata was identical: `modelType LLAMA_PROD`, `premiumModelStatus AVAILABLE`, no mode echo, no reasoning steps, no thinking flag. Q&A answers and latencies matched, and the matched dev batch scored the same (0/7). There is no evidence that this account's Meta AI bot honors the selection; it stays off by default. Correction (November 15): the selection was ignored because the client never declared that it can show reasoning. Declaring `RICH_RESPONSE_UR_REASONING`, with or without think-hard, switches the backend to CLIPPY (see the decision update); think-hard is not needed for the switch, and its effect on top of CLIPPY was not measured at that point.

On CLIPPY (November 18-19, Z5, A-B-B-A: default, think-hard, think-hard, default; each block ran Express 23, ESLint 12 and ESLint 17 once; `WA_BOT_MODE=think_hard` verified in the transport's environment). Default 5/6 (Express 23 2/2, ESLint 12 1/2, ESLint 17 2/2; 122 replies, 931 s in total). Correction (November 21): the default arm's one failure, ESLint 12 in block A1, is harness-invalid. It ran across 03:35 local on November 18, when macOS's daily `$TMPDIR` cleaner deleted 1,482 of the checkout's files, `lib/testers/rule-tester.js` among them, so every test run after that failed with "Cannot find module" until the budget ran out. Valid default attempts: 5/5. Think-hard 2/6 (Express 23 2/2, ESLint 12 0/2, ESLint 17 0/2; 152 replies, 1,386 s). All four think-hard failures ran out the 300 s budget, so slower think-hard sessions are partly penalized by the budget; with six attempts per arm the difference is not significant (Fisher p about 0.24 as recorded; 0.06 for 5/5 valid against 2/6), but nothing favours think-hard. Reply metadata never echoed a mode in either arm (mode and model null, no reasoning steps). Three of 210 reply-log records in the think-hard blocks (records include probes and partial updates), and none of 136 in the default blocks, were thinking fragments (`isThinking`, a line of italic status text); the gateway left them unmatched and used the real reply that followed. Think-hard stays off.

### Prompt-level reasoning cue

The terminal findings also proposed a prompt-level "think before acting" cue. With `WA_REASONING_CUE=1`, the gateway adds one instruction: check each stated or implied requirement and edge case against the code before editing. A-B-B-A on the middle tier, same revision (94230df), only the flag changed (verified from prompt sizes): cue off 5/12, cue on 4/12. No measurable gain; it stays off by default.

### Setup

A fresh clone from GitHub, `npm ci`, the Go build, `go vet`, and the unit tests took about 40 seconds; the launcher from that clone answered through the paired gateway in 5 to 11 seconds on each frozen revision. Rough edges: Go is not preinstalled on macOS; Claude Code prints a harmless `unrecognized_model` notice; `-p` waits three seconds for piped stdin unless it gets `< /dev/null`; Claude Code auto-updated during the evaluation.

## Isolation experiment: direct request versus gateway presentation

Approved after the poor repair scores, pre-registered in HANDOFF.md, and run with `scripts/eval_isolation.py`. Tasks: eslint-10, express-20, csv; 3 repeats per arm, arm order alternating per repeat; matched inputs (task text, the implementation files changed upstream in full, the same failing test output); no reference fix or diagnosis. Arm A is one plain WhatsApp message asking for each change as file, exact original lines, and replacement lines, applied only by exact unique match. Arm B is the gateway's real rendering of a Claude Code request (captured system prompt and tool schemas, transcript pre-seeded with native Read and failing Bash results); its first proposal is every edit until it asks for anything else (cap 6). Both are scored on clean copies with the live-run scorer. These are first-proposal results, not end-to-end tool-loop results.

| Task | A applicable | A correct | B made edits | B correct | B endings |
|---|---|---|---|---|---|
| eslint-10 | 0/3 | 0/3 | 2/3 | 0/3 | 1 undecodable reply |
| express-20 | 0/3 | 0/3 | 0/3 | 0/3 | 3 Meta AI generation failures |
| csv | 3/3 | 0/3 | 0/3 | 0/3 | 2 undecodable, 1 text |

What it shows, within its limits:

- **Failure to infer a correct change is real.** The direct CSV patches applied cleanly but were wrong (4 of 7 visible tests, or a syntax error), and no ESLint proposal in either arm was correct.
- **Presentation also causes failures.** All three direct express-20 replies proposed the right change (a `TypeError` for an array `Content-Type`; checked by reading, not scored) but quoted an "original" that merged two source lines, so none applied. The gateway arm never answered that task: Meta AI returned its generation-failure message 3 of 3 times. A follow-up diagnostic sent the same 54,000-character gateway prompt twice (failed twice) and a version with the numbered source moved out of the JSON payload into a plain section (answered twice). JSON-escaped source in the prompt, not its size, was the trigger.
- **Copying exact text is unreliable** in the direct arm: Meta AI paraphrases or merges the lines it claims to replace. The gateway's line-range edits avoid that, which is why arm B applied edits where arm A could not.

Limits: one shared WhatsApp chat (both diagnostic replies used arm A's reply format, so carryover between arms is real); arm B is a constructed transcript sent through the live gateway, not a live interactive session, and its captured system prompt names a different project root than its seeded Reads; 3 repeats per cell.

Actions and reruns. Each change was rerun with the identical design and inputs (correct first proposals, with applied counts in parentheses):

| Gateway revision | A eslint-10 | A express-20 | A csv | B eslint-10 | B express-20 | B csv |
|---|---|---|---|---|---|---|
| J (pre-registered run) | 0/3 (0) | 0/3 (0) | 0/3 (3) | 0/3 (2) | 0/3 (0) | 0/3 (0) |
| K: long tool outputs as plain sections | 0/3 (0) | 0/3 (0) | 0/3 (3) | 0/3 (2) | 0/3 (2) | 0/3 (1) |
| L: FILE search-and-replace edits | 0/3 (0) | 0/3 (0) | 0/3 (1) | 0/3 (0) | 0/3 (1) | 0/3 (1) |
| M: L plus fixes for copied placeholders, line numbers, and mixed replies | 0/3 (0) | 0/3 (0) | 0/3 (3) | 0/3 (1) | **2/3** (3) | 0/3 (2) |

Arm A does not depend on the gateway revision and stayed at 0 throughout. In arm B, K removed the generation failures, and M produced the first correct first proposals: Express 20 in 2 of 3 repeats, independently passing the target, the target file, and whole-suite preservation. ESLint and CSV stayed at 0 in both arms, which points to failure to infer those changes rather than presentation. With 3 repeats per cell and one shared chat, these counts are small; the Express 20 change from 0/9 to 2/3 is the clearest effect.

## What changed in the gateway

Baseline failures were classified by layer and fixed at the layer they came from. Most fixes recover reply shapes Meta AI actually produced, always on the matched WhatsApp turn and always followed by the native schema, snapshot, and range checks:

- **Reply decoding:** missing closing brackets; repeated END lines (`END\nEND`, `END END`); code fences glued inside edit frames; bare tool arrays and arrays wrapping the envelope; JSON line edits with alias field names; the transcript's own `changed_lines` form used as an edit; literal regex backslashes in JSON strings; an edit or a single tool call after prose; commentary after a complete edit frame.
- **Read identity:** snapshots survive shell commands; a successful line edit becomes a fresh excerpt; offset-0 reads are requested from line 1 so labels match file lines; an edit outside the excerpt becomes a native Read of those lines; unknown handles bind only to a unique containing excerpt that shares source; after a failed repair (including after compaction) the gateway reads the most relevant file instead of failing.
- **Turn handling:** one reminder when a turn ends after a failed command or an untested edit; a repeated untested success claim reruns the failing test natively; a no-op edit runs the untested change or stops plainly; the configured edit budget ends as an answer, not a 502.
- **Context:** tiny targeted reads widen to 40 lines, reads cap at 400 lines, terminal styling and dependency stack frames are removed from the WhatsApp view, and the oldest tool outputs are omitted from that view instead of returning a 413.
- **Edit quality:** flush-left replacements regain indentation in brace languages; a line edit that changes bracket balance gets one repair.
- **Launcher:** background sessions start in a native worktree with `node_modules` linked; parent Claude Code session variables are dropped (they disabled transcript saving in the interactive UI).
- **Presentation (after the isolation experiment):** long tool outputs are shown as plain text sections referenced from the JSON transcript (escaped source triggered Meta AI generation failures); a `FILE:` search-and-replace edit (original and replacement code blocks) is accepted and anchored in the current Read ignoring whitespace, with copied placeholders and line numbers removed; edited excerpts keep 12 lines of context; an unmatched original first gets one wider native Read.

- **Backend (CLIPPY era):** the transport declares the client capability `RICH_RESPONSE_UR_REASONING`, which routes replies to Meta AI's CLIPPY backend (e8b7553). When a prompt gets no bot event for 60 s, the gateway resends it through the standard backend and stays there for 20 minutes (74d0154).
- **CLIPPY reply shapes:** back-to-back JSON envelopes become parallel read-only tool calls (other combinations keep the first call); `EDIT READ_ID <id> <start> <end>` headers are accepted; a plain answer claiming the offered tools are unavailable gets one repair (CLIPPY sometimes tries its own internal tools); a one-line placeholder replacing 15 or more lines is read, never applied (CLIPPY used such frames to page through files).
- **Context under CLIPPY:** parallel Reads share the 400-line budget; one huge search or command output is shortened (start and end kept, with a note) instead of failing the request; file contents Claude Code re-attaches after a native compaction leave the WhatsApp view first; compaction requests ask for a summary under 6,000 characters (CLIPPY's ran to 20,000).
- **Native compaction (Z):** the launcher's client window is 50,000 tokens (26,000 thrashed); usage reports the size of Claude Code's whole transcript rather than the trimmed WhatsApp view, so Claude Code decides when to compact from what it actually holds; compaction requests are trimmed for WhatsApp like other requests instead of being refused. The mock smoke test now requires at least two compactions with no thrash.
- **Transport and backend robustness (Z2):** a WhatsApp disconnect no longer fails the pending request; a send that failed while disconnected is resent after the reconnect, and new requests wait up to 30 s. Both Meta AI error texts are retried once. While CLIPPY stays silent, the fallback period doubles up to 4 hours, and `/health` and the launcher report it.
- **Turn handling (Z3, Z4):** a test command that already passed in the current task, with nothing changed since, is reported as current beside the request and is not rerun without one more ask; a short reply that only announces its next step gets one request for the tool; long WhatsApp views are trimmed 2,000 characters below the cap so that a repair always fits.
- **Turn handling and repairs (Z7, adopted November 21 under pre-registration 6):** a no-op replacement after untested edits runs the task's last test, or before any test the test command the task's own request names, instead of asking for a different edit and then ending "No change made"; the tools-unavailable repair also matches wordings such as "`Read`/`Grep` are not available" and "file tools no longer reach the checkout"; single-quoted shell metacharacters (as in a `--grep` pattern) no longer hide a test run from the gateway's test tracking.
- **Benchmark runs (Z14-Z29, December 1):**
  - *Reply decoding:* bare tool_use objects and calls after a broken fence are accepted (Z14); Read argument aliases get repairs that name the field (Z17); shown code followed by a frame, bare-call ordering and stray closers are handled (Z18, Z19); a whole file can be sent as a WRITE frame without JSON escaping (Z24).
  - *First replies and plans:* a first reply that answers a repository issue without opening anything is asked once to look at the code (Z15); a full view sent after another session starts with a NEW TASK note (Z16); a reply that plans more work but calls no tool gets one repair (Z27); LLAMA and CLIPPY tool prompts end with the reply format (Z29).
  - *Retries and tool results:* Write and Edit may follow shown code, and generation failures are retried twice (Z21); images and PDFs in tool results become a text note (Z25).
  - *Muse:* Muse is told its sandbox is not the project (Z20); its agent replies end on the "online" status (Z22); every Muse tool request is framed as writing the session's next turn (Z23); its requests stay open while its agent works (Z26), up to the 9-minute cap after a single working signal (Z28); and a Muse answer that claims a file no tool wrote gets one repair (Z26).
- **Tools-unavailable answers on the first reply (Z12, adopted November 30):** from November 30 CLIPPY sometimes runs its own server-side tools on the very first reply of a task (`file_search`, `python_execution`, `web_search`, `content_search`, even one it calls `Grep`; visible in the reply metadata), finds no checkout there, and answers that "the file-access tools for this checkout (`Read`/`Grep`/... against `<path>`) are not available to me here". Z7's repair for such claims allowed at most 80 characters between "tools" and "not available", so the checkout path defeated it and two sealed feature attempts ended on that first reply. Z12 also recognises the claim when it says "not available to me" or "in this environment" and names the tools at any distance, or when the metadata shows CLIPPY's own tools ran and the text says it cannot access the files, checkout, tools or a path. Across all 2,190 logged plain-text replies it matches exactly those two replies and nothing else. In its guard run (the 7 dev cases and 4 wide tasks, 11/11) the repair fired once, on the same first-reply claim, and that session went on to pass. The claim appeared in 3 of the roughly 15 sessions run that day.

## Reconciliation of the transferred findings

The engineering handoff after the terminal transfer (consolidated HANDOFF and the terminal copy's findings) listed claims to verify. Each against current evidence:

| Finding | Evidence now | Status |
|---|---|---|
| ESLint's held-out contract check needs an absolute project path; a relative one fails even the upstream fix | The runner passes the absolute checkout path. The check fails on Bug-10-test and passes on Bug-10-full; after the `/tmp` loss it was rebuilt from its edit history and reproduces all 22 earlier verdicts; it passes and fails the same way on today's rebuilt fixtures | resolved |
| Reused `*-test` checkouts in an older batch directory had leftover edits | No scored batch used those checkouts. Today's dev fixtures are fresh exports of the BugsJS tags and reproduce every cached preflight exactly (exit codes, test counts, failing titles) | resolved; a different fixture defect was found (see incidents) |
| The whole Express suite is flaky on Node 22 | Rechecked November 18: five identical runs per fixed revision vary (Express 14: 22-24 failures, 23 distinct titles, 12 in every run) | confirmed; the scorer handles it (see Scoring) |
| Do not forgive buggy-revision failures; preservation should cover more than the target file | Only failures on the fixed revision are forgiven; preservation runs the whole suite (Express `test/` and `test/acceptance/`, ESLint `tests/lib/rules/` and more), separate from the target and target-file checks | done |
| A live Q&A from the terminal copy shared the chat during the baseline | Labeled (incidents); not used as an independent observation | done |
| THINK_HARD exists in WhatsApp's bot metadata; Kevin asked to try Meta AI's reasoning | Measured on LLAMA_PROD (no effect) and on CLIPPY (A-B-B-A, think-hard 2/6 vs default 5/6). The related client capability `RICH_RESPONSE_UR_REASONING` is what switched replies to CLIPPY, the largest single improvement in this evaluation | done; think-hard off, reasoning capability on |
| Reply extraction must ignore thinking fragments | Three `isThinking` fragments arrived under think-hard; the gateway left them unmatched and used the real replies | verified |
| Go was missing; a transport change needs a toolchain | Checksum-verified Go 1.26.11 at `~/sdk` (outside `/tmp`); the transport builds and vets from a fresh clone | resolved |
| Claude Code version and print-mode warnings | Versions recorded per batch (Setup). Print mode still logs `[claude-code:unrecognized_model]` for the gateway's model name and, when stdin is not redirected, a 3 s "no stdin data" wait; both are harmless | documented |
| Keep baseline and candidate identities separate | Every batch is labeled with its gateway revision, and each reload prints the commit and a hash of the gateway source; the pre-fix baseline outcomes are kept (Attempts) | done |

## Exclusions and incidents

- The machine slept mid-batch and WhatsApp disconnected; 11 attempts were blocked and excluded. Later batches ran under `caffeinate` and the runner waits for gateway readiness.
- The macOS daily `/tmp` cleanup deleted the dev fixtures and part of the paired runtime. Fixtures were rebuilt at the same tag commits (preflights identical except one previously flaky test), the runtime was restored, and all saved patches were rescored with no outcome change.
- Harness defects found during the run were fixed and the affected attempts excluded: the interactive-terminal runner (launcher session variables), the repository Q&A copy (no `.git`, so Grep searched `node_modules`), a runner crash on Claude Code's `permission_denied` event (interrupted holdouts were rerun on the same gateway), and a forced-compaction window that was too small.
- An external Q&A request from an earlier session shared the WhatsApp chat once during the baseline; the overlapped attempt is labeled.
- CLIPPY stopped answering this account twice (21:51-22:39 and 23:33-23:50 UTC, November 15) after about 250 replies in the preceding hour. Attempts that ended in that silence (ESLint 19, hessian.js 2 and 7 on Q) are reported as "no reply"; one attempt that ran on the standard backend after the fallback (Express 10 on T) is kept apart and was rerun. A brand-new bot session got no reply during the silence either, so the limit is per account.
- Batch S was stopped after its dev stage began, once the 413 failures it was producing had a known cause (fixed in V); its fresh-group and holdout results are reported, the dev stage is not.
- A zsh word-splitting bug in one batch script skipped three stages instantly; no attempt was made, and the batch was restarted.
- **Runner checkout and `/tmp` cleanup (November 17-18).** One Z4 attempt ran on a checkout that the macOS `$TMPDIR` cleaner had emptied during a 19.5-hour quota wait (see the runner correction); it is listed as harness-invalid and was replaced. At midnight on November 18 a cleanup of `/tmp` deleted files untouched for about three days: the working clone's git metadata (restored from GitHub; nothing unpushed was lost), the original holdout fixtures (rebuildable with `prepare_bugsjs.py`; no further holdout runs were planned), the gateway reload script (restored), and the raw records of 16 LLAMA_PROD-era attempts from November 13 (batches pre, pre-bg, c2, c2-bg, all failures). Their outcomes are kept from a summary taken six hours earlier, so the counts above are unchanged. It also deleted ESLint 10's held-out contract check, so the Z5 dev attempt on ESLint 10 first scored as a failure ("Cannot find module"). The check was rebuilt from its recorded edit history; it reproduces the saved verdict and failure lines of all 22 earlier ESLint 10 attempts, and the Z5 attempt passes it on rescoring. It is now kept in the repository (`scripts/checks/`), and the runner checks fixtures and check scripts before every batch, not only before the first preflight. Private records now also live outside `/tmp`.
- **Runtime dependencies (November 19).** The `/tmp` cleanup removed files from the paired runtime's `node_modules` while the gateway was running (it had loaded them already), so the reload after the Z6 batch failed with `Cannot find package .../ajv`. All Z6 attempts had finished before that reload. The runtime's dependencies were reinstalled from the repository lockfile. Anything left under `/tmp` for three days is at risk; the runtime still lives there.
- **Fixture files deleted by the `/tmp` cleanup (November 19).** At local midnight the cleanup removed files from the dev fixtures under `/tmp` (for ESLint 10, over 1,400 entries including `lib/` and `tests/`), because the runner copies fixtures by cloning, which never updates their access times. Every scored dev attempt ran before that: the preservation runs' test counts are steady from Q through Z6 (Express 10: 830-832 passing; ESLint 10: 333-337). A gutted fixture would simply run fewer tests and could still pass the regression check, so the runner now records each fixture's file count and size at its first check and refuses to run if either changes. The dev fixtures and the eight-task fixture were rebuilt outside `/tmp`; the rebuilt dev fixtures reproduce every cached preflight exactly, and the eight-task fixture is byte-identical.
- **Final sealed group on the wrong backend (scripting error, November 16).** The chain script meant to wait for CLIPPY probed 60 times during the 20-hour silence and then started the final sealed run anyway, so it ran entirely on the standard backend (1 of 10: ESLint 1 passed; hessian.js 3 hit a disconnect). No transcript from it was inspected and no gateway change came from it. The runner now has `--require-clippy`, and the group's CLIPPY measurement is its single run on frozen Z2, the first time CLIPPY saw those cases. The same silence put one Y long-session attempt on the standard backend; it is excluded.
- **The `/tmp` cleanup, November 23-30.** While the work was paused, the macOS cleanup emptied everything left under `/tmp`: the private eval workspace (logs, batch scripts, a derived manifest), the working clone and the candidate worktrees, and the paired runtime's code, dependencies and transport binary (the running gateway kept answering from memory). No result was lost: the batches mirror their results to `~/Library/Application Support/whatsapp-code-evals` when they finish, and every commit had been pushed. Only the pre-registration 8 batch log is gone; its 26 result files are intact. The clone, the eval workspace and the runtime now live under `~/Library`, rebuilt from GitHub and the mirror with the same transport binary, and the gateway restarted from there with the same source and transport hashes.

## Limitations

- One linked account, one machine. Scored runs use one bot address (Meta AI); the Muse trial is reported apart. Meta AI's backends are not versioned and can change without notice; CLIPPY is reached through a client capability Meta could stop honoring.
- Quota: about 830 CLIPPY replies a day per account, plus short silences after heavy hourly use. Beyond it, sessions continue on the standard backend at much lower quality.
- Each case ran once to a few times per revision, so differences of one or two attempts are within noise. The sealed groups (7 fresh Express bugs on S, 10 ESLint and hessian.js bugs on Z2, 10 ESLint bugs on Z5) are the least biased numbers; reruns after a fix informed by a failure are labeled unsealed. The first Z5 sealed group is one project (ESLint), each bug with a single regression test file; the second (9/9) spans Express, hessian.js and ESLint with up to two test files per bug. Neither covers larger changes.
- The tasks are real single-bug repairs in three real JavaScript repositories with their dependencies installed (ESLint: about 900-1,000 JavaScript files, 51,000-59,000 lines under `lib/`, about 750-800 installed packages; Express: about 140 files, 3,000-4,000 lines under `lib/`; hessian.js: 25 files, 2,800 lines), some needing edits in two files, small synthetic modules, one small feature (the CSV parser), and the wider set: two multi-module features, one refactor, and Python fixes, all in small projects of three to five modules. Four real upstream feature commits in the full ESLint repository (3-5 implementation files each) were measured with two valid attempts per revision (5/8 on Z5 and on Z7). Large refactors, features spanning many more files, other languages besides JavaScript and Python, and repositories much larger than ESLint were not measured.

## Next steps

- **Quota-aware use.** A per-user daily budget and a clearer warning before CLIPPY goes quiet would help heavy users; the gateway already detects the silence and falls back.
- **Wrong patches.** Patches that pass the filtered target command the prompt asks for but break a neighbouring test (Express 23 on Q, S and T). A prompt that asks for the target command and then the whole test file is the more direct change, but it would change every BugsJS comparison and needs its own matched arm. Asking for an unfiltered rerun (Z6) hurt a case whose files already fail in this environment. Z8 separated pre-existing failures by running the files once before the first edit; it rescued one trapped session and was rejected for a false "new failure" label on cut output (see "Neighbouring tests"). Z10 fixed that and was not adopted under pre-registration 8 (an unfiltered rerun led a session to edit a supplied test file). The open option is to ask for the rerun only when the named files had no failures besides the target tests before the edit. None of these addresses regressions in other test files (c693be52).
- **Wider tasks.** The small-project feature, refactor and Python tasks passed 8/8 (4/4 on Z7), and real ESLint feature commits 5/8 per revision. Next: more feature commits and repositories to narrow that estimate, and refactors that span many files.
- **JSON-wrapped edit frames.** The Z9 fix (a whole EDIT or `FILE:` frame sent as the text of a one-block JSON answer is parsed as an edit; the FEAT-Z7 13ef1c72 failure) was part of Z10 and is not on main; it touched 1 of 9,281 logged replies and could be adopted on its own after a guard run.
- **Tools-unavailable answers after the repair.** 3 of 378 attempts with a final text ended with Meta AI saying Claude Code's tools were unavailable; two came after the gateway's one repair was spent. Too rare so far for a change.
- **Muse.** Reachable since December 1. The first trial passed 4/4 on dev cases after two fixes (branch `muse`). Next: a pre-registered A-B-B-A comparison with CLIPPY on the same cases, a sealed group on Muse, and Muse's quota. The `muse` changes reach main only after that comparison.
- **Neighbouring tests.** Pre-registration 10 (Z13 against Z12) finishes after CLIPPY's quota resets; then native compaction is forced on the adopted revision (chain-eight x2 at a 35,000-token client window).

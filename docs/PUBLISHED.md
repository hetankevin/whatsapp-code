# Published results to compare against

Compiled on December 1, 2026 from the sources listed at the end. Every number was read from the cited page, paper or data file. "Derived" marks a count made from published task files, and "unverified" marks a figure that could not be confirmed from the primary source. This page holds reference numbers only. Our own results are in [EVALUATION.md](EVALUATION.md).

## BugsJS

BugsJS (Gyimesi et al., ICST 2019) has 453 bugs: ESLint 333, Mongoose 29, Express 27, Karma 22, Hexo 12, Hessian.js 9, node-redis 7, Pencilblue 7, Shields 4, Bower 3 [B1, B2]. No published results for agentic coding tools (Claude Code, Codex, SWE-agent, OpenHands) on BugsJS were found.

| System | Model | Result | Bugs | Protocol | Source |
|---|---|---|---|---|---|
| GenProgJS (genetic programming, no LLM) | none | 31 plausible; 12 equal or equivalent to the developer fix (8.8%) | 352 bugs with a failing test, 7 projects | Bug location given (perfect localization); plausible means it passes the tests, then a manual comparison to the developer fix | B3, B4 (TSE, Feb 2025) |
| Zero-shot single-turn repair | Claude 3.5 Haiku / Claude 3.7 Sonnet / GPT-4o / Llama 3.3 70B | 14.5 / 11.7 / 10.6 / 9.1% pass@1 | 72 reproducible single-hunk bugs | The prompt gives the buggy function; 15 samples per bug; plausible only | B5 Table 2 (2026) |
| The same study, with failing-test information in the prompt | o3-mini / Claude 3.7 Sonnet / DeepSeek-R1-distill-70B | 51.4 / 42.4 / 34.8% pass@1 | 100-bug single-function sample | Prompt adds test names, test code and error messages | B5 Table 4 |

Unverified: a fine-tuned GPT-2 reportedly made 3 plausible patches out of 352 in the GenProgJS work; the paper is paywalled and this was not confirmed.

## SWE-bench Verified (500 tasks)

The swebench.com leaderboard data was last updated on February 26, 2026 [S1]. OpenAI stopped reporting this benchmark on February 23, 2026, citing flawed tests and contamination [S2], and Vals archived it on September 1, 2026 [S3]. No Verified numbers were found for Opus 5.5, Sonnet 5.5, Fable 5.1/5.2, GPT-6.x, Gemini 4, Muse Wonder, or Meta AI in WhatsApp.

| Harness | Model | Resolved | Notes | Source |
|---|---|---|---|---|
| Claude Code | Claude Opus 4.8 | 85.8% | The only row run in the Claude Code harness | S3 |
| mini-SWE-agent | Claude Opus 5 / Fable 5 / GPT-5.6 Sol / Gemini 3.7 Flash | 97.0 / 95.0 / 96.2 / 80.8% | Bash-only harness | S3 |
| mini-SWE-agent | Muse Spark / 1.1 / 1.2 | 74.4 / 82.0 / 86.6% | | S3 |
| Meta's own scaffold | Muse Spark | 77.4% | Mean of 15 attempts; Meta patched the tests of 5 tasks; the figure appears in a chart image and is quoted by VentureBeat | S5, S6 (April 2026) |
| mini-SWE-agent 2.0.0 | Claude 4.5 Opus / GPT-5.2 Codex / Gemini 3 Flash | 76.8 / 72.8 / 75.8% | Official board, one attempt | S1 |
| mini-SWE-agent | Llama 4 Maverick / Scout | 21.0 / 9.1% | Official board | S1 (July 2025) |
| mini-SWE-agent 2.0.0 | MiniMax M2.5 / GLM 5 / Kimi K2.5 / DeepSeek V3.2 | 75.8 / 72.8 / 70.8 / 70.0% | Official board, high effort, February 17, 2026 | S1 |
| mini-SWE-agent | Devstral Small (2512) / Qwen3-Coder 480B-A35B Instruct / gpt-oss-120b | 56.4 / 55.4 / 26.0% | Official board (December, August, August 2025) | S1 |

## Terminal-Bench

Default agent time limits, derived from the official task files [T5-T7]: Terminal-Bench 4.0 and 4.1 have 66 tasks with an 8-hour limit each, three of them on a GPU. Terminal-Bench 2.0 and 2.1 have 89 tasks with limits from 10 minutes to 3.3 hours: only build-pov-ray (3.3 h) and sam-cell-seg (2 h) exceed one hour, and none needs a GPU. Leaderboard rules forbid timeout and resource overrides.

| Version | Agent | Model | Score | Notes | Source |
|---|---|---|---|---|---|
| 4.1 | Claude Code | Opus 5.5 max | 65.8 ± 3.1% | 66 tasks × 5 trials; average trial 4,790 s | T1 (September 2026) |
| 4.1 | Claude Code | Fable 5.2 max / Sonnet 5.5 max | 65.8 / 63.9% | average trial about 7,400 s | T1 |
| 4.1 | Antigravity CLI | Gemini 4 Carbon high | 64.5% | | T1 |
| 4.1 | Codex | GPT-6.2 Astra max | 62.1% | | T1 |
| 4.1 | Muse Code | Muse Wonder / Muse Ember / Muse Spark 1.3 | 47.0 / 30.6 / 14.8% | | T1 |
| 4.0 | Claude Code | Opus 5.5 | 66.4% (Anthropic); 64.85% (official submission) | | S4, T5 |
| 2.1 | Claude Code | Fable 5 xhigh / Opus 4.8 high | 83.8 / 78.9% | 89 tasks × 5 trials | T6 |
| 2.1 | Terminus 2 (Vals.ai) | Claude Opus 5.5 / GPT-6 Astra / GPT-5.6 Sol / Claude Fable 5.1 / Claude Sonnet 5.5 / Muse Spark 1.3 Max / Muse Spark 1.2 | 87.64 / 87.27 / 85.77 / 85.02 / 83.15 / 79.03 / 69.66% | One harness for every model, pass@1, 89 tasks; page archived, "As of October 1, 2026" | V1 |
| 2.1 | Codex | GPT-5.5 xhigh | 83.2% | | T6 |
| 2.1 | mini-SWE-agent | Muse Spark 1.1 | 76.2% | | T6 (July 2026) |
| 2.1 | Gemini CLI | Gemini 3.1 Pro | 65.8% | | T6 |
| 2.1 | Muse Code | Muse Spark 1.2 | 82.9% | From Meta's chart, not on the official board | S6 |
| 2.1 | Cursor CLI | Grok 4.5 high | 79.3% | Official submission | T6 |
| 2.1 | Codex | GPT-5.6 Terra / Sol / Luna max | 78.4 / 76.2 / 75.7% | Official submissions; Terra and Luna were submitted twice (July 10: 74.4 and 71.2%; July 11: 78.4 and 75.7%), the later ones are charted | T6 |
| 2.1 | Claude Code | Sonnet 5 high / Opus 4.7 max / GLM-5.1 max | 74.6 / 68.9 / 58.7% | Official submissions | T6 |
| 2.1 | Terminus 2 / Gemini CLI | Gemini 3 Pro high | 73.9 / 65.8% | Official submissions; Gemini 3.1 Pro: 65.6 / 65.8% | T6 |
| 2.0 | Codex CLI / Claude Code / Gemini CLI | GPT-5.2 / Opus 4.5 / Gemini 2.5 Pro | 62.9 / 52.1 / 19.6% | Default effort, at least 5 runs | T2 (January 2026) |
| 2.0 | Meta bash-only scaffold | Muse Spark | 59.0% | CPU-only containers, 15 attempts | S5, S7 (May 2026) |

Artificial Analysis's Coding Agent Index uses Terminal-Bench 4.1 (66 tasks × 3 attempts) as one component; on December 1 it listed, for example, Claude Code + Opus 5.5 at 64.6%, Muse Code + Muse Wonder Full at 59.6% and Muse Code + Muse Spark 1.3 at 29.8% [T3, T4].

## SWE-bench Pro (public set, 731 tasks)

| Harness | Model | Resolve rate | Source |
|---|---|---|---|
| mini-swe-agent | Muse Spark 1.1 / GPT-5.4 xhigh / Muse Spark / Claude Opus 4.6 thinking / Gemini 3.1 Pro thinking | 61.5 / 59.1 / 55.0 / 51.9 / 46.1% (±3.1-3.6) | P1 |
| SWE-agent | Claude Opus 4.5 / Claude Sonnet 4.5 / GPT-5.2 Codex / Qwen3-Coder 480B / Kimi K2 / gpt-oss-120b / Llama 4 Maverick | 45.9 / 43.6 / 41.0 / 38.7 / 27.7 / 16.2 / 5.2% | P1 |

Scale's board had no Claude 5, GPT-5.6/6 or Muse Wonder entry when read (December 15); no measured SWE-bench Pro score for those was found.

## Meta AI in WhatsApp

Meta said Muse Spark powers Meta AI and is coming to Meta AI in WhatsApp (April and May 2026) [M1], and that Muse Spark 1.1 is the updated model powering Meta AI (July 2026) [S8]. The Muse agent is powered by Muse Spark and usable in WhatsApp [M2]. No benchmark run on Meta AI as served in WhatsApp was found, and nothing public mentions the CLIPPY backend label seen in its reply metadata.

## Comparability

- Harnesses differ: most SWE-bench rows use mini-SWE-agent, not Claude Code.
- Consumer Meta AI adds safeguards that Meta says raise false refusals [S7]; results through WhatsApp can differ from Meta's API results.
- Terminal-Bench 4.x allows 8 hours per task and top runs average 80-124 minutes, so a run with a 1-hour cap is not comparable; on 2.x a 1-hour cap affects two tasks.
- Fewer BugsJS bugs reproduce than the 453 listed (352 with a failing test for GenProgJS; 72 of 139 single-hunk bugs in [B5]); all published LLM results on BugsJS are plausible-only, single-turn, and give the model the buggy function.
- SWE-bench Verified and BugsJS are public and probably in training data [S2].
- Trial counts and effort settings vary between sources.

## Sources

- B1 https://bugsjs.github.io/paper/ICST19.pdf
- B2 https://bugsjs.github.io/
- B3 https://doi.org/10.1109/TSE.2024.3497798
- B4 https://doktori.bibl.u-szeged.hu/12219/1/Dissertation.pdf (section 2.7, tables 2.10-2.12)
- B5 https://arxiv.org/abs/2506.03283
- S1 https://github.com/SWE-bench/swe-bench.github.io/blob/master/data/leaderboards.json
- S2 https://openai.com/index/why-we-no-longer-evaluate-swe-bench-verified/
- S3 https://www.vals.ai/benchmarks/swebench
- S4 https://www.anthropic.com/news/claude-opus-5-5
- S5 https://ai.meta.com/static-resource/muse-spark-eval-methodology
- S6 https://venturebeat.com/orchestration/meta-enters-the-ai-coding-wars-with-muse-spark-1-2-and-muse-code-with-persistent-async-background-agents
- S7 https://arxiv.org/abs/2606.12429
- S8 https://ai.meta.com/static-resource/muse-spark-1-1-evaluation-report
- T1 https://www.tbench.ai/leaderboard
- P1 https://labs.scale.com/leaderboard/swe_bench_pro_public (SWE-bench Pro public set, 731 tasks; SWE-agent, entries marked * mini-swe-agent; turn limit 250; read December 15)
- T2 https://arxiv.org/abs/2601.11868 (table 2)
- T3 https://artificialanalysis.ai/agents/coding-agents
- T4 https://artificialanalysis.ai/methodology/coding-agents-benchmarking
- T5 https://github.com/harbor-framework/terminal-bench (tags v4.0.0 and v4.1.0)
- T6 https://github.com/harbor-framework/terminal-bench-2-1 (leaderboard/submissions, 20 files read December 1)
- V1 https://www.vals.ai/benchmarks/terminal-bench-2-1 (Vals.ai Terminal-Bench 2.1 leaderboard, Terminus 2 harness; archived, updated October 1, 2026; read December 15)
- T7 https://github.com/harbor-framework/terminal-bench-2
- M1 https://about.fb.com/news/2026/04/introducing-muse-spark-meta-superintelligence-labs/
- M2 https://about.fb.com/newsroom/2026/09/introducing-muse-personal-ai-agent/

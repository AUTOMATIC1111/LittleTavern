# Measurements

Measured results for Little Tavern. Each section records the setup, method, and raw numbers. These are single-machine observations, not guarantees.

## KV cache reuse

### Default Minimal context

Setup:

- Model: `unsloth-Qwen4-35B-A3B-UD-Q6_K_XL`
- 20 user turns, 11 native tool calls (`roll` 6 times, `js` 5 times), 1 inline artifact macro

Results:

- Turn 1 (cold): 8,567 prompt tokens, 0 cached, 0.0% hit rate
- Turns 2 to 20 (warm): 291,630 prompt tokens, 290,366 cached, 99.57% hit rate
- Uncached tokens on warm turns: 44 to 144 per turn
- Overall including turn 1: 300,197 prompt tokens, 290,366 cached, 96.73% hit rate
- Completion tokens: 1,611

| Turn | Prompt | Cached | Hit | Uncached | Completion | Wall | Tools |
|---:|---:|---:|---:|---:|---:|---:|---|
| 1 | 8,567 | 0 | 0.0% | 8,567 | 98 | 5.47s | - |
| 2 | 17,579 | 17,509 | 99.6% | 70 | 156 | 3.12s | roll |
| 3 | 17,964 | 17,888 | 99.6% | 76 | 80 | 2.52s | js |
| 4 | 9,095 | 9,042 | 99.4% | 53 | 26 | 1.11s | - |
| 5 | 18,397 | 18,335 | 99.7% | 62 | 68 | 2.16s | roll |
| 6 | 18,700 | 18,603 | 99.5% | 97 | 80 | 2.31s | js |
| 7 | 9,473 | 9,423 | 99.5% | 50 | 36 | 1.20s | - |
| 8 | 9,568 | 9,508 | 99.4% | 60 | 182 | 2.77s | artifact (inline) |
| 9 | 9,796 | 9,749 | 99.5% | 47 | 18 | 1.03s | - |
| 10 | 19,839 | 19,766 | 99.6% | 73 | 112 | 2.82s | js |
| 11 | 20,169 | 20,092 | 99.6% | 77 | 75 | 2.21s | roll |
| 12 | 10,198 | 10,146 | 99.5% | 52 | 72 | 1.74s | - |
| 13 | 20,852 | 20,708 | 99.3% | 144 | 152 | 3.00s | js |
| 14 | 21,372 | 21,290 | 99.6% | 82 | 138 | 3.02s | roll, roll |
| 15 | 10,830 | 10,781 | 99.5% | 49 | 30 | 1.16s | - |
| 16 | 21,882 | 21,808 | 99.7% | 74 | 58 | 2.13s | js |
| 17 | 22,131 | 22,071 | 99.7% | 60 | 65 | 2.13s | roll |
| 18 | 11,156 | 11,112 | 99.6% | 44 | 28 | 1.12s | - |
| 19 | 11,232 | 11,183 | 99.6% | 49 | 121 | 2.19s | - |
| 20 | 11,397 | 11,352 | 99.6% | 45 | 16 | 1.03s | - |

### Third-party context comparison

Setup:

- Context builder: Marinara's Spaghetti Recipe, a third-party SillyTavern-style context with 89 blocks
- Model: `Qwen4-35B-A3B-exl3-5.13bpw_h6_ng8`
- Same 20-turn tool schedule

Results:

- Warm turns 2 to 20: 91.60% hit rate
- Overall: 90.76% (317,440 cached of 349,746 prompt tokens)
- Uncached tokens: 32,306 total
- Up to 2,180 tokens of unchanged shared prefix were re-processed per turn
- The cached prefix advanced in 2,048-token steps

That context appends and moves a task block on the latest user message each turn. The moving block ends the shared
prefix before the task block, so the block is re-processed every turn and the cache loses more than the new message alone.

## Chat page load

Setup:

- Browser: Chrome, local server at `http://localhost:9123`
- Profile: `user`, default layout, last chat restored from `localStorage`
- 5 runs per chat and cache mode; values are medians in milliseconds
- Cold: browser cache disabled. Warm: normal cache after one warm-up run
- Displayed: first paint after the message list has messages and both the loading and initializing states are cleared, plus two animation frames
- Chats: 41-message Assistant chat, 600-message `Render load test`, and 1,405-message `Render load test, heavy` under Markdown load demo

| Chat | Messages | Mode | Displayed | Range | Chat fetch | App shell | From chat response to display |
|---|---:|---|---:|---:|---:|---:|---:|
| Small | 41 | Cold | 1,089 ms | 1,064 to 1,164 ms | 8 ms | 35 ms | 743 ms |
| Small | 41 | Warm | 980 ms | 961 to 986 ms | 6 ms | 37 ms | 709 ms |
| Medium | 600 | Cold | 1,237 ms | 1,221 to 1,246 ms | 27 ms | 29 ms | 886 ms |
| Medium | 600 | Warm | 1,144 ms | 1,130 to 1,205 ms | 20 ms | 37 ms | 872 ms |
| Heavy | 1,405 | Cold | 1,364 ms | 1,341 to 1,538 ms | 103 ms | 29 ms | 938 ms |
| Heavy | 1,405 | Warm | 1,259 ms | 1,232 to 1,369 ms | 95 ms | 31 ms | 911 ms |

- `Displayed`: median navigation start to painted chat.
- `Range`: minimum and maximum of the 5 displayed runs.
- `Chat fetch`: median duration of the chat file request.
- `App shell`: median time until the app shell is in the DOM.
- `From chat response to display`: median time between the chat file response and the painted chat.

## jstokens token counting

`public/tokenize.js` is the approximate token counter used for live token displays. It matches `scripts/tokenize.js` in the jstokens corpus repository, where these measurements are produced.

Setup:

- Seven tokenizers: DeepSeek V4.1 Flash, Devstral Small 2 24B, GLM 5.3 Flash, Llama 3.3 70B, Qwen4 35B A3B, gemma 4 31B, and gpt-oss 120b.
- Calibration corpus: 3.7 MB of natural language, code, emoji, and roleplay samples, excluding validation lines.
- Held-out validation: 2,492 lines, 354 KB, 17,444 line-tokenizer pairs.
- Validation lines were not used to calibrate the estimator or its uncertainty bands.

### Calibration corpus results

| Tokenizer | Actual tokens | Approx tokens | Diff/100 | Mean err | Median err | P90 err | Corr |
|---|---:|---:|---:|---:|---:|---:|---:|
| DeepSeek V4.1 Flash | 910,164 | 916,045 | +0.6 | 9.0% | 6.1% | 20.0% | 0.955 |
| Devstral Small 2 24B | 922,969 | 917,172 | -0.6 | 8.5% | 6.1% | 18.5% | 0.929 |
| GLM 5.3 Flash | 909,749 | 915,926 | +0.7 | 10.3% | 6.7% | 23.7% | 0.928 |
| Llama 3.3 70B | 903,975 | 907,945 | +0.4 | 10.0% | 6.5% | 23.1% | 0.908 |
| Qwen4 35B A3B | 925,767 | 919,321 | -0.7 | 7.2% | 5.0% | 16.1% | 0.974 |
| gemma 4 31B | 932,557 | 934,230 | +0.2 | 6.3% | 4.5% | 13.6% | 0.987 |
| gpt-oss 120b | 871,816 | 872,067 | +0.0 | 8.5% | 5.9% | 18.9% | 0.957 |

- `Actual tokens`: exact tokenizer total.
- `Approx tokens`: sum of the approximate counts.
- `Diff/100`: `(approx - actual) / actual * 100`, so positive values overpredict.
- `Mean err`: average per-line absolute error as a percentage of the actual count, so short lines count as much as long ones.
- `Median err`: the middle per-line error; half the lines are better and half are worse.
- `P90 err`: 90% of lines have an error no larger than this value; the worst 10% are above it.
- `Corr`: Pearson correlation between per-line approximate and actual counts.

### Held-out validation results

| Tokenizer | Actual tokens | Approx tokens | Diff/100 | Mean err | Median err | P90 err | Within 10% | Corr |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| DeepSeek V4.1 Flash | 94,174 | 90,742 | -3.6 | 8.2% | 5.9% | 18.7% | 71.4% | 0.922 |
| Devstral Small 2 24B | 95,474 | 90,879 | -4.8 | 7.8% | 5.7% | 17.6% | 72.0% | 0.918 |
| GLM 5.3 Flash | 89,836 | 90,721 | +1.0 | 10.8% | 7.1% | 25.8% | 62.4% | 0.787 |
| Llama 3.3 70B | 89,342 | 89,873 | +0.6 | 10.2% | 6.7% | 24.1% | 64.7% | 0.794 |
| Qwen4 35B A3B | 90,676 | 91,137 | +0.5 | 7.0% | 5.0% | 15.4% | 78.1% | 0.940 |
| gemma 4 31B | 94,231 | 92,627 | -1.7 | 7.2% | 5.0% | 15.4% | 77.4% | 0.919 |
| gpt-oss 120b | 84,797 | 86,378 | +1.9 | 8.7% | 6.3% | 20.0% | 69.8% | 0.918 |
| Overall | 638,530 | 632,357 | -1.0 | 8.6% | 5.9% | 19.4% | 70.8% | 0.862 |

- `Within 10%`: share of lines whose error is at most 10%. The other columns have the same meaning as above.

Natural language mean error is 7.0% (13,062 pairs) and code mean error is 13.3% (4,382 pairs). The worst sections for
the approximate counter are Bengali at 39.9%, Tamil at 39.1%, Hindi at 29.3%, Thai at 27.6%, and noise at 26.9%.
The largest individual errors are short code lines with small token counts, for example 16 estimated tokens against 3
actual tokens.

### Speed

On the same 2,492 validation lines (354 KB), the approximate counter took 36.73 ms median, or about 67,846 lines per second.

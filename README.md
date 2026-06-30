# Healthcare Specialist Agents 🦷🧠❤️👁️🦴

Small command-line agents that play medical specialists: you ask a healthcare
question, the specialist answers. Five agents are included — a **dentist**, a
**neurosurgeon**, a **cardiologist**, an **ophthalmologist**, and an
**orthopedic surgeon**. Runs locally on
[llama.cpp](https://github.com/ggml-org/llama.cpp) (`llama-server`) with the
`gpt-oss-20b-mxfp4` GGUF model.

## Prerequisites

1. Build or install [llama.cpp](https://github.com/ggml-org/llama.cpp), then launch its
   OpenAI-compatible server with the GGUF model (it stays up while you query it):
   ```bash
   ~/llama.cpp/build_cuda_sm121/bin/llama-server \
     -m ~/Documents/models/gpt-oss-20b-mxfp4.gguf \
     --port 8080 -ngl 99 -c 8192
   ```
   - `-ngl 99` offloads all layers to the GPU.
   - `-c 8192` sets the context window — the multi-turn MedQA debate prompts stack several
     specialist reports, so bump this higher if a run overflows the window.

## Setup

```bash
npm install
```

No API key needed — inference is local. Optionally copy `.env.example` to `.env`
to point at a different llama-server host or model id.

## Usage

**Dentist** — ask directly, or run `npm start` for an interactive prompt:

```bash
npm run ask:dentist -- "Why do my gums bleed when I floss?"
```

**Neurosurgeon** — same two modes:

```bash
npm run ask:neuro -- "What can cause frequent tension headaches?"
# or interactively:
npm run ask:neuro
```

**Cardiologist** — same two modes:

```bash
npm run ask:cardio -- "What lifestyle changes lower blood pressure?"
# or interactively:
npm run ask:cardio
```

**Ophthalmologist** — same two modes:

```bash
npm run ask:eye -- "What causes dry, gritty eyes after screen time?"
# or interactively:
npm run ask:eye
```

**Orthopedic surgeon** — same two modes:

```bash
npm run ask:ortho -- "How do I tell a sprained ankle from a broken one?"
# or interactively:
npm run ask:ortho
```

The answer streams to your terminal as it's generated.

## Use as a library

```js
import { askDentist } from "./src/dentistAgent.js";
import { askNeurosurgeon } from "./src/neurosurgeonAgent.js";
import { askCardiologist } from "./src/cardiologistAgent.js";
import { askOphthalmologist } from "./src/ophthalmologistAgent.js";
import { askOrthopedicSurgeon } from "./src/orthopedicSurgeonAgent.js";

console.log(await askDentist("Is a sensitive new filling normal?"));
console.log(await askNeurosurgeon("When is a herniated disc an emergency?"));
console.log(await askCardiologist("What lifestyle changes lower blood pressure?"));
console.log(await askOphthalmologist("What causes sudden eye floaters?"));
console.log(await askOrthopedicSurgeon("How long does a minor ankle sprain take to heal?"));

// Or stream:
await askOrthopedicSurgeon("When should knee pain be seen by a doctor?", {
  onText: (chunk) => process.stdout.write(chunk),
});
```

## MedQA multi-agent debate

Runs the five specialists (plus a sixth **general agent**) over real
[MedQA](https://github.com/jind11/MedQA) USMLE board questions, where each
question has options A–D and a known correct answer.

Ten test-split samples are cached in `data/medqa_test_10.json`. For each sample
the pipeline does:

1. **Independent reports** — all 5 specialists answer with step-by-step
   reasoning and a `Final Answer: X`.
2. **Synthesis** — the general agent merges the 5 reports into one consolidated
   report with its own answer.
3. **Discussion** — the 5 specialists argue one-by-one over the synthesized
   report; after each round the results are shared. If all five agree, the panel
   **terminates with consensus**; otherwise it runs another round (up to
   `MEDQA_MAX_ROUNDS`). If rounds run out, the final answer is a majority vote.

Every agent's output at every phase is saved to its own document.

### Run it

```bash
npm run medqa            # all 10 samples
npm run medqa -- 3       # just the first 3 samples (quicker)
```

> Each model call takes ~10–25s, so a full 10-sample run (200+ calls) can take
> 30–90 minutes on a local machine. Start with `npm run medqa -- 1` to try it.

### Output layout (`output/`)

```
output/
├── summary.md                          # accuracy table across all samples
└── sample_01/
    ├── question.md                     # question, options, gold answer
    ├── 01_reports/<specialist>.md      # 5 independent reports
    ├── 02_synthesis.md                 # general agent's synthesized report
    ├── 03_discussion/round_N/
    │   ├── <specialist>.md             # each agent's argument that round
    │   └── _summary.md                 # shared results for the round
    └── 04_final.md                     # consensus / final answer vs gold
```

### MedQA tuning knobs

| Env var | Default | Purpose |
| --- | --- | --- |
| `MEDQA_MAX_ROUNDS` | `3` | Max discussion rounds before majority vote |
| `MEDQA_SAMPLES` | `10` | How many samples (CLI arg overrides) |
| `MEDQA_OUT` | `output` | Output directory |

## Controlled experiment (`experiment-design.md`)

The repo doubles as a controlled study of *whether multi-agent deliberation
helps* (see `experiment-design.md` for the full pre-registered design). The
instrumented pipeline captures token-level confidence, derives control
conditions for free, and emits a structured `record.json` per question.

```bash
# 1. Run the study (study roster, resumable). Fetches use data/medqa_study_200.json.
MEDQA_DATA=data/medqa_study_200.json MEDQA_OUT=output_study \
  npm run medqa -- --limit 60          # run N questions (resume skips finished ones)

# 2. Aggregate + statistics (accuracy, ECE/Brier, McNemar, Wilcoxon, bootstrap CIs)
npm run analyze                         # -> output_study/analysis_raw.json + metrics.json

# 3. Figures (reliability diagram, accuracy bars, confidence-by-round, flips, scatter)
npm run plots                           # -> report/figs/*.pdf

# 4. Report (report.tex -> report.pdf, numbers filled from metrics.json)
npm run report                          # -> report/report.pdf
```

### What the instrumented pipeline adds

- **Token-level confidence** (`src/specialistAgent.js`): `askSpecialistRich()`
  captures per-token log-probs during reasoning (mean sequence confidence, §6.3);
  `askAnswerToken()` issues a single-token probe and returns the renormalized
  `P(answer|reasoning)` over {A,B,C,D} (the §6.2 primary metric). The chat-template
  control tokens gpt-oss interleaves are filtered out.
- **Study roster** (`MEDQA_ROSTER=study|specialty`, default `study`): GP /
  Cardiologist / Neurologist / Emergency Physician / EBM Specialist + a non-voting
  General Doctor aggregator (`src/agents.js` `getPanel()`).
- **Structured record** (`src/debate.js` → `<sample>/record.json`): per-agent
  answer-token + sequence + verbalized confidence at every phase, opinion-change
  tracking, round aggregates, and the control conditions **C0** (single-agent),
  **C1** (majority, no debate), **C2** (synthesis only) derived from the Phase-1
  data, alongside **E1** (full debate). Markdown outputs are kept for inspection.
- **Analysis** (`src/analyze.js`, `src/stats.py`): ECE/Brier, McNemar exact,
  Wilcoxon, and a question-level cluster bootstrap (B=10⁴) for Δ-accuracy,
  Δ-confidence, and Δ-ECE CIs.
- **Figures + report** (`src/plots.py`, `src/report.py`): reproducible PDF report.

### Headline result (n=60, MedQA test split)

The ensemble effect is real and significant — majority-voting five independent
answers beats a single agent (**C1−C0 = +0.037**, 95% CI [+0.003, +0.073]) — but
**deliberation adds nothing on top of it** (E1−C1 = −0.017, McNemar p=1.0).
Confidence did not rise across rounds and calibration did not improve; 60/60
questions reached unanimous round-1 consensus, so the debate was mostly a
re-affirmation pass. See `report/report.pdf` for the full write-up.

Re-fetch the cached samples any time with:

```bash
curl -s "https://datasets-server.huggingface.co/rows?dataset=GBaker/MedQA-USMLE-4-options&config=default&split=test&offset=0&length=10" > /tmp/r.json
# then map rows -> data/medqa_test_10.json (see git history / scripts)
```

## Configuration

| Env var | Default | Purpose |
| --- | --- | --- |
| `LLAMA_HOST` | `http://127.0.0.1:8080` | Address of the llama-server (OpenAI-compatible API) |
| `LLAMA_MODEL` | `gpt-oss-20b-mxfp4` | Model id sent in the request body |

## Project layout

| File | Purpose |
| --- | --- |
| `src/specialistAgent.js` | Shared core — `askSpecialist()` streams the llama-server chat-completion request |
| `src/prompts.js` | Specialist personas (dentist, neurosurgeon, cardiologist, ophthalmologist, orthopedic surgeon) |
| `src/dentistAgent.js` | `askDentist()` wrapper |
| `src/neurosurgeonAgent.js` | `askNeurosurgeon()` wrapper |
| `src/cardiologistAgent.js` | `askCardiologist()` wrapper |
| `src/ophthalmologistAgent.js` | `askOphthalmologist()` wrapper |
| `src/orthopedicSurgeonAgent.js` | `askOrthopedicSurgeon()` wrapper |
| `src/index.js` | Dentist CLI |
| `src/neurosurgeon.js` | Neurosurgeon CLI |
| `src/cardiologist.js` | Cardiologist CLI |
| `src/ophthalmologist.js` | Ophthalmologist CLI |
| `src/orthopedicSurgeon.js` | Orthopedic surgeon CLI |
| `src/agents.js` | Agent registry (5 specialists + general agent) |
| `src/medqaPrompts.js` | MedQA prompt builders + answer parser |
| `src/debate.js` | Debate orchestration (reports → synthesis → rounds) |
| `src/runMedqa.js` | MedQA runner CLI (`npm run medqa`) |
| `src/io.js` | Document-writing helpers |
| `data/medqa_test_10.json` | 10 cached MedQA test-split samples |

Adding another specialist is two small steps: add a prompt to `src/prompts.js`,
and a one-line wrapper like `src/dentistAgent.js`.

## Notes

- If you see a "Could not reach llama-server" error, make sure `llama-server` is
  running (see Prerequisites) and `LLAMA_HOST` points at the right port.
- Answers are general information, not a substitute for an in-person dental exam.
  The agent is instructed to flag urgent symptoms and recommend professional care.

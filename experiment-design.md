# Experiment Design: Does Multi-Agent Deliberation Improve Confidence and Accuracy of AI Medical Reasoning?

> Status: **design** (not yet fully implemented). This document specifies the rigorous
> experiment; Section 13 maps each piece to the code that already exists and what must be built.
> Baseline we already have: 5-specialist debate on MedQA, local `llama-server` (gpt-oss-20b),
> **8/10 (80%)**, ~16 min/run.

---

## 0. Context

The current framework (see `README.md`, `src/`) runs a panel of LLM "specialist" agents that
(1) answer a medical question independently, (2) have a neutral agent summarize their reports, and
(3) debate over rounds until consensus or a majority vote. It works, and it is **confident** — but
we have not yet measured whether the deliberation *causes* better or better-calibrated answers, or
whether agents simply become more **aligned** (and therefore more confident whether right or wrong).

The goal of this document is to turn that demo into a controlled study that can separate three
effects: (a) gaining accuracy, (b) gaining confidence, (c) becoming better calibrated — and to
isolate the *deliberation* effect from the *multiple-samples* effect via control conditions.

---

## 1. Research Question & Hypotheses

**Research question.** Does iterative multi-agent deliberation increase the aggregate confidence
and/or the accuracy of an LLM panel on medical multiple-choice questions, relative to the same
agents' initial independent responses and to a no-deliberation majority-vote baseline?

**Hypotheses.**

| ID | Statement | Direction |
|----|-----------|-----------|
| **H1 — Confidence growth** | Mean panel confidence (in the chosen answer) increases across deliberation rounds. | + |
| **H2 — Accuracy growth** | Final-consensus accuracy exceeds initial majority-vote accuracy. | + |
| **H3 — Calibration** | Confidence becomes better calibrated to correctness after deliberation (lower ECE). | − (error) |
| **H4 — Deliberation vs. sampling** | The debate condition beats the no-debate majority-vote control by more than chance. | + |
| **H5 — Diversity** *(exploratory)* | A reasoning-diverse panel (cognitive stances) beats a topic-diverse panel (specialties). | + |

Pre-register H1–H4 as confirmatory; treat H5 as exploratory.

---

## 2. Agents

Six roles. The **General Doctor never votes** — it only aggregates.

| Agent | Role / lens | Voting? |
|-------|-------------|---------|
| A — General Practitioner | Broad frontline framing, common presentations | yes |
| B — Cardiologist | Cardiovascular, hemodynamics | yes |
| C — Neurologist | Neuro / localization | yes |
| D — Emergency Physician | Acute care, triage, "first step" reasoning | yes |
| E — Evidence-Based Medicine Specialist | Guidelines, study design, probability/calibration | yes |
| **G — General Doctor (Aggregator)** | Summarize, identify agreements/disagreements, name strongest support & strongest counter-argument, propose a tentative group answer | **no** |

> **Note on the current code.** The implementation currently uses Dentist / Neurosurgeon /
> Cardiologist / Ophthalmologist / Orthopedic Surgeon. For a **general** MedQA benchmark that roster
> is suboptimal — several agents routinely disclaim "this is outside my specialty." The roster above
> (GP / Cardio / Neuro / EM / EBM) is the intended panel; adopting it is a change to
> `src/prompts.js` + `src/agents.js`. Keep the EBM agent — it is the natural driver of calibration.

The aggregator's duties, fixed across runs: summarize, list agreements, list disagreements, name the
strongest supporting argument, name the strongest opposing argument, and give a tentative group
answer (non-binding).

---

## 3. Dataset

A benchmark with **ground truth** is mandatory — without correct answers you can measure confidence
but not improvement.

- **Source:** MedQA (USMLE, 4-option variant, `GBaker/MedQA-USMLE-4-options`).
- **Splits:** use the **test split** for all reported numbers; reserve a small dev slice for prompt
  iteration only (no test leakage).
- **Pilot:** `data/medqa_test_10.json` (n = 10) — exploratory only; not powered for inference. In  the later experiment use 40 samples with Seed = 50
- **Main study:** n = **500** questions, random sample of the test split. (Optional scale-up to
  1,000 for tighter CIs.)
- **Format per item:** `{id, question, options:{A,B,C,D}, answer_idx, answer}` (already the schema
  used by `runMedqa.js`).

---

## 4. Conditions (Controls)

This is the crux for isolating the deliberation effect. Each question is run under **all**
conditions so comparisons are paired.

| Condition | Description | Isolates |
|-----------|-------------|----------|
| **C0 — Single agent** | Each of the 5 agents answers alone; report per-agent accuracy. | Baseline competence |
| **C1 — Majority vote, no debate** | 5 independent reports → majority vote (ties → aggregator). | The *pure sampling* benefit of 5 draws |
| **C2 — Synthesis only** | 5 reports → aggregator picks one answer, **no rounds**. | Aggregation without persuasion |
| **E1 — Full iterative debate** | 5 reports → synthesis → rounds to consensus/majority (the main intervention). | Deliberation |
| **E2 — Diverse panel + red team** *(exploratory)* | 5 cognitive stances + red-team challenge (see `src/diverseAgents.js`). | Reasoning- vs. topic-diversity |

**Key contrast:** C1 vs. E1 is the clean test of H4 (does talking *add* anything beyond voting?).
C1 vs. C0 quantifies the ensemble effect; E1 vs. C2 quantifies the rounds effect.

---

## 5. Procedure (per question)

1. **Phase 1 — Independent reports.** Each of the 5 voting agents answers privately with
   step-by-step reasoning and a `Final Answer: X` line. Confidence is recorded (see §6).
2. **Phase 2 — Aggregation.** The General Doctor produces the structured summary (agreements,
   disagreements, strongest support, strongest counter, tentative answer).
3. **Phase 3 — Deliberation rounds.** Agents respond one at a time to the summary (+ prior round),
   state agree/disagree, answer the strongest counter-argument, and may keep or change their answer
   (change only if genuinely persuaded — no conformity-forcing). After each round: tally positions,
   record per-agent confidence and any opinion change. Apply stopping criteria (§8).
4. **Phase 4 — Decision.** If unanimous → that answer. Else majority vote (ties → aggregator's
   tentative answer). Record final answer, confidence, round reached.

All phases persisted (the current code already writes per-phase Markdown; this design adds a
structured JSON sidecar — §10).

---

## 6. Confidence Measurement  *(the most important addition)*

### 6.1 Why raw token-probability multiplication fails

A response of N tokens has joint probability $\prod_{i=1}^{N} P(t_i)$. Since each $P(t_i) < 1$, the
product decays toward 0 as N grows:

$$0.9 \times 0.8 \times 0.9 \times 0.7 \times \dots \;\xrightarrow{N\to\infty}\; 0$$

So the raw product is **not** a usable confidence signal (longer answers always look less confident).

### 6.2 Primary metric — answer-token probability

The cleanest measure of "confidence in the chosen answer": the model's probability of the answer
**token** (the `A`/`B`/`C`/`D` in `Final Answer: X`), renormalized across the four valid options.

**Recommended procedure (two-step):**
1. Generate the free-form reasoning as today.
2. Issue a **second, single-token completion** with the prompt constrained so the next token is the
   answer letter; request `top_logprobs` for `{A,B,C,D}`. Then:

$$\text{AgentConfidence} = P(\text{answer}\mid \text{reasoning}) = \frac{\exp(\ell_{\text{answer}})}{\sum_{x\in\{A,B,C,D\}} \exp(\ell_x)}$$

where $\ell_x$ is the log-prob of token $x$. This is bounded in $(0,1)$, directly tied to the answer,
and comparable across agents and rounds.

### 6.3 Secondary metric — mean sequence log-probability

For a response $R$ of $N$ tokens with token log-probs $\ell_i = \log P(t_i)$:

$$\bar{\ell}(R) = \frac{1}{N}\sum_{i=1}^{N} \ell_i, \qquad \text{SeqConf}(R) = e^{\bar{\ell}(R)}$$

This is the standard geometric-mean per-token probability. Report it but do **not** treat it as
answer-confidence (fluent text can be wrong).

### 6.4 Tertiary metric — verbalized confidence

Prompt the agent to also output a self-reported score, e.g. `Confidence: 0–100`. Cheap, no
infrastructure, but LLMs are typically over-confident — include it only to *compare* against the
logprob-based metrics (a calibration check on self-report).

### 6.5 Implementation note (our stack)

`llama-server`'s OpenAI-compatible `/v1/chat/completions` supports `logprobs: true` and
`top_logprobs: k`; streamed chunks then carry `choices[].delta.logprobs`. Concretely:
- `src/specialistAgent.js` must add `logprobs: true` (and `top_logprobs`) to the request body and
  extend its SSE parser (`sseLines` → payload parsing) to accumulate `token_logprobs`.
- For the **primary** metric, add a small `askAnswerToken(...)` call that forces a single answer
  token with `top_logprobs` and returns the renormalized `{A,B,C,D}` distribution.
- Store every token log-prob in the JSON record (§10) so metrics can be recomputed offline.

> Without this, the experiment can only measure *verbalized* confidence (§6.4) — which is the weak
> form. Building the logprob path is the single highest-value implementation task.

---

## 7. Metrics

### 7.1 Accuracy

For each question, under each condition:

- $Accuracy_{initial}$ — correctness of the Phase-1 majority vote.
- $Accuracy_{final}$ — correctness of the final consensus/majority.
- Improvement: $\Delta Accuracy = Accuracy_{final} - Accuracy_{initial}$

Report each as a proportion over the 500-question set.

### 7.2 Confidence (per agent, per round)

$$\text{RoundConfidence}_r = \sum_{i=1}^{5} \text{AgentConfidence}_{i,r}, \qquad
  \text{MeanConfidence}_r = \frac{1}{5}\text{RoundConfidence}_r, \qquad
  \text{VarConfidence}_r = \mathrm{Var}_i(\text{AgentConfidence}_{i,r})$$

Variance matters: deliberation should **reduce** disagreement even when answers don't change —
test whether $Var$ shrinks across rounds (a signature of alignment-vs-accuracy).

### 7.3 Opinion-change / persuasion

Record, for each agent each round: `{previous_answer, current_answer, changed, reason}`. Derivatives:
- persuasion rate (fraction of agents who change, per round),
- "right→wrong" vs "wrong→right" flip counts (does debate *fix* or *break* answers?),
- which agent is most persuasive / most persuadable.

### 7.4 Calibration

Confidence can rise while quality falls (e.g. an incorrect answer at confidence 0.95). So compute:

- **Expected Calibration Error (ECE):** bin the 500 predictions by confidence into $M=10$ equal-width
  bins; for bin $b$ let $acc(b)$ = fraction correct and $conf(b)$ = mean confidence, $n_b$ = size:

$$ECE = \sum_{b=1}^{M} \frac{n_b}{N}\,\big|\,acc(b) - conf(b)\,\big|$$

- **Brier score:** $\frac{1}{N}\sum_{i=1}^{N}(\text{conf}_i - \mathbf{1}[\text{correct}_i])^2$ (lower better).
- **Reliability diagram** (acc vs. conf per bin) for round 1 vs. final.

H3 = ECE(final) < ECE(round 1).

---

## 8. Stopping Criteria

"Run until all agree" can loop forever (two stubborn agents). Stop at the first met:

1. **Unanimous consensus** (all 5 answers equal), or
2. **Maximum rounds** reached — `max_rounds = 5`, or
3. **Convergence plateau** — no agent changed its answer between round $r-1$ and $r$.

Always record `rounds_reached` and which criterion fired (for analyzing "easy consensus" vs.
"forced vote").

---

## 9. Statistical Analysis Plan

| Claim | Test | Units |
|-------|------|-------|
| H1 confidence growth | Paired Wilcoxon signed-rank (or paired *t*) on per-question mean confidence, round 1 vs. final | questions |
| H2 accuracy growth | **McNemar's test** on paired correctness (initial majority vs. final) | questions |
| H3 calibration | Compare ECE round 1 vs. final via **bootstrap 95% CI** of ΔECE | bootstrap |
| H4 debate vs. majority | McNemar on E1 vs. C1 correctness; report Δ accuracy with bootstrap 95% CI | questions |
| H5 diversity (exploratory) | McNemar E1 vs. E2 | questions |

- **Multiple comparisons:** Bonferroni (or Benjamini–Hochberg FDR) across H1–H4.
- **Effect sizes:** Δ accuracy (pp), Δ mean confidence, Δ ECE — all with 95% CIs.
- **Sample size / power (main study, n=500):** to detect a Δ = 5 pp accuracy gain from an 80%
  baseline with 80% power at α = 0.05, a paired two-proportion design needs on the order of a few
  hundred discordant pairs; **n = 500 is adequate**, n = 10 (current pilot) is **not** — treat
  current results as exploratory only.
- **Pre-registration:** freeze the agent roster, prompts, stopping rule, and metric definitions
  before running the main 500 set.

---

## 10. Data Schema (JSON per question)

```json
{
  "sample_id": "sample_01",
  "question": "...",
  "options": {"A": "...", "B": "...", "C": "...", "D": "..."},
  "ground_truth": "C",

  "conditions": {
    "C0_single": [
      {"agent": "General Practitioner", "answer": "B", "answer_confidence": 0.71, "correct": false}
    ],
    "C1_majority":  {"answer": "A", "correct": false},
    "C2_synthesis": {"answer": "A", "correct": false},
    "E1_debate":    {
      "rounds": [
        {
          "round": 1,
          "agents": [
            {
              "agent": "Cardiologist",
              "answer": "B",
              "answer_confidence": 0.72,
              "seq_confidence": 0.41,
              "verbalized_confidence": 80,
              "changed": false,
              "previous_answer": null,
              "reason": "..."
            }
          ],
          "round_confidence": 3.64,
          "mean_confidence": 0.73,
          "var_confidence": 0.012,
          "answer_distribution": {"A": 0, "B": 2, "C": 3, "D": 0}
        }
      ],
      "aggregator_summary": {
        "leading_answer": "C",
        "agreements": ["..."],
        "disagreements": ["..."],
        "strongest_support": "...",
        "strongest_counterargument": "..."
      },
      "final": {
        "answer": "C",
        "round_reached": 3,
        "stop_reason": "consensus",
        "confidence": 4.42,
        "correct": true
      }
    }
  }
}
```

Field names mirror the existing Markdown outputs so a JSON sidecar can be emitted alongside
`01_reports/`, `02_synthesis.md`, `03_discussion/`, `04_final.md`.

---

## 11. Expected Outcomes & Interpretation

1. Mean panel confidence rises across rounds (H1) — *expected, easy to show.*
2. Confidence **variance** falls across rounds — expected; if it falls *without* accuracy rising,
   that is evidence of alignment, not learning.
3. Consensus rate rises across rounds; rounds-to-consensus is right-skewed (most settle by round 1–2).
4. Final accuracy exceeds initial majority accuracy (H2) — the real question; effect may be small.
5. Calibration stable or improves (H3); watch for the failure mode below.
6. **Confidence inflation:** some cases show *higher* confidence on an *incorrect* consensus. Flag
   these, report their rate, and analyze separately — they are the most informative failures
   (cf. the groupthink samples in our pilot, where a fast unanimous wrong answer looked maximally confident).

Decision rule for "deliberation helps": H2 **and** H3 both hold **and** E1 > C1 (H4). If only H1
holds, the debate is making the panel more confident, not better.

---

## 12. Threats to Validity / Limitations

- **Single base model.** All "agents" are one model with different prompts → correlated errors and
  shared blind spots (we observed this: unanimous-wrong "consensus"). This caps the diversity
  benefit; H5 (diverse stances) partially addresses it but cannot fully break a confident prior.
- **Answer-extraction fragility.** `Final Answer: X` parsing occasionally fails (seen as `?` under
  load) → needs a retry/forced-single-token answer (which also enables §6.2).
- **Verbalized confidence is unreliable** — do not rely on it alone.
- **Prompt sensitivity.** The "don't conform" instruction is not always honored; conformity
  pressure can convert a correct dissenter to a wrong majority (observed in the pilot).
- **Dataset breadth.** MedQA-USMLE is exam-style; results may not generalize to open-ended clinical
  questions.
- **Compute cost.** Debate ≈ 12–21 model calls/question; n = 500 × 5 conditions is a multi-day run
  on one GPU. Budget accordingly or subsample conditions.

---

## 13. Implementation Roadmap (current code → this design)

Already present (no work): Phase 1 reports, Phase 2 synthesis, Phase 3 rounds, consensus/majority
vote, per-phase Markdown output, `runMedqa.js` summary, the diverse panel (`src/diverseAgents.js`)
for E2.

To build (in priority order):

1. **Confidence capture** — add `logprobs` support to `src/specialistAgent.js` + a constrained
   `askAnswerToken()` for the §6.2 primary metric. *(highest value)*
2. **Structured JSON output** — emit the §10 schema alongside the Markdown in `src/debate.js` /
   `src/io.js`.
3. **Opinion-change tracking** — record `changed/previous_answer/reason` per agent per round.
4. **Control runners** — C0 (single-agent) and C1 (majority-only) are trivial given Phase 1 data;
   add a `--condition` flag to `runMedqa.js`.
5. **Metrics + stats** — a new `src/analyze.js`: ECE, Brier, McNemar, Wilcoxon, bootstrap CIs, and
   the confidence/accuracy/calibration tables.
6. **Roster swap** — replace Dentist/Ophtho/Ortho with GP/EM/EBM in `src/prompts.js` (keep the
   originals behind a flag for backwards-compatibility).
7. **Scale data** — cache a 500-question MedQA test sample (extend `data/`).

---

*Completeness checklist for this document (filled vs. the original sketch): research question
tightened to H1–H5 (§1); agent roster + non-voting aggregator specified (§2); dataset + ground
truth + sample size (§3); control conditions added and mapped to existing code (§4); confidence
method fixed (mean-logprob, answer-token, verbalized) with the `llama-server` logprob
implementation path (§6); Δ-accuracy formula corrected and ECE/Brier defined (§7); stopping rule
formalized incl. plateau (§8); statistical tests + power + multiple-comparison correction (§9);
full JSON schema (§10); interpretation incl. confidence-inflation failure mode (§11); threats
(§12); build roadmap (§13).*

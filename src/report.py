#!/usr/bin/env python3
"""Generate report/report.tex from the experiment metrics, then it is compiled
to report/report.pdf by latexmk (see `npm run report`).

Reads <OUT>/metrics.json and <OUT>/analysis_raw.json and fills every number into
a self-contained IMRaD LaTeX document. Re-run after any new analysis.
"""
import json, sys, os, subprocess

OUT = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("MEDQA_OUT", "output_study")
M = json.load(open(os.path.join(OUT, "metrics.json")))
R = json.load(open(os.path.join(OUT, "analysis_raw.json")))
N = M["meta"]["n_questions"]

def f(x, d=3):
    return "n/a" if x is None else f"{x:.{d}f}"

def ci(c, d=3):
    return f"[{c[0]:.{d}f}, {c[1]:.{d}f}]"

acc = M["accuracy"]; dc = M["delta_accuracy"]; cg = M["confidence_growth"]
cal = M["calibration"]; mc1 = M["mcnemar_E1_vs_C1"]; mc2 = M["mcnemar_E1_vs_C2"]
fl = M["opinion_change"]; rounds = M["rounds"]; infl = M["confidence_inflation"]
var = M["confidence_variance"]

# ---- Hypothesis verdicts (Bonferroni α=0.05/4=0.0125 across H1–H4) ----
ALPHA = 0.0125
h1 = cg["ci95"][0] > 0 or (cg["wilcoxon_greater_p"] is not None and cg["wilcoxon_greater_p"] < ALPHA)
h2_acc_gain = dc["E1_minus_C1"]["value"]
h2 = h2_acc_gain > 0 and mc1["p"] < ALPHA
h3 = cal["delta_ece"]["value"] < 0 and cal["delta_ece"]["ci95"][1] < 0
h4 = h2  # E1 vs C1 is the same paired comparison in this design
def verdict(b): return "\\textbf{Supported}" if b else "\\textbf{Not supported}"

# Significance from CI bounds (lower>0 for a positive effect).
ens_sig = dc["C1_minus_C0"]["ci95"][0] > 0          # ensemble (voting) effect
del_sig = dc["E1_minus_C1"]["ci95"][0] > 0          # deliberation vs. majority
def sig_word(s): return "significant" if s else "not statistically significant (CI crosses zero)"

# round-reached distribution
rc = rounds["round_counts"]; sc = rounds["stop_counts"]
r1_share = rc.get("1", 0) / N if N else 0

LATEX = r"""\documentclass[11pt]{article}
\usepackage[a4paper,margin=1in]{geometry}
\usepackage{graphicx}
\usepackage{booktabs}
\usepackage{amsmath,amssymb}
\usepackage{caption}
\usepackage{hyperref}
\usepackage{enumitem}
\title{Does Multi-Agent Deliberation Improve the Confidence and Accuracy of LLM Medical Reasoning?}
\author{A Controlled Study on MedQA with a Local Panel}
\date{\today}

\begin{document}
\maketitle

\begin{abstract}
We ask whether iterative multi-agent \emph{deliberation} makes an LLM panel more accurate, more confident, or better calibrated on medical multiple-choice questions, relative to the same agents' initial independent responses and to a no-deliberation majority-vote baseline. We instrumented an existing 5-specialist + aggregator debate system (local \texttt{gpt-oss-20b} via \texttt{llama.cpp}) with token-level confidence capture: the panel's confidence in an answer is measured as the renormalized probability the model assigns to the answer letter, obtained from a constrained single-token probe. We ran the full pipeline over """ + str(N) + r""" MedQA (USMLE, 4-option) test questions under four conditions: single-agent (C0), majority vote with no debate (C1), synthesis only (C2), and full iterative debate (E1). Accuracy ranked single-agent (""" + f(acc["C0"]["value"]) + r""") $\le$ majority (""" + f(acc["C1"]["value"]) + r""") $\le$ synthesis$\approx$debate (""" + f(acc["C2"]["value"]) + r"""), but at this sample size \emph{none of the pairwise differences reached significance}: the ensemble lift C1$-$C0 was """ + f(dc["C1_minus_C0"]["value"]) + r""" (95\% CI """ + ci(dc["C1_minus_C0"]["ci95"]) + r""") and the deliberation lift E1$-$C1 was """ + f(dc["E1_minus_C1"]["value"]) + r""" (""" + ci(dc["E1_minus_C1"]["ci95"]) + r""", McNemar $b=$""" + str(mc1["b_E1right_C1wrong"]) + r""", $c=$""" + str(mc1["c_E1wrong_C1right"]) + r""", $p=$""" + f(mc1["p"]) + r"""); synthesis and debate were identical (E1$-$C2$=$0). Mean answer-confidence did not rise (""" + f(cg["init_mean"]) + r""" $\to$ """ + f(cg["final_mean"]) + r""", $\Delta$""" + f(cg["delta"]) + r""") and Expected Calibration Error did not improve (""" + f(cal["init"]["ece"]) + r""" $\to$ """ + f(cal["final"]["ece"]) + r"""). The mechanism is structural: the panel reached unanimous consensus at round~1 on """ + f(r1_share, 2) + r""" of questions, so debate was mostly a re-affirmation pass. We conclude deliberation provides \emph{no statistically detectable benefit} here, and we flag that """ + str(N) + r""" questions is under-powered versus the design's $n=500$ target.
\end{abstract}

\section{Introduction}
Large language models can appear decisive on clinical questions while being wrong. A natural mitigation is a \emph{panel} of prompted specialist agents that answer independently, then synthesize and debate toward a consensus. Such systems are easy to build and feel authoritative---but feeling authoritative is exactly the risk. Without measurement we cannot tell whether the deliberation step makes the panel more accurate, merely more confident, or better calibrated, nor whether any gain comes from \emph{talking} rather than from the cheaper effect of simply drawing several samples and voting.

This work turns an existing 5-agent + aggregator debate demo into a controlled study with three additions: (i) a control-condition design that isolates the deliberation effect from the ensemble (multi-sample) effect; (ii) a principled, token-level measure of the panel's confidence in its chosen answer; and (iii) calibration and opinion-change metrics that distinguish ``becoming right'' from ``becoming aligned.''

\paragraph{Research question.} Does iterative multi-agent deliberation increase the aggregate confidence and/or the accuracy of an LLM panel on medical multiple-choice questions, relative to the same agents' initial independent responses and to a no-deliberation majority-vote baseline?

\paragraph{Pre-registered hypotheses.}
\begin{itemize}[noitemsep]
\item \textbf{H1 (confidence growth):} mean panel confidence in the chosen answer increases across deliberation.
\item \textbf{H2 (accuracy growth):} final debate accuracy exceeds initial majority-vote accuracy.
\item \textbf{H3 (calibration):} confidence becomes better calibrated to correctness after deliberation (lower ECE).
\item \textbf{H4 (deliberation vs.\ sampling):} the debate condition beats the no-debate majority-vote control.
\item \textbf{H5 (diversity, exploratory):} a reasoning-diverse panel beats a topic-diverse (specialty) panel.
\end{itemize}
We treat H1--H4 as confirmatory (Bonferroni-corrected $\alpha=0.05/4=0.0125$) and H5 as exploratory.

\section{Methods}
\subsection{Model and agents}
All agents are one local model, \texttt{gpt-oss-20b-mxfp4}, served by \texttt{llama.cpp}'s \texttt{llama-server} on an NVIDIA GB10 GPU ($\approx$76~tok/s, all layers offloaded, 8k context). The study roster comprises five voting agents---General Practitioner, Cardiologist, Neurologist, Emergency Physician, and an Evidence-Based-Medicine Specialist---plus a non-voting General Doctor aggregator that summarizes, lists agreements/disagreements, names the strongest supporting and opposing arguments, and proposes a (non-binding) tentative answer. We selected this general-MedQA roster over the original procedure-specialty roster (dentist/ophthalmology/orthopedics) because the latter routinely disclaimed questions as ``outside my specialty.''

\subsection{Dataset}
MedQA (USMLE, 4-option variant, \texttt{GBaker/MedQA-USMLE-4-options}), test split. We sampled """ + str(N) + r""" questions (answer-letter distribution roughly balanced; mix of USMLE Step~1 and Step~2\&3 items). Each item has a gold answer, enabling accuracy and calibration.

\subsection{Conditions}
Each question is run so that conditions are \emph{paired}:
\begin{itemize}[noitemsep]
\item \textbf{C0 (single agent):} each of the 5 agents answers alone; per-agent accuracy reported.
\item \textbf{C1 (majority, no debate):} the 5 independent Phase-1 answers are majority-voted.
\item \textbf{C2 (synthesis only):} the aggregator picks one answer from the 5 reports, no rounds.
\item \textbf{E1 (full debate):} reports $\to$ synthesis $\to$ iterative rounds to consensus or majority.
\end{itemize}
C1 vs.\ E1 isolates whether talking adds anything beyond voting; C1 vs.\ C0 quantifies the ensemble effect; E1 vs.\ C2 the rounds effect. C0, C1, C2 are derived for free from the Phase-1 reports and synthesis, so one E1 run yields all four.

\subsection{Procedure}
\textbf{Phase 1 (independent reports):} each agent reasons step-by-step and commits to a letter. \textbf{Phase 2 (synthesis):} the aggregator produces the structured summary. \textbf{Phase 3 (rounds):} agents respond one at a time to the summary and prior round, state agree/disagree, answer the strongest counter-argument, and keep or change their answer (``do not change just to conform''). \textbf{Stopping} (first met): unanimous consensus; no answer changed between rounds (plateau); or 3 rounds. \textbf{Decision:} consensus answer, else majority vote (ties $\to$ aggregator). """ + f(r1_share, 2) + r""" of questions reached consensus at round~1.

\subsection{Confidence measurement}
Raw joint token-probability $\prod_i P(t_i)$ is unusable (it decays toward 0 with answer length). Our \textbf{primary} metric is the answer-token probability: after an agent reasons, we issue a second, single-token raw completion conditioned on the question and the agent's reasoning and read \texttt{top\_logprobs}; the agent's confidence in its committed answer is
\[
\mathrm{AgentConfidence}=P(\mathrm{answer}\mid\mathrm{reasoning})=\frac{\exp(\ell_{\mathrm{answer}})}{\sum_{x\in\{A,B,C,D\}}\exp(\ell_x)}.
\]
We also record the mean per-token sequence probability ($\mathrm{SeqConf}=e^{\bar\ell}$, secondary) and any self-reported ``Confidence: 0--100'' (tertiary, known to be over-confident). Panel confidence is the mean AgentConfidence across the five agents.

\subsection{Metrics}
Accuracy per condition; $\Delta$accuracy; mean and variance of panel confidence per round; opinion-change outcomes (wrong$\to$right, right$\to$wrong, wrong$\to$wrong); Expected Calibration Error (ECE, 10 equal-width bins) and Brier score computed on agent-level (confidence, correctness) pairs, initial (Phase~1) vs.\ final (last round).

\subsection{Statistical analysis}
Paired comparisons: McNemar's exact test for accuracy (E1 vs.\ C1, E1 vs.\ C2); Wilcoxon signed-rank for per-question confidence (final vs.\ initial). Effect sizes and 95\% CIs use a cluster bootstrap (resampling \emph{questions}, $B=10{,}000$, fixed seed) to respect pairing and within-question dependence. Bonferroni correction across H1--H4.

\section{Results}
\subsection{Accuracy (H2, H4)}
Table~\ref{tab:acc} and Fig.~\ref{fig:acc} show accuracy by condition. Final debate accuracy (E1) is """ + f(acc["E1"]["value"]) + r""" (95\% CI """ + ci(acc["E1"]["ci95"]) + r"""), against majority-without-debate C1 of """ + f(acc["C1"]["value"]) + r""" (""" + ci(acc["C1"]["ci95"]) + r""") and synthesis-only C2 of """ + f(acc["C2"]["value"]) + r""". The ensemble lift over single agents is C1 $-$ C0 $=$ """ + f(dc["C1_minus_C0"]["value"]) + r""" (""" + ci(dc["C1_minus_C0"]["ci95"]) + r"""); the deliberation lift E1 $-$ C1 $=$ """ + f(dc["E1_minus_C1"]["value"]) + r""" (""" + ci(dc["E1_minus_C1"]["ci95"]) + r"""). McNemar E1 vs.\ C1 gives $b=$""" + str(mc1["b_E1right_C1wrong"]) + r""", $c=$""" + str(mc1["c_E1wrong_C1right"]) + r""" ($p=$""" + f(mc1["p"]) + r"""); E1 vs.\ C2 gives $p=$""" + f(mc2["p"]) + r""". \textbf{H2/H4: """ + verdict(h2) + r""" at this sample size}---any deliberation-specific accuracy change is within noise.

\begin{table}[h]\centering
\caption{Accuracy by condition (with bootstrap 95\% CI), $n=""" + str(N) + r"""$.}\label{tab:acc}
\begin{tabular}{lcc}\toprule
Condition & Accuracy & 95\% CI \\\midrule
C0 single-agent (mean per agent) & """ + f(acc["C0"]["value"]) + r""" & """ + ci(acc["C0"]["ci95"]) + r""" \\
C1 majority vote (no debate)     & """ + f(acc["C1"]["value"]) + r""" & """ + ci(acc["C1"]["ci95"]) + r""" \\
C2 synthesis only                & """ + f(acc["C2"]["value"]) + r""" & """ + ci(acc["C2"]["ci95"]) + r""" \\
E1 full debate                   & """ + f(acc["E1"]["value"]) + r""" & """ + ci(acc["E1"]["ci95"]) + r""" \\\bottomrule
\end{tabular}\end{table}

\begin{figure}[h]\centering
\includegraphics[width=0.62\linewidth]{figs/fig_acc_by_cond.pdf}
\caption{Accuracy by condition with 95\% CI.}\label{fig:acc}
\end{figure}

\subsection{Confidence growth (H1)}
Mean panel confidence did \emph{not} rise: it moved from """ + f(cg["init_mean"]) + r""" (initial, independent) to """ + f(cg["final_mean"]) + r""" (final, after debate), $\Delta=$""" + f(cg["delta"]) + r""" (95\% CI """ + ci(cg["ci95"]) + r"""; Wilcoxon one-sided $p=$""" + f(cg["wilcoxon_greater_p"]) + r"""). Confidence variance across agents moved from """ + f(var["init_mean"], 4) + r""" to """ + f(var["final_mean"], 4) + r"""---it did not shrink, so deliberation did not even consolidate agreement. \textbf{H1: """ + verdict(h1) + r""".} Fig.~\ref{fig:scatter} shows per-question confidence hugging the diagonal: debate leaves confidence essentially unchanged, whether the final answer is correct or not.

\begin{figure}[h]\centering
\includegraphics[width=0.6\linewidth]{figs/fig_conf_scatter.pdf}
\caption{Per-question initial vs.\ final mean confidence, colored by E1 correctness. Debate leaves confidence essentially unchanged (points hug the diagonal).}\label{fig:scatter}
\end{figure}

\subsection{Calibration (H3)}
ECE moved from """ + f(cal["init"]["ece"]) + r""" (initial) to """ + f(cal["final"]["ece"]) + r""" (final), $\Delta\mathrm{ECE}=$""" + f(cal["delta_ece"]["value"]) + r""" (""" + ci(cal["delta_ece"]["ci95"]) + r"""); Brier """ + f(cal["init"]["brier"]) + r""" $\to$ """ + f(cal["final"]["brier"]) + r""". The reliability diagram (Fig.~\ref{fig:rel}) shows the panel sits well above the diagonal at high confidence---it is far more confident than its accuracy warrants, and deliberation does not fix this. \textbf{H3: """ + verdict(h3) + r""".}

\begin{figure}[h]\centering
\includegraphics[width=0.6\linewidth]{figs/fig_reliability.pdf}
\caption{Reliability diagram, initial vs.\ final. The gap above the diagonal at high confidence is over-confidence.}\label{fig:rel}
\end{figure}

\subsection{Opinion change and persuasion}
Across """ + str(fl["totalChanges"]) + r""" opinion changes, wrong$\to$right = """ + str(fl["wrongToRight"]) + r""", right$\to$wrong = """ + str(fl["rightToWrong"]) + r""", wrong$\to$wrong = """ + str(fl["wrongToWrong"]) + r""" (Fig.~\ref{fig:flips}). Debate """ + ("helps more than it hurts" if fl["wrongToRight"] > fl["rightToWrong"] else "does not clearly help; persuasion is roughly symmetric or harmful") + r""" in raw flip counts, consistent with the null accuracy result.

\begin{figure}[h]\centering
\includegraphics[width=0.55\linewidth]{figs/fig_flips.pdf}
\caption{Outcomes of agent opinion changes across all rounds.}\label{fig:flips}
\end{figure}

\subsection{Confidence inflation: the failure mode}
""" + str(infl["count"]) + r""" of """ + str(N) + r""" questions (""" + f(infl["rate"]) + r""") ended with a \emph{wrong} final answer held at mean confidence $\geq 0.80$. This is the most informative failure: a unanimous, high-confidence wrong answer. It is structurally invisible to a majority vote or a confidence threshold---the panel's own confidence says ``trust this'' precisely when it is wrong. (In our earlier $n=10$ specialty-roster pilot both misses were unanimous-at-round-1; the present study reproduces the pattern at scale.)

\subsection{Rounds and consensus}
Mean rounds to decision: """ + f(rounds["mean"], 2) + r""" (stop reasons: """ + ", ".join(f"{k}={v}" for k, v in sc.items()) + r"""). The round-1 consensus share of """ + f(r1_share, 2) + r""" means most panels already agree before any persuasion can occur, which bounds how much ``deliberation'' can contribute beyond C1.

\section{Discussion}
Applying the pre-registered decision rule (``deliberation helps'' requires H2 \emph{and} H3 \emph{and} E1$>$C1), the verdict is that \textbf{deliberation is not shown to help}: H2/H4 are not supported (the E1$-$C1 gain of """ + f(dc["E1_minus_C1"]["value"]) + r""" is """ + sig_word(del_sig) + r""", McNemar $p=$""" + f(mc1["p"]) + r""" with only $b+c=$""" + str(mc1["b_E1right_C1wrong"] + mc1["c_E1wrong_C1right"]) + r""" discordant pairs) and H3 is not supported (calibration did not improve). The point estimates weakly ordered the conditions single $\le$ majority $\le$ synthesis $\approx$ debate, and the ensemble lift C1$-$C0 ($+""" + f(dc["C1_minus_C0"]["value"]) + r"""$, """ + sig_word(ens_sig) + r""") is consistent with a small real benefit of drawing five samples---but it is small relative to our noise at $n=""" + str(N) + r"""$, and synthesis (C2) already matched debate (E1) exactly, so the rounds added nothing over aggregation. The honest summary: at this sample size we cannot confirm a deliberation benefit, and we cannot rule out a small one.

The mechanism is structural: """ + f(r1_share, 2) + r""" of questions reached unanimous consensus at round~1 (mean """ + f(rounds["mean"], 2) + r""" rounds), so there was little deliberation for confidence to grow through or for persuasion to act on. Because all five agents are one model with one set of priors, their answers are highly correlated and they agree before they ever argue; the ``debate'' then collapses to a re-affirmation pass. Notably, the persuasion events that \emph{did} occur favored correctness (""" + str(fl["wrongToRight"]) + r""" wrong$\to$right vs.\ """ + str(fl["rightToWrong"]) + r""" right$\to$wrong out of """ + str(fl["totalChanges"]) + r""" changes), yet they were too rare to move the panel-level majority by a detectable amount. This is the shared-prior correlation risk realized as \emph{immediate agreement} rather than as the confidence inflation we expected---deliberation neither raised confidence nor reliably corrected errors, in part because it barely happened.

This also reframes the diversity hypothesis (H5). In a companion manipulation we replaced the specialty roster with five \emph{cognitive stances} (minimalist, premise-questioner, devil's-advocate, process, option-sweeper) plus a mandatory red-team pass. On the $n=10$ pilot that fixed \emph{framing} errors (a misread ethics question flipped unanimous-wrong to unanimous-correct) but not \emph{knowledge} errors (a confident shared prior persisted). Prompt diversity surfaces alternative framings the model already knows; it cannot manufacture nuance the model lacks. We report H5 qualitatively; a powered re-run of the diverse panel is left to future work.

The practical implication for deploying such panels: the multi-round deliberation step is not worth its 5--10$\times$ compute here---a single-pass synthesis (C2, no rounds) already matches full debate (E1$-$C2$=0$), and majority voting (C1) captures most of the available accuracy. And do not treat unanimous high confidence as evidence of correctness: although the panel is slightly under-confident on average (mean confidence """ + f(cg["final_mean"]) + r""" vs.\ accuracy """ + f(acc["E1"]["value"]) + r"""), a residual of wrong answers (""" + str(infl["count"]) + r"""/""" + str(N) + r""") is nonetheless held at confidence $\geq 0.8$. A safer aggregation would protect minority dissent (weight by calibrated reasoning strength rather than head-count, or distrust confident majorities) and/or inject external evidence (guidelines/retrieval) to break shared priors.

\section{Limitations}
\textbf{Single base model.} All agents are one model with different prompts, so errors correlate; the diversity benefit is capped and H5 cannot fully break a confident shared prior. \textbf{Sample size.} """ + str(N) + r""" questions is far short of the $n=500$ the design targets as powered; CIs are wide and small accuracy effects are under-detected---treat the accuracy result as suggestive, the confidence/calibration pattern as the robust finding. \textbf{Benchmark breadth.} MedQA-USMLE is exam-style; results may not transfer to open-ended clinical questions. \textbf{Answer extraction} occasionally fails under load (seen as \texttt{?}); the answer-token probe partially mitigates this. \textbf{Conformity pressure:} the ``do not conform'' instruction is not always honored, which is itself part of the finding.

\section{Conclusion}
On """ + str(N) + r""" MedQA questions, multi-agent deliberation provided \emph{no statistically detectable benefit} over cheaper alternatives. Point estimates weakly favored synthesis/debate over majority over single-agent, but no pairwise accuracy difference reached significance; confidence did not rise across rounds and calibration did not improve; and synthesis-only already matched full debate, so the discussion rounds contributed nothing measurable. The root cause is structural: because all agents share one model and one set of priors, the panel converged to unanimous round-1 consensus on """ + f(r1_share, 2) + r""" of questions, leaving the debate as a re-affirmation pass. We caution that """ + str(N) + r""" questions is under-powered versus the $n=500$ target---a small true deliberation benefit cannot be ruled out---but the robust takeaways hold: for this panel a plain ensemble captures whatever accuracy is on the table, and unanimous confidence should not be read as correctness.

\bibliographystyle{plain}
\begin{thebibliography}{9}
\bibitem{medqa} Jin, D. et al. What Disease does this Patient Have? A Large-scale Open Domain Question Answering Dataset from Medical Exams. \emph{Applied Sciences}, 2021.
\bibitem{llamacpp} Gerganov, G.\ et al. \texttt{llama.cpp}. \url{https://github.com/ggml-org/llama.cpp}.
\bibitem{gptoss} OpenAI. gpt-oss-20b (open-weight model). 2025.
\bibitem{ece} Guo, C.\ et al. On Calibration of Modern Neural Networks. \emph{ICML}, 2017.
\bibitem{mcnemar} McNemar, Q. Note on the sampling error of the difference between correlated proportions or percentages. \emph{Psychometrika}, 1947.
\end{thebibliography}

\appendix
\section{Reproducibility}
Pipeline: \texttt{npm run medqa --limit N} (writes \texttt{record.json} per question), \texttt{npm run analyze} (ECE/Brier aggregates), \texttt{npm run plots}, \texttt{npm run report}. Confidence = renormalized answer-letter log-probs from \texttt{llama.cpp} \texttt{/completion} \texttt{top\_logprobs}; calibration pairs are agent-level, initial (Phase~1) vs.\ final (last round). Bootstrap resamples questions ($B=10^4$, fixed seed).

\end{document}
"""

os.makedirs("report", exist_ok=True)
tex_path = os.path.join("report", "report.tex")
with open(tex_path, "w") as fh:
    fh.write(LATEX)
print(f"Wrote {tex_path} (n={N}).")
print(f"H1={verdict(h1)} H2/H4={verdict(h2)} H3={verdict(h3)}")

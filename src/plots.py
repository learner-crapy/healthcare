#!/usr/bin/env python3
"""Generate the figures for the report from analysis_raw.json + metrics.json.

Outputs (PDF) into report/figs/:
  fig_reliability.pdf   reliability diagram, initial vs final calibration
  fig_acc_by_cond.pdf   accuracy by condition (C0/C1/C2/E1) with 95% CI bars
  fig_conf_round.pdf    mean answer-confidence by discussion round
  fig_flips.pdf         opinion-change outcomes (right<->wrong)
  fig_conf_scatter.pdf  per-question init vs final confidence, by correctness
"""
import json, sys, os
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

OUT = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("MEDQA_OUT", "output_study")
FIG = os.path.join("report", "figs")
os.makedirs(FIG, exist_ok=True)

raw = json.load(open(os.path.join(OUT, "analysis_raw.json")))
metrics = json.load(open(os.path.join(OUT, "metrics.json")))
plt.rcParams.update({"font.size": 10, "figure.dpi": 150, "savefig.bbox": "tight"})


def pairs_arr(plist):
    c = np.array([p["conf"] for p in plist if p["conf"] is not None], float)
    ok = np.array([1.0 if p["correct"] else 0.0 for p in plist if p["conf"] is not None], float)
    return c, ok


def reliability(ax, conf, cor, label, color):
    edges = np.linspace(0, 1, 11)
    mids, yacc, yconf, sizes = [], [], [], []
    for i in range(10):
        lo, hi = edges[i], edges[i + 1]
        m = (conf >= lo) & (conf < (hi if i < 9 else hi + 1e-9))
        if m.sum() == 0:
            continue
        mids.append((lo + hi) / 2); yacc.append(cor[m].mean()); yconf.append(conf[m].mean()); sizes.append(m.sum())
    mids = np.array(mids); sizes = np.array(sizes, float)
    ax.plot([0, 1], [0, 1], "k--", lw=0.8, alpha=0.5)
    ax.plot(yconf, yacc, "o-", color=color, label=f"{label} (ECE={ece(conf,cor):.3f})", markersize=6)
    return mids, sizes


def ece(conf, cor, n_bins=10):
    edges = np.linspace(0, 1, n_bins + 1); e = 0.0; n = len(conf)
    for i in range(n_bins):
        lo, hi = edges[i], edges[i + 1]
        m = (conf >= lo) & (conf < (hi if i < n_bins - 1 else hi + 1e-9))
        if m.sum() == 0: continue
        e += m.sum() / n * abs(cor[m].mean() - conf[m].mean())
    return e


# 1. Reliability diagram
fig, ax = plt.subplots(figsize=(4.2, 3.6))
ci, ki = pairs_arr([p for q in raw["perQuestion"] for p in q["init_pairs"]])
cf, kf = pairs_arr([p for q in raw["perQuestion"] for p in q["final_pairs"]])
reliability(ax, ci, ki, "Initial (independent)", "#1f77b4")
reliability(ax, cf, kf, "Final (after debate)", "#d62728")
ax.set_xlabel("Mean answer-token confidence (bin)"); ax.set_ylabel("Empirical accuracy (bin)")
ax.set_xlim(0, 1); ax.set_ylim(0, 1.02); ax.set_title("Reliability diagram"); ax.legend(loc="upper left", fontsize=8)
fig.savefig(os.path.join(FIG, "fig_reliability.pdf")); plt.close(fig)

# 2. Accuracy by condition
acc = metrics["accuracy"]
conds = ["C0", "C1", "C2", "E1"]
labels = ["C0\nsingle", "C1\nmajority", "C2\nsynthesis", "E1\ndebate"]
vals = [acc[c]["value"] for c in conds]
los = [acc[c]["ci95"][1] - acc[c]["value"] for c in conds]
his = [acc[c]["value"] - acc[c]["ci95"][0] for c in conds]
fig, ax = plt.subplots(figsize=(4.2, 3.2))
bars = ax.bar(labels, vals, yerr=[his, los], capsize=4, color=["#bdbdbd", "#9ecae1", "#6baed6", "#08519c"])
for b, v in zip(bars, vals):
    ax.text(b.get_x() + b.get_width() / 2, v + 0.01, f"{v:.2f}", ha="center", fontsize=8)
ax.set_ylabel("Accuracy"); ax.set_ylim(0, 1); ax.set_title("Accuracy by condition (95% CI)")
fig.savefig(os.path.join(FIG, "fig_acc_by_cond.pdf")); plt.close(fig)

# 3. Confidence by round
traj = raw["confidence"]["round_trajectory"]
if traj:
    rs = [t["round"] for t in traj]; ms = [t["mean_conf"] for t in traj]
    # crude SE from per-round n (treat as mean of question-level means)
    fig, ax = plt.subplots(figsize=(4.2, 3.0))
    ax.plot(rs, ms, "o-", color="#08519c")
    for r, m in zip(rs, ms): ax.text(r, m + 0.01, f"{m:.2f}", ha="center", fontsize=8)
    ax.set_xlabel("Discussion round"); ax.set_ylabel("Mean answer-token confidence")
    ax.set_title("Confidence by round"); ax.set_ylim(0, 1)
    # annotate how many questions reached each round
    for t in traj: pass
    fig.savefig(os.path.join(FIG, "fig_conf_round.pdf")); plt.close(fig)

# 4. Opinion-change outcomes
fl = raw["flips"]
cats = ["wrong→right", "right→wrong", "wrong→wrong"]
vals = [fl["wrongToRight"], fl["rightToWrong"], fl["wrongToWrong"]]
colors = ["#2ca02c", "#d62728", "#ff7f0e"]
fig, ax = plt.subplots(figsize=(4.2, 3.0))
bars = ax.bar(cats, vals, color=colors)
for b, v in zip(bars, vals): ax.text(b.get_x() + b.get_width() / 2, v + 0.1, str(v), ha="center", fontsize=9)
ax.set_ylabel("# agent opinion changes"); ax.set_title(f"Opinion changes (total {fl['totalChanges']})")
fig.savefig(os.path.join(FIG, "fig_flips.pdf")); plt.close(fig)

# 5. Per-question init vs final confidence scatter, by E1 correctness
qs = raw["perQuestion"]
init = [q["init_mean_conf"] for q in qs if q["init_mean_conf"] is not None]
final = [q["final_mean_conf"] for q in qs if q["init_mean_conf"] is not None]
corr = [q["E1"]["correct"] for q in qs if q["init_mean_conf"] is not None]
init = np.array(init); final = np.array(final); corr = np.array(corr, bool)
fig, ax = plt.subplots(figsize=(4.2, 3.6))
ax.scatter(init[corr], final[corr], c="#2ca02c", alpha=0.7, label="E1 correct", s=22)
ax.scatter(init[~corr], final[~corr], c="#d62728", alpha=0.7, marker="x", label="E1 wrong", s=30)
lim = [0, 1]; ax.plot(lim, lim, "k--", lw=0.6, alpha=0.5)
ax.set_xlabel("Initial mean confidence (Phase 1)"); ax.set_ylabel("Final mean confidence (after debate)")
ax.set_xlim(0.2, 1.0); ax.set_ylim(0.2, 1.0); ax.set_title("Per-question confidence: init vs final"); ax.legend(fontsize=8)
fig.savefig(os.path.join(FIG, "fig_conf_scatter.pdf")); plt.close(fig)

print(f"Wrote figures to {FIG}/")
print("  ", ", ".join(sorted(os.listdir(FIG))))

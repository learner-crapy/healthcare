#!/usr/bin/env python3
"""Statistical analysis of the MedQA multi-agent experiment.

Reads <OUT>/analysis_raw.json (from src/analyze.js) and writes <OUT>/metrics.json:
  * accuracy by condition (C0/C1/C2/E1) with bootstrap 95% CIs and Δ tests
  * confidence growth (Wilcoxon, paired per question, init vs final)
  * calibration (ECE + Brier) initial vs final, with bootstrap ΔECE CI
  * McNemar exact (E1 vs C1 = H4; E1 vs C2)
  * opinion-change / persuasion summary
  * confidence-inflation cases (wrong answer, high confidence)

Cluster bootstrap resamples QUESTIONS (B=10000, fixed seed) so paired structure
and within-question dependence are respected.
"""
import json, sys, os
import numpy as np
from scipy import stats as S

OUT = sys.argv[1] if len(sys.argv) > 1 else os.environ.get("MEDQA_OUT", "output_study")
RAW = os.path.join(OUT, "analysis_raw.json")
B = 10000
RNG = np.random.default_rng(0)


def load():
    with open(RAW) as f:
        return json.load(f)


def ece(pairs, n_bins=10):
    conf = np.array([p["conf"] for p in pairs if p["conf"] is not None], float)
    cor = np.array([1.0 if p["correct"] else 0.0 for p in pairs if p["conf"] is not None], float)
    if len(conf) == 0:
        return None
    edges = np.linspace(0, 1, n_bins + 1)
    e = 0.0
    for i in range(n_bins):
        lo, hi = edges[i], edges[i + 1]
        m = (conf >= lo) & (conf < (hi if i < n_bins - 1 else hi + 1e-9))
        if m.sum() == 0:
            continue
        e += m.sum() / len(conf) * abs(cor[m].mean() - conf[m].mean())
    return float(e)


def brier(pairs):
    conf = np.array([p["conf"] for p in pairs if p["conf"] is not None], float)
    cor = np.array([1.0 if p["correct"] else 0.0 for p in pairs if p["conf"] is not None], float)
    return None if len(conf) == 0 else float(np.mean((conf - cor) ** 2))


def mcnemar_exact(a, b):
    """a, b: boolean arrays (paired). Returns (b, c, p_two_sided)."""
    a = np.asarray(a, bool); b = np.asarray(b, bool)
    bb = int((a & ~b).sum())  # a right, b wrong
    cc = int((~a & b).sum())  # a wrong, b right
    if bb + cc == 0:
        return bb, cc, 1.0
    k = min(bb, cc)
    p = 2 * S.binomtest(k, bb + cc, 0.5).pvalue
    return bb, cc, float(min(p, 1.0))


def boot(func, qs, b=B):
    """Cluster bootstrap over question indices. func(qs[idx]) -> scalar."""
    idx_all = np.arange(len(qs))
    out = np.empty(b)
    for i in range(b):
        idx = RNG.choice(idx_all, size=len(qs), replace=True)
        out[i] = func([qs[j] for j in idx])
    return float(np.percentile(out, 2.5)), float(np.percentile(out, 97.5))


def main():
    d = load()
    qs = d["perQuestion"]
    n = len(qs)
    M = {}

    # ---- Accuracy by condition ----
    def acc_cond(qs, key):
        return np.mean([1 if q[key]["correct"] else 0 for q in qs])
    def acc_c0(qs):
        return np.mean([q["C0_mean_correct"] for q in qs])

    for name, fn in [("C0", acc_c0), ("C1", lambda qs: acc_cond(qs, "C1")),
                     ("C2", lambda qs: acc_cond(qs, "C2")), ("E1", lambda qs: acc_cond(qs, "E1"))]:
        lo, hi = boot(fn, qs)
        M.setdefault("accuracy", {})[name] = {"value": float(fn(qs)), "ci95": [lo, hi]}

    # Δ accuracy with paired cluster bootstrap
    def delta(fn_a, fn_b):
        def g(qs):
            return fn_a(qs) - fn_b(qs)
        return g
    for tag, fa, fb in [("E1_minus_C1", lambda qs: acc_cond(qs, "E1"), lambda qs: acc_cond(qs, "C1")),
                        ("E1_minus_C2", lambda qs: acc_cond(qs, "E1"), lambda qs: acc_cond(qs, "C2")),
                        ("C1_minus_C0", lambda qs: acc_cond(qs, "C1"), acc_c0)]:
        lo, hi = boot(delta(fa, fb), qs)
        M.setdefault("delta_accuracy", {})[tag] = {"value": float(fa(qs) - fb(qs)), "ci95": [lo, hi]}

    # ---- McNemar (paired correctness) ----
    e1c = [q["E1"]["correct"] for q in qs]
    c1c = [q["C1"]["correct"] for q in qs]
    c2c = [q["C2"]["correct"] for q in qs]
    bb, cc, p = mcnemar_exact(e1c, c1c)
    M["mcnemar_E1_vs_C1"] = {"b_E1right_C1wrong": bb, "c_E1wrong_C1right": cc, "p": p}
    bb2, cc2, p2 = mcnemar_exact(e1c, c2c)
    M["mcnemar_E1_vs_C2"] = {"b": bb2, "c": cc2, "p": p2}

    # ---- Confidence growth (Wilcoxon, paired per question) ----
    init = np.array([q["init_mean_conf"] for q in qs], float)
    final = np.array([q["final_mean_conf"] for q in qs], float)
    mask = ~(np.isnan(init) | np.isnan(final))
    try:
        w = S.wilcoxon(final[mask], init[mask], zero_method="wilcox", alternative="greater")
        wp = float(w.pvalue)
    except Exception as e:
        wp = None
    dconf = float(np.mean(final[mask] - init[mask]))
    lo, hi = boot(lambda qs: np.mean([q["final_mean_conf"] - q["init_mean_conf"] for q in qs]), qs)
    M["confidence_growth"] = {
        "init_mean": float(np.mean(init[mask])), "final_mean": float(np.mean(final[mask])),
        "delta": dconf, "ci95": [lo, hi], "wilcoxon_greater_p": wp, "n": int(mask.sum()),
    }

    # Variance shrinkage
    iv = np.array([q.get("init_var_mean") if "init_var_mean" in q else np.nan for q in qs], float)
    M["confidence_variance"] = {
        "init_mean": d["confidence"]["init_var_mean"],
        "final_mean": d["confidence"]["final_var_mean"],
    }

    # ---- Calibration (ECE/Brier) initial vs final ----
    flat_init = [p for q in qs for p in q["init_pairs"]]
    flat_final = [p for q in qs for p in q["final_pairs"]]
    ece_i, ece_f = ece(flat_init), ece(flat_final)
    bri_i, bri_f = brier(flat_init), brier(flat_final)
    # bootstrap ΔECE (cluster over questions)
    def ece_init(qs):
        return ece([p for q in qs for p in q["init_pairs"]])
    def ece_final(qs):
        return ece([p for q in qs for p in q["final_pairs"]])
    lo_d, hi_d = boot(lambda qs: ece_final(qs) - ece_init(qs), qs)
    M["calibration"] = {
        "init": {"ece": ece_i, "brier": bri_i, "n_pairs": len(flat_init)},
        "final": {"ece": ece_f, "brier": bri_f, "n_pairs": len(flat_final)},
        "delta_ece": {"value": ece_f - ece_i, "ci95": [lo_d, hi_d]},
    }

    # ---- Opinion-change / persuasion ----
    M["opinion_change"] = d["flips"]
    M["rounds"] = {
        "mean": d["rounds"]["mean_rounds"],
        "stop_counts": d["rounds"]["stop_counts"],
        "round_counts": d["rounds"]["round_counts"],
        "trajectory": d["confidence"]["round_trajectory"],
    }

    # ---- Confidence-inflation cases (wrong answer, high mean final conf) ----
    inflate = []
    for q in qs:
        if not q["E1"]["correct"] and q["final_mean_conf"] is not None and q["final_mean_conf"] >= 0.8:
            inflate.append({"id": q["id"], "final": q["E1"]["answer"], "gold": q["gold"],
                            "final_mean_conf": q["final_mean_conf"], "init_mean_conf": q["init_mean_conf"],
                            "rounds": q["E1"]["rounds"], "stop": q["E1"]["stop"]})
    M["confidence_inflation"] = {"count": len(inflate), "rate": len(inflate) / n, "cases": inflate}

    M["meta"] = {"n_questions": n, "roster": d["meta"]["roster"], "bootstrap_B": B}

    with open(os.path.join(OUT, "metrics.json"), "w") as f:
        json.dump(M, f, indent=2)

    # ---- console summary ----
    def ci(c): return f"[{c[0]:.3f}, {c[1]:.3f}]"
    print(f"=== MedQA experiment stats (n={n}, roster={d['meta']['roster']}) ===")
    print("Accuracy by condition:")
    for k in ["C0", "C1", "C2", "E1"]:
        a = M["accuracy"][k]; print(f"  {k}: {a['value']:.3f} {ci(a['ci95'])}")
    print("Δ accuracy:")
    for k, v in M["delta_accuracy"].items():
        print(f"  {k}: {v['value']:+.3f} {ci(v['ci95'])}")
    print(f"McNemar E1 vs C1: b={bb} c={cc} p={p:.4f}  | E1 vs C2: b={bb2} c={cc2} p={p2:.4f}")
    c = M["confidence_growth"]
    print(f"Confidence init={c['init_mean']:.3f} → final={c['final_mean']:.3f} (Δ={c['delta']:+.3f} {ci(c['ci95'])}, Wilcoxon p={c['wilcoxon_greater_p']})")
    print(f"Variance init={M['confidence_variance']['init_mean']:.4f} → final={M['confidence_variance']['final_mean']:.4f}")
    cal = M["calibration"]
    print(f"ECE init={cal['init']['ece']:.3f} → final={cal['final']['ece']:.3f} (Δ={cal['delta_ece']['value']:+.3f} {ci(cal['delta_ece']['ci95'])})")
    print(f"Brier init={cal['init']['brier']:.3f} → final={cal['final']['brier']:.3f}")
    print(f"Opinion changes: {M['opinion_change']}")
    print(f"Confidence-inflation (wrong & conf≥0.8): {M['confidence_inflation']['count']}/{n}")
    print(f"Wrote {os.path.join(OUT, 'metrics.json')}")


if __name__ == "__main__":
    main()

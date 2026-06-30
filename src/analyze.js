#!/usr/bin/env node
// Aggregate all per-question record.json files into the paired arrays that the
// statistical analysis needs. Pure aggregation (no inference) — stats live in
// src/stats.py. Writes <OUT>/analysis_raw.json.
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";

const OUT_DIR = process.argv[2] ?? process.env.MEDQA_OUT ?? "output_study";

function loadRecords() {
  const records = [];
  for (const name of readdirSync(OUT_DIR)) {
    const p = path.join(OUT_DIR, name, "record.json");
    if (!existsSync(p)) continue;
    try {
      records.push(JSON.parse(readFileSync(p, "utf8")));
    } catch (e) {
      console.warn(`skip ${p}: ${e.message}`);
    }
  }
  return records.sort((a, b) => a.sample_id.localeCompare(b.sample_id));
}

const onlyNum = (xs) => xs.filter((x) => typeof x === "number" && Number.isFinite(x));

const records = loadRecords();
if (!records.length) {
  console.error(`No record.json found under ${OUT_DIR}. Run the experiment first.`);
  process.exit(1);
}

// Per-question paired data + flattened calibration pairs.
const perQuestion = [];
const calibInitial = []; // {conf, correct} per agent, Phase 1
const calibFinal = []; // {conf, correct} per agent, final round reached
const confByRound = {}; // round -> [per-question mean confidence]
let flips = { rightToWrong: 0, wrongToRight: 0, wrongToWrong: 0, rightToRight: 0, totalChanges: 0 };

for (const r of records) {
  const gold = r.ground_truth;
  const c0 = r.conditions.C0_single; // 5 agents
  const initConfs = onlyNum(c0.map((a) => a.answer_confidence));
  const initMeanConf = initConfs.length ? initConfs.reduce((s, x) => s + x, 0) / initConfs.length : null;

  // Calibration pairs: initial (Phase 1) and final (last E1 round) per agent.
  // Derive `correct` from answer==gold so analysis is robust to older records.
  for (const a of c0) {
    if (typeof a.answer_confidence === "number")
      calibInitial.push({ conf: a.answer_confidence, correct: a.answer === gold });
  }

  const e1 = r.conditions.E1_debate;
  const lastRound = e1.rounds[e1.rounds.length - 1];
  const finalConfs = onlyNum(lastRound.agents.map((a) => a.answer_confidence));
  const finalMeanConf = finalConfs.length ? finalConfs.reduce((s, x) => s + x, 0) / finalConfs.length : null;

  for (const a of lastRound.agents) {
    if (typeof a.answer_confidence === "number")
      calibFinal.push({ conf: a.answer_confidence, correct: a.answer === gold });
  }

  // Confidence trajectory: per-round mean confidence (avg over questions).
  for (const rd of e1.rounds) {
    if (typeof rd.mean_confidence === "number") {
      (confByRound[rd.round] ??= []).push(rd.mean_confidence);
    }
    // Opinion-change classification (rounds >= 2 carry previous answers).
    for (const a of rd.agents) {
      if (!a.changed) continue;
      flips.totalChanges += 1;
      const prevRight = a.previous_answer === gold;
      const curRight = a.answer === gold;
      if (prevRight && !curRight) flips.rightToWrong += 1;
      else if (!prevRight && curRight) flips.wrongToRight += 1;
      else if (!prevRight && !curRight) flips.wrongToWrong += 1;
      else flips.rightToRight += 1; // right->right shouldn't happen but guard
    }
  }

  perQuestion.push({
    id: r.sample_id,
    gold,
    init_mean_conf: initMeanConf,
    final_mean_conf: finalMeanConf,
    init_pairs: c0.map((a) => ({ conf: a.answer_confidence ?? null, correct: a.answer === gold })),
    final_pairs: lastRound.agents.map((a) => ({ conf: a.answer_confidence ?? null, correct: a.answer === gold })),
    final_var_conf: typeof lastRound.var_confidence === "number" ? lastRound.var_confidence : null,
    C0_mean_correct: r.conditions.C0_mean_correct,
    C1: { answer: r.conditions.C1_majority.answer, correct: r.conditions.C1_majority.correct },
    C2: { answer: r.conditions.C2_synthesis.answer, correct: r.conditions.C2_synthesis.correct },
    E1: {
      answer: e1.final.answer,
      correct: e1.final.correct,
      rounds: e1.final.round_reached,
      stop: e1.final.stop_reason,
    },
    // disagreement at round 1 (how many distinct answers) — proxy for "needed debate"
    round1_distinct: new Set(lastRound.agents.map((a) => a.answer)).size,
  });
}

const n = perQuestion.length;
const acc = (sel) => perQuestion.filter(sel).length / n;
const meanArr = (arr) => (arr.length ? arr.reduce((s, x) => s + x, 0) / arr.length : null);
const roundTraj = Object.keys(confByRound)
  .map(Number)
  .sort((a, b) => a - b)
  .map((rk) => ({ round: rk, mean_conf: meanArr(confByRound[rk]), n: confByRound[rk].length }));

// initial variance: per-question variance of the 5 Phase-1 confidences (mean over questions)
const initVarPerQ = records.map((r) => {
  const xs = onlyNum(r.conditions.C0_single.map((a) => a.answer_confidence));
  if (xs.length < 2) return null;
  const m = meanArr(xs);
  return xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length;
});
const finalVarPerQ = records.map((r) => {
  const lr = r.conditions.E1_debate.rounds[r.conditions.E1_debate.rounds.length - 1];
  const xs = onlyNum(lr.agents.map((a) => a.answer_confidence));
  if (xs.length < 2) return null;
  const m = meanArr(xs);
  return xs.reduce((s, x) => s + (x - m) ** 2, 0) / xs.length;
});
const meanNoNull = (xs) => meanArr(xs.filter((x) => x !== null));

const out = {
  meta: {
    out_dir: OUT_DIR,
    n_questions: n,
    roster: records[0]?.roster,
  },
  accuracy: {
    C0_single_mean: acc((q) => false) /* replaced below */,
    C0_mean_correct: meanArr(perQuestion.map((q) => q.C0_mean_correct)),
    C1_majority: acc((q) => q.C1.correct),
    C2_synthesis: acc((q) => q.C2.correct),
    E1_debate: acc((q) => q.E1.correct),
  },
  perQuestion,
  calibInitial,
  calibFinal,
  confidence: {
    init_mean: meanArr(perQuestion.map((q) => q.init_mean_conf)),
    final_mean: meanArr(perQuestion.map((q) => q.final_mean_conf)),
    init_var_mean: meanNoNull(initVarPerQ),
    final_var_mean: meanNoNull(finalVarPerQ),
    round_trajectory: roundTraj,
  },
  flips,
  rounds: {
    mean_rounds: meanArr(perQuestion.map((q) => q.E1.rounds)),
    stop_counts: perQuestion.reduce((m, q) => ((m[q.E1.stop] ??= 0), (m[q.E1.stop] += 1), m), {}),
    round_counts: perQuestion.reduce((m, q) => ((m[q.E1.rounds] ??= 0), (m[q.E1.rounds] += 1), m), {}),
  },
};
out.accuracy.C0_single_mean = out.accuracy.C0_mean_correct;

writeFileSync(path.join(OUT_DIR, "analysis_raw.json"), JSON.stringify(out, null, 2), "utf8");

const p = (x, d = 3) => (typeof x === "number" ? x.toFixed(d) : "n/a");
console.log(`Analyzed ${n} questions (roster ${out.meta.roster}).`);
console.log(`Accuracy:  C0=${p(out.accuracy.C0_mean_correct)}  C1=${p(out.accuracy.C1_majority)}  C2=${p(out.accuracy.C2_synthesis)}  E1=${p(out.accuracy.E1_debate)}`);
console.log(`Confidence: init=${p(out.confidence.init_mean)} final=${p(out.confidence.final_mean)} | var init=${p(out.confidence.init_var_mean, 4)} final=${p(out.confidence.final_var_mean, 4)}`);
console.log(`Rounds: mean=${p(out.rounds.mean_rounds, 2)} stop=${JSON.stringify(out.rounds.stop_counts)}`);
console.log(`Flips: ${JSON.stringify(out.flips)}`);
console.log(`Wrote ${path.join(OUT_DIR, "analysis_raw.json")}`);

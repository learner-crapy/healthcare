import path from "node:path";

import { askSpecialistRich, askAnswerToken } from "./specialistAgent.js";
import { getPanel } from "./agents.js";
import {
  buildReportPrompt,
  buildSynthesisPrompt,
  buildDiscussionPrompt,
  formatQuestion,
  parseAnswer,
} from "./medqaPrompts.js";
import { ensureDir, writeDoc } from "./io.js";

const MAX_ROUNDS = Number(process.env.MEDQA_MAX_ROUNDS ?? 3);
const VALID = ["A", "B", "C", "D"];

/** Condense free-form text (for summaries / "reason" fields). */
function condense(text, n = 260) {
  return (text || "").replace(/\s+/g, " ").trim().slice(0, n);
}

/** Arithmetic mean of an array of numbers (null on empty input). */
function mean(xs) {
  const vals = xs.filter((x) => typeof x === "number" && Number.isFinite(x));
  if (!vals.length) return null;
  return vals.reduce((s, x) => s + x, 0) / vals.length;
}

/**
 * Extract a self-reported 0–100 confidence if the agent verbalized one.
 * @param {string} text
 * @returns {number|null}
 */
function parseVerbalizedConfidence(text) {
  if (!text) return null;
  const m = [...text.matchAll(/confidence[^0-9]{0,12}(\d{1,3})\s*(?:%|\b\/\s*100)?/gi)];
  if (!m.length) return null;
  const v = Number(m[m.length - 1][1]);
  if (Number.isNaN(v) || v < 0 || v > 100) return null;
  return v;
}

/** Answer-token confidence in a committed letter, with graceful fallback. */
async function confidenceFor(system, sample, reasoning, letter) {
  try {
    const at = await askAnswerToken({
      systemPrompt: system,
      question: sample.question,
      options: sample.options,
      reasoning,
    });
    return { dist: at.dist, confidence: at.dist[letter] ?? null, chosen: at.chosen };
  } catch {
    return { dist: null, confidence: null, chosen: null };
  }
}

/** True when every committed answer is the same non-empty letter. */
function isConsensus(answersByKey) {
  const values = Object.values(answersByKey).filter(Boolean);
  return values.length === Object.keys(answersByKey).length && values.every((v) => v === values[0]);
}

/** Majority vote; ties are broken toward the synthesis answer when it is tied. */
function majorityVote(answersByKey, fallback) {
  const counts = {};
  for (const a of Object.values(answersByKey)) {
    if (a) counts[a] = (counts[a] || 0) + 1;
  }
  const max = Math.max(...Object.values(counts));
  const tied = Object.entries(counts)
    .filter(([, n]) => n === max)
    .map(([letter]) => letter);
  if (tied.length > 1 && fallback && tied.includes(fallback)) return fallback;
  return tied[0] ?? fallback ?? "?";
}

/**
 * Run the full instrumented pipeline for one MedQA sample: independent reports →
 * synthesis → discussion rounds → decision. Captures answer-token + sequence
 * confidence at every phase, tracks opinion changes, and derives the control
 * conditions C0/C1/C2 from the Phase-1 data. Writes Markdown AND a record.json.
 *
 * @param {object} sample
 * @param {string} outDir
 * @param {(msg: string) => void} [log]
 * @param {object} [opts]
 * @param {{specialists: Array, aggregator: object}} [opts.panel]
 * @param {number} [opts.maxRounds]
 * @returns {Promise<object>} the full §10-style record
 */
export async function runSample(sample, outDir, log = () => {}, opts = {}) {
  const panel = opts.panel ?? getPanel();
  const maxRounds = opts.maxRounds ?? MAX_ROUNDS;
  const { specialists, aggregator } = panel;
  const sampleDir = path.join(outDir, sample.id);
  ensureDir(sampleDir);

  writeDoc(
    path.join(sampleDir, "question.md"),
    `# ${sample.id}\n\n${formatQuestion(sample)}\n\n*Gold answer: ${sample.answer_idx} — ${sample.answer}*\n`,
  );

  // ---- Phase 1: independent specialist reports (feeds C0, C1, and E1) ----
  const reportsDir = path.join(sampleDir, "01_reports");
  const c0 = [];
  const reportTextByKey = {}; // full text, for the synthesis prompt
  const answers = {}; // current committed answer per agent (carried into rounds)
  const initialAnswers = {};

  for (const spec of specialists) {
    log(`    report: ${spec.key} ...`);
    const rich = await askSpecialistRich(spec.system, buildReportPrompt(sample), {});
    const answer = parseAnswer(rich.text) ?? "?";
    const { confidence } = await confidenceFor(spec.system, sample, rich.text, answer);
    const verbalized = parseVerbalizedConfidence(rich.text);

    answers[spec.key] = answer;
    initialAnswers[spec.key] = answer;
    reportTextByKey[spec.key] = rich.text;
    c0.push({
      agent: spec.label,
      answer,
      answer_confidence: confidence,
      seq_confidence: rich.seqConf,
      verbalized_confidence: verbalized,
      correct: answer === sample.answer_idx,
    });
    writeDoc(
      path.join(reportsDir, `${spec.key}.md`),
      `# ${spec.label} — initial report\n\n**Final answer: ${answer}** (token-conf ${confidence != null ? confidence.toFixed(3) : "n/a"}, seq-conf ${rich.seqConf != null ? rich.seqConf.toFixed(3) : "n/a"})\n\n${rich.text}\n`,
    );
    log(`      -> ${answer} (conf ${confidence != null ? confidence.toFixed(2) : "?"})`);
  }

  // ---- Phase 2: aggregator synthesis (feeds C2 and E1) ----
  log(`    synthesis: ${aggregator.key} ...`);
  const reportsForSynth = specialists.map((s) => ({
    label: s.label,
    text: reportTextByKey[s.key],
    answer: initialAnswers[s.key],
  }));
  const synthRich = await askSpecialistRich(aggregator.system, buildSynthesisPrompt(sample, reportsForSynth));
  const synthText = synthRich.text;
  const synthAnswer = parseAnswer(synthText) ?? "?";
  const { confidence: synthConf, chosen: synthChosen } = await confidenceFor(aggregator.system, sample, synthText, synthAnswer);
  const synthVerbalized = parseVerbalizedConfidence(synthText);
  writeDoc(
    path.join(sampleDir, "02_synthesis.md"),
    `# ${aggregator.label} — synthesized report\n\n**Final answer: ${synthAnswer}** (token-conf ${synthConf != null ? synthConf.toFixed(3) : "n/a"})\n\n${synthText}\n`,
  );
  log(`      -> synthesis ${synthAnswer} (conf ${synthConf != null ? synthConf.toFixed(2) : "?"})`);

  // ---- Phase 3: discussion rounds (E1) ----
  const discDir = path.join(sampleDir, "03_discussion");
  const rounds = [];
  let priorSummary = null;
  let consensus = false;
  let stopReason = "max_rounds";
  let roundsReached = 0;
  let prevRoundAnswers = { ...answers };

  for (let round = 1; round <= maxRounds; round++) {
    roundsReached = round;
    const roundDir = path.join(discDir, `round_${round}`);
    const agentRounds = [];
    const roundAnswers = {};

    for (const spec of specialists) {
      log(`    discuss r${round}: ${spec.key} ...`);
      const previous = answers[spec.key];
      const prompt = buildDiscussionPrompt({
        sample,
        synthesis: { text: synthText, answer: synthAnswer },
        priorSummary,
        currentRoundSoFar: agentRounds.map((r) => ({ label: r.label, answer: r.answer, text: r.reason })),
        ownPreviousAnswer: previous,
        roundNumber: round,
      });
      const rich = await askSpecialistRich(spec.system, prompt, {});
      const current = parseAnswer(rich.text) ?? previous;
      const { confidence } = await confidenceFor(spec.system, sample, rich.text, current);
      const verbalized = parseVerbalizedConfidence(rich.text);
      const changed = current !== previous;
      answers[spec.key] = current;
      roundAnswers[spec.key] = current;

      agentRounds.push({
        agent: spec.label,
        answer: current,
        answer_confidence: confidence,
        seq_confidence: rich.seqConf,
        verbalized_confidence: verbalized,
        changed,
        previous_answer: changed ? previous : null,
        correct: current === sample.answer_idx,
        reason: condense(rich.text),
      });
      writeDoc(
        path.join(roundDir, `${spec.key}.md`),
        `# ${spec.label} — discussion round ${round}\n\n**Current answer: ${current}**${changed ? ` (changed from ${previous})` : ""} (token-conf ${confidence != null ? confidence.toFixed(3) : "n/a"})\n\n${rich.text}\n`,
      );
      log(`      -> ${current}${changed ? ` (was ${previous})` : ""} (conf ${confidence != null ? confidence.toFixed(2) : "?"})`);
    }

    const confs = agentRounds.map((a) => a.answer_confidence).filter((c) => typeof c === "number");
    const meanConf = confs.length ? confs.reduce((s, c) => s + c, 0) / confs.length : null;
    const varConf = confs.length > 1 ? confs.reduce((s, c) => s + (c - meanConf) ** 2, 0) / confs.length : null;
    const dist = { A: 0, B: 0, C: 0, D: 0 };
    for (const a of agentRounds) if (VALID.includes(a.answer)) dist[a.answer] += 1;

    rounds.push({
      round,
      agents: agentRounds,
      round_confidence: confs.length ? confs.reduce((s, c) => s + c, 0) : null,
      mean_confidence: meanConf,
      var_confidence: varConf,
      answer_distribution: dist,
    });

    writeDoc(
      path.join(roundDir, "_summary.md"),
      `# Discussion round ${round} — shared results\n\n## Answers this round\n` +
        agentRounds.map((r) => `- **${r.agent}**: ${r.answer} (conf ${r.answer_confidence != null ? r.answer_confidence.toFixed(2) : "?"})${r.changed ? ` ← changed from ${r.previous_answer}` : ""}`).join("\n") +
        "\n",
    );
    priorSummary = agentRounds.map((r) => `- ${r.agent} answered ${r.answer}: ${r.reason}`).join("\n");

    consensus = isConsensus(roundAnswers);
    const plateau = specialists.every((s) => roundAnswers[s.key] === prevRoundAnswers[s.key]) && round > 1;
    prevRoundAnswers = { ...roundAnswers };

    log(`    round ${round}: answers=[${specialists.map((s) => roundAnswers[s.key]).join(" ")}] consensus=${consensus}${plateau ? " plateau" : ""}`);
    if (consensus) {
      stopReason = "consensus";
      break;
    }
    if (plateau) {
      stopReason = "plateau";
      break;
    }
  }

  // ---- Phase 4: decision ----
  const finalAnswer = consensus ? Object.values(answers)[0] : majorityVote(answers, synthAnswer);
  const correct = finalAnswer === sample.answer_idx;
  const finalConfs = rounds[rounds.length - 1].agents.map((a) => a.answer_confidence).filter((c) => typeof c === "number");
  const finalMeanConf = finalConfs.length ? finalConfs.reduce((s, c) => s + c, 0) / finalConfs.length : null;

  // ---- Control conditions derived from Phase 1 / synthesis ----
  const c1Answer = majorityVote(initialAnswers, synthAnswer);
  const c0MeanConf = mean(c0.map((a) => a.answer_confidence));

  writeDoc(
    path.join(sampleDir, "04_final.md"),
    `# ${sample.id} — final result\n\n` +
      `- E1 final answer: **${finalAnswer}** — stop: ${stopReason} after ${roundsReached} round(s)\n` +
      `- C0 per-agent: ${c0.map((a) => `${a.agent.split(" ")[0]}=${a.answer}${a.correct ? "✅" : "❌"}`).join(", ")}\n` +
      `- C1 majority (no debate): **${c1Answer}** ${c1Answer === sample.answer_idx ? "✅" : "❌"}\n` +
      `- C2 synthesis: **${synthAnswer}** ${synthAnswer === sample.answer_idx ? "✅" : "❌"}\n` +
      `- Gold: **${sample.answer_idx}** — ${sample.answer}\n` +
      `- Correct (E1): ${correct ? "✅ yes" : "❌ no"}\n`,
  );

  const record = {
    sample_id: sample.id,
    roster: panel.roster,
    question: sample.question,
    options: sample.options,
    ground_truth: sample.answer_idx,
    conditions: {
      C0_single: c0,
      C0_mean_confidence: c0MeanConf,
      C0_mean_correct: c0.filter((a) => a.correct).length / c0.length,
      C1_majority: { answer: c1Answer, correct: c1Answer === sample.answer_idx, mean_confidence: c0MeanConf },
      C2_synthesis: {
        answer: synthAnswer,
        correct: synthAnswer === sample.answer_idx,
        answer_confidence: synthConf,
        verbalized_confidence: synthVerbalized,
      },
      E1_debate: {
        rounds,
        aggregator_summary: { leading_answer: synthAnswer, text: synthText },
        final: {
          answer: finalAnswer,
          round_reached: roundsReached,
          stop_reason: stopReason,
          mean_confidence: finalMeanConf,
          correct,
        },
      },
    },
  };
  writeDoc(path.join(sampleDir, "record.json"), JSON.stringify(record, null, 2));

  return {
    id: sample.id,
    finalAnswer,
    gold: sample.answer_idx,
    correct,
    consensus: stopReason === "consensus",
    stopReason,
    rounds: roundsReached,
    synthAnswer,
    answers: { ...answers },
    record,
  };
}

export { getPanel };

// Prompt builders and answer parsing for the MedQA debate.

/** One-line condensed view of a longer text (for summaries). */
function condense(text, n = 280) {
  return (text || "").replace(/\s+/g, " ").trim().slice(0, n);
}

/** Render a sample's question and its four options. */
export function formatQuestion(sample) {
  const o = sample.options;
  return `Question:\n${sample.question}\n\nOptions:\nA. ${o.A}\nB. ${o.B}\nC. ${o.C}\nD. ${o.D}`;
}

const ANSWER_RULES = `Rules:
- Even if this question is outside your specialty, you MUST still analyze it and commit to exactly one option. Bring your specialist perspective where relevant.
- Keep your reasoning focused (a few short, clinical steps — roughly 120-200 words).
- End with a final line in EXACTLY this format: "Final Answer: X" where X is one of A, B, C, D.`;

/** Phase 1 — an independent specialist report. */
export function buildReportPrompt(sample) {
  return `You are answering a USMLE-style medical board question.

${formatQuestion(sample)}

Provide:
1. "Reasoning:" — your step-by-step clinical reasoning.
2. The required final-answer line.

${ANSWER_RULES}`;
}

/** Phase 2 — the general agent synthesizes the five reports. */
export function buildSynthesisPrompt(sample, reports) {
  const joined = reports
    .map((r) => `### Report from ${r.label} (answer: ${r.answer})\n${r.text}`)
    .join("\n\n");
  return `Below is a USMLE-style question and five independent specialist reports. Synthesize them into ONE consolidated report.

${formatQuestion(sample)}

## Specialist reports
${joined}

Provide:
1. "Synthesis:" — reconcile the reasoning, note where the specialists agree and disagree, and weigh which argument is strongest.
2. End with a final line in EXACTLY this format: "Final Answer: X" (one of A, B, C, D).`;
}

/** Phase 3 — one specialist's turn in a discussion round. */
export function buildDiscussionPrompt({
  sample,
  synthesis,
  priorSummary,
  currentRoundSoFar,
  ownPreviousAnswer,
  roundNumber,
}) {
  const context =
    roundNumber === 1
      ? `This is discussion round 1. The consolidated report under discussion proposes answer ${synthesis.answer}:
"""
${synthesis.text}
"""`
      : `Shared results from the previous round:
${priorSummary}`;

  const spokenThisRound = currentRoundSoFar.length
    ? `Colleagues who have already spoken THIS round:
${currentRoundSoFar.map((r) => `- ${r.label} → ${r.answer}: ${condense(r.text)}`).join("\n")}`
    : `You are the first to speak this round.`;

  return `You are on a clinical panel working toward a single agreed answer for a USMLE-style question.

${formatQuestion(sample)}

${context}

${spokenThisRound}

Your previously committed answer was ${ownPreviousAnswer}.

From your specialist perspective:
1. State clearly whether you AGREE or DISAGREE with the current leading answer, and why.
2. Respond to the strongest opposing argument.
3. Keep or change your answer based on the merits — do not change just to conform.
Keep it concise (about 120-180 words). End with a final line in EXACTLY this format: "Final Answer: X" (one of A, B, C, D).`;
}

/**
 * Extract the chosen option letter from an agent's response.
 * @param {string} text
 * @returns {("A"|"B"|"C"|"D"|null)}
 */
export function parseAnswer(text) {
  if (!text) return null;
  // Take the LAST match — agents often restate options before committing.
  // The separator class [^A-Za-z]* tolerates markdown/punctuation such as
  // "Final Answer:** A", "Final Answer: (B)", or "answer is **C**".
  const grab = (re) => {
    const m = [...text.matchAll(re)];
    return m.length ? m[m.length - 1][1].toUpperCase() : null;
  };
  return (
    grab(/final\s*answer\b[^A-Za-z]*(?:option\s*)?([ABCD])\b/gi) ||
    grab(/\banswer\b(?:\s*is)?[^A-Za-z]*(?:option\s*)?([ABCD])\b/gi) ||
    null
  );
}

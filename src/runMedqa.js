#!/usr/bin/env node
import { readFileSync, existsSync, writeFileSync } from "node:fs";
import path from "node:path";

import { runSample, getPanel } from "./debate.js";
import { ensureDir, writeDoc } from "./io.js";

const DATA_FILE = process.env.MEDQA_DATA ?? "data/medqa_test_10.json";
const OUT_DIR = process.env.MEDQA_OUT ?? "output_study";
const RESUME = (process.env.MEDQA_RESUME ?? "1") !== "0";

/**
 * CLI: `npm run medqa -- --limit 50 --offset 0 --force --roster study`
 * A bare number is treated as --limit (back-compat with `npm run medqa -- 3`).
 */
function parseArgs(argv) {
  const opts = { limit: Number(process.env.MEDQA_SAMPLES ?? 10), offset: 0, force: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--limit") opts.limit = Number(argv[++i]);
    else if (a === "--offset") opts.offset = Number(argv[++i]);
    else if (a === "--force") opts.force = true;
    else if (a === "--roster") process.env.MEDQA_ROSTER = argv[++i];
    else if (/^\d+$/.test(a)) opts.limit = Number(a);
  }
  return opts;
}

/** Flatten a record.json (cached or fresh) into the summary-row shape. */
function rowFromRecord(record) {
  const e1 = record.conditions.E1_debate;
  return {
    id: record.sample_id,
    finalAnswer: e1.final.answer,
    gold: record.ground_truth,
    E1: e1.final.correct,
    C1: record.conditions.C1_majority.correct,
    C2: record.conditions.C2_synthesis.correct,
    C0: record.conditions.C0_mean_correct, // fraction correct (0..1)
    stopReason: e1.final.stop_reason,
    rounds: e1.final.round_reached,
    record,
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const maxRounds = Number(process.env.MEDQA_MAX_ROUNDS ?? 3);
  const panel = getPanel();

  const all = JSON.parse(readFileSync(DATA_FILE, "utf8"));
  const slice = all.slice(opts.offset, opts.offset + opts.limit);
  ensureDir(OUT_DIR);

  const rows = [];
  let skipped = 0;
  for (let i = 0; i < slice.length; i++) {
    const sample = slice[i];
    const recordPath = path.join(OUT_DIR, sample.id, "record.json");
    if (RESUME && !opts.force && existsSync(recordPath)) {
      console.log(`=== ${sample.id} (${i + 1}/${slice.length}) [cached] ===`);
      rows.push(rowFromRecord(JSON.parse(readFileSync(recordPath, "utf8"))));
      skipped++;
      continue;
    }
    console.log(`\n=== ${sample.id} (${i + 1}/${slice.length}) [roster ${panel.roster}] ===`);
    const t0 = Date.now();
    const result = await runSample(sample, OUT_DIR, (m) => console.log(m), { panel, maxRounds });
    const secs = ((Date.now() - t0) / 1000).toFixed(0);
    console.log(
      `  done in ${secs}s | E1=${result.finalAnswer}${result.correct ? "✅" : "❌"} C1=${rowFromRecord(result.record).C1 ? "✅" : "❌"} C2=${result.record.conditions.C2_synthesis.correct ? "✅" : "❌"} | gold ${result.gold} | ${result.stopReason}/r${result.rounds}`,
    );
    rows.push(rowFromRecord(result.record));
  }

  writeSummary(rows, { total: slice.length, skipped, roster: panel.roster });
  writeFileSync(
    path.join(OUT_DIR, "records.json"),
    JSON.stringify(rows.map((r) => r.record), null, 2),
    "utf8",
  );
  console.log(`\nDone. ${rows.length - skipped} run, ${skipped} cached. Wrote ${path.join(OUT_DIR, "summary.md")}`);
}

function writeSummary(rows, meta) {
  const n = Math.max(rows.length, 1);
  const pct = (x) => ((100 * x) / n).toFixed(1);
  const e1 = rows.filter((r) => r.E1).length;
  const c1 = rows.filter((r) => r.C1).length;
  const c2 = rows.filter((r) => r.C2).length;
  const c0 = rows.reduce((s, r) => s + (r.C0 ?? 0), 0) / n; // mean fraction correct
  const body = rows
    .map((r) => `| ${r.id} | ${r.finalAnswer} | ${r.gold} | ${r.E1 ? "✅" : "❌"} | ${r.C1 ? "✅" : "❌"} | ${r.C2 ? "✅" : "❌"} | ${r.stopReason}/r${r.rounds} |`)
    .join("\n");

  writeDoc(
    path.join(OUT_DIR, "summary.md"),
    `# MedQA multi-agent experiment — summary\n\n` +
      `Roster: **${meta.roster}** | Samples: ${rows.length} (run ${rows.length - meta.skipped}, cached ${meta.skipped}) | max rounds ${process.env.MEDQA_MAX_ROUNDS ?? 3}\n\n` +
      `| Condition | Accuracy |\n|---|---|\n` +
      `| C0 single-agent (mean fraction correct per agent) | ${(100 * c0).toFixed(1)}% |\n` +
      `| C1 majority vote, no debate | ${c1}/${rows.length} (${pct(c1)}%) |\n` +
      `| C2 synthesis only | ${c2}/${rows.length} (${pct(c2)}%) |\n` +
      `| E1 full debate | ${e1}/${rows.length} (${pct(e1)}%) |\n\n` +
      `| Sample | Final (E1) | Gold | E1 | C1 | C2 | Stop |\n|---|---|---|---|---|---|---|\n${body}\n`,
  );
}

main().catch((error) => {
  console.error("Error:", error.message);
  process.exit(1);
});

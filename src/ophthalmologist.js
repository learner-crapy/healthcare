#!/usr/bin/env node
import { createInterface } from "node:readline/promises";
import { stdin, stdout, argv, exit } from "node:process";

import { askOphthalmologist } from "./ophthalmologistAgent.js";

/**
 * Read the question from CLI args, or prompt interactively if none given.
 * @returns {Promise<string>}
 */
async function getQuestion() {
  const fromArgs = argv.slice(2).join(" ").trim();
  if (fromArgs) {
    return fromArgs;
  }

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    return (await rl.question("👁️  Ask the ophthalmologist a question: ")).trim();
  } finally {
    rl.close();
  }
}

async function main() {
  const question = await getQuestion();

  if (!question) {
    console.error("No question provided.");
    exit(1);
  }

  stdout.write("\nDr. Vision:\n");
  await askOphthalmologist(question, {
    onText: (chunk) => stdout.write(chunk),
  });
  stdout.write("\n");
}

main().catch((error) => {
  console.error(`\nError: ${error.message}`);
  exit(1);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { askAnswerToken, askSpecialistRich } from "../src/specialistAgent.js";

const OPTS = { A:"a", B:"b", C:"c", D:"d" };

// Mock /completion returning top_logprobs where D is strongly favored.
function mockFetchDistro(perPos) {
  return async (url, init) => {
    const body = JSON.parse(init.body);
    if (String(url).endsWith("/completion")) {
      const completion_probabilities = perPos.map((top) => ({
        token: top[0].token, logprob: top[0].logprob,
        top_logprobs: top.map(({ token, logprob }) => ({ token, logprob })),
      }));
      return { ok: true, json: async () => ({ completion_probabilities }) };
    }
    throw new Error("unexpected call " + url);
  };
}

test("askAnswerToken softmax picks the strongest letter and sums to 1", async () => {
  // pos0 chosen "**", but ' D' present at -1.3; pos1 'D' at -0.18 (commit).
  const fetch = mockFetchDistro([
    [{ token: " **", logprob: -0.8 }, { token: " D", logprob: -1.3 }, { token: " A", logprob: -3 }],
    [{ token: "D", logprob: -0.18 }, { token: "C", logprob: -5.2 }],
  ]);
  const r = await askAnswerToken({
    systemPrompt: "x", question: "q", options: OPTS, reasoning: "r", fetch,
  });
  assert.equal(r.chosen, "D");
  assert.ok(r.confidence > 0.6, "D should dominate: " + r.confidence);
  const sum = r.dist.A + r.dist.B + r.dist.C + r.dist.D;
  assert.ok(Math.abs(sum - 1) < 1e-9);
  assert.ok(r.dist.D > r.dist.C && r.dist.D > r.dist.A);
});

test("askAnswerToken floors unseen letters (only A present)", async () => {
  const fetch = mockFetchDistro([[{ token: "A", logprob: -0.1 }]]);
  const r = await askAnswerToken({
    systemPrompt: "x", question: "q", options: OPTS, reasoning: "r", fetch,
  });
  assert.equal(r.chosen, "A");
  assert.ok(r.confidence > 0.9);
  assert.ok(r.dist.B < r.dist.A && r.dist.C < r.dist.A && r.dist.D < r.dist.A);
});

test("askSpecialistRich computes seqConf and filters control tokens", async () => {
  // One SSE chunk with choice-level logprobs.content (control + content tokens).
  const chunk = {
    choices: [{ delta: { content: "Hi" }, logprobs: { content: [
      { token: "<|channel|>", logprob: 0.0 },
      { token: "Hi", logprob: -0.5 },
      { token: " world", logprob: -0.5 },
    ] } }],
  };
  const sse = `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
  const fetch = async () => ({
    ok: true,
    body: { getReader: () => {
      let sent = false;
      return { read: async () => (sent ? { done: true } : (sent = true, { value: new TextEncoder().encode(sse) })) };
    } },
  });
  const r = await askSpecialistRich("sys", "q", { fetch });
  assert.equal(r.text, "Hi");
  assert.equal(r.tokenLogprobs.length, 2, "control token filtered out");
  assert.equal(r.controlTokenCount, 1);
  assert.ok(r.seqConf > 0 && r.seqConf <= 1);
});

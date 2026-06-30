// Inference engine. Talks to a llama.cpp `llama-server` instance via its
// OpenAI-compatible endpoints (chat-completions + raw completion). No runtime
// dependencies — uses the built-in global fetch (Node >= 18).
//
// Two engines back the experiment:
//   * askSpecialist / askSpecialistRich — chat-completions streaming for the
//     free-form reasoning (persona system prompt + user message).
//   * askAnswerToken — raw /completion, single-token, for the §6.2 answer-token
//     confidence (the model's P(letter | question, reasoning)).

const MODEL = process.env.LLAMA_MODEL ?? "gpt-oss-20b-mxfp4";
const DEFAULT_HOST = "http://127.0.0.1:8080";
const HOST = (process.env.LLAMA_HOST ?? DEFAULT_HOST).replace(/\/+$/, "");

const VALID_ANSWERS = ["A", "B", "C", "D"];
// gpt-oss interleaves chat-template control tokens (<|channel|>, <|final|>, ...)
// with content tokens. They carry logprob ~0 and would dominate a mean, so we
// exclude them when computing sequence confidence.
const CONTROL_TOKEN = /^<\|.*\|>$/;
// A top-logprobs entry token whose stripped form is a single answer letter,
// optionally followed by punctuation/period (e.g. "A", " B", "A.", " B)").
const ANSWER_TOKEN = /^\s*([ABCD])[.)\s,]?$/;

/**
 * Validate and normalize a user question.
 * @param {unknown} question
 * @returns {string}
 */
function validateQuestion(question) {
  if (typeof question !== "string" || question.trim().length === 0) {
    throw new Error("Please provide a non-empty question.");
  }
  return question.trim();
}

/**
 * Turn a low-level fetch / connection error into an actionable message.
 * @param {unknown} error
 * @returns {Error}
 */
function explainError(error) {
  const message = error instanceof Error ? error.message : String(error);
  if (/ECONNREFUSED|fetch failed|ENOTFOUND/i.test(message)) {
    return new Error(
      `Could not reach llama-server at ${HOST}. ` +
        `Is it running? Start it with: llama-server -m <model>.gguf --port 8080 -ngl 99`,
    );
  }
  return error instanceof Error ? error : new Error(message);
}

/**
 * Yield complete SSE `data:` lines from a fetch response body reader. A single
 * line may be split across read() chunks (and a chunk may contain several lines
 * plus a partial), so we buffer and only emit on `\n`. `stream: true` on the
 * decoder keeps multi-byte UTF-8 characters intact across chunk seams.
 *
 * @param {ReadableStreamDefaultReader<Uint8Array>} reader
 * @returns {AsyncGenerator<string>}
 */
async function* sseLines(reader) {
  const decoder = new TextDecoder();
  let buffer = "";

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n");
    // Keep the trailing (possibly partial) element for the next iteration.
    buffer = lines.pop() ?? "";
    for (const line of lines) {
      yield line;
    }
  }

  // Flush any final decoded bytes, then emit a trailing line if present.
  const tail = decoder.decode();
  if (tail) buffer += tail;
  if (buffer.length) yield buffer;
}

/** Parse one SSE payload line into its JSON object, or null if not parseable. */
function parseSsePayload(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return null;
  const payload = trimmed.slice(5).trim();
  if (!payload || payload === "[DONE]") return null;
  try {
    return JSON.parse(payload);
  } catch {
    // Keepalive ping, comment, or partial — skip without failing the stream.
    return null;
  }
}

/**
 * Ask a specialist agent a question and capture token-level log-probs while it
 * reasons. Returns the full answer plus sequence-confidence diagnostics (§6.3).
 *
 * `delta.logprobs.content` (OpenAI / llama.cpp shape) is an array of
 * `{ token, logprob, top_logprobs }`; we accumulate the non-control tokens.
 *
 * @param {string} systemPrompt - The specialist persona / instructions.
 * @param {string} question - The user's healthcare question.
 * @param {object} [options]
 * @param {(chunk: string) => void} [options.onText] - Streamed text delta callback.
 * @param {boolean} [options.logprobs=true] - Capture sequence log-probs.
 * @param {typeof fetch} [options.fetch] - Optional fetch (for testing).
 * @returns {Promise<{text: string, seqLogprob: number|null, seqConf: number|null, tokenLogprobs: Array<{token: string, logprob: number}>, controlTokenCount: number}>}
 */
export async function askSpecialistRich(systemPrompt, question, options = {}) {
  const prompt = validateQuestion(question);
  const doFetch = options.fetch ?? fetch;
  const wantLogprobs = options.logprobs ?? true;

  try {
    const response = await doFetch(`${HOST}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "text/event-stream" },
      body: JSON.stringify({
        model: MODEL,
        stream: true,
        logprobs: wantLogprobs,
        top_logprobs: wantLogprobs ? 1 : 0,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: prompt },
        ],
      }),
    });

    if (!response.ok) {
      let detail = "";
      try {
        detail = (await response.text()).slice(0, 500);
      } catch {
        // ignore — the status code is the actionable part
      }
      throw new Error(`llama-server returned HTTP ${response.status}: ${detail}`);
    }
    if (!response.body) throw new Error("llama-server returned no response body.");

    let text = "";
    const tokenLogprobs = [];
    let controlTokenCount = 0;

    const reader = response.body.getReader();
    for await (const line of sseLines(reader)) {
      const json = parseSsePayload(line);
      if (!json) continue;
      const choice = json?.choices?.[0];
      const chunk = choice?.delta?.content ?? "";
      if (chunk) {
        text += chunk;
        if (typeof options.onText === "function") options.onText(chunk);
      }
      if (!wantLogprobs) continue;
      // Note: llama.cpp puts logprobs at the CHOICE level (a sibling of delta),
      // not inside delta.
      const content = choice?.logprobs?.content;
      if (!Array.isArray(content)) continue;
      for (const tok of content) {
        const token = tok?.token ?? "";
        const lp = typeof tok?.logprob === "number" ? tok.logprob : null;
        if (lp === null) continue;
        if (CONTROL_TOKEN.test(token) || token.length === 0) {
          controlTokenCount += 1;
          continue;
        }
        tokenLogprobs.push({ token, logprob: lp });
      }
    }

    // Mean (content) log-prob → geometric-mean per-token probability (§6.3).
    let seqLogprob = null;
    let seqConf = null;
    if (tokenLogprobs.length) {
      seqLogprob = tokenLogprobs.reduce((s, t) => s + t.logprob, 0) / tokenLogprobs.length;
      seqConf = Math.exp(seqLogprob);
    }

    return {
      text: text.trim(),
      seqLogprob,
      seqConf,
      tokenLogprobs,
      controlTokenCount,
    };
  } catch (error) {
    throw explainError(error);
  }
}

/**
 * Backward-compatible wrapper: returns only the answer text.
 * @param {string} systemPrompt
 * @param {string} question
 * @param {object} [options] - See askSpecialistRich (e.g. { onText }).
 * @returns {Promise<string>}
 */
export async function askSpecialist(systemPrompt, question, options = {}) {
  const { text } = await askSpecialistRich(systemPrompt, question, {
    logprobs: false,
    ...options,
  });
  return text;
}

/**
 * Condense free-form text for embedding in a follow-up prompt.
 * @param {string} text
 * @param {number} n
 * @returns {string}
 */
function condense(text, n = 600) {
  return (text || "").replace(/\s+/g, " ").trim().slice(0, n);
}

/** Keep the reasoning's tail (the conclusion) when it exceeds a budget. */
function reasoningWindow(text, n = 1200) {
  const flat = (text || "").replace(/\s+/g, " ").trim();
  return flat.length <= n ? flat : flat.slice(-n);
}

/**
 * The §6.2 PRIMARY confidence metric: the model's probability of the answer
 * letter, renormalized across {A,B,C,D}.
 *
 * Issued as a second, single-token raw completion with the question + the
 * agent's own reasoning as context, so the next token is the answer letter.
 * We read `top_logprobs` and softmax over the four valid options. (We use the
 * raw /completion endpoint, not chat — the gpt-oss chat template emits control
 * tokens at position 0 that a grammar cannot constrain.)
 *
 * @param {object} args
 * @param {string} args.systemPrompt - Persona (keeps stance consistent).
 * @param {string} args.question - Question body.
 * @param {{A:string,B:string,C:string,D:string}} args.options
 * @param {string} args.reasoning - The agent's generated reasoning.
 * @param {typeof fetch} [args.fetch] - Optional fetch (for testing).
 * @returns {Promise<{dist: Record<string, number>, chosen: string, confidence: number, token: string|null, tokensSeen: number}>}
 */
export async function askAnswerToken({ systemPrompt, question, options, reasoning, fetch: doFetch = fetch }) {
  const o = options;
  const prompt =
    `${systemPrompt.trim()}\n\n` +
    `Question:\n${question}\n\nOptions:\nA. ${o.A}\nB. ${o.B}\nC. ${o.C}\nD. ${o.D}\n\n` +
    `Reasoning:\n${reasoningWindow(reasoning, 1200)}\n\n` +
    `Based on the reasoning above, the single best answer is option`;

  let body;
  try {
    const response = await doFetch(`${HOST}/completion`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        prompt,
        // The answer letter is not at a fixed position (the model often emits
        // markdown like "**D)"), so we generate a few tokens and scan every
        // position's top-logprobs for each letter.
        n_predict: 6,
        stream: false,
        temperature: 0,
        n_probs: 20,
        seed: 0,
      }),
    });
    if (!response.ok) {
      throw new Error(`llama-server /completion returned HTTP ${response.status}`);
    }
    body = await response.json();
  } catch (error) {
    throw explainError(error);
  }

  // completion_probabilities[i] = { token, logprob, top_logprobs: [{token, logprob}, ...] }
  const positions = Array.isArray(body?.completion_probabilities) ? body.completion_probabilities : [];

  // For each valid letter, take its STRONGEST log-prob across all generated
  // positions (the model commits to it most strongly at its decision position).
  const lp = { A: null, B: null, C: null, D: null };
  for (const pos of positions) {
    for (const entry of pos?.top_logprobs ?? []) {
      const m = typeof entry?.token === "string" ? entry.token.match(ANSWER_TOKEN) : null;
      if (!m) continue;
      const letter = m[1];
      if (lp[letter] === null || entry.logprob > lp[letter]) lp[letter] = entry.logprob;
    }
  }

  // Floor any letter not seen in the top-k (its probability is negligible but
  // must be finite for the softmax denominator).
  const seen = Object.values(lp).filter((v) => v !== null);
  const floor = seen.length ? Math.min(...seen) - 10 : -30;
  for (const a of VALID_ANSWERS) if (lp[a] === null) lp[a] = floor;

  const denom = VALID_ANSWERS.reduce((s, a) => s + Math.exp(lp[a]), 0);
  const dist = {};
  for (const a of VALID_ANSWERS) dist[a] = Math.exp(lp[a]) / denom;

  // The committed letter is the one the model is most confident in. Callers
  // that already know the agent's parsed answer should read dist[answer] for
  // that agent's confidence.
  const chosen = VALID_ANSWERS.reduce((best, a) => (dist[a] > dist[best] ? a : best), "A");

  return { dist, chosen, confidence: dist[chosen], tokensSeen: positions.length };
}

export { MODEL, HOST };

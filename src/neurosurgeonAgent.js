import { askSpecialist } from "./specialistAgent.js";
import { NEUROSURGEON_SYSTEM_PROMPT } from "./prompts.js";

/**
 * Ask the neurosurgeon agent a question.
 *
 * @param {string} question - The user's healthcare question.
 * @param {object} [options] - See askSpecialist (e.g. { onText }).
 * @returns {Promise<string>} The neurosurgeon's full answer.
 */
export function askNeurosurgeon(question, options = {}) {
  return askSpecialist(NEUROSURGEON_SYSTEM_PROMPT, question, options);
}

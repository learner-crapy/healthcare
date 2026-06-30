import { askSpecialist } from "./specialistAgent.js";
import { OPHTHALMOLOGIST_SYSTEM_PROMPT } from "./prompts.js";

/**
 * Ask the ophthalmologist agent a question.
 *
 * @param {string} question - The user's healthcare question.
 * @param {object} [options] - See askSpecialist (e.g. { onText }).
 * @returns {Promise<string>} The ophthalmologist's full answer.
 */
export function askOphthalmologist(question, options = {}) {
  return askSpecialist(OPHTHALMOLOGIST_SYSTEM_PROMPT, question, options);
}

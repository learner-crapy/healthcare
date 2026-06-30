import { askSpecialist } from "./specialistAgent.js";
import { ORTHOPEDIC_SURGEON_SYSTEM_PROMPT } from "./prompts.js";

/**
 * Ask the orthopedic surgeon agent a question.
 *
 * @param {string} question - The user's healthcare question.
 * @param {object} [options] - See askSpecialist (e.g. { onText }).
 * @returns {Promise<string>} The orthopedic surgeon's full answer.
 */
export function askOrthopedicSurgeon(question, options = {}) {
  return askSpecialist(ORTHOPEDIC_SURGEON_SYSTEM_PROMPT, question, options);
}

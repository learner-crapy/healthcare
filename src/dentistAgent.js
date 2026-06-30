import { askSpecialist } from "./specialistAgent.js";
import { DENTIST_SYSTEM_PROMPT } from "./prompts.js";

/**
 * Ask the dentist agent a question.
 *
 * @param {string} question - The user's dental/healthcare question.
 * @param {object} [options] - See askSpecialist (e.g. { onText }).
 * @returns {Promise<string>} The dentist's full answer.
 */
export function askDentist(question, options = {}) {
  return askSpecialist(DENTIST_SYSTEM_PROMPT, question, options);
}

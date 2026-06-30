import { askSpecialist } from "./specialistAgent.js";
import { CARDIOLOGIST_SYSTEM_PROMPT } from "./prompts.js";

/**
 * Ask the cardiologist agent a question.
 *
 * @param {string} question - The user's healthcare question.
 * @param {object} [options] - See askSpecialist (e.g. { onText }).
 * @returns {Promise<string>} The cardiologist's full answer.
 */
export function askCardiologist(question, options = {}) {
  return askSpecialist(CARDIOLOGIST_SYSTEM_PROMPT, question, options);
}

// Registry for the reasoning-diverse panel. Each entry is a different cognitive
// strategy (see diversePrompts.js), not a different medical specialty.
// Experimental — the original specialty panel in agents.js is untouched.

import {
  MINIMALIST_STANCE,
  PREMISE_QUESTIONER_STANCE,
  DEVILS_ADVOCATE_STANCE,
  PROCESS_STANCE,
  OPTION_SWEEPER_STANCE,
  DIVERSE_SYNTHESIS_STANCE,
  RED_TEAM_STANCE,
} from "./diversePrompts.js";

/** The five cognitive strategies, in speaking order. */
export const DIVERSE_PANEL = [
  { key: "minimalist", label: "The Minimalist", system: MINIMALIST_STANCE },
  { key: "premise", label: "The Premise Questioner", system: PREMISE_QUESTIONER_STANCE },
  { key: "devils_advocate", label: "The Devil's Advocate", system: DEVILS_ADVOCATE_STANCE },
  { key: "process", label: "The Process Thinker", system: PROCESS_STANCE },
  { key: "option_sweeper", label: "The Option Sweeper", system: OPTION_SWEEPER_STANCE },
];

/** Impartial synthesizer (reasoning-strength-weighted). */
export const DIVERSE_SYNTHESIS = {
  key: "synthesis",
  label: "Synthesis",
  system: DIVERSE_SYNTHESIS_STANCE,
};

/** Red-team reviewer that argues against the leading answer. */
export const RED_TEAM = {
  key: "red_team",
  label: "Red Team",
  system: RED_TEAM_STANCE,
};

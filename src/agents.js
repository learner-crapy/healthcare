// Registry of the agents that take part in the MedQA debate.
//
// Two rosters, selected by MEDQA_ROSTER (see experiment-design.md §2/§13.6):
//   "study"    — GP / Cardiologist / Neurologist / Emergency Physician / EBM
//                Specialist, plus the non-voting General Doctor aggregator.
//                Broad coverage for general USMLE; the EBM agent drives
//                calibration. (default for the experiment)
//   "specialty"— the original procedure-specialty roster (Dentist / Neurosurgeon
//                / Cardiologist / Ophthalmologist / Orthopedic Surgeon), kept
//                for backwards compatibility with the README CLIs / prior runs.
import {
  DENTIST_SYSTEM_PROMPT,
  NEUROSURGEON_SYSTEM_PROMPT,
  CARDIOLOGIST_SYSTEM_PROMPT,
  OPHTHALMOLOGIST_SYSTEM_PROMPT,
  ORTHOPEDIC_SURGEON_SYSTEM_PROMPT,
  GENERAL_AGENT_SYSTEM_PROMPT,
  GP_SYSTEM_PROMPT,
  NEUROLOGIST_SYSTEM_PROMPT,
  EMERGENCY_PHYSICIAN_SYSTEM_PROMPT,
  EBM_SPECIALIST_SYSTEM_PROMPT,
  GENERAL_DOCTOR_SYSTEM_PROMPT,
} from "./prompts.js";

/** The original five procedure-specialty panelists, in speaking order. */
export const SPECIALISTS = [
  { key: "dentist", label: "Dentist (Dr. Dentist)", system: DENTIST_SYSTEM_PROMPT },
  { key: "neurosurgeon", label: "Neurosurgeon (Dr. Neuro)", system: NEUROSURGEON_SYSTEM_PROMPT },
  { key: "cardiologist", label: "Cardiologist (Dr. Cardio)", system: CARDIOLOGIST_SYSTEM_PROMPT },
  { key: "ophthalmologist", label: "Ophthalmologist (Dr. Vision)", system: OPHTHALMOLOGIST_SYSTEM_PROMPT },
  { key: "orthopedic_surgeon", label: "Orthopedic surgeon (Dr. Ortho)", system: ORTHOPEDIC_SURGEON_SYSTEM_PROMPT },
];

/** The original general agent that synthesizes the specialist reports. */
export const GENERAL_AGENT = {
  key: "general_agent",
  label: "General agent",
  system: GENERAL_AGENT_SYSTEM_PROMPT,
};

/** The study panel (experiment-design.md §2): broad-coverage USMLE roster. */
export const STUDY_SPECIALISTS = [
  { key: "general_practitioner", label: "General Practitioner", system: GP_SYSTEM_PROMPT },
  { key: "cardiologist", label: "Cardiologist", system: CARDIOLOGIST_SYSTEM_PROMPT },
  { key: "neurologist", label: "Neurologist", system: NEUROLOGIST_SYSTEM_PROMPT },
  { key: "emergency_physician", label: "Emergency Physician", system: EMERGENCY_PHYSICIAN_SYSTEM_PROMPT },
  { key: "ebm_specialist", label: "Evidence-Based-Medicine Specialist", system: EBM_SPECIALIST_SYSTEM_PROMPT },
];

/** Non-voting aggregator for the study panel. */
export const GENERAL_DOCTOR = {
  key: "general_doctor",
  label: "General Doctor (aggregator)",
  system: GENERAL_DOCTOR_SYSTEM_PROMPT,
};

/**
 * Resolve the panel for the configured roster.
 * @param {"study"|"specialty"} [roster]
 * @returns {{specialists: Array, aggregator: object, roster: string}}
 */
export function getPanel(roster = process.env.MEDQA_ROSTER ?? "study") {
  if (roster === "specialty") {
    return { specialists: SPECIALISTS, aggregator: GENERAL_AGENT, roster };
  }
  return { specialists: STUDY_SPECIALISTS, aggregator: GENERAL_DOCTOR, roster: "study" };
}

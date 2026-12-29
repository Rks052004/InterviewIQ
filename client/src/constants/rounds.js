// Interview rounds, in order. The ids must match server/rounds.js exactly -
// they are what the client sends to the server and what's stored with each
// question in the database. Each round lasts 15 minutes (set on the server).
export const ROUNDS = [
  { id: "technical", label: "Technical & Project" },
  { id: "hr", label: "HR" },
];

// Rounds that only exist in older interviews (Project was merged into
// Technical) - for showing old reports.
const LEGACY_LABELS = { project: "Project" };

export const ROUND_IDS = ROUNDS.map((r) => r.id);

export const roundLabel = (id) => ROUNDS.find((r) => r.id === id)?.label ?? LEGACY_LABELS[id] ?? id;

/** Shared project metadata and helpers for the board/review scripts. */
export const WORK_TYPES = [
  'QoL',
  'Graphics',
  'Gameplay',
  'Quests & Activities',
  'Online',
  'Miscellaneous',
];
export const EFFORTS = ['S', 'M', 'L', 'XL'];
export const WORK_TYPE_SET = new Set(WORK_TYPES);
export const EFFORT_SET = new Set(EFFORTS);

export const STATUS = {
  todo: 'To-Do',
  ready: 'Ready to be Taken',
  inProgress: 'In Progress',
  review: 'Review',
  done: 'Done',
};

export function normalizeTitle(title) {
  const raw = String(title ?? '').trim().toLowerCase();
  const normalized = raw.replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return normalized || raw;
}

export function readWorkType(item) {
  return item?.['work Type'] ?? item?.['Work Type'] ?? item?.workType ?? null;
}

export function readEffort(item) {
  return item?.effort ?? item?.Effort ?? null;
}

export function boardMeta(type, effort) {
  return `<!-- board:type=${type};effort=${effort} -->`;
}

export function parseBoardMeta(body) {
  const match = /<!--\s*board:type=([^;]+);effort=([^>]+?)\s*-->/.exec(body ?? '');
  if (!match) return null;
  const type = match[1].trim();
  const effort = match[2].trim();
  if (!WORK_TYPE_SET.has(type) || !EFFORT_SET.has(effort)) return null;
  return { type, effort };
}

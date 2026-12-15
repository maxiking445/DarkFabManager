export const ticketColumns = [
  ['draft', 'Draft'],
  ['ready_check', 'Ready Check'],
  ['todo', 'Todo'],
  ['progress', 'Progress'],
  ['test', 'Test'],
  ['review', 'Code Review'],
  ['done', 'Done'],
] as const;

export function manualMoveError(status: string) {
  if (status === 'done') return 'Done is controlled by verification and merge';
  if (!ticketColumns.some(([key]) => key === status)) return 'Invalid ticket move';
}

export type BulkMoveResult = {
  moved: number[];
  unchanged: number[];
  failed: { id: number; reason: string }[];
};

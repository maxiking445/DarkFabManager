// Abort controllers of the runs that are currently executing in this process.

export const controllers = new Map<number,AbortController>();
export function cancel(runId:number) { const controller=controllers.get(runId); if(!controller) return false; controller.abort(); return true; }

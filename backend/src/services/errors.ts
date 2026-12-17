// The failure every service operation throws for a rejected request. HTTP routes and MCP tools translate it.
export class ServiceError extends Error {
  constructor(message: string, readonly status: number = 400) {
    super(message);
  }
}

export function fail(message: string, status = 400): never {
  throw new ServiceError(message, status);
}

export type Logger = { error: (details: object, message: string) => void };

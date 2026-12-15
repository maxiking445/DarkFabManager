import { bad } from '../http.ts';
import { ProfileError } from '../profiles.ts';

/** Runs a profile operation and maps ProfileError to the contract's Error body. */
export function profileResponse<T>(reply: any, operation: () => T, status = 200) {
  try {
    return reply.code(status).send(operation());
  } catch (error) {
    if (error instanceof ProfileError) return bad(reply, error.message, error.status);
    throw error;
  }
}

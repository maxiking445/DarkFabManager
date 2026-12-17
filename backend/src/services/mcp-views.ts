// What MCP responses may contain of profiles and configuration. These are allowlists: the stored objects are free-form,
// and no filter recognises every secret in them. Anything not listed here is never returned.
import { z } from 'zod';

type View = Record<string, z.ZodType>;

const text = z.string();
const flag = z.boolean();
const modelChoice = z.object({ provider: text.optional(), model: text.optional() });

// Tool patterns such as `Bash(...)` can embed anything, so only plain built-in tool names are shown.
const toolNames = ['Read', 'Write', 'Edit', 'MultiEdit', 'Glob', 'Grep', 'LS', 'Bash', 'WebFetch', 'WebSearch', 'NotebookEdit', 'TodoWrite', 'Task'];

const permissionFields: View = {
  codexApproval: z.enum(['', 'never', 'on-request', 'auto-review']),
  claudeMode: z.enum(['', 'manual', 'acceptEdits', 'auto']),
  claudeAllowedTools: text.refine(value => value.split(',').every(name => !name.trim() || toolNames.includes(name.trim()))),
};

const definitionFields: View = {
  ...Object.fromEntries(['purpose', 'audience', 'behavior', 'scope', 'boundaries', 'languages', 'frameworks', 'runtime',
    'packageManager', 'database', 'architecture', 'conventions', 'installCommand', 'startCommand', 'buildCommand',
    'testCommand', 'testEnvironment', 'qualityRules', 'notes'].map(key => [key, text])),
  requiredChecks: z.array(text),
  workerLimit: z.int(),
  mergeMethod: z.enum(['squash', 'merge']),
  mergeAfterReview: flag,
  codeReview: flag,
  roleModels: z.record(z.string(), modelChoice),
};

const checkConfigFields: View = {
  testCommand: text,
  http: z.array(z.object({ url: text.optional(), method: text.optional(), expectedStatus: z.int().optional(), credentialEnv: text.optional() })),
};

/** The listed fields of a stored object. A value of an unexpected shape is left out as well. */
function allowed(fields: View) {
  return (source: unknown): Record<string, unknown> => Object.fromEntries(Object.entries(Object(source)).flatMap(([key, value]) => {
    const parsed = Object.hasOwn(fields, key) ? fields[key].safeParse(value) : undefined;
    return parsed?.success ? [[key, parsed.data]] : [];
  }));
}

export const safePermissions = allowed(permissionFields);
export const safeDefinition = allowed(definitionFields);
export const safeCheckConfig = allowed(checkConfigFields);

export const safeRoleModels = (source: unknown) => Object.fromEntries(Object.entries(Object(source)).flatMap(([role, choice]) => {
  const parsed = modelChoice.safeParse(choice);
  return parsed.success ? [[role, parsed.data]] : [];
}));

/** An agent profile without instructions, capabilities and unknown permission entries. */
export function safeAgent(agent: Record<string, any>) {
  const { id, name, roles, provider, model, avatar, enabled, thinking_level } = agent;
  return { id, name, roles, provider, model, avatar, enabled, thinking_level, permissions: safePermissions(agent.permissions) };
}

/**
 * A caller cannot send back what it was not shown. When it replaces a stored object, the hidden entries are kept,
 * so that reading and writing an object does not destroy them.
 */
export function keepHidden(view: (source: unknown) => Record<string, unknown>, current: unknown, supplied: unknown) {
  const shown = view(current);
  const hidden = Object.entries(Object(current)).filter(([key]) => !Object.hasOwn(shown, key));
  return { ...Object.fromEntries(hidden), ...Object(supplied) };
}

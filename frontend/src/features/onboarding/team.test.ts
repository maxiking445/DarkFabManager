import test from 'node:test';
import assert from 'node:assert/strict';
import type { AgentProfile } from '../../services/types.ts';
import { agentWarnings, hasAiProvider, modelLabel, projectOverrides } from './team.ts';

const agent = (patch: Partial<AgentProfile> = {}) => ({
  id: 1, name: 'Worker', roles: ['implement'], role: 'implement', provider: 'codex', model: 'm1', enabled: true, ...patch
}) as AgentProfile;

test('an empty model is labelled as the provider default and warned about', () => {
  assert.equal(modelLabel(''), 'Provider default');
  assert.equal(modelLabel('m1'), 'm1');
  assert.deepEqual(agentWarnings(agent(), {}), []);
  assert.equal(agentWarnings(agent({ model: '' }), {}).length, 1);
});

test('an Ollama model is only checked against a reachable server', () => {
  const profile = agent({ provider: 'ollama', model: 'missing' });
  const ollama = (available: boolean) => ({ ollama: { available, detail: '', models: ['there'] } });
  assert.equal(agentWarnings(profile, ollama(true)).length, 1);
  assert.deepEqual(agentWarnings(profile, ollama(false)), []);
});

test('project role models are reported only when different, with whether they apply', () => {
  const choice = { implement: { provider: 'claude', model: 'opus' } };
  assert.deepEqual(projectOverrides({ implement: { provider: 'codex', model: 'm1' } }, [agent()]), []);
  assert.deepEqual(projectOverrides({ implement: { provider: '', model: '' } }, [agent()]), []);
  assert.equal(projectOverrides(choice, [agent()])[0].inEffect, false);
  assert.equal(projectOverrides(choice, [agent({ enabled: false })])[0].inEffect, true);
  assert.equal(projectOverrides(choice, [agent({ model: '' })])[0].inEffect, true);
  assert.equal(projectOverrides(choice, [])[0].inEffect, true);
});

test('an AI provider needs a signed-in CLI or a reachable Ollama', () => {
  const status = { available: true, detail: '', models: [] };
  assert.equal(hasAiProvider({ github: { ...status, authenticated: true }, codex: { ...status, authenticated: false } }), false);
  assert.equal(hasAiProvider({ claude: { ...status, authenticated: true } }), true);
  assert.equal(hasAiProvider({ ollama: status }), true);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { conversationKey, loadConversation, requestMessages, type ChatEntry } from './conversation.ts';

test('conversations are separate per user and project', () => {
  const keys = [conversationKey('Ada', 1), conversationKey('Ada', 2), conversationKey('Bo', 1)];
  assert.equal(new Set(keys).size, 3);
});

test('unreadable storage starts an empty conversation', () => {
  for (const stored of [null, '{', '{"entries":1}']) {
    assert.deepEqual(loadConversation('k', { getItem: () => stored }), { entries: [], draft: '' });
  }
});

test('the request stays within the contract limits and carries the preview', () => {
  const entries: ChatEntry[] = Array.from({ length: 60 }, () => ({ role: 'assistant', content: 'x'.repeat(9000) }));
  entries.push({ role: 'assistant', content: 'Review this', proposal: { id: 'p', tool: 'create_ticket', project_id: 1, project_name: 'P', changed: [], state: 'discarded',
    fields: { title: 'Dark mode', description: '', desired_behavior: 'd', unacceptable_behavior: 'u', acceptance: 'a' } } });
  const messages = requestMessages(entries, 'Change the title');
  assert.equal(messages.length, 40);
  assert.ok(messages.every(message => message.content.length <= 8000));
  assert.match(messages.at(-2)!.content, /Preview discarded.*Dark mode/);
  assert.deepEqual(messages.at(-1), { role: 'user', content: 'Change the title' });
});

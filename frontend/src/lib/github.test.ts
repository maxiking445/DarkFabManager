import assert from 'node:assert/strict';
import test from 'node:test';
import { githubRepoUrl } from './github.ts';

test('builds the repository home URL, never the issues list', () => {
  assert.equal(githubRepoUrl('maxiking445/DarkFabManager'), 'https://github.com/maxiking445/DarkFabManager');
  assert.equal(githubRepoUrl('other/repo.js'), 'https://github.com/other/repo.js');
});

test('returns null when there is no valid repository', () => {
  for (const value of ['', '  ', null, undefined, 'noslash', 'a/b/c', 'a/..', 'javascript:alert(1)', 'a b/c']) {
    assert.equal(githubRepoUrl(value), null);
  }
});

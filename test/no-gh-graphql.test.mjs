// A cloud session's proxy refuses GraphQL, which `gh pr` and `gh issue` use: the kit's calls are gh api (REST).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { kitRoot, walk, read } from './lib/fs.mjs';

test('no skill, agent, workflow or routine calls gh pr or gh issue', () => {
  const hits = [];
  for (const dir of ['skills', 'agents', 'workflows', 'routines']) {
    for (const f of walk(path.join(kitRoot, dir))) {
      fs.readFileSync(f, 'utf8').split('\n').forEach((l, i) => /\bgh (pr|issue) /.test(l) && hits.push(`${path.relative(kitRoot, f)}:${i + 1}`));
    }
  }
  assert.deepEqual(hits, [], 'use gh api repos/{owner}/{repo}/pulls/<n> (or /issues/<n>) instead');
});

test('the release skill pre-approves no fly or shopify app deploy', () => {
  assert.doesNotMatch(read('skills/release/SKILL.md').match(/^allowed-tools:.*$/m)[0], /Bash\((fly|shopify app deploy) /);
});

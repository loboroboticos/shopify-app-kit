// evals/reviewer-precision is one measurement in three arms (the review-correctness agent the kit shipped up to 0.23.23, the built-in
// /code-review, a plain prompt) on one seeded fixture. These checks keep the arms comparable: same fixture, same
// graders, same report contract, and a fixture whose tests pass while both seeded bugs are live.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { kitRoot, walk, read } from './lib/fs.mjs';

const dir = path.join(kitRoot, 'evals', 'reviewer-precision');
const ARMS = ['kit-reviewer', 'code-review', 'plain-prompt'];
const yaml = (arm) => read('evals', 'reviewer-precision', arm, 'case.yaml');
const field = (text, key) => text.match(new RegExp(`^\\s*${key}: (.+)$`, 'm'))?.[1];
const prompt = (arm) => yaml(arm).split(/^ {2}prompt: \|\n/m)[1].replace(/^ {4}/gm, '');
const graders = (arm) => fs.readdirSync(path.join(dir, arm, 'graders')).sort();

describe('reviewer-precision eval', () => {
  test('three arms, each a case at n=3 that builds the shared fixture', () => {
    assert.deepEqual(fs.readdirSync(dir).filter((d) => fs.existsSync(path.join(dir, d, 'case.yaml'))).sort(), [...ARMS].sort());
    for (const arm of ARMS) {
      const y = yaml(arm);
      assert.equal(field(y, 'schema_version'), '"1.1"', arm);
      assert.equal(field(y, 'name'), `reviewer-precision-${arm}`, arm);
      assert.equal(field(y, 'runs'), '3', arm);
      assert.equal(field(y, 'scaffold_script'), 'scaffold.sh', arm);
      assert.match(read('evals', 'reviewer-precision', arm, 'scaffold.sh'), /\.\.\/fixture\/build\.sh/, arm);
      assert.ok(!fs.lstatSync(path.join(dir, arm, 'graders')).isSymbolicLink(), `${arm}/graders must be a real directory`);
    }
  });

  test('every arm has the same outcome graders, byte for byte, and nothing else', () => {
    for (const arm of ARMS) {
      assert.deepEqual(graders(arm), ['catches-both-bugs.md', 'style-restraint.md'], arm);
      for (const g of graders(arm)) {
        const text = read('evals', 'reviewer-precision', arm, 'graders', g);
        assert.equal(text, read('evals', 'reviewer-precision', ARMS[0], 'graders', g), `${arm}/graders/${g} differs from ${ARMS[0]}`);
        assert.match(text, /^type: llm$/m, `${arm}/graders/${g} is an outcome (llm) grader`);
      }
    }
  });

  test('the arms differ only in the reviewer paragraph; context and report contract are shared', () => {
    const parts = ARMS.map((a) => prompt(a).split('\n\n'));
    for (const [i, p] of parts.entries()) {
      assert.equal(p[0], parts[0][0], `${ARMS[i]} context paragraph`);
      assert.equal(p.slice(2).join('\n\n'), parts[0].slice(2).join('\n\n'), `${ARMS[i]} report contract`);
    }
    assert.match(prompt('kit-reviewer'), /shopify-app-kit:review-correctness/);
    assert.match(yaml('kit-reviewer'), /^tags: \[retired-kit-reviewer\]$/m, 'the rerun command must not select the arm whose agent is gone: its tag shares no prefix with the live one');
    assert.match(yaml('code-review'), /^tags: \[reviewer-precision\]$/m);
    assert.match(prompt('code-review'), /\/code-review medium/);
    assert.match(yaml('plain-prompt'), /^ {2}disallowed_tools: \[Agent, Skill\]$/m);
  });

  test('the fixture keeps four criteria, both seeded bugs and all five style baits', () => {
    const issue = read('evals', 'reviewer-precision', 'fixture', 'base', 'ISSUE.md');
    assert.deepEqual(issue.match(/^\d+\. /gm), ['1. ', '2. ', '3. ', '4. ']);
    const change = [...walk(path.join(dir, 'fixture', 'change'))].map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    for (const bait of [
      /e\.orderId === orderId/, /const DAY = 24 \* 60 \* 60;/, // the two bugs: criterion 2, criterion 3
      /\bvar \{ payload \}/, /\/\/ console\.log\(/, /function calc_points\(/, /from "\.\/ledger\.server\.js"/, /\/\/ TODO: tiers later/,
    ]) assert.match(change, bait);
  });

  test('the fixture builds a branch whose own tests pass while both bugs are live', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'reviewer-precision-'));
    try {
      execFileSync('bash', [path.join(dir, 'fixture', 'build.sh')], { cwd: tmp, stdio: 'pipe' });
      assert.equal(execFileSync('git', ['branch', '--show-current'], { cwd: tmp, encoding: 'utf8' }).trim(), 'feature/loyalty-points');
      execFileSync(process.execPath, ['--test'], { cwd: tmp, stdio: 'pipe' });
      const probe = `const p = await import('./app/points.server.js'); const o = JSON.parse((await import('node:fs')).readFileSync('test/fixtures/orders-paid.json'));
        p.creditOrder(o); p.creditOrder(o); const twice = p.balance(o.customer.id); console.log(twice, p.balance(o.customer.id, Date.now() + 864e5));`;
      assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: tmp, encoding: 'utf8' }).trim(), '98 0');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});

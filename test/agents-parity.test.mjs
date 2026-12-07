// Every agents/*.md: frontmatter keys are Claude Code agent fields, name matches its file name,
// description is short and says when to use it, tools are read-only (review agents never edit).
// The five specialists workflows/review.js launches pin its default model and carry its finding rules verbatim; there
// is no other agent and no general reviewer agent (#189, #199).
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { kitRoot } from './lib/fs.mjs';
import { split } from './lib/frontmatter.mjs';

const agentsDir = path.join(kitRoot, 'agents');

// The Claude Code plugin reference's agent fields, exactly. Plugin agents may not set hooks, mcpServers or
// permissionMode, and color is not a plugin field.
const ALLOWED_KEYS = new Set(['name', 'description', 'model', 'effort', 'maxTurns', 'tools', 'disallowedTools',
  'skills', 'memory', 'background', 'omitClaudeMd', 'isolation']);
const EDITING_TOOLS = ['Write', 'Edit', 'MultiEdit', 'NotebookEdit'];
const MUST_DISALLOW = ['Write', 'Edit', 'NotebookEdit'];

const review = fs.readFileSync(path.join(kitRoot, 'workflows', 'review.js'), 'utf8');
const SPECIALISTS = JSON.parse(review.match(/^const SPECIALISTS = (\[.*\])$/m)[1].replace(/'/g, '"'));
const DEFAULT_MODEL = review.match(/^const DEFAULT_MODEL = '([a-z0-9.-]+)'/m)[1];
const RULES = review.match(/^const RULES = `([^`]+)`/m)[1].split('\n');
const list = (value) => (value ? value.split(',').map((t) => t.trim()).filter(Boolean) : []);

describe('agents parity', () => {
  const files = fs.existsSync(agentsDir) ? fs.readdirSync(agentsDir).filter((n) => n.endsWith('.md')) : [];
  test('there is at least one agent', () => assert.ok(files.length > 0));
  test('the five specialists workflows/review.js launches are the only agents: no general reviewer', () => {
    assert.deepEqual([...SPECIALISTS].sort(), ['prisma-migration-reviewer', 'qa', 'security-reviewer', 'storefront-extension-reviewer', 'ux-reviewer']);
    assert.deepEqual(files.map((f) => path.basename(f, '.md')).sort(), [...SPECIALISTS].sort());
  });
  for (const f of files) {
    const name = path.basename(f, '.md');
    test(`agents/${f}`, () => {
      const text = fs.readFileSync(path.join(agentsDir, f), 'utf8');
      const { fm, body } = split(text);
      for (const k of Object.keys(fm)) assert.ok(ALLOWED_KEYS.has(k), `unknown frontmatter key ${k}`);
      assert.equal(fm.name, name, 'name === file name');
      assert.ok(fm.description, 'description present');
      assert.ok(fm.description.length <= 1024, `description ≤ 1024 chars (${fm.description.length})`);
      assert.match(fm.description, /Use when/, 'description contains "Use when"');

      // Read-only: either the tool list carries no editing tool, or disallowedTools names all three.
      const tools = list(fm.tools);
      const disallowed = list(fm.disallowedTools);
      const toolsClean = tools.every((t) => !EDITING_TOOLS.includes(t));
      const disallowsAll = MUST_DISALLOW.every((t) => disallowed.includes(t));
      assert.ok(toolsClean || disallowsAll,
        `review agents are read-only: tools must exclude ${EDITING_TOOLS.join('/')} or disallowedTools must include ${MUST_DISALLOW.join(', ')}`);
      if (tools.length === 0 && !disallowsAll) assert.fail(`no tools list: disallowedTools must include ${MUST_DISALLOW.join(', ')}`);

      if (SPECIALISTS.includes(name)) {
        assert.equal(fm.model, DEFAULT_MODEL, `${name} pins model ${DEFAULT_MODEL}, the review workflow's default`);
        assert.ok(disallowsAll, `${name} disallows ${MUST_DISALLOW.join(', ')}`);
        for (const r of RULES) assert.ok(body.includes(`\n${r}\n`), `${name} carries the finding rule "${r.slice(0, 50)}…"`);
      }
    });
  }
});

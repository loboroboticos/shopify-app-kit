// The fixture manifests validate against schemas/shopify-app.v1.schema.json; mutants fail.
// Zero dependencies: the small validator in test/lib/schema-validate.mjs covers the keywords the kit schema uses.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { kitRoot, schema, validate } from './lib/schema-validate.mjs';

const fixtures = path.join(kitRoot, 'test', 'fixtures', 'manifests');

const load = (name) => JSON.parse(fs.readFileSync(path.join(fixtures, name), 'utf8'));
const mutate = (name, fn) => { const m = load(name); fn(m); return m; };
const annotated = (fn = () => {}) => mutate('npm-root-app.json', (m) => { m.$schema = 'https://example.com/shopify-app.v1.schema.json'; m.$comment = 'x'; fn(m); });

describe('schema v1', () => {
  test('is draft 2020-12 and closed at the top level only', () => {
    assert.equal(schema.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(schema.additionalProperties, false);
    for (const [k, v] of Object.entries(schema.properties)) {
      if (k === 'packageManagers') continue; // values are constrained, keys are free
      assert.notEqual(v.additionalProperties, false, `${k} must stay additive`);
    }
  });

  for (const f of fs.readdirSync(fixtures).filter((n) => n.endsWith('.json'))) {
    test(`fixture ${f} validates`, () => {
      assert.deepEqual(validate(load(f), schema), []);
    });
  }

  const mutants = [
    ['bad policy enum', (m) => { m.shopifyCli.deployPolicy = 'yolo'; }, /shopifyCli\.deployPolicy: must be one of/],
    ['bad themeDevFromRoot enum', (m) => { m.shopifyCli.themeDevFromRoot = 'maybe'; }, /themeDevFromRoot: must be one of block \| allow/],
    ['missing protected', (m) => { delete m.branches.protected; }, /branches: missing required protected/],
    ['empty protected', (m) => { m.branches.protected = []; }, /branches\.protected: fewer than 1 items/],
    ['bad apiVersion', (m) => { m.apiVersion.expected = '2026-05'; }, /apiVersion\.expected: must match/],
    ['bad schemaVersion', (m) => { m.kit.schemaVersion = 2; }, /kit\.schemaVersion: must equal 1/],
    ['kit.version number', (m) => { m.kit.version = 1; }, /kit\.version: expected type string\|null/],
    ['kit.portfolioId with a space (a name, not an id)', (m) => { m.kit.portfolioId = 'Example App'; }, /kit\.portfolioId: must match/],
    ['kit.routines not an array', (m) => { m.kit.routines = 'triage'; }, /kit\.routines: expected type array/],
    ['unknown top-level key', (m) => { m.extra = {}; }, /\$: unexpected property extra/],
    ['bad package manager', (m) => { m.packageManagers.web = 'yarn'; }, /packageManagers\.web: must be one of npm \| pnpm/],
    ['promotion missing to', (m) => { m.branches.promotion = { from: 'beta' }; }, /branches\.promotion: missing required to/],
    ['config-required deploy without configs.deploy', (m) => { delete m.shopifyCli.configs.deploy; }, /shopifyCli\.configs: missing required deploy/],
    ['config-required dev without configs', (m) => { delete m.shopifyCli.configs; }, /shopifyCli: missing required configs/],
    ['database without provider', (m) => { delete m.database.provider; }, /database: missing required provider/],
    ['review.independentFor not an array', (m) => { m.review = { independentFor: 'app/billing/**' }; }, /review\.independentFor: expected type array/],
    ['review.guarded not an array', (m) => { m.review = { guarded: 'app/billing/**' }; }, /review\.guarded: expected type array/],
    ['review.ui not an array', (m) => { m.review = { ui: 'app/routes/**' }; }, /review\.ui: expected type array/],
    ['review.guardedExcept not an array', (m) => { m.review = { guardedExcept: '**/*.test.ts' }; }, /review\.guardedExcept: expected type array/],
    ['review.guardedExcept with an empty glob', (m) => { m.review = { guardedExcept: [''] }; }, /review\.guardedExcept\[0\]/],
    ['review.uiExcept not an array', (m) => { m.review = { uiExcept: '**/*.test.tsx' }; }, /review\.uiExcept: expected type array/],
    ['review.uiExcept with an empty glob', (m) => { m.review = { uiExcept: [''] }; }, /review\.uiExcept\[0\]/],
    ['review.approvers holds an empty login', (m) => { m.review = { approvers: [''] }; }, /review\.approvers\[0\]/],
    ['review.models value not a model name', (m) => { m.review = { models: { default: 'Sonnet 4!' } }; }, /review\.models\.default: must match/],
  ];
  for (const [label, fn, re] of mutants) {
    test(`mutant (npm-root): ${label} fails`, () => {
      const errs = validate(mutate('npm-root-app.json', fn), schema);
      assert.ok(errs.length > 0, 'expected problems');
      assert.ok(errs.some((e) => re.test(e)), `expected ${re} in ${JSON.stringify(errs)}`);
    });
  }

  test('review.guarded, review.guardedExcept, review.ui, review.uiExcept and review.approvers validate beside the deprecated review.independentFor', () => {
    const m = mutate('npm-root-app.json', (x) => { x.review = { guarded: ['app/billing/**'], guardedExcept: ['**/*.test.ts'], ui: ['app/routes/app.*'], uiExcept: ['**/*.test.tsx'], approvers: ['example-owner'], independentFor: ['app/old/**'] }; });
    assert.deepEqual(validate(m, schema), []);
    assert.match(schema.properties.review.properties.independentFor.description, /^Deprecated: use guarded/);
  });

  test('mutant (pnpm-root): switching deploy to config-required without configs fails', () => {
    const errs = validate(mutate('pnpm-root-app.json', (m) => { m.shopifyCli.deployPolicy = 'config-required'; }), schema);
    assert.ok(errs.some((e) => /shopifyCli: missing required configs/.test(e)), JSON.stringify(errs));
  });

  test('top-level $schema and $comment metadata keys are allowed', () => {
    assert.deepEqual(validate(annotated(), schema), []);
  });

  test('an unrelated unknown key still fails next to the metadata keys', () => {
    const errs = validate(annotated((m) => { m.$notes = 'x'; }), schema);
    assert.deepEqual(errs, ['$: unexpected property $notes']);
  });

  test('metadata keys must be strings', () => {
    const errs = validate(annotated((m) => { m.$comment = { text: 'x' }; }), schema);
    assert.ok(errs.some((e) => /\$\.\$comment: expected type string/.test(e)), JSON.stringify(errs));
  });

  test('sections may grow additively', () => {
    assert.deepEqual(validate(mutate('npm-root-app.json', (m) => { m.deploy.newThing = true; m.app.extra = 'x'; }), schema), []);
  });

  describe('auth, billing.method and docs (additive in v1)', () => {
    test('the multi-tenant fixture carries all three', () => {
      const m = load('multi-tenant-app.json');
      assert.equal(m.auth.expiringOfflineTokens, true);
      assert.equal(m.billing.method, 'app-pricing');
      assert.deepEqual(m.docs, { adrDir: 'docs/adr', mapFile: 'README.md', mapHeading: '## Docs map' });
    });

    test('every billing.method enum value validates', () => {
      for (const method of ['billing-api', 'app-pricing', 'none']) assert.deepEqual(validate(mutate('multi-tenant-app.json', (m) => { m.billing.method = method; }), schema), [], method);
    });

    // { title, edit (one wrong value), re (the error the validator must name) }
    for (const [title, edit, re] of [
      ['an unknown billing.method is rejected', (m) => { m.billing.method = 'managed-pricing'; }, /billing\.method: must be one of billing-api \| app-pricing \| none/],
      ['auth.expiringOfflineTokens must be a boolean', (m) => { m.auth.expiringOfflineTokens = 'yes'; }, /auth\.expiringOfflineTokens: expected type boolean/],
      ['docs.* must be strings', (m) => { m.docs.adrDir = ['docs/adr']; }, /docs\.adrDir: expected type string/],
    ]) test(title, () => { const errs = validate(mutate('multi-tenant-app.json', edit), schema); assert.ok(errs.some((e) => re.test(e)), JSON.stringify(errs)); });

    test('the older fixtures carry none of the additive keys', () => {
      const m = load('npm-root-app.json');
      assert.ok(!('auth' in m) && !('docs' in m) && !('method' in m.billing) && !('classify' in m));
    });

    test('every new key carries a description', () => {
      assert.ok(schema.properties.auth.properties.expiringOfflineTokens.description.length > 40);
      assert.ok(schema.properties.billing.properties.method.description.length > 40);
      for (const k of ['adrDir', 'mapFile', 'mapHeading']) assert.ok(schema.properties.docs.properties[k].description.length > 20, k);
    });
  });

  describe('classify (additive in v1)', () => {
    const withClassify = (m) => {
      m.classify = {
        provider: 'jev',
        defaultEscalateThreshold: 0.75,
        budget: { monthlyCap: 100000 },
        labelSets: {
          supportIntent: {
            labels: ['order-status', 'return-exchange', 'sizing-fit', 'shipping-delivery', 'complaint', 'spam'],
            escalateThreshold: 0.7,
          },
        },
      };
    };

    test('a classify section validates', () => {
      assert.deepEqual(validate(mutate('multi-tenant-app.json', withClassify), schema), []);
    });

    // { title, edit (applied after withClassify), re (the error the validator must name) }
    for (const [title, edit, re] of [
      ['an unknown provider is rejected', (m) => { m.classify.provider = 'gpt'; }, /classify\.provider: must be one of jev/],
      ['a labelSet needs at least two labels', (m) => { m.classify.labelSets.supportIntent.labels = ['only-one']; }, /classify\.labelSets\.supportIntent\.labels: fewer than 2 items/],
      ['a labelSet needs its labels array', (m) => { delete m.classify.labelSets.supportIntent.labels; }, /classify\.labelSets\.supportIntent: missing required labels/],
    ]) test(title, () => { const errs = validate(mutate('multi-tenant-app.json', (m) => { withClassify(m); edit(m); }), schema); assert.ok(errs.some((e) => re.test(e)), JSON.stringify(errs)); });
  });
});

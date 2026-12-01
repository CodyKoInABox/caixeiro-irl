import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { captureCorrectness, firstDiff } from './streetCases.mjs';

const expected = JSON.parse(readFileSync(new URL('./fixtures/street-geometry-reference.json', import.meta.url), 'utf8'));

test('geometria das ruas permanece igual à referência', async () => {
  const actual = await captureCorrectness();
  const diff = firstDiff(actual, expected.cases);
  assert.equal(diff, null, diff || 'saída idêntica à referência');
});

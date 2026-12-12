import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

test('every API entry the page calls has a Vercel build and route', async () => {
  const config = JSON.parse(await readFile(new URL('../vercel.json', import.meta.url), 'utf8'));
  for (const file of (await readdir(new URL('../api/', import.meta.url))).filter(f => f.endsWith('.ts'))) {
    const name = file.replace(/\.ts$/, '');
    assert.ok(config.builds.some((b: any) => b.src === `api/${file}`), `build for api/${file}`);
    assert.ok(config.routes.some((r: any) => r.src === `/api/${name}` && r.dest === `/api/${file}`), `route for /api/${name}`);
  }
});

test('the hosted build rewrites .ts import paths (Vercel compiles functions; local Node strips types natively)', async () => {
  const { compilerOptions: o } = JSON.parse(await readFile(new URL('../tsconfig.json', import.meta.url), 'utf8'));
  assert.equal(o.allowImportingTsExtensions, true);
  assert.equal(o.rewriteRelativeImportExtensions, true);
});

test('every test file is part of the suite that `npm test` runs', async () => {
  const index = await readFile(new URL('./index.js', import.meta.url), 'utf8');
  const files = (await readdir(new URL('./', import.meta.url))).filter(f => f.endsWith('.test.ts'));
  assert.deepEqual(files.filter(f => !index.includes(`'./${f}'`)), []);
});

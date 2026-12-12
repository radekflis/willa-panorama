import { strict as assert } from 'node:assert';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import { GET } from './route';

test('udostępnia pracownika zgodnego z zainstalowaną wersją MapLibre', async () => {
  const response = await GET();
  const expected = await readFile(path.join(process.cwd(), 'node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs'));
  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type') ?? '', /text\/javascript/);
  assert.deepEqual(Buffer.from(await response.arrayBuffer()), expected);
});

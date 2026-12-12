import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { sunPosition } from './sun-position';

test('słońce w równonoc jest wysoko w południe i pod horyzontem o północy na równiku', () => {
  assert.ok(sunPosition(new Date('2026-03-20T12:00:00Z'), 0, 0).up > 0.99);
  assert.ok(sunPosition(new Date('2026-03-20T00:00:00Z'), 0, 0).up < -0.99);
});

test('słońce przesuwa się ze wschodu na zachód i zależy od długości geograficznej', () => {
  assert.ok(sunPosition(new Date('2026-03-20T06:00:00Z'), 0, 0).east > 0.99);
  assert.ok(sunPosition(new Date('2026-03-20T18:00:00Z'), 0, 0).east < -0.99);
  assert.ok(sunPosition(new Date('2026-03-20T10:00:00Z'), 0, 30).up > 0.99);
});

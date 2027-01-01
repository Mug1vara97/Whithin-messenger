import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveActivity, elapsedTime } from '../src/shared/lib/utils/gameActivity.mjs';

test('native start survives switching away and changes on restart', () => {
  const game = { name: 'Test', kind: 'game', startedAtMs: 1000 };
  const first = resolveActivity(game, null, 5000);
  assert.equal(elapsedTime(first.startedAt, 3662000), '01:01:01');
  assert.deepEqual(resolveActivity(game, null, 7000), first);
  const next = resolveActivity({ ...game, startedAtMs: 6000 }, first, 7000);
  assert.equal(elapsedTime(next.startedAt, 7000), '00:00:01');
  assert.equal(resolveActivity(null, next), null);
});

test('legacy detection keeps its start and ignores future timestamps', () => {
  const game = { name: 'Test', kind: 'game' };
  const first = resolveActivity(game, null, 1000);
  const next = resolveActivity({ ...game, startedAtMs: 9000 }, first, 2000);
  assert.equal(elapsedTime(next.startedAt, 90002000), '25:00:01');
  assert.equal(elapsedTime('invalid'), null);
});

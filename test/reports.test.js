const test = require('node:test');
const assert = require('node:assert');
const R = require('../public/js/reports.js');
const c = { timezone: 'America/New_York', night_rollover_hour: 5, hour_blocks: [
  { label: '5–7', start: '17:00', end: '19:00' }, { label: '7–9', start: '19:00', end: '21:00' }, { label: '9–close', start: '21:00', end: '05:00' }] };

test('night rolls over at 5 a.m. local, across DST', () => {
  assert.equal(R.nightOf('2026-12-22T06:00:00Z', c), '2026-12-21');
  assert.equal(R.nightOf('2026-12-22T10:01:00Z', c), '2026-12-22');
  assert.equal(R.nightOf('2026-07-05T08:30:00Z', c), '2026-07-04');
  assert.equal(R.nightOf('2026-03-08T08:30:00Z', c), '2026-03-07');
});
test('hour blocks 5–7, 7–9, 9–close (wraps midnight); outside → Other', () => {
  assert.equal(R.hourBlockOf('2026-12-21T22:00:00Z', c), '5–7');
  assert.equal(R.hourBlockOf('2026-12-22T01:59:00Z', c), '7–9');
  assert.equal(R.hourBlockOf('2026-12-22T02:00:00Z', c), '9–close');
  assert.equal(R.hourBlockOf('2026-12-22T07:00:00Z', c), '9–close');
  assert.equal(R.hourBlockOf('2026-12-21T20:00:00Z', c), 'Other');
});
test('median and nearest-rank p90', () => {
  assert.deepEqual(R.stats([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]), { n: 10, median: 55, p90: 90 });
  assert.deepEqual(R.stats([3, 1, 2]), { n: 3, median: 2, p90: 3 });
  assert.deepEqual(R.stats([null, 5]), { n: 1, median: 5, p90: 5 });
  assert.deepEqual(R.stats([]), { n: 0, median: null, p90: null });
});

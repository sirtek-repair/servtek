const test = require('node:test');
const assert = require('node:assert');
process.env.SERVTEK_DB = ':memory:';
const T = require('../src/time');
const R = require('../src/reports');

test('night rolls over at 5 a.m. local, across DST', () => {
  assert.equal(T.nightOf('2026-12-22T06:00:00Z'), '2026-12-21'); // 1:00 EST
  assert.equal(T.nightOf('2026-12-22T10:01:00Z'), '2026-12-22'); // 5:01 EST
  assert.equal(T.nightOf('2026-07-05T08:30:00Z'), '2026-07-04'); // 4:30 EDT
  assert.equal(T.nightOf('2026-03-08T08:30:00Z'), '2026-03-07'); // 3:30 EDT, DST start night
});
test('hour blocks 5–7, 7–9, 9–close (wraps midnight); outside → Other', () => {
  assert.equal(T.hourBlockOf('2026-12-21T22:00:00Z'), '5–7');      // 17:00
  assert.equal(T.hourBlockOf('2026-12-22T00:00:00Z'), '7–9');      // 19:00
  assert.equal(T.hourBlockOf('2026-12-22T01:59:00Z'), '7–9');      // 20:59
  assert.equal(T.hourBlockOf('2026-12-22T02:00:00Z'), '9–close');  // 21:00
  assert.equal(T.hourBlockOf('2026-12-22T07:00:00Z'), '9–close');  // 02:00
  assert.equal(T.hourBlockOf('2026-12-21T20:00:00Z'), 'Other');    // 15:00
});
test('median and nearest-rank p90', () => {
  assert.deepEqual(R.stats([10, 20, 30, 40, 50, 60, 70, 80, 90, 100]), { n: 10, median: 55, p90: 90 });
  assert.deepEqual(R.stats([3, 1, 2]), { n: 3, median: 2, p90: 3 });
  assert.deepEqual(R.stats([null, 5]), { n: 1, median: 5, p90: 5 });
  assert.deepEqual(R.stats([]), { n: 0, median: null, p90: null });
});

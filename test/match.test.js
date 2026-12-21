const test = require('node:test');
const assert = require('node:assert');
const M = require('../public/js/match.js');
const drinks = require('../public/config/drinks.json').drinks;

const cases = [
  ['two marguerites no salt', 'Margarita', 'two Margarita no salt'],
  ['old fashion', 'Old Fashioned', 'Old Fashioned'],
  ['gin in tonic', 'Gin and Tonic', 'Gin and Tonic'],
  ['expresso martini', 'Espresso Martini', 'Espresso Martini'],
  ['neg roni', 'Negroni', 'Negroni'],
  ['vodka sober', 'Vodka Soda', 'Vodka Soda'],
];
for (const [heard, want, fixed] of cases) {
  test(`misheard "${heard}" offers ${want}, fixed in one tap`, () => {
    const m = M.match(heard, drinks);
    assert.equal(m[0].name, want);
    assert.equal(M.apply(heard, m[0]), fixed);
  });
}
test('non-drink requests get no drink suggestions', () => {
  assert.deepEqual(M.match('table five needs napkins', drinks), []);
  assert.deepEqual(M.match('', drinks), []);
});

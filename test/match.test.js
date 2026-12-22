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
test('mixers and classics: the fuller name comes first', () => {
  const first = t => M.match(t, drinks)[0].name;
  assert.equal(first('coke'), 'Coke');
  assert.equal(first('two diet cokes'), 'Diet Coke');
  assert.equal(first('ginger ale'), 'Ginger Ale');
  assert.equal(first('ginger beer'), 'Ginger Beer');
  assert.equal(first('cranbery'), 'Cranberry');
  assert.equal(first('vodka cranberry'), 'Vodka Cranberry');
  assert.equal(first('cosmo'), 'Cosmopolitan');
  assert.equal(first('rum and coke'), 'Rum and Coke');
  assert.equal(first('gin in tonic'), 'Gin and Tonic');
});
test('non-drink requests get no drink suggestions', () => {
  assert.deepEqual(M.match('table five needs napkins', drinks), []);
  assert.deepEqual(M.match('', drinks), []);
});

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

test('an order of several drinks gets a dot between drinks; names and modifiers stay whole', () => {
  const f = t => M.formatOrder(t, drinks);
  assert.equal(f('two margaritas and a beer'), 'two margaritas · a beer');
  assert.equal(f('two margaritas no salt a beer and a diet coke'), 'two margaritas no salt · a beer · a diet coke');
  assert.equal(f('gin and tonic and a vodka cranberry'), 'gin and tonic · a vodka cranberry');
  assert.equal(f('one coke one diet coke one sprite'), 'one coke · one diet coke · one sprite');
  assert.equal(f('rum and coke'), 'rum and coke');
  assert.equal(f('old fashioned with an orange peel'), 'old fashioned with an orange peel');
  assert.equal(f('vodka soda and a splash of cranberry'), 'vodka soda and a splash of cranberry');
  assert.equal(f('margarita with a salt rim and a beer'), 'margarita with a salt rim · a beer');
  assert.equal(f('two margaritas · a beer'), 'two margaritas · a beer', 'already tidy stays the same');
});

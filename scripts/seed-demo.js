#!/usr/bin/env node
// Creates one demo login per role for testing. Do NOT use these in service.
const { db } = require('../src/db');
const { createUser } = require('../src/auth');
const demo = [
  ['busser1', 'busser', '1111', 'Busser One'], ['runner1', 'runner', '2222', 'Runner One'],
  ['host1', 'host', '3333', 'Host One'], ['bar1', 'bartender', '4444', 'Bartender One'],
  ['bar2', 'bartender', '5555', 'Bartender Two'], ['manager1', 'manager', '9999', 'Manager One'],
];
for (const [u, r, p, n] of demo) {
  if (db.prepare('SELECT 1 FROM users WHERE username=?').get(u)) continue;
  createUser({ username: u, role: r, pin: p, display_name: n });
  console.log(`demo user ${u} / PIN ${p} (${r})`);
}

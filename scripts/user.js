#!/usr/bin/env node
// Manage staff logins.
//   node scripts/user.js add <username> <role> <pin> ["Display Name"]
//   node scripts/user.js pin <username> <newpin>
//   node scripts/user.js disable <username>     (keeps history; blocks login)
//   node scripts/user.js enable <username>
//   node scripts/user.js list
const { db } = require('../src/db');
const { createUser, ROLES } = require('../src/auth');
const crypto = require('crypto');

const [cmd, a, b, c, d] = process.argv.slice(2);
const die = m => { console.error(m); process.exit(1); };
const hash = pin => { const salt = crypto.randomBytes(16); return `${salt.toString('hex')}:${crypto.scryptSync(String(pin), salt, 32).toString('hex')}`; };

switch (cmd) {
  case 'add':
    if (!a || !b || !c) die(`usage: add <username> <${ROLES.join('|')}> <pin> ["Display Name"]`);
    try { createUser({ username: a, role: b, pin: c, display_name: d }); console.log(`added ${a} (${b})`); } catch (e) { die(e.message); }
    break;
  case 'pin':
    if (!/^\d{4,8}$/.test(b || '')) die('PIN must be 4–8 digits');
    if (!db.prepare('UPDATE users SET pin_hash=? WHERE username=?').run(hash(b), a).changes) die('no such user');
    console.log('PIN changed'); break;
  case 'disable': case 'enable':
    if (!db.prepare('UPDATE users SET active=? WHERE username=?').run(cmd === 'enable' ? 1 : 0, a).changes) die('no such user');
    console.log(`${a} ${cmd}d`); break;
  case 'list':
    console.table(db.prepare('SELECT id, username, display_name, role, active FROM users ORDER BY role, username').all()); break;
  default: die('commands: add | pin | disable | enable | list');
}

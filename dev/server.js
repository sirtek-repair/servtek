// LOCAL DEVELOPMENT AND TESTS ONLY — not used in production.
// Serves public/ like GitHub Pages and stands in for Supabase's API for the one thing
// ServTek uses: POST /rest/v1/rpc/<function> (PostgREST function calls), run as the
// "anon" role against a local Postgres loaded with supabase/schema.sql.
// Realtime is not emulated; the app falls back to its regular check-ins.
//   DATABASE_URL=postgres://... PORT=3000 node dev/server.js
const path = require('path');
const express = require('express');
const { Pool } = require('pg');

function createApp(databaseUrl) {
  const pool = new Pool({ connectionString: databaseUrl, max: 10 });
  const app = express();
  app.use(express.json({ limit: '64kb' }));
  const sigCache = new Map();

  async function signature(fn) {
    if (sigCache.has(fn)) return sigCache.get(fn);
    const { rows } = await pool.query(`
      select a.name, format_type(a.type, null) as type
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
           unnest(p.proargnames, p.proargtypes::oid[]) with ordinality as a(name, type, i)
      where n.nspname = 'public' and p.proname = $1 order by a.i`, [fn]);
    const sig = rows.length || (await pool.query(`select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname='public' and p.proname=$1`, [fn])).rowCount ? rows : null;
    sigCache.set(fn, sig);
    return sig;
  }

  app.post('/rest/v1/rpc/:fn', async (req, res) => {
    const fn = req.params.fn;
    if (!/^[a-z_][a-z0-9_]*$/.test(fn)) return res.status(404).json({ code: 'PGRST202', message: 'Not found' });
    const sig = await signature(fn);
    const body = req.body || {};
    if (!sig || Object.keys(body).some(k => !sig.find(a => a.name === k)))
      return res.status(404).json({ code: 'PGRST202', message: `Could not find the function public.${fn} with those arguments` });
    const used = sig.filter(a => a.name in body);
    const sql = `select public.${fn}(${used.map((a, i) => `${a.name} => $${i + 1}::${a.type}`).join(', ')}) as r`;
    // JSON arrays go to text[] parameters as Postgres arrays (like PostgREST); other objects as JSON text.
    const params = used.map(a => {
      const v = body[a.name];
      if (Array.isArray(v) && /\[\]$/.test(a.type)) return v;
      return (v !== null && typeof v === 'object') ? JSON.stringify(v) : v;
    });
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query('set local role anon');
      const { rows } = await client.query(sql, params);
      await client.query('commit');
      res.json(rows[0].r === undefined ? null : rows[0].r);
    } catch (e) {
      await client.query('rollback').catch(() => {});
      const status = e.code === '42501' ? 401 : e.code === 'P0001' ? 400 : 400;
      res.status(status).json({ code: e.code, message: e.message, hint: e.hint || null, details: e.detail || null });
    } finally { client.release(); }
  });

  app.get('/supabase-config.js', (req, res) => {
    res.type('js').send(`window.SERVTEK_SUPABASE = { url: location.origin, anonKey: 'local-dev-anon-key' };`);
  });
  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: 0 }));
  return { app, pool };
}

if (require.main === module) {
  const { app } = createApp(process.env.DATABASE_URL || 'postgres://postgres@localhost:5432/servtek');
  const port = Number(process.env.PORT) || 3000;
  app.listen(port, () => console.log(`ServTek dev server on http://localhost:${port}`));
}
module.exports = { createApp };

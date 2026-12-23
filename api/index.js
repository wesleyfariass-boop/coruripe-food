'use strict';
/* Entrada serverless da Vercel (Hobby, grátis). Reusa o app Express de ../app.js.
   Persistência: DATABASE_URL (Supabase Postgres grátis). Sem ela, roda em
   memória e os dados somem a cada cold start — só pra demonstração. */
const app = require('../app');
let ready = null;
module.exports = async (req, res) => {
  if (!ready) ready = app.initDb().catch((e) => { ready = null; throw e; });
  await ready;
  return app(req, res);
};

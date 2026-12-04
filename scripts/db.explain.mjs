// EXPLAIN ANALYZE ключевых запросов этапа 2 на синтетических данных в PGlite.
// Запуск: npm run db:explain. Не входит в npm test (числа зависят от машины).
// Данные — заглушки: 50 пользователей × 400 записей (20 000 строк), 50 × 100 напоминаний.
// Планы PGlite (Postgres 19, WASM) могут отличаться от Supabase (Postgres 15/17) — повторить
// на тестовом проекте Supabase запросами из database/apply-migrations.md.
import { readFileSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';

const ROOT = new URL('../', import.meta.url);
const read = p => readFileSync(new URL(p, ROOT), 'utf8');
const db = await PGlite.create();
await db.exec(read('scripts/db/supabase-stubs.sql'));
await db.exec(read('scripts/db/legacy-schema.sql'));
for (const f of readdirSync(new URL('supabase/migrations/', ROOT)).filter(f => f.endsWith('.sql')).sort()) await db.exec(read('supabase/migrations/' + f));

const users = Array.from({ length: 50 }, () => randomUUID());
for (const u of users) await db.query('insert into auth.users (id) values ($1)', [u]);
await db.exec(`
  insert into public.user_records (user_id, k, t, u, d, data)
  select u.id, 'i:' || g, 'i', 1700000000000 + g, false, jsonb_build_object('id', g, 't', repeat('x', 200))
    from auth.users u cross join generate_series(1, 400) g;
  insert into public.reminders (user_id, key, fire_at, event_at, url, status)
  select u.id, encode(sha256(convert_to(u.id::text || g, 'UTF8')), 'hex'),
         now() + make_interval(mins => g * 10 - 300), now() + make_interval(mins => g * 10 - 290), '/?item=' || g,
         case when g % 10 = 0 then 'sent' else 'pending' end
    from auth.users u cross join generate_series(1, 100) g;
  analyze;
`);

const me = users[7];
const midSrv = (await db.query('select srv::text s from public.user_records where user_id = $1 order by srv offset 300 limit 1', [me])).rows[0].s;
const plans = {
  'sync_pull: свои записи после курсора (под ролью authenticated, с RLS)': {
    role: 'authenticated', uid: me,
    sql: `explain (analyze, costs off, timing off, summary off) select k,t,u,srv,d,data from public.user_records r where r.user_id = '${me}' and r.srv > ${midSrv} order by r.srv limit 201`,
  },
  'claim_due_reminders: pending с fire_at <= now()': {
    role: 'service_role', uid: '',
    sql: `explain (analyze, costs off, timing off, summary off) select id from public.reminders where status = 'pending' and fire_at <= now() and attempts < 3 order by fire_at limit 200`,
  },
  'reminders_replace: удаление в окне пользователя': {
    role: 'service_role', uid: '',
    sql: `explain (analyze, costs off, timing off, summary off) select id from public.reminders r where r.user_id = '${me}' and r.status = 'pending' and r.fire_at >= now() and r.fire_at < now() + interval '14 days'`,
  },
};
for (const [name, p] of Object.entries(plans)) {
  const rows = await db.transaction(async tx => {
    await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [p.uid]);
    await tx.exec(`set local role ${p.role}`);
    return (await tx.query(p.sql)).rows;
  });
  console.log('\n== ' + name + '\n' + rows.map(r => r['QUERY PLAN']).join('\n'));
}
await db.close();

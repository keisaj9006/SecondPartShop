import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migration = name => readFileSync(new URL('../supabase/migrations/' + name, import.meta.url), 'utf8');
const oldMigration = '20261129093000_founding_seller_pilot_checkout.sql';
const newMigration = '20261129101132_founding_seller_price_quotes.sql';
const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const [seller, part, owner, application, buyer, admin] = [1, 2, 3, 4, 5, 6].map(id);

test('quotes, approval, first publication and immutable checkout snapshots', async t => {
 const db = new PGlite();
 t.after(() => db.close());
 await db.exec(`
  create schema auth; create schema private;
  create role anon; create role authenticated; create role service_role;
  create function auth.uid() returns uuid language sql as $$select nullif(current_setting('app.test_user',true),'')::uuid$$;
  create function private.is_admin() returns boolean language sql as $$select auth.uid()='${admin}'::uuid$$;
  create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz);
  create table sellers(id uuid primary key,owner_id uuid,business_name text,seller_type text,account_deleted_at timestamptz);
  create table founding_seller_applications(id uuid primary key,email text,status text);
  create type listing_status as enum('active','reserved','archived','draft','sold');
  create table parts(id uuid primary key,title text,price_pence integer,stock integer,status listing_status,shipping_pence integer,collection_available boolean,seller_id uuid);
  create table commerce_settings(singleton boolean,platform_fee_bps integer,checkout_reservation_minutes integer);
  create table orders(id uuid primary key default gen_random_uuid(),buyer_id uuid,status text,total_pence integer,currency text,subtotal_pence integer,shipping_pence integer,platform_fee_pence integer,payment_status text,payment_provider text,checkout_expires_at timestamptz);
  create table order_items(id uuid primary key default gen_random_uuid(),order_id uuid,part_id uuid,seller_id uuid,quantity integer,unit_price_pence integer,fulfilment_status text,delivery_method text,shipping_pence integer,platform_fee_pence integer,seller_net_pence integer,payout_status text);
  create table order_events(order_id uuid,order_item_id uuid,actor_profile_id uuid,event_type text,to_status text,metadata jsonb);
  create table account_deletion_requests(profile_id uuid,target_profile_id uuid,status text,attempt_count integer);
  create function public.seller_checkout_ready(uuid) returns boolean language sql as $$select coalesce(current_setting('app.test_payout_ready',true),'true')::boolean$$;
  insert into auth.users values ('${owner}','seller@example.invalid',now());
  insert into sellers values ('${seller}','${owner}','Demo Motor Parts','business',null);
  insert into founding_seller_applications values ('${application}','seller@example.invalid','new');
  insert into commerce_settings values (true,1000,30);
  insert into parts values ('${part}','Test part',30000,100,'draft',1000,false,'${seller}');
  insert into orders(total_pence,subtotal_pence,platform_fee_pence) values (6789,6700,350);
 `);
 await db.exec(migration(oldMigration));
 await db.exec(migration(newMigration));
 const continued=migration('20261129120137_founding_seller_refunds_and_continuation.sql').split('-- Refund ledger')[0];
 await db.exec(continued);
 const login = uid => db.query("select set_config('app.test_user',$1,false)",[uid]);
 const enrol = () => db.query('select public.admin_enrol_founding_seller($1,$2)',[application,seller]);
 const row = async (sql,args=[]) => (await db.query(sql,args)).rows[0];
 const quote = (quantity=1,delivery='cheapest') => row('select * from public.quote_listing_prices($1::uuid[],$2,$3)',[[part],quantity,delivery]);
 const reserve = (quantity=1,delivery='shipping') => row('select * from public.prepare_checkout_order($1,$2,$3)',[part,quantity,delivery]);
 const firstDate = async () => (await row('select first_publication_at from private.founding_seller_pilots')).first_publication_at;
 await login(buyer);
 await assert.rejects(enrol(),/admin/i);
 await login(admin);
 await assert.rejects(enrol(),/application/i);
 await db.exec("update founding_seller_applications set status='onboarding',email='different@example.invalid'");
 await assert.rejects(enrol(),/match/i);
 await db.exec("update founding_seller_applications set email='seller@example.invalid'");
 await enrol(); await enrol();
 const pilotStatus=()=>row('select * from public.admin_founding_seller_pilot_status($1::uuid[])',[[application]]);
 assert.equal((await pilotStatus()).seller_id,seller);
 assert.equal(await firstDate(),null);
 assert.equal(await quote(),undefined);
 await db.exec("update parts set status='active'");
 const first = await firstDate();
 assert.ok(first);
 const exactPrice=await row(`select
   (select allowed from private.listing_order_price($1,10000,1,0,first_publication_at+interval '2160 hours'-interval '1 microsecond')) before_expiry,
   (select allowed from private.listing_order_price($1,10000,1,0,first_publication_at+interval '2160 hours')) at_expiry from private.founding_seller_pilots where seller_id=$1`,[seller]);
 assert.deepEqual(exactPrice,{before_expiry:true,at_expiry:false});
 await db.exec("update parts set status='archived'; update parts set status='active'");
 assert.deepEqual(await firstDate(),first);
 await login(buyer);
 await assert.rejects(pilotStatus(),/Administrator access/);
 await db.exec("set app.test_payout_ready='false'; set role anon");
 const publicQuote=await quote();
 assert.deepEqual([publicQuote.available,publicQuote.buyer_service_fee_pence,publicQuote.total_pence],[true,990,31990]);
 await db.exec('reset role; set role authenticated');
 await assert.rejects(reserve(),/not ready to receive marketplace payouts/i);
 await db.exec("reset role; set app.test_payout_ready='true'");
 assert.equal((await row('select stock from parts where id=$1',[part])).stock,100);

 for(const [unit,qty,ship,fee,total,net] of [
  [30000,1,1000,990,31990,31000],[5000,2,500,490,10990,10500],
  [100,1,0,149,249,100],[10000,1,0,490,10490,10000],[10001,1,0,490,10491,10001]
 ]){
  await db.query('update parts set price_pence=$1,shipping_pence=$2',[unit,ship]);
  const displayed=await quote(qty);
  assert.deepEqual([displayed.buyer_service_fee_pence,displayed.total_pence,displayed.available],[fee,total,true]);
  const order=await reserve(qty);
  assert.deepEqual([order.platform_fee_pence,order.total_pence,order.seller_net_pence],[fee,total,net]);
 }
 await db.exec('update parts set collection_available=true, shipping_pence=999');
 assert.equal((await quote()).shipping_pence,0);
 await db.exec("update private.founding_seller_pricing_control set enabled=false");
 assert.equal((await quote()).available,false);
 await assert.rejects(reserve(),/pilot/i);
 await db.exec("update private.founding_seller_pricing_control set enabled=true");
 assert.equal((await reserve(1,'collection')).total_pence,10491);
 await db.exec("update private.founding_seller_pilots set first_publication_at=statement_timestamp()-interval '2160 hours'");
 assert.equal((await quote()).available,false);
 await assert.rejects(reserve(),/pilot/i);
 for(const decision of ['continue','pause']){
  await login(admin);
  await db.query('select public.admin_record_founding_seller_decision($1,$2)',[seller,decision]);
  assert.equal((await pilotStatus()).partner_decision,decision);
  assert.equal((await quote()).available,decision==='continue');
 }
 assert.equal((await row('select buyer_service_fee_pence from orders where total_pence=31990')).buyer_service_fee_pence,990);
 assert.equal((await row('select buyer_service_fee_pence from orders where total_pence=6789')).buyer_service_fee_pence,0);
 await db.exec('delete from private.founding_seller_pilots');
 await login(buyer);
 const legacy=await reserve(1,'collection');
 assert.deepEqual([legacy.platform_fee_pence,legacy.seller_net_pence,legacy.total_pence],[1000,9001,10001]);
 assert.equal((await quote()).buyer_service_fee_pence,0);
 await db.exec("update parts set stock=0,status='archived'");
 assert.equal(await quote(),undefined);
 await assert.rejects(reserve(),/not available/i);
});

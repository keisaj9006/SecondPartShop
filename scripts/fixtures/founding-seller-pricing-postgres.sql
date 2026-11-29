-- Disposable local PostgreSQL fixture. All test data rolls back.
begin;
insert into auth.users(id,email,raw_user_meta_data,email_confirmed_at) values
 ('00000000-0000-4000-8000-000000000003','seller@example.invalid','{"role":"seller"}',now()),
 ('00000000-0000-4000-8000-000000000005','buyer@example.invalid','{}',now()),
 ('00000000-0000-4000-8000-000000000006','admin@example.invalid','{}',now());
select set_config('request.jwt.claims','{"role":"service_role"}',true);
update public.profiles set role='admin' where id='00000000-0000-4000-8000-000000000006';
insert into public.sellers(id,owner_id,business_name,slug,location,postcode) values
 ('00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000003','Demo Motor Parts','demo-motor-parts','London','E1 6AN');
insert into public.seller_payment_accounts(seller_id,onboarding_status,transfers_enabled) values ('00000000-0000-4000-8000-000000000001','complete',true) on conflict(seller_id) do update set onboarding_status='complete',transfers_enabled=true;
insert into public.founding_seller_applications(id,email,status,contact_name,business_name,business_kind,postcode) values
 ('00000000-0000-4000-8000-000000000004','seller@example.invalid','onboarding','Test Contact','Demo Motor Parts','garage','E1 6AN');
set local role authenticated;
select set_config('request.jwt.claims','{"role":"authenticated"}',true), set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000006',true);
select public.admin_enrol_founding_seller('00000000-0000-4000-8000-000000000004','00000000-0000-4000-8000-000000000001');
reset role;
insert into public.parts(id,seller_id,category_id,title,slug,description,condition,price_pence,stock,status,shipping_pence,collection_available,oem_number,gearbox_family,gearbox_code)
select '00000000-0000-4000-8000-000000000002','00000000-0000-4000-8000-000000000001',id,'Test motor part','test-motor-part','Representative local synthetic test part', 'used',30000,3,'draft',1000,false,'ABC12','conventional','ABC' from public.categories where is_selectable limit 1;
insert into public.part_images(part_id,storage_path,alt_text) values ('00000000-0000-4000-8000-000000000002','demo/part.jpg','Synthetic part fixture');
update public.parts set status='active' where id='00000000-0000-4000-8000-000000000002';
set local role anon;
select * from public.quote_listing_prices(array['00000000-0000-4000-8000-000000000002']::uuid[]);
reset role;
select set_config('request.jwt.claim.sub','00000000-0000-4000-8000-000000000005',true);
set local role authenticated;
select quantity,unit_price_pence,shipping_pence,platform_fee_pence,seller_net_pence,total_pence from public.prepare_checkout_order_v2('00000000-0000-4000-8000-000000000002',1,'shipping');
reset role;
do $$begin if not exists(select from public.orders o join public.order_items i on i.order_id=o.id where o.buyer_service_fee_pence=990 and o.total_pence=31990 and i.seller_net_pence=31000) then raise exception 'Native persisted snapshot mismatch'; end if; end;$$;
-- Stripe IDs below are local doubles. The real reservation, cancellation, duplicate
-- payment confirmation, case, refund, fulfilment and payout RPCs run on the full schema.
do $$
declare
 buyer uuid:='00000000-0000-4000-8000-000000000005'; seller_owner uuid:='00000000-0000-4000-8000-000000000003';
 admin_id uuid:='00000000-0000-4000-8000-000000000006'; part_id uuid:='00000000-0000-4000-8000-000000000002';
 order_row record; req uuid; case_id uuid; operation jsonb; ref text; scenario integer; new_request uuid;
begin
 select id as order_id into order_row from public.orders where buyer_id=buyer;
 perform public.cancel_checkout_order_if_session_matches(order_row.order_id,null,buyer,null,'checkout_cancelled');
 perform public.cancel_checkout_order_if_session_matches(order_row.order_id,null,buyer,null,'checkout_cancelled');
 if (select stock from public.parts p where p.id=part_id)<>3 then raise exception 'Duplicate cancellation restored stock incorrectly'; end if;
 for scenario in 1..2 loop
   perform set_config('request.jwt.claim.sub',buyer::text,true);
   select * into order_row from public.prepare_checkout_order_v2(part_id,1,'shipping');
   update public.orders set provider_checkout_session_id='cs_test_local_'||scenario where id=order_row.order_id;
   perform public.confirm_checkout_paid(order_row.order_id,'evt_local_'||scenario,'cs_test_local_'||scenario,'pi_local_'||scenario,'ch_local_'||scenario);
   perform public.confirm_checkout_paid(order_row.order_id,'evt_local_'||scenario,'cs_test_local_'||scenario,'pi_local_'||scenario,'ch_local_'||scenario);
   perform public.confirm_checkout_paid(order_row.order_id,'evt_alternate_'||scenario,'cs_test_local_'||scenario,'pi_local_'||scenario,'ch_local_'||scenario);
   if (select count(*) from public.order_events where order_id=order_row.order_id and event_type='payment_confirmed')<>1 then raise exception 'Duplicate payment'; end if;
   case_id:=public.open_transaction_case(order_row.order_item_id,'dispute','QA issue','Synthetic rollback-only case');
   perform set_config('request.jwt.claim.sub',admin_id::text,true);
   -- Shipping only; no service-fee component. Repeating a prepared/completed operation is harmless.
   req:=gen_random_uuid();
   operation:=public.admin_prepare_pilot_refund(case_id,req,0,1000,0,'Local QA',false);
   if (operation->>'fee')::int<>0 then raise exception 'Shipping changed fee'; end if;
   new_request:=gen_random_uuid();
   if public.admin_prepare_pilot_refund(case_id,new_request,0,1000,0,'Retry',false)->>'id'<>req::text then raise exception 'Pending retry duplicated'; end if;
   ref:='re_'||replace(req::text,'-','');
   perform public.record_pilot_refund(req,ref,null,true); perform public.record_pilot_refund(req,ref,null,true);
   if (select refunded_pence from public.orders where id=order_row.order_id)<>1000 then raise exception 'Duplicate shipping refund'; end if;
   begin
     perform public.admin_prepare_pilot_refund(case_id,new_request,0,1000,0,'Stale second tab',false);
     raise exception 'Stale admin form created a second refund';
   exception when sqlstate 'SP001' then
     if sqlerrm not like 'The refund balance has changed.%' then raise; end if;
   end;
   -- Fractions are rounded at the cumulative entitlement, so successive £0.16 refunds return one penny in total.
   for n in 1..2 loop
    req:=gen_random_uuid(); operation:=public.admin_prepare_pilot_refund(case_id,req,16,0,(select refunded_pence from public.orders where id=order_row.order_id),'QA small partial',false);
    if (operation->>'fee')::int<>(case when n=1 then 1 else 0 end) then raise exception 'Cumulative fee drift'; end if;
    perform public.record_pilot_refund(req,'re_'||replace(req::text,'-',''),null,true);
   end loop;
   if scenario=2 then
     perform public.admin_reject_transaction_case(case_id,'Close after partial refund');
     if (select resolution from public.transaction_cases where id=case_id)<>'partial_refund' then raise exception 'Case closure lost refund'; end if;
     perform set_config('request.jwt.claim.sub',seller_owner::text,true);
     perform public.seller_set_order_item_fulfilment(order_row.order_item_id,'dispatch','QA','QA-LOCAL');
     perform set_config('request.jwt.claim.sub',buyer::text,true);
     perform public.buyer_mark_order_item_received(order_row.order_item_id,true);
     if not public.claim_order_item_payout_release(order_row.order_item_id) then raise exception 'Remaining transfer could not be claimed'; end if;
     if (select seller_net_pence-seller_refunded_before_transfer_pence from public.order_items where id=order_row.order_item_id)<>29968 then raise exception 'Net transfer amount mismatch'; end if;
     perform public.mark_order_item_payout_released(order_row.order_item_id,'tr_local_after_partial');
     case_id:=public.open_transaction_case(order_row.order_item_id,'dispute','QA issue','Second synthetic case');
     perform set_config('request.jwt.claim.sub',admin_id::text,true);
   end if;
   req:=gen_random_uuid(); operation:=public.admin_prepare_pilot_refund(case_id,req,null,null,(select refunded_pence from public.orders where id=order_row.order_id),'QA remaining full refund',false);
   if (operation->>'parts')::int<>29968 or (operation->>'shipping')::int<>0 or (operation->>'fee')::int<>989 then raise exception 'Remainder mismatch'; end if;
   if scenario=2 and operation->>'transfer_id'<>'tr_local_after_partial' then raise exception 'Missing original transfer'; end if;
   perform public.record_pilot_refund(req,'re_'||replace(req::text,'-',''),case when scenario=2 then 'trr_local_remaining' end,true);
   perform public.record_pilot_refund(req,'re_'||replace(req::text,'-',''),case when scenario=2 then 'trr_local_remaining' end,true);
   if not exists(select from public.orders where id=order_row.order_id and total_pence=31990 and refunded_pence=31990 and payment_status='refunded') then raise exception 'Order did not reconcile'; end if;
   if not exists(select from public.order_items where id=order_row.order_item_id and seller_net_pence=31000 and fulfilment_status='refunded') then raise exception 'Snapshot changed'; end if;
 end loop;
end;
$$;

update private.founding_seller_pricing_control set enabled=false;
do $$begin if exists(select from public.quote_listing_prices(array['00000000-0000-4000-8000-000000000002']::uuid[]) where available) then raise exception 'Pilot remains available after operational pause'; end if; end;$$;
rollback;

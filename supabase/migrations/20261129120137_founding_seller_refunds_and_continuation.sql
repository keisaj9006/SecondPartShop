-- The partner may continue on the same buyer-paid tariff after day 90.
create or replace function private.listing_order_price(
 p_seller_id uuid,p_unit_price integer,p_quantity integer,p_shipping integer,p_at timestamptz
) returns table(subtotal integer,buyer_fee integer,platform_fee integer,seller_net integer,total integer,allowed boolean)
language sql stable set search_path='' as $$
 with cohort as (
   select p_unit_price*p_quantity as subtotal, s.platform_fee_bps,
     f.seller_id is not null as enrolled,
     f.first_publication_at <= p_at
       and (p_at < f.first_publication_at + interval '2160 hours' or f.partner_decision='continue')
       and seller.seller_type='business'
       and exists(select from private.founding_seller_pricing_control where singleton and enabled) as pilot
   from public.commerce_settings s
   join public.sellers seller on seller.id=p_seller_id and seller.account_deleted_at is null
   left join private.founding_seller_pilots f on f.seller_id=seller.id
   where s.singleton
 ), fees as (
   select subtotal, case when pilot then private.founding_seller_buyer_fee(subtotal) else 0 end as buyer_fee,
     case when enrolled then 0 else floor(subtotal::numeric*platform_fee_bps/10000)::integer end as seller_fee,
     (not enrolled or coalesce(pilot,false)) as allowed
   from cohort
 )
 select subtotal, buyer_fee, buyer_fee+seller_fee, subtotal+p_shipping-seller_fee,
   subtotal+p_shipping+buyer_fee, allowed from fees
$$;
revoke all on function private.listing_order_price(uuid,integer,integer,integer,timestamptz) from public,anon,authenticated;

-- Refund ledger. Requested values are nullable only for a full remaining refund.
create table private.pilot_refunds (
 id uuid primary key,
 case_id uuid not null references public.transaction_cases(id),
 item_id uuid not null references public.order_items(id),
 requested_parts integer, requested_shipping integer,
 parts integer not null check(parts>=0), shipping integer not null check(shipping>=0),
 fee integer not null check(fee>=0), payment_intent text not null, transfer_id text,
 refund_id text unique, reversal_id text unique,
 approved_by uuid not null, created_at timestamptz not null default clock_timestamp(), completed_at timestamptz
);
create unique index pilot_refund_in_progress on private.pilot_refunds(item_id) where completed_at is null;
create index pilot_refund_item on private.pilot_refunds(item_id);
revoke all on private.pilot_refunds from public,anon,authenticated,service_role;

alter table public.order_items add column seller_refunded_before_transfer_pence integer not null default 0
 check (seller_refunded_before_transfer_pence between 0 and seller_net_pence);
alter table public.transaction_cases drop constraint transaction_cases_resolution_check,
 add constraint transaction_cases_resolution_check check(resolution is null or resolution in ('full_refund','partial_refund','no_refund','other'));

create function public.admin_prepare_pilot_refund(
 p_case_id uuid, p_request_id uuid, p_parts integer, p_shipping integer, p_expected_refunded integer, p_notes text, p_returnless boolean
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 c public.transaction_cases%rowtype;
 i public.order_items%rowtype;
 o public.orders%rowtype;
 op private.pilot_refunds%rowtype;
 previous record;
 goods integer;
 postage integer;
 service_fee integer;
begin
 if auth.uid() is null or not coalesce(private.is_admin(),false) then raise exception 'Administrator access required.'; end if;
 if p_request_id is null or (p_parts is null)<>(p_shipping is null) or p_parts<0 or p_shipping<0 then
   raise exception 'Choose valid refund amounts.'; end if;
 select * into strict c from public.transaction_cases where id=p_case_id for update;
 select * into strict i from public.order_items where id=c.order_item_id for update;
 select * into strict o from public.orders where id=i.order_id for update;
 select * into op from private.pilot_refunds where id=p_request_id;
 if found then
   if op.case_id<>p_case_id or op.requested_parts is distinct from p_parts or op.requested_shipping is distinct from p_shipping then
     raise exception 'Refund request was already used for different amounts.'; end if;
   if op.completed_at is not null then return to_jsonb(op); end if;
 end if;
 if p_expected_refunded is distinct from o.refunded_pence then raise exception 'The refund balance has changed. Refresh this case.' using errcode='SP001'; end if;
 if o.buyer_service_fee_pence<=0 or o.payment_status not in ('paid','partially_refunded')
    or c.provider_dispute_id is not null or o.provider_payment_intent_id is null
    or o.subtotal_pence<>i.quantity*i.unit_price_pence or o.shipping_pence<>i.shipping_pence
    or o.total_pence<>o.subtotal_pence+o.shipping_pence+o.buyer_service_fee_pence
    or i.seller_net_pence<>o.subtotal_pence+o.shipping_pence
    or exists(select from public.order_items where order_id=o.id and id<>i.id)
 then raise exception 'This payment is not eligible for a pilot refund.'; end if;
 if i.payout_status='releasing' or i.payout_rollback_required
   or ((i.funds_released_at is not null or i.payout_status='released') and i.provider_transfer_id is null)
   or (i.provider_transfer_id is not null and i.funds_released_at is null) then
   raise exception 'Reconcile the seller transfer before refunding.'; end if;
 select * into op from private.pilot_refunds where item_id=i.id and completed_at is null;
 if found then
   if op.case_id<>p_case_id or op.requested_parts is distinct from p_parts or op.requested_shipping is distinct from p_shipping then
     raise exception 'Finish the pending refund before starting a different amount.'; end if;
   return to_jsonb(op);
 end if;
 select coalesce(sum(parts),0) as parts,coalesce(sum(shipping),0) as shipping,coalesce(sum(fee),0) as fee
 into previous from private.pilot_refunds where item_id=i.id and completed_at is not null;
 if previous.parts+previous.shipping+previous.fee<>o.refunded_pence then
   raise exception 'Reconcile earlier provider refunds before proceeding.'; end if;
 goods:=coalesce(p_parts,o.subtotal_pence-previous.parts);
 postage:=coalesce(p_shipping,o.shipping_pence-previous.shipping);
 if goods+postage=0 and not (p_parts is null and o.subtotal_pence+o.shipping_pence=0 and previous.fee=0) then raise exception 'Enter a positive refund amount.'; end if;
 if goods+previous.parts>o.subtotal_pence or postage+previous.shipping>o.shipping_pence then
   raise exception 'Refund exceeds the remaining parts or delivery amount.'; end if;
 -- Round the cumulative entitlement once, then subtract the fee already returned.
 service_fee:=case when previous.parts+goods=o.subtotal_pence and (o.subtotal_pence>0 or previous.shipping+postage=o.shipping_pence)
   then o.buyer_service_fee_pence when o.subtotal_pence=0 then 0 else
   round(o.buyer_service_fee_pence::numeric*(previous.parts+goods)/o.subtotal_pence)::integer end - previous.fee;
 if c.status='under_review' and exists(select from private.pilot_refunds where case_id=c.id and completed_at is not null) then
   null; -- Continue a case whose original return/returnless approval already passed.
 elsif p_returnless then perform public.admin_prepare_returnless_refund(c.id,p_notes);
 else perform public.admin_prepare_transaction_case_refund(c.id,p_notes);
 end if;
 insert into private.pilot_refunds(id,case_id,item_id,requested_parts,requested_shipping,parts,shipping,fee,
   payment_intent,transfer_id,approved_by)
 values(p_request_id,c.id,i.id,p_parts,p_shipping,goods,postage,service_fee,
   o.provider_payment_intent_id,i.provider_transfer_id,auth.uid()) returning * into op;
 return to_jsonb(op);
end;
$$;
revoke all on function public.admin_prepare_pilot_refund(uuid,uuid,integer,integer,integer,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.admin_prepare_pilot_refund(uuid,uuid,integer,integer,integer,text,boolean) to authenticated;

create function public.record_pilot_refund(p_id uuid,p_refund_id text default null,p_reversal_id text default null,p_complete boolean default false)
returns boolean language plpgsql security definer set search_path='' as $$
declare
 op private.pilot_refunds%rowtype;
 c public.transaction_cases%rowtype;
 i public.order_items%rowtype;
 o public.orders%rowtype;
 refund_amount integer;
begin
 select * into strict op from private.pilot_refunds where id=p_id;
 -- Same lock order as approval; the order item serialises this with payout claims.
 select * into strict c from public.transaction_cases where id=op.case_id for update;
 select * into strict i from public.order_items where id=op.item_id for update;
 select * into strict o from public.orders where id=i.order_id for update;
 select * into strict op from private.pilot_refunds where id=p_id for update;
 if (p_refund_id is not null and (p_refund_id !~ '^re_[A-Za-z0-9_]+$' or (op.refund_id is not null and op.refund_id<>p_refund_id)))
   or (p_reversal_id is not null and (op.transfer_id is null or p_reversal_id !~ '^trr_[A-Za-z0-9_]+$' or (op.reversal_id is not null and op.reversal_id<>p_reversal_id))) then
   raise exception 'Provider refund correlation mismatch.'; end if;
 if op.completed_at is not null then return true; end if;
 update private.pilot_refunds set refund_id=coalesce(refund_id,p_refund_id),reversal_id=coalesce(reversal_id,p_reversal_id)
 where id=p_id returning * into op;
 if not p_complete then return true; end if;
 if c.provider_dispute_id is not null or c.status<>'under_review' or o.payment_status not in ('paid','partially_refunded')
    or i.provider_transfer_id is distinct from op.transfer_id or op.refund_id is null
    or (op.transfer_id is not null and op.parts+op.shipping>0 and op.reversal_id is null) then
   raise exception 'Reconcile the refund or seller transfer before finalising.'; end if;
 refund_amount:=op.parts+op.shipping+op.fee;
 if o.refunded_pence+refund_amount>o.total_pence then raise exception 'Refund exceeds reserved total.'; end if;
 update private.pilot_refunds set completed_at=clock_timestamp() where id=p_id;
 if op.transfer_id is null then
   update public.order_items set seller_refunded_before_transfer_pence=seller_refunded_before_transfer_pence+op.parts+op.shipping where id=i.id;
 end if;
 if o.refunded_pence+refund_amount=o.total_pence then
   if not public.finalize_transaction_case_refund(c.id,op.refund_id,refund_amount,op.reversal_id) then raise exception 'Refund could not be finalised.'; end if;
   if op.reversal_id is not null then update public.order_items set provider_transfer_reversal_id=op.reversal_id where id=i.id; end if;
 else
   update public.orders set refunded_pence=refunded_pence+refund_amount,status='partially_refunded',payment_status='partially_refunded' where id=o.id;
 end if;
 insert into public.order_events(order_id,order_item_id,actor_profile_id,event_type,metadata)
 values(o.id,i.id,op.approved_by,'pilot_refund_completed',jsonb_build_object('request_id',op.id,'parts_pence',op.parts,
   'shipping_pence',op.shipping,'service_fee_pence',op.fee,'refund_id',op.refund_id,'transfer_reversal_id',op.reversal_id));
 return true;
end;
$$;
revoke all on function public.record_pilot_refund(uuid,text,text,boolean) from public,anon,authenticated,service_role;
grant execute on function public.record_pilot_refund(uuid,text,text,boolean) to service_role;

create function private.has_settled_partial_pilot_refund(p_item uuid)
returns boolean language sql stable security definer set search_path='' as $$
 select exists(select from private.pilot_refunds r join public.order_items i on r.item_id=i.id
  join public.orders o on o.id=i.order_id where r.item_id=p_item and r.completed_at is not null
  and o.payment_status='partially_refunded' and o.buyer_service_fee_pence>0 and o.refunded_pence<o.total_pence)
$$;
revoke all on function private.has_settled_partial_pilot_refund(uuid) from public,anon,authenticated,service_role;

-- Preserve every other deployed eligibility check; abort on unexpected source drift.
do $$
declare entry record; body text;
begin
 for entry in select * from (values
  ('public.seller_set_order_item_fulfilment(uuid,text,text,text)','item.payment_status<>''paid''','(item.payment_status<>''paid'' and not private.has_settled_partial_pilot_refund(p_order_item_id))'),
  ('public.buyer_mark_order_item_received(uuid,boolean)','item.payment_status<>''paid''','(item.payment_status<>''paid'' and not private.has_settled_partial_pilot_refund(p_order_item_id))'),
  ('public.mark_order_item_payout_released(uuid,text)','item.payment_status<>''paid''','(item.payment_status<>''paid'' and not private.has_settled_partial_pilot_refund(p_order_item_id))'),
  ('public.claim_order_item_payout_release(uuid)','item.payment_status<>''paid''','(item.payment_status<>''paid'' and not private.has_settled_partial_pilot_refund(p_order_item_id))'),
  ('public.admin_start_unverified_delivery_release_window(uuid)','item.payment_status<>''paid''','(item.payment_status<>''paid'' and not private.has_settled_partial_pilot_refund(p_order_item_id))'),
  ('public.finalize_order_item_payout_transfer_rollback(uuid,text,text)','item.payment_status<>''paid''','(item.payment_status<>''paid'' and not private.has_settled_partial_pilot_refund(p_order_item_id))'),
  ('public.abandon_empty_order_item_payout_release_claim(uuid)','item.payment_status<>''paid''','(item.payment_status<>''paid'' and not private.has_settled_partial_pilot_refund(p_order_item_id))'),
  ('public.get_unverified_delivery_payout_reviews(integer)','o.payment_status=''paid''','(o.payment_status=''paid'' or private.has_settled_partial_pilot_refund(oi.id))'),
  ('public.get_due_payout_order_items(integer)','o.payment_status=''paid''','(o.payment_status=''paid'' or private.has_settled_partial_pilot_refund(oi.id))'),
  ('public.open_transaction_case(uuid,text,text,text)','case when payout_status=''released'' then payout_status else ''blocked'' end','case when payout_status=''released'' or (payout_status=''releasing'' and exists(select from public.orders pilot where pilot.id=item.order_id and pilot.buyer_service_fee_pence>0)) then payout_status else ''blocked'' end'),
  ('public.open_transaction_case(uuid,text,text,text)','item.payment_status not in (''paid'',''disputed'')','(item.payment_status not in (''paid'',''disputed'') and not private.has_settled_partial_pilot_refund(p_order_item_id))'),
  ('public.admin_reject_transaction_case(uuid,text)','status=''rejected'',resolution=''no_refund''','status=case when private.has_settled_partial_pilot_refund(case_row.order_item_id) then ''resolved'' else ''rejected'' end,resolution=case when private.has_settled_partial_pilot_refund(case_row.order_item_id) then ''partial_refund'' else ''no_refund'' end'),
  ('public.admin_reject_transaction_case(uuid,text)','The case was closed without a refund.','The transaction case has been closed.')
 ) as changes(signature,original,replacement) loop
   select pg_get_functiondef(entry.signature::regprocedure) into body;
   if strpos(body,entry.original)=0 then raise exception 'Unexpected source in %',entry.signature; end if;
   execute replace(body,entry.original,entry.replacement);
 end loop;
end;
$$;

-- A pending provider operation must finish before an administrator can close its case.
create function private.require_completed_pilot_refund() returns trigger language plpgsql set search_path='' security definer as $$
begin
 if exists(select from private.pilot_refunds where case_id=old.id and completed_at is null) then
   raise exception 'Finish or reconcile the pending Stripe refund before closing the case.';
 end if;
 return new;
end;
$$;
revoke all on function private.require_completed_pilot_refund() from public,anon,authenticated,service_role;
create trigger pilot_refund_before_case_close before update of status on public.transaction_cases
 for each row when (new.status in ('resolved','rejected') and new.status is distinct from old.status)
 execute function private.require_completed_pilot_refund();

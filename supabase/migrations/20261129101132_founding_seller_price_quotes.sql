-- Keep a first-publication record even when a listing is later removed. Historical
-- listings without a reliable publication time require evidence before admission.
create table private.seller_publication_history (
  seller_id uuid primary key references public.sellers(id) on delete cascade,
  first_publication_at timestamptz
);
revoke all on private.seller_publication_history from public, anon, authenticated;
insert into private.seller_publication_history(seller_id,first_publication_at)
select seller_id,first_publication_at from private.founding_seller_pilots where first_publication_at is not null;
insert into private.seller_publication_history(seller_id)
select seller_id from public.parts where status <> 'draft'
union select seller_id from public.order_items
on conflict (seller_id) do nothing;

-- A reversible operational pause never edits enrollment, history or past orders.
create table private.founding_seller_pricing_control (
  singleton boolean primary key default true check (singleton),
  enabled boolean not null
);
revoke all on private.founding_seller_pricing_control from public,anon,authenticated;
insert into private.founding_seller_pricing_control(enabled) values(true);

alter table private.founding_seller_pilots
  add column enrolled_by uuid,
  add column enrolled_at timestamptz,
  add column partner_decision text check (partner_decision in ('continue','pause')),
  add column decision_recorded_by uuid,
  add column decision_recorded_at timestamptz;

create or replace function private.start_founding_seller_pilot()
returns trigger language plpgsql security definer set search_path='' as $$
declare
  first_published timestamptz;
begin
  if exists (select 1 from private.seller_publication_history where seller_id=new.seller_id) then
    return new;
  end if;
  -- Admission and the first publication may run concurrently.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('secondpart-first-publication:'||new.seller_id::text,0));
  insert into private.seller_publication_history(seller_id,first_publication_at)
  values (new.seller_id,clock_timestamp())
  on conflict (seller_id) do nothing returning first_publication_at into first_published;
  if first_published is not null then
    update private.founding_seller_pilots set first_publication_at=first_published
    where seller_id=new.seller_id and first_publication_at is null;
  end if;
  return new;
end;
$$;

create function public.admin_enrol_founding_seller(p_application_id uuid,p_seller_id uuid)
returns void language plpgsql security definer set search_path='' as $$
declare
  application public.founding_seller_applications%rowtype;
  first_published timestamptz;
begin
  if auth.uid() is null or not coalesce(private.is_admin(),false) then
    raise exception 'Administrator access is required.';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('secondpart-first-publication:'||p_seller_id::text,0));
  if not exists(select from private.founding_seller_pricing_control where singleton and enabled) then
    raise exception 'Pilot enrolment is currently paused.';
  end if;
  select * into application from public.founding_seller_applications where id=p_application_id for update;
  if not found or application.status not in ('onboarding','activated') then
    raise exception 'Move the approved application to onboarding before enrolment.';
  end if;
  if not exists (
    select from public.sellers s join auth.users u on u.id=s.owner_id
    where s.id=p_seller_id and s.seller_type='business' and s.account_deleted_at is null
      and u.email_confirmed_at is not null and lower(btrim(u.email))=lower(btrim(application.email))
  ) then
    raise exception 'The application must match the confirmed account email of the business seller.';
  end if;
  if exists(select from private.founding_seller_pilots where application_id=p_application_id and seller_id=p_seller_id) then
    return;
  end if;
  select h.first_publication_at into first_published from private.seller_publication_history h where h.seller_id=p_seller_id;
  if found and first_published is null then
    raise exception 'Verify the historical first publication before enrolling this business.';
  end if;
  insert into private.founding_seller_pilots(seller_id,application_id,first_publication_at,enrolled_by,enrolled_at)
  values(p_seller_id,p_application_id,first_published,auth.uid(),clock_timestamp());
end;
$$;
revoke all on function public.admin_enrol_founding_seller(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.admin_enrol_founding_seller(uuid,uuid) to authenticated;

create function public.admin_record_founding_seller_decision(p_seller_id uuid,p_decision text)
returns void language plpgsql security definer set search_path='' as $$
begin
  if auth.uid() is null or not coalesce(private.is_admin(),false) then
    raise exception 'Administrator access is required.';
  end if;
  if p_decision is null or p_decision not in ('continue','pause') then
    raise exception 'Choose the decision confirmed by the partner.';
  end if;
  update private.founding_seller_pilots set partner_decision=p_decision,
    decision_recorded_by=auth.uid(),decision_recorded_at=clock_timestamp()
    where seller_id=p_seller_id;
  if not found then raise exception 'This business is not enrolled.'; end if;
end;
$$;
revoke all on function public.admin_record_founding_seller_decision(uuid,text) from public,anon,authenticated,service_role;
grant execute on function public.admin_record_founding_seller_decision(uuid,text) to authenticated;

create function public.admin_founding_seller_pilot_status(p_application_ids uuid[])
returns table(application_id uuid,seller_id uuid,first_publication_at timestamptz,partner_decision text)
language plpgsql stable security definer set search_path='' as $$
begin
  if auth.uid() is null or not coalesce(private.is_admin(),false) then
    raise exception 'Administrator access is required.';
  end if;
  if p_application_ids is null or cardinality(p_application_ids)>100 then raise exception 'Invalid application list.'; end if;
  return query select f.application_id,f.seller_id,f.first_publication_at,f.partner_decision
    from private.founding_seller_pilots f where f.application_id=any(p_application_ids);
end;
$$;
revoke all on function public.admin_founding_seller_pilot_status(uuid[]) from public,anon,authenticated,service_role;
grant execute on function public.admin_founding_seller_pilot_status(uuid[]) to authenticated;

-- Both reservations and storefronts use this exact per-order calculation.
-- Neither continuation consent nor a partner application creates a new tariff.
create function private.listing_order_price(
 p_seller_id uuid,p_unit_price integer,p_quantity integer,p_shipping integer,p_at timestamptz
) returns table(subtotal integer,buyer_fee integer,platform_fee integer,seller_net integer,total integer,allowed boolean)
language sql stable set search_path='' as $$
 with cohort as (
   select p_unit_price*p_quantity as subtotal, s.platform_fee_bps,
     f.seller_id is not null as enrolled,
     f.first_publication_at <= p_at
       and p_at < f.first_publication_at + interval '2160 hours'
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

create function public.quote_listing_prices(p_part_ids uuid[],p_quantity integer default 1,p_delivery_method text default 'cheapest')
returns table(part_id uuid,quantity integer,subtotal_pence integer,buyer_service_fee_pence integer,shipping_pence integer,total_pence integer,available boolean)
language plpgsql stable security definer set search_path='' as $$
begin
 if p_part_ids is null or cardinality(p_part_ids)>100 or p_quantity is null or p_quantity not between 1 and 10
   or p_delivery_method is null or p_delivery_method not in ('cheapest','shipping','collection') then
   raise exception 'Invalid listing quote request.';
 end if;
 return query
   select p.id,p_quantity,price.subtotal,price.buyer_fee,delivery.amount,price.total,
     (price.allowed and p.stock>=p_quantity and
      (p_delivery_method<>'collection' or p.collection_available) and public.seller_checkout_ready(p.seller_id))
   from public.parts p
   cross join lateral (select case when p_delivery_method='shipping' or
     (p_delivery_method='cheapest' and not p.collection_available) then p.shipping_pence else 0 end as amount) delivery
   cross join lateral private.listing_order_price(p.seller_id,p.price_pence,p_quantity,delivery.amount,statement_timestamp()) price
   where p.id=any(p_part_ids) and p.status='active' and p.stock>0;
end;
$$;
revoke all on function public.quote_listing_prices(uuid[],integer,text) from public,anon,authenticated,service_role;
grant execute on function public.quote_listing_prices(uuid[],integer,text) to anon,authenticated,service_role;

create or replace function public.prepare_checkout_order(
  p_part_id uuid,
  p_quantity integer default 1,
  p_delivery_method text default 'shipping'
)
returns table(
  order_id uuid,
  order_item_id uuid,
  part_title text,
  seller_name text,
  quantity integer,
  unit_price_pence integer,
  shipping_pence integer,
  platform_fee_pence integer,
  seller_net_pence integer,
  total_pence integer,
  checkout_expires_at timestamptz
)
language plpgsql
security definer
set search_path=''
as $$
declare
  buyer uuid := auth.uid();
  part_row record;
  settings_row record;
  subtotal integer;
  shipping integer;
  fee integer;
  seller_net integer;
  buyer_fee integer := 0;
  price_row record;
  new_order uuid;
  new_item uuid;
  expiry timestamptz;
begin
  if buyer is null then
    raise exception 'Authentication required.';
  end if;
  -- Same account lock as deletion claim, before any listing/order locks.
  -- Under the application's READ COMMITTED isolation, the statement after a
  -- waited lock sees the committed claim before creating a new obligation.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('secondpart-account-commerce:'||buyer::text,0)
  );
  if exists(
    select 1 from public.account_deletion_requests r
    where coalesce(r.profile_id,r.target_profile_id)=buyer
      and (
        r.status='processing'
        or (r.attempt_count>0 and r.status in ('failed','blocked'))
      )
  ) then
    raise exception 'Account deletion is in progress. New checkout is unavailable.';
  end if;

  if p_quantity is null or p_quantity < 1 or p_quantity > 10 then
    raise exception 'Choose a valid quantity.';
  end if;
  if p_delivery_method is null or p_delivery_method not in ('shipping','collection') then
    raise exception 'Choose shipping or collection.';
  end if;

  select
    p.id,p.title,p.price_pence,p.stock,p.status,p.shipping_pence,
    p.collection_available,p.seller_id,
    s.owner_id,s.business_name
  into part_row
  from public.parts p
  join public.sellers s on s.id=p.seller_id
  where p.id=p_part_id
  for update of p;

  if part_row.id is null then raise exception 'Part not found.'; end if;
  if part_row.owner_id=buyer then raise exception 'You cannot buy your own listing.'; end if;
  if part_row.status::text<>'active' then raise exception 'This listing is not available for checkout.'; end if;
  if part_row.stock<p_quantity then raise exception 'Not enough stock is available.'; end if;
  if p_delivery_method='collection' and not part_row.collection_available then
    raise exception 'Collection is not available for this listing.';
  end if;
  if not public.seller_checkout_ready(part_row.seller_id) then
    raise exception 'This seller is not ready to receive marketplace payouts yet.';
  end if;

  select * into settings_row from public.commerce_settings where singleton=true;
  shipping := case when p_delivery_method='shipping' then part_row.shipping_pence else 0 end;
  select * into price_row from private.listing_order_price(part_row.seller_id,part_row.price_pence,p_quantity,shipping,clock_timestamp());
  if not found or not price_row.allowed then
    raise exception 'This seller is not currently taking pilot orders.';
  end if;
  subtotal := price_row.subtotal;
  buyer_fee := price_row.buyer_fee;
  fee := price_row.platform_fee;
  seller_net := price_row.seller_net;
  expiry := now()+(settings_row.checkout_reservation_minutes||' minutes')::interval;

  insert into public.orders(
    buyer_id,status,total_pence,currency,subtotal_pence,shipping_pence,buyer_service_fee_pence,
    platform_fee_pence,payment_status,payment_provider,checkout_expires_at
  )
  values(
    buyer,'pending_payment',price_row.total,'GBP',subtotal,shipping,buyer_fee,
    fee,'unpaid','stripe',expiry
  )
  returning id into new_order;

  insert into public.order_items(
    order_id,part_id,seller_id,quantity,unit_price_pence,
    fulfilment_status,delivery_method,shipping_pence,
    platform_fee_pence,seller_net_pence,payout_status
  )
  values(
    new_order,part_row.id,part_row.seller_id,p_quantity,part_row.price_pence,
    'pending',p_delivery_method,shipping,fee,seller_net,'not_ready'
  )
  returning id into new_item;

  update public.parts
  set
    stock=stock-p_quantity,
    status=case when stock-p_quantity=0 then 'reserved'::public.listing_status else status end
  where id=part_row.id;

  insert into public.order_events(order_id,order_item_id,actor_profile_id,event_type,to_status,metadata)
  values(new_order,new_item,buyer,'checkout_reserved','pending_payment',
    jsonb_build_object('quantity',p_quantity,'delivery_method',p_delivery_method,'expires_at',expiry));

  return query
  select new_order,new_item,part_row.title,part_row.business_name,p_quantity,
    part_row.price_pence,shipping,fee,seller_net,price_row.total,expiry;
end;
$$;
revoke all on function public.prepare_checkout_order(uuid,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.prepare_checkout_order(uuid,integer,text) to authenticated,service_role;

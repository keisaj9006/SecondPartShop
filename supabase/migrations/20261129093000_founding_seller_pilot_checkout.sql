-- Enrol approved sellers before their first publication. Closed to storefront clients.
create table private.founding_seller_pilots (
 seller_id uuid primary key references public.sellers(id),
 application_id uuid not null unique references public.founding_seller_applications(id),
 first_publication_at timestamptz
);
revoke all on private.founding_seller_pilots from public, anon, authenticated;
alter table public.orders add column buyer_service_fee_pence integer not null default 0
 check (buyer_service_fee_pence >= 0);

create function private.founding_seller_buyer_fee(subtotal integer)
returns integer language sql immutable strict set search_path='' as $$
 select case when subtotal <= 10000 then greatest(149,round(subtotal::numeric*0.049)::integer)
 else 490 + round((subtotal-10000)::numeric*0.025)::integer end
$$;
revoke all on function private.founding_seller_buyer_fee(integer) from public, anon, authenticated;

create function private.start_founding_seller_pilot()
returns trigger language plpgsql security definer set search_path='' as $$
begin
 update private.founding_seller_pilots set first_publication_at=statement_timestamp()
 where seller_id=new.seller_id and first_publication_at is null;
 return new;
end;
$$;
revoke all on function private.start_founding_seller_pilot() from public, anon, authenticated;
create trigger start_founding_pilot_on_insert after insert on public.parts
for each row when (new.status='active') execute function private.start_founding_seller_pilot();
create trigger start_founding_pilot_on_publication after update of status on public.parts
for each row when (new.status='active' and old.status is distinct from new.status)
execute function private.start_founding_seller_pilot();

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
  pilot_start timestamptz;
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
  if p_delivery_method not in ('shipping','collection') then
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
  subtotal := part_row.price_pence*p_quantity;
  shipping := case when p_delivery_method='shipping' then part_row.shipping_pence else 0 end;
  fee := floor((subtotal::numeric*settings_row.platform_fee_bps)/10000)::integer;
  seller_net := subtotal+shipping-fee;
  select p.first_publication_at into pilot_start
  from private.founding_seller_pilots p where p.seller_id=part_row.seller_id;
  if found then
    if pilot_start is null or statement_timestamp() >= pilot_start + interval '2160 hours' then
      raise exception 'This seller is not currently taking pilot orders.';
    end if;
    buyer_fee := private.founding_seller_buyer_fee(subtotal);
    fee := buyer_fee;
    seller_net := subtotal + shipping;
  end if;
  expiry := now()+(settings_row.checkout_reservation_minutes||' minutes')::interval;

  insert into public.orders(
    buyer_id,status,total_pence,currency,subtotal_pence,shipping_pence,buyer_service_fee_pence,
    platform_fee_pence,payment_status,payment_provider,checkout_expires_at
  )
  values(
    buyer,'pending_payment',subtotal+shipping+buyer_fee,'GBP',subtotal,shipping,buyer_fee,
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
    part_row.price_pence,shipping,fee,seller_net,subtotal+shipping+buyer_fee,expiry;
end;
$$;
revoke all on function public.prepare_checkout_order(uuid,integer,text) from public,anon,authenticated,service_role;
grant execute on function public.prepare_checkout_order(uuid,integer,text) to authenticated,service_role;

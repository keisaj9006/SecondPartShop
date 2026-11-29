# Founding Seller Programme pricing

## Admission and expiry

An administrator reviews the partner application, confirms the business's identity and moves the application to onboarding. From the Founding sellers admin page, the administrator links it to the selected business seller. The database checks the confirmed account email against the applicant email and records the administrator and admission time. An application, an invitation or a status update alone does not enrol a seller. A different contact email needs identity reconciliation before admission.

The clock starts when a listing first becomes active, including through an import. A draft, stock restoration or republication cannot reset the clock. For a business admitted after its first observed publication, the original recorded timestamp applies. Pre-existing inventory with no reliable timestamp is flagged for historical verification. For older sellers with previously deleted inventory, establish the original publication from retained evidence before admission. Do not substitute the migration date, application date or a draft creation date.

The pilot ends exactly 2,160 hours from first publication. An administrator can record the partner's decision to continue or pause. With confirmed continuation, the same buyer-paid tariff applies after day 90. With a pause or no decision, the seller cannot accept new orders after expiry. Orders placed before expiry keep their stored amounts.

## Read-only checks on the target

Confirm the Vercel environment and linked Supabase project in each environment. Obtain the current migration ledger, table constraints, listing triggers, affected function definitions and EXECUTE grants before applying the migrations. The last repository capture of the target was October 2026. The historical MD5 of the pre-pilot prepare_checkout_order was 2a7aa5c2f3d1de0882235d4c96e9664e. If today's definition differs, compare the actual bodies and merge required behaviour before deployment.

```sql
select version, name from supabase_migrations.schema_migrations order by version;
select n.nspname, p.proname, pg_get_function_identity_arguments(p.oid),
       pg_get_functiondef(p.oid), p.proacl
from pg_proc p join pg_namespace n on n.oid=p.pronamespace
where n.nspname in ('public','private') and p.proname in
  ('prepare_checkout_order','prepare_checkout_order_v2','seller_checkout_ready',
   'finalize_transaction_case_refund','start_founding_seller_pilot','listing_order_price');
select conrelid::regclass, conname, pg_get_constraintdef(oid)
from pg_constraint where conrelid in ('public.parts'::regclass,'public.orders'::regclass,
  'public.order_items'::regclass,'public.sellers'::regclass,'public.founding_seller_applications'::regclass);
select tgname, pg_get_triggerdef(oid) from pg_trigger
where tgrelid='public.parts'::regclass and not tgisinternal;
```

Rehearse the pricing, quote and refund migrations in timestamp order on an isolated target clone with representative data. Preserve the ledger and schema readbacks. Avoid replaying the historic repository migrations directly over an existing Supabase project because older migration identities differ between Git and the hosted ledger. Confirm that anon can quote only public, active stock, an ordinary account cannot enrol a company, and a paid order still reconciles to its recorded line item after the tariff changes. Run `node --test scripts/test-founding-seller-pricing.mjs scripts/test-commerce-refunds.mjs scripts/test-stripe-payments.mjs`. The SQL fixture in `scripts/fixtures/founding-seller-pricing-postgres.sql` exercises the full database schema on a disposable local database.

## Operational rollback

Apply this reversible pause on the intended database if pilot pricing needs to be taken out of service. Existing seller terms, historical amounts, paid orders, order fulfilment and audit records are preserved. Existing Stripe sessions already shown to a buyer retain their recorded total. Use the established cancellation/reconciliation path for outstanding sessions if necessary.

```sql
begin;
update private.founding_seller_pricing_control set enabled=false where singleton;
select enabled from private.founding_seller_pricing_control where singleton;
commit;
```

Verify an enrolled seller cannot accept a new reservation, a non-programme seller can still use legacy checkout, and a prior order reads back with its original amounts. After the issue is fixed and checked on staging, setting the same row to true resumes unexpired pilots and partners who have agreed to continue. Keep the edition of the application that reads persisted buyer fees while any pilot orders exist.

## Refunds and subsequent terms

A full refund returns the entire recorded buyer service fee. A partial refund returns the portion attributable to the value of the parts refunded. Delivery can be refunded separately and contributes no service fee. The database rounds cumulative entitlement in pence and subtracts any fee already returned. The final refund settles the exact outstanding amount. The original buyer and seller totals remain unchanged.

For £300 parts, £10 delivery and £9.90 fee, a full refund returns £319.90 to the buyer. If £310 has already been transferred to the seller's Stripe account, the reversal is £310. If the refund is issued before the transfer, the seller's remaining transferable balance falls by £310. A transfer is distinct from a payout to a bank.

Under Admin → Commerce, enter the parts and delivery amounts for a partial refund, or leave both fields empty for the remaining full refund. A partially refunded case stays under review. The administrator can issue another refund or close the case and retain the partial refund. A pending transfer, active Stripe dispute, inconsistent historic totals or a missing provider correlation requires reconciliation before further money movement.

Each operation stores its order-item identity, source PaymentIntent, component amounts and provider IDs. Short-window retries use Stripe idempotency keys. Older ambiguous operations look for their operation metadata on the original payment or transfer before retrying. An incomplete inventory, failed provider refund or missing correlation requires review. A confirmed return or a written returnless approval is still required for return cases.

The full-schema local fixture exercises repeated cancellations, repeated payment confirmation, postage-only refunds, penny rounding across multiple partial refunds, the final settlement, a residual seller transfer and a subsequent reversal. The illustrative Stripe IDs in that SQL are local test doubles. For fresh provider sign-off, use an isolated hosted application and ledger, separate controlled customers, a test-mode Connect recipient and the webhook for that exact application.

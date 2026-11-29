import "server-only";

import { isStripeConnectConfigured } from "@/lib/stripe-connect";
import { isStripeCheckoutConfigured } from "@/lib/stripe-payments";
import { isSupabaseConfigured } from "@/lib/supabase/env";
import { getPublicSupportEmail } from "@/lib/public-contact";

export type ReadinessCheck={
 key:string;
 label:string;
 ready:boolean;
 detail:string;
};

const present=(value:string|undefined)=>Boolean(value?.trim());

export function isRegistrationLookupAvailable(){
 return (!process.env.VEHICLE_LOOKUP_PROVIDER?.trim()||["dvsa_mot_history","dvsa"].includes(process.env.VEHICLE_LOOKUP_PROVIDER.trim().toLowerCase()))&&
  present(process.env.DVSA_CLIENT_ID?.trim()||process.env.DVSA_MOT_CLIENT_ID)&&
  present(process.env.DVSA_CLIENT_SECRET?.trim()||process.env.DVSA_MOT_CLIENT_SECRET)&&
  present(process.env.DVSA_SCOPE_URL?.trim()||process.env.DVSA_MOT_SCOPE)&&
  present(process.env.DVSA_TOKEN_URL?.trim()||process.env.DVSA_MOT_TOKEN_URL)&&
  present(process.env.DVSA_API_KEY?.trim()||process.env.DVSA_MOT_API_KEY);
}

export function getPlatformReadiness(){
 const siteUrl=process.env.NEXT_PUBLIC_SITE_URL?.trim()||process.env.NEXT_PUBLIC_APP_URL?.trim();
 const checks:ReadinessCheck[]=[
  {
   key:"supabase-public",
   label:"Supabase public client",
   ready:isSupabaseConfigured(),
   detail:"Marketplace reads, authentication and normal user writes."
  },
  {
   key:"supabase-admin",
   label:"Supabase service role",
   ready:present(process.env.SUPABASE_SERVICE_ROLE_KEY),
   detail:"Server-only commerce, webhook and administrative operations."
  },
  {
   key:"site-url",
   label:"Canonical HTTPS app URL",
   ready:Boolean(siteUrl?.startsWith("https://")),
   detail:"Stripe redirects, hosted onboarding and production callbacks."
  },
  {
   key:"stripe-connect",
   label:"Stripe seller onboarding",
   ready:isStripeConnectConfigured(),
   detail:"Connected seller payout account creation and verification."
  },
  {
   key:"stripe-checkout",
   label:"Stripe checkout + webhook",
   ready:isStripeCheckoutConfigured(),
   detail:"Buyer payment collection and verified payment state changes."
  },
  {
   key:"commerce-cron",
   label:"Commerce maintenance secret",
   ready:present(process.env.CRON_SECRET),
   detail:"Scheduled reconciliation, delayed payouts and seller-account sync."
  },
  {
   key:"dvsa-provider",
   label:"DVSA vehicle lookup",
   ready:isRegistrationLookupAvailable(),
   detail:"UK registration lookup. Manual vehicle selection remains the fallback."
  }
 ];

 const mobileReleaseChecks:ReadinessCheck[]=[
  {
   key:"mobile-firebase",
   label:"Firebase Cloud Messaging sender",
   ready:present(process.env.FIREBASE_SERVICE_ACCOUNT_JSON_BASE64),
   detail:"Server-side FCM HTTP v1 credentials for Android push delivery."
  },
  {
   key:"mobile-push-dispatch",
   label:"Push dispatch authorization",
   ready:present(process.env.PUSH_DISPATCH_SECRET)||present(process.env.CRON_SECRET),
   detail:"Protects the server endpoint that drains the private push outbox."
  },
  {
   key:"mobile-app-links",
   label:"Verified Android App Links",
   ready:present(process.env.ANDROID_APP_LINK_SHA256_FINGERPRINTS),
   detail:"Publishes the production signing certificate fingerprint in /.well-known/assetlinks.json."
  },
  {
   key:"mobile-production-url",
   label:"Production mobile HTTPS origin",
   ready:Boolean(siteUrl?.startsWith("https://")&&!siteUrl.includes("preview")),
   detail:"Release AAB must point to the canonical production SecondPart domain, not a preview deployment."
  },
  {
   key:"public-support-contact",
   label:"Public support / privacy contact",
   ready:Boolean(getPublicSupportEmail()),
   detail:"A monitored public email must be configured for the Play listing, public contact page and Privacy Policy."
  },
  {
   key:"critical-alert-destination",
   label:"Critical operations alert destination",
   ready:present(process.env.OPS_ALERT_WEBHOOK_URL),
   detail:"Production checkout, webhook, payout, deletion and maintenance failures must have a real alert destination."
  }
 ];

 return {
  checks,
  readyCount:checks.filter(check=>check.ready).length,
  totalCount:checks.length,
  launchCriticalReady:checks
   .filter(check=>check.key!=="dvsa-provider")
   .every(check=>check.ready),
  mobileReleaseChecks,
  mobileReadyCount:mobileReleaseChecks.filter(check=>check.ready).length,
  mobileTotalCount:mobileReleaseChecks.length,
  mobileReleaseReady:mobileReleaseChecks.every(check=>check.ready)
 };
}

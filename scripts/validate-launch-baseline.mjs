import fs from "node:fs";

const read=(path)=>fs.readFileSync(path,"utf8");
const exists=(path)=>fs.existsSync(path);

const productionPrep=read("scripts/prepare-android-production.mjs");
const productionPatch=read("scripts/patch-android-production.mjs");
const productionWorkflow=read(".github/workflows/android-production-aab.yml");
const releaseCheck=read(".github/workflows/android-release-check.yml");
const androidBrandSource=read("assets/android-production/logo.svg");
const androidBrandVerifier=read("scripts/verify-android-brand-assets.mjs");
const privacy=read("src/app/privacy/page.tsx");
const terms=read("src/app/terms/page.tsx");
const accountDeletion=read("src/app/account-deletion/page.tsx");
const accountSecurity=read("src/app/account/security/page.tsx");
const contact=read("src/app/contact/page.tsx");
const authForm=read("src/components/auth-form.tsx");
const authActions=read("src/app/auth/actions.ts");
const ugcPolicyMigration=read("supabase/migrations/20260909211500_ugc_terms_and_user_blocking.sql");
const userReportMigration=read("supabase/migrations/20260909213000_marketplace_user_reports.sql");
const blockButton=read("src/components/marketplace-user-block-button.tsx");
const userReportPage=read("src/app/report-user/page.tsx");
const moderationPage=read("src/app/admin/moderation/page.tsx");
const dashboardActions=read("src/app/dashboard/actions.ts");
const mobileApi=read("src/lib/mobile-api.ts");
const dashboardImportActions=read("src/app/dashboard/import/actions.ts");
const mobileImportRoute=read("src/app/api/mobile/v1/seller/imports/route.ts");
const requestActions=read("src/app/requests/actions.ts");
const mobileRequestRoute=read("src/app/api/mobile/v1/requests/route.ts");
const reviewTermsGate=read("supabase/migrations/20260909214500_review_ugc_terms_gate.sql");
const silentBuyerPayout=read("supabase/migrations/20260909222000_silent_buyer_payout_review.sql");
const commerceSettings=read("src/components/commerce-settings-form.tsx");
const commerceAdmin=read("src/app/admin/commerce/page.tsx");
const accountDeletionWorker=read("src/lib/account-deletion.ts");
const accountDeletionIdentity=read("supabase/migrations/20260909232000_account_deletion_identity_detach.sql");
const accountDeletionRetry=read("supabase/migrations/20260909233000_account_deletion_retry_context.sql");
const accountRetention=read("docs/account-data-retention.md");
const maintenanceRoute=read("src/app/api/commerce/maintenance/route.ts");
const accountDeletionBuyFit=read("supabase/migrations/20260909234500_account_deletion_buy_fit_guard.sql");
const sensitiveRpcHardening=read("supabase/migrations/20260909235500_sensitive_rpc_execute_hardening.sql");
const accountDeletionPrivacyFinal=read("supabase/migrations/20260909235900_account_deletion_privacy_finalization.sql");

const checks=[
 ["Production Android package must be separate from Preview",productionPrep.includes('config.appId="com.secondpart.marketplace"')&&!productionPrep.includes('marketplace.preview')],
 ["Production Android must use the full HTTPS frontend",productionPrep.includes("config.server={url:productionUrl.origin,cleartext:false}")],
 ["Production Android must reject preview/local targets",productionPrep.includes("/preview|localhost|127\\.0\\.0\\.1/i")],
 ["Production Android must disable debug logging",productionPrep.includes('loggingBehavior="none"')&&productionPrep.includes("webContentsDebuggingEnabled:false")],
 ["Google Play target must be API 36",productionPatch.includes("compileSdkVersion = 36")&&productionPatch.includes("targetSdkVersion = 36")],
 ["Production Android must build a release AAB",productionWorkflow.includes("./gradlew bundleRelease --no-daemon")],
 ["Production AAB signer must be verified",productionWorkflow.includes("Verify AAB signature")&&productionWorkflow.includes("AAB signer does not match the production upload key")],
 ["Production signing must be isolated from Preview signing",productionWorkflow.includes("ANDROID_RELEASE_KEYSTORE_BASE64")&&!productionWorkflow.includes("ANDROID_PREVIEW_KEYSTORE_BASE64")],
 ["Production Firebase must be isolated from Preview Firebase",productionWorkflow.includes("GOOGLE_SERVICES_JSON_BASE64_PRODUCTION")],
 ["Release pipeline must have a no-secret dry-run",releaseCheck.includes("Create ephemeral CI signing key")&&releaseCheck.includes("Build production-style Android App Bundle")],
 ["Production Android brand source must be deterministic vector artwork",exists("assets/android-production/logo.svg")&&androidBrandSource.includes("#173c31")===false&&androidBrandSource.includes("#d4f44d")&&androidBrandSource.includes("#ffffff")&&!androidBrandSource.includes("<text")],
 ["Production AAB workflow must generate and verify native brand assets",JSON.parse(read("package.json")).devDependencies["@capacitor/assets"]==="3.0.5"&&productionWorkflow.includes("npm ci")&&productionWorkflow.includes("--assetPath assets/android-production")&&productionWorkflow.includes("--iconBackgroundColor '#173c31'")&&productionWorkflow.includes("verify-android-brand-assets.mjs")],
 ["No-secret Android release check must exercise the same brand generation",releaseCheck.includes("@capacitor/assets@3.0.5")&&releaseCheck.includes("--assetPath assets/android-production")&&releaseCheck.includes("verify-android-brand-assets.mjs")],
 ["Android brand verifier must require adaptive launcher and splash resources",androidBrandVerifier.includes("mipmap-anydpi-v26")&&androidBrandVerifier.includes("Generated Android branding is missing splash resources")&&androidBrandVerifier.includes("foreground")&&androidBrandVerifier.includes("background")],
 ["Public privacy policy route must exist",exists("src/app/privacy/page.tsx")&&privacy.includes("SecondPart Privacy Policy")],
 ["Privacy policy must describe deletion",privacy.includes("/account-deletion")&&privacy.includes("Retention and deletion")],
 ["Public external account-deletion route must exist",exists("src/app/account-deletion/page.tsx")&&accountDeletion.includes("Delete your SecondPart account")],
 ["In-app account deletion must remain available",accountSecurity.includes("Delete account")&&accountSecurity.includes("AccountDeletionForm")],
 ["Support route must remain available",contact.includes("Contact SecondPart")],
 ["Terms must describe current payment architecture",terms.includes("Stripe")&&terms.includes("buyer protection")&&!terms.includes("Payments are not enabled in the current preview")],
 ["Signup must require current Terms acceptance",authForm.includes('name="termsAccepted"')&&authForm.includes("required")&&authActions.includes("terms_accepted")&&authActions.includes("CURRENT_MARKETPLACE_TERMS_VERSION")],
 ["UGC Terms acceptance must be auditable in profiles",ugcPolicyMigration.includes("terms_accepted_at")&&ugcPolicyMigration.includes("terms_version")&&ugcPolicyMigration.includes("privacy_acknowledged_at")],
 ["Pre-purchase messaging must enforce current Terms",ugcPolicyMigration.includes("Accept current Terms before messaging")&&ugcPolicyMigration.includes("has_current_marketplace_terms")],
 ["Marketplace must support user blocking",ugcPolicyMigration.includes("create table if not exists public.user_blocks")&&blockButton.includes("Block user")&&blockButton.includes("Unblock user")],
 ["Blocking must stop pre-purchase messaging",ugcPolicyMigration.includes("marketplace_users_blocked")&&ugcPolicyMigration.includes("Messaging is unavailable for this account")],
 ["Marketplace must support direct user reports",userReportMigration.includes("reported_profile_id")&&userReportPage.includes("Report user")],
 ["Direct user reports must feed moderation queue",moderationPage.includes("reported_profile_id")&&moderationPage.includes("Reported user")],
 ["Terms must define prohibited UGC conduct and report/block controls",terms.includes("User-generated content and conduct")&&terms.includes("harassment")&&terms.includes("spam")&&terms.includes("block another user")],
 ["Seller web UGC must enforce current Terms",dashboardActions.includes("hasCurrentMarketplaceTerms")],
 ["Mobile seller UGC must expose a Terms gate",mobileApi.includes("mobileMarketplaceTermsAccepted")],
 ["Bulk inventory import must enforce current Terms",dashboardImportActions.includes("hasCurrentMarketplaceTerms")&&mobileImportRoute.includes("mobileMarketplaceTermsAccepted")&&mobileImportRoute.includes("terms_required")],
 ["Find My Part UGC must enforce current Terms",requestActions.includes("hasCurrentMarketplaceTerms")&&mobileRequestRoute.includes("mobileMarketplaceTermsAccepted")&&mobileRequestRoute.includes("terms_required")],
 ["Reviews must enforce Terms at the database boundary",reviewTermsGate.includes("transaction_reviews_terms_gate")&&reviewTermsGate.includes("verified_fit_feedback_terms_gate")&&reviewTermsGate.includes("has_current_marketplace_terms")],
 ["Silent buyer must never auto-release payout from inactivity alone",silentBuyerPayout.includes("admin_start_unverified_delivery_release_window")&&silentBuyerPayout.includes("unverified_delivery_review_days")&&silentBuyerPayout.includes("payout_status='scheduled'")],
 ["Silent-buyer fallback must require admin evidence review before release window",silentBuyerPayout.includes("Administrator access required")&&commerceAdmin.includes("Silent-buyer payout reviews")&&commerceSettings.includes("Silent-buyer delivery review")],
 ["Account deletion must hard-delete Auth identity, not only queue a request",accountDeletionWorker.includes("auth.admin.deleteUser")&&accountDeletionWorker.includes("complete_account_deletion_request")],
 ["Account deletion must preserve required commerce records by detaching identity",accountDeletionIdentity.includes("orders_buyer_id_fkey")&&accountDeletionIdentity.includes("on delete set null")&&accountDeletionIdentity.includes("sellers_owner_id_fkey")],
 ["Account deletion must freeze seller commerce and be retry-safe",accountDeletionRetry.includes("for update of p")&&accountDeletionRetry.includes("status='archived'")&&accountDeletionRetry.includes("cleanup_seller_ids")],
 ["Account deletion must purge tracked listing images before Auth deletion",accountDeletionWorker.includes('storage.from("part-images").remove')&&accountDeletionWorker.indexOf('storage.from("part-images").remove')<accountDeletionWorker.indexOf("auth.admin.deleteUser")],
 ["Retention matrix must distinguish deletion from legally required retention",accountRetention.includes("Retention matrix")&&accountRetention.includes("6 years")&&accountRetention.includes("Hard-delete Auth user")],
 ["Scheduled maintenance must process pending account deletions",maintenanceRoute.includes("processAccountDeletionQueue")],
 ["Account deletion must not orphan active Buy + Fit workflows",accountDeletionBuyFit.includes("fitting_request_active")&&accountDeletionBuyFit.includes("requested','quoted','accepted")],
 ["Sensitive deletion RPCs must be service-role only",sensitiveRpcHardening.includes("claim_account_deletion_request(uuid) from public,anon,authenticated,service_role")&&sensitiveRpcHardening.includes("claim_account_deletion_request(uuid) to service_role")&&sensitiveRpcHardening.includes("prepare_claimed_account_deletion(uuid,uuid) to service_role")],
 ["Admin payout-review RPCs must not be executable by anon",sensitiveRpcHardening.includes("admin_start_unverified_delivery_release_window(uuid) from public,anon,authenticated,service_role")&&sensitiveRpcHardening.includes("get_unverified_delivery_payout_reviews(integer) from public,anon,authenticated,service_role")],
 ["Deletion cancellation must stop once destructive processing starts",accountDeletionPrivacyFinal.includes("attempt_count=0")&&accountDeletionPrivacyFinal.includes("status in ('requested','blocked')")],
 ["Deletion must erase terminal fulfilment and fitting PII",accountDeletionPrivacyFinal.includes("shipping_name=null")&&accountDeletionPrivacyFinal.includes("shipping_address=null")&&accountDeletionPrivacyFinal.includes("vehicle_registration=null")&&accountDeletionPrivacyFinal.includes("buyer_notes=null")],
];

const unresolved=[
 "Production domain and production Firebase configuration are external launch inputs.",
 "Permanent Google Play upload key and release secrets must be created and stored securely.",
 "Final developer/company identity, privacy contact and legal review are required before public commerce.",
 "Play Console Data safety, app access, content rating, target audience and store-listing declarations are manual Console work.",
 "Store assets (512x512 PNG icon, feature graphic and screenshots) are release assets, not validated by this code check.",
 "Physical-device release-candidate QA and end-to-end FCM/checkout/camera/deep-link tests are still required.",
];

let failed=0;
for(const [name,ok] of checks){
 console.log(`${ok?"PASS":"FAIL"}: ${name}`);
 if(!ok)failed++;
}
console.log("\nLaunch items intentionally tracked outside code:");
for(const item of unresolved)console.log("WARN: "+item);

if(failed){
 console.error(`\n${failed} launch baseline invariant(s) failed.`);
 process.exit(1);
}
console.log("\nSecondPart code-level launch baseline passed.");

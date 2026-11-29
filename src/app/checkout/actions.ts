"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { attachCheckoutSession,cancelCheckoutOrder } from "@/lib/checkout-lifecycle";
import { resolveCheckoutReturnOrigin } from "@/lib/checkout-return-origin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createCheckoutSession,getCreatedCheckoutSessionId,isStripeCheckoutConfigured,type StripeCheckoutSession } from "@/lib/stripe-payments";
import { isUuid } from "@/lib/identifiers";
import type { ActionState,MarketplaceFilters } from "@/lib/types";
import { getPartCompatibility } from "@/lib/data/compatibility";
import { resolveOwnedGarageVehicleForCheckout } from "@/lib/checkout-vehicle";
import { syncSellerPaymentAccount } from "@/lib/seller-payment-sync";
import { getAppUrl } from "@/lib/stripe-connect";
import { reportOperationalError } from "@/lib/ops-monitoring";

const knownMessage=(message:string)=>{
 const lower=message.toLowerCase();
 if(lower.includes("own listing"))return "You cannot buy your own listing.";
 if(lower.includes("not enough stock"))return "That quantity is no longer available.";
 if(lower.includes("not available for checkout"))return "This listing is no longer available.";
 if(lower.includes("collection is not available"))return "Collection is not available for this listing.";
 if(lower.includes("not ready to receive"))return "This seller is still completing marketplace payout setup.";
 if(lower.includes("active checkout reservation for this part"))return "You already have an active checkout for this part. Open Purchases to continue or wait for it to expire.";
 if(lower.includes("too many active checkout reservations"))return "You already have several active checkouts. Complete or cancel one before reserving another part.";
 if(lower.includes("vehicle")||lower.includes("engine/fuel")||lower.includes("registration"))return "We could not verify the selected vehicle for this checkout. Re-select the vehicle and try again.";
 return "Checkout could not be started. Please try again.";
};

export async function startCheckout(_previous:ActionState,formData:FormData):Promise<ActionState>{
 const quotedTotal=formData.get("quotedTotalPence");
 const quotedTotalPence=typeof quotedTotal==="string"&&/^\d+$/.test(quotedTotal)?Number(quotedTotal):NaN;
 const partId=String(formData.get("partId")??"");
 const requestedReturnTo=String(formData.get("returnTo")??"").trim().slice(0,2000);
 const quantity=Math.floor(Number(formData.get("quantity")??1));
 const deliveryMethod=String(formData.get("deliveryMethod")??"shipping");
 const garageVehicleId=String(formData.get("garageVehicleId")??"").trim();
 let vehicleVariantId=String(formData.get("vehicleVariantId")??"").trim();
 const vehicleYearText=String(formData.get("vehicleYear")??"").trim();
 let vehicleFuel=String(formData.get("vehicleFuel")??"").trim();
 const vehicleEngineText=String(formData.get("vehicleEngine")??"").trim();
 let vehicleRegistration=String(formData.get("vehicleRegistration")??"").trim();
 const compatibilityAcknowledged=String(formData.get("compatibilityAcknowledged")??"")==="1";
 let vehicleYear=vehicleYearText?Number(vehicleYearText):undefined;
 let vehicleEngine=vehicleEngineText?Number(vehicleEngineText):undefined;
 if(!isUuid(partId))return {status:"error",message:"This listing could not be identified."};
 if(!Number.isInteger(quantity)||quantity<1||quantity>10)return {status:"error",message:"Choose a valid quantity."};
 if(!(["shipping","collection"] as string[]).includes(deliveryMethod))return {status:"error",message:"Choose shipping or collection."};
 if(!garageVehicleId&&vehicleVariantId&&(!isUuid(vehicleVariantId)||!Number.isInteger(vehicleYear)))return {status:"error",message:"Re-select your vehicle before checkout."};
 if(!garageVehicleId&&vehicleEngineText&&!Number.isInteger(vehicleEngine))return {status:"error",message:"The selected vehicle engine is invalid."};
 if(!Number.isSafeInteger(quotedTotalPence))return {status:"error",message:"Refresh the listing to check the current order total."};
 if(!isStripeCheckoutConfigured())return {status:"error",message:"Marketplace checkout is not enabled yet."};

 const user=await requireUser("/account");
 const supabase=await createSupabaseServerClient();

 if(garageVehicleId){
  const selected=await resolveOwnedGarageVehicleForCheckout(supabase,user.id,garageVehicleId);
  if(selected.status!=="valid")return {status:"error",message:"Your selected Garage vehicle could not be verified for checkout. Choose an exact version in Garage and try again."};
  vehicleVariantId=selected.vehicle.catalogueVariantId;
  vehicleYear=selected.vehicle.year;
  vehicleFuel=selected.vehicle.fuelType??"";
  vehicleEngine=selected.vehicle.engineSizeSimple??undefined;
  vehicleRegistration=selected.vehicle.registration??"";
 }

 const {data:part}=await supabase.from("parts").select("slug,seller_id").eq("id",partId).maybeSingle();
 if(!part)return {status:"error",message:"This listing is no longer available."};
 const fallbackReturnTo="/parts/"+encodeURIComponent(part.slug);
 const canonicalOrigin=getAppUrl();
 const returnTo=(()=>{try{const app=new URL(canonicalOrigin);const target=new URL(requestedReturnTo||fallbackReturnTo,app);return target.origin===app.origin&&target.pathname===fallbackReturnTo?target.pathname+target.search:fallbackReturnTo;}catch{return fallbackReturnTo;}})();
 const requestHeaders=await headers();
 const nativeCheckout=/(?:^|;\s*)secondpart_native=1(?:;|$)/.test(requestHeaders.get("cookie")??"");
 const forwardedHost=(requestHeaders.get("x-forwarded-host")??requestHeaders.get("host")??"").split(",")[0]?.trim();
 const forwardedProto=(requestHeaders.get("x-forwarded-proto")??"https").split(",")[0]?.trim();
 const requestOrigin=forwardedHost&&forwardedProto?`${forwardedProto}://${forwardedHost}`:null;
 const checkoutReturnOrigin=resolveCheckoutReturnOrigin({
  requestOrigin,
  canonicalOrigin,
  vercelEnv:process.env.VERCEL_ENV,
  vercelUrl:process.env.VERCEL_URL,
  vercelBranchUrl:process.env.VERCEL_BRANCH_URL
 });

 if(vehicleVariantId&&vehicleYear!==undefined){
  const filters:MarketplaceFilters={
   catalogueVariant:vehicleVariantId,
   catalogueYear:vehicleYear,
   catalogueFuel:vehicleFuel||undefined,
   catalogueEngineSize:vehicleEngine
  };
  let compatibility;
  try{
   compatibility=await getPartCompatibility(partId,filters);
  }catch(error){
   await reportOperationalError({component:"checkout",event:"checkout_compatibility_check_failed",error});
   return {status:"error",message:"We could not verify compatibility right now. Please try again."};
  }
  if(compatibility&&(compatibility.level==="family_match"||compatibility.level==="unverified")&&!compatibilityAcknowledged){
   return {status:"error",message:"Compatibility with your selected vehicle is not confirmed. Please acknowledge the compatibility warning before checkout."};
  }
 }

 try{
  const paymentStatus=await syncSellerPaymentAccount(part.seller_id);
  if(!paymentStatus.active)return {status:"error",message:"This seller is still completing marketplace payout setup."};
 }catch(error){
  await reportOperationalError({component:"checkout",event:"seller_payout_status_check_failed",error});
  return {status:"error",message:"We could not verify the seller payout account right now. Please try again."};
 }

 const {data,error}=await supabase.rpc("prepare_checkout_order_v2",{
  p_part_id:partId,
  p_quantity:quantity,
  p_delivery_method:deliveryMethod,
  p_vehicle_variant_id:vehicleVariantId||undefined,
  p_vehicle_year:vehicleYear,
  p_vehicle_fuel:vehicleFuel||undefined,
  p_vehicle_engine:vehicleEngine,
  p_vehicle_registration:vehicleRegistration||undefined
 });
 const reservation=data?.[0];
 if(error||!reservation)return {status:"error",message:knownMessage(error?.message??"")};

 let checkoutUrl:string|null=null;
 if(reservation.total_pence!==quotedTotalPence){
  const cancellation=await cancelCheckoutOrder({orderId:reservation.order_id,buyerId:user.id,eventType:"checkout_price_changed"});
  return {status:"error",message:cancellation==="cancelled"?"The price has changed. Refresh the listing to review your new total.":"The price has changed. Check Purchases for the reservation before trying again."};
 }
 let session:StripeCheckoutSession|null=null;
 let operation="session_create";
 try{
  const orderParam=encodeURIComponent(reservation.order_id);
  const mobileReturn=checkoutReturnOrigin+"/checkout/mobile-complete";
  session=await createCheckoutSession({
   orderId:reservation.order_id,
   partTitle:reservation.part_title,
   partSlug:part.slug,
   quantity:reservation.quantity,
   unitPricePence:reservation.unit_price_pence,
   totalPence:reservation.total_pence,
   platformFeePence:reservation.platform_fee_pence,
   shippingPence:reservation.shipping_pence,
   deliveryMethod:deliveryMethod as "shipping"|"collection",
   customerEmail:user.email,
   expiresAt:reservation.checkout_expires_at,
   successUrl:nativeCheckout?mobileReturn+"?state=success&order="+orderParam
    :checkoutReturnOrigin+"/checkout/success?order="+orderParam+"&session_id={CHECKOUT_SESSION_ID}",
   cancelUrl:nativeCheckout?mobileReturn+"?state=cancelled&order="+orderParam
    :checkoutReturnOrigin+"/checkout/cancel?order="+orderParam+"&returnTo="+encodeURIComponent(returnTo)
  });

  operation="session_attach";
  checkoutUrl=await attachCheckoutSession({orderId:reservation.order_id,buyerId:user.id,session});
 }catch{
  // A create timeout may hide provider success. Preserve the reservation when
  // no session ID is available to establish that payment is no longer possible.
  const setupSessionId=getCreatedCheckoutSessionId(session);
  const cancellation=setupSessionId?await cancelCheckoutOrder({
   orderId:reservation.order_id,buyerId:user.id,setupSessionId,eventType:"checkout_setup_failed"
  }):"unavailable";
  await reportOperationalError({
   severity:"critical",
   component:"checkout",
   event:"checkout_setup_failed",
   error:new Error("Checkout setup could not be completed."),
   context:{operation,cancellation,orderId:reservation.order_id}
  });
  return {status:"error",message:cancellation==="cancelled"?"Checkout is temporarily unavailable. Your reserved stock has been released.":"Checkout is temporarily unavailable. We could not confirm cancellation. Check Purchases before trying again."};
 }

 if(!checkoutUrl)return {status:"error",message:"Checkout is temporarily unavailable."};
 redirect(checkoutUrl);
}

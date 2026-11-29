import { createCheckoutSession,getCreatedCheckoutSessionId,isStripeCheckoutConfigured,type StripeCheckoutSession } from "@/lib/stripe-payments";
import { getAppUrl } from "@/lib/stripe-connect";
import { attachCheckoutSession,cancelCheckoutOrder } from "@/lib/checkout-lifecycle";
import { isUuid } from "@/lib/identifiers";
import { mobileJson,mobileOptions,requireMobileUser } from "@/lib/mobile-api";
import { getPartCompatibility } from "@/lib/data/compatibility";
import { resolveOwnedGarageVehicleForCheckout } from "@/lib/checkout-vehicle";
import type { MarketplaceFilters } from "@/lib/types";
import { syncSellerPaymentAccount } from "@/lib/seller-payment-sync";
import { reportOperationalError } from "@/lib/ops-monitoring";

export const dynamic="force-dynamic";
export const runtime="nodejs";

export function OPTIONS(request:Request){return mobileOptions(request);}

const knownError=(message:string)=>{
 const lower=message.toLowerCase();
 if(lower.includes("own listing"))return "own_listing";
 if(lower.includes("not enough stock"))return "stock_unavailable";
 if(lower.includes("not available for checkout"))return "listing_unavailable";
 if(lower.includes("collection is not available"))return "collection_unavailable";
 if(lower.includes("not ready to receive"))return "seller_payout_setup_required";
 if(lower.includes("active checkout reservation for this part"))return "duplicate_reservation";
 if(lower.includes("too many active checkout reservations"))return "reservation_limit";
 if(lower.includes("vehicle")||lower.includes("engine/fuel")||lower.includes("registration"))return "invalid_vehicle_context";
 return "checkout_unavailable";
};

export async function POST(request:Request){
 if(!isStripeCheckoutConfigured())return mobileJson(request,{ok:false,error:"checkout_not_configured"},503);

 const auth=await requireMobileUser(request);
 if(!auth.context)return auth.response;
 const {user,supabase}=auth.context;

 let body:unknown;
 try{body=await request.json();}catch{return mobileJson(request,{ok:false,error:"invalid_json"},400);}
 const input=body&&typeof body==="object"?body as Record<string,unknown>:{};
 const partId=String(input.partId??"");
 const quantity=Math.floor(Number(input.quantity??1));
 const deliveryMethod=String(input.deliveryMethod??"shipping");
 const vehicle=input.vehicle&&typeof input.vehicle==="object"?input.vehicle as Record<string,unknown>:{};
 const garageVehicleId=String(vehicle.garageVehicleId??input.garageVehicleId??"").trim();
 let vehicleVariantId=String(vehicle.variantId??input.vehicleVariantId??"").trim();
 const vehicleYearRaw=vehicle.year??input.vehicleYear;
 let vehicleYear=vehicleYearRaw===undefined||vehicleYearRaw===null||vehicleYearRaw===""?undefined:Number(vehicleYearRaw);
 let vehicleFuel=String(vehicle.fuel??input.vehicleFuel??"").trim();
 const vehicleEngineRaw=vehicle.engine??input.vehicleEngine;
 let vehicleEngine=vehicleEngineRaw===undefined||vehicleEngineRaw===null||vehicleEngineRaw===""?undefined:Number(vehicleEngineRaw);
 let vehicleRegistration=String(vehicle.registration??input.vehicleRegistration??"").trim();
 const compatibilityAcknowledged=input.compatibilityAcknowledged===true||String(input.compatibilityAcknowledged??"")==="1";

 if(!isUuid(partId))return mobileJson(request,{ok:false,error:"invalid_part"},400);
 if(!Number.isInteger(quantity)||quantity<1||quantity>10)return mobileJson(request,{ok:false,error:"invalid_quantity"},400);
 if(!["shipping","collection"].includes(deliveryMethod))return mobileJson(request,{ok:false,error:"invalid_delivery_method"},400);
 if(!garageVehicleId&&vehicleVariantId&&(!isUuid(vehicleVariantId)||!Number.isInteger(vehicleYear)))return mobileJson(request,{ok:false,error:"invalid_vehicle_context"},400);
 if(!garageVehicleId&&vehicleEngine!==undefined&&!Number.isInteger(vehicleEngine))return mobileJson(request,{ok:false,error:"invalid_vehicle_context"},400);

 if(garageVehicleId){
  const selected=await resolveOwnedGarageVehicleForCheckout(supabase,user.id,garageVehicleId);
  if(selected.status!=="valid")return mobileJson(request,{ok:false,error:"invalid_vehicle_context"},selected.status==="invalid_id"?400:409);
  vehicleVariantId=selected.vehicle.catalogueVariantId;
  vehicleYear=selected.vehicle.year;
  vehicleFuel=selected.vehicle.fuelType??"";
  vehicleEngine=selected.vehicle.engineSizeSimple??undefined;
  vehicleRegistration=selected.vehicle.registration??"";
 }

 const {data:part}=await supabase.from("parts").select("slug,seller_id").eq("id",partId).maybeSingle();
 if(!part)return mobileJson(request,{ok:false,error:"listing_unavailable"},404);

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
   await reportOperationalError({
    component:"checkout",
    event:"mobile_checkout_compatibility_check_failed",
    error,
    route:"/api/mobile/v1/checkout"
   });
   return mobileJson(request,{ok:false,error:"compatibility_check_unavailable"},503);
  }
  if(compatibility&&(compatibility.level==="family_match"||compatibility.level==="unverified")&&!compatibilityAcknowledged){
   return mobileJson(request,{ok:false,error:"compatibility_acknowledgement_required",compatibility},409);
  }
 }

 try{
  const paymentStatus=await syncSellerPaymentAccount(part.seller_id);
  if(!paymentStatus.active)return mobileJson(request,{ok:false,error:"seller_payout_setup_required"},409);
 }catch(error){
  await reportOperationalError({component:"checkout",event:"mobile_seller_payout_status_check_failed",error,route:"/api/mobile/v1/checkout"});
  return mobileJson(request,{ok:false,error:"seller_payment_status_unavailable"},503);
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
 if(error||!reservation)return mobileJson(request,{ok:false,error:knownError(error?.message??"")},409);

 // Older clients can complete a legacy checkout. A new mandatory charge
 // always requires an explicit total previously displayed to the buyer.
 const buyerFee=reservation.total_pence-reservation.unit_price_pence*reservation.quantity-reservation.shipping_pence;
 if((buyerFee>0||input.expectedTotalPence!==undefined)&&input.expectedTotalPence!==reservation.total_pence){
  const cancellation=await cancelCheckoutOrder({
   orderId:reservation.order_id,buyerId:user.id,eventType:"mobile_checkout_price_changed"
  });
  return mobileJson(request,{
   ok:false,error:"price_confirmation_required",totalPence:reservation.total_pence,
   reservationReleased:cancellation==="cancelled"
  },409);
 }

 let session:StripeCheckoutSession|null=null;
 let operation="session_create";
 try{
  const appUrl=getAppUrl();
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
   successUrl:appUrl+"/checkout/mobile-complete?state=success&order="+encodeURIComponent(reservation.order_id),
   cancelUrl:appUrl+"/checkout/mobile-complete?state=cancelled&order="+encodeURIComponent(reservation.order_id)
  });

  operation="session_attach";
  const checkoutUrl=await attachCheckoutSession({orderId:reservation.order_id,buyerId:user.id,session});

  return mobileJson(request,{
   ok:true,
   orderId:reservation.order_id,
   checkoutUrl,
   expiresAt:reservation.checkout_expires_at
  },201);
 }catch{
  const setupSessionId=getCreatedCheckoutSessionId(session);
  const cancellation=setupSessionId?await cancelCheckoutOrder({
   orderId:reservation.order_id,buyerId:user.id,setupSessionId,eventType:"mobile_checkout_setup_failed"
  }):"unavailable";
  await reportOperationalError({
   severity:"critical",
   component:"checkout",
   event:"mobile_checkout_setup_failed",
   error:new Error("Checkout setup could not be completed."),
   context:{operation,cancellation,orderId:reservation.order_id},
   route:"/api/mobile/v1/checkout"
  });
  return mobileJson(request,{ok:false,error:"checkout_provider_unavailable",reservationReleased:cancellation==="cancelled"},503);
 }
}

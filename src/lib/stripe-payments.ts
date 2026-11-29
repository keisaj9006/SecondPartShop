import "server-only";

import { createHmac,timingSafeEqual } from "node:crypto";
import { getAppUrl } from "@/lib/stripe-connect";

const STRIPE_API="https://api.stripe.com";
const STRIPE_V1_VERSION="2026-08-26.dahlia";

type StripeErrorPayload={error?:{message?:string}};
const INTERNAL_QA_ORIGIN="https://second-part-shop-git-rebuild-nextjs-joannakwapis11-5369.vercel.app";
const isInternalQaRuntime=()=>{
 if(["preview","development"].includes(process.env.VERCEL_ENV?.trim().toLowerCase()??""))return true;
 const configured=[process.env.NEXT_PUBLIC_APP_URL,process.env.NEXT_PUBLIC_SITE_URL];
 return configured.some(raw=>{
  try{return new URL(String(raw??"").trim()).origin===INTERNAL_QA_ORIGIN;}catch{return false;}
 });
};
const isStripeCredentialAllowed=(value:string)=>!isInternalQaRuntime()||(
 process.env.SECOND_PART_INTERNAL_STRIPE_MODE?.trim().toLowerCase()==="test"&&
 (value.startsWith("sk_test_")||value.startsWith("rk_test_"))
);

export type StripeCheckoutSession={
 id:string;
 url:string|null;
 status:string|null;
 payment_status:string;
 payment_intent:string|{id:string}|null;
 client_reference_id:string|null;
 amount_total:number|null;
 currency:string|null;
 metadata?:Record<string,string>;
 collected_information?:Record<string,unknown>|null;
 shipping_details?:Record<string,unknown>|null;
};

export type StripePaymentIntent={
 id:string;
 status:string;
 latest_charge:string|{id:string}|null;
 amount_received:number;
 currency:string;
 metadata?:Record<string,string>;
};

export type StripeTransfer={
 id:string;
 amount:number;
 amount_reversed?:number;
 currency:string;
 destination:string|{id:string};
 reversed?:boolean;
 transfer_group?:string|null;
 metadata?:Record<string,string>;
 reversals?:{
  data?:Array<{id:string;amount?:number}>;
  has_more?:boolean;
 };
};
export type StripeTransferList={data:StripeTransfer[];has_more:boolean};
export type StripeRefund={id:string;status:string|null;amount:number;currency?:string;payment_intent?:string;metadata?:Record<string,string>};
export type StripeTransferReversal={id:string;amount:number;currency?:string;transfer?:string|{id:string};metadata?:Record<string,string>|null};
export type StripeTransferReversalList={data:StripeTransferReversal[];has_more:boolean};

const secret=()=>{
 const value=process.env.STRIPE_SECRET_KEY?.trim();
 if(!value)throw new Error("Stripe is not configured.");
 if(!isStripeCredentialAllowed(value))throw new Error("Internal QA requires Stripe test mode.");
 return value;
};

export function isStripeCheckoutConfigured(){
 return Boolean(
  process.env.STRIPE_SECRET_KEY?.trim()&&isStripeCredentialAllowed(process.env.STRIPE_SECRET_KEY.trim())&&
  process.env.STRIPE_WEBHOOK_SECRET?.trim()&&
  process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()&&
  (process.env.NEXT_PUBLIC_APP_URL?.trim()||process.env.NEXT_PUBLIC_SITE_URL?.trim())
 );
}

async function stripeV1<T>(path:string,init:RequestInit={}):Promise<T>{
 const headers=new Headers(init.headers);
 headers.set("Authorization",`Bearer ${secret()}`);
 headers.set("Stripe-Version",process.env.STRIPE_API_VERSION?.trim()||STRIPE_V1_VERSION);
 if(init.body)headers.set("Content-Type","application/x-www-form-urlencoded");
 const response=await fetch(`${STRIPE_API}${path}`,{...init,headers,cache:"no-store"});
 const payload=await response.json().catch(()=>({})) as StripeErrorPayload&T;
 if(!response.ok)throw new Error(payload.error?.message||"Stripe request failed.");
 return payload as T;
}

const append=(body:URLSearchParams,key:string,value:string|number|undefined|null)=>{
 if(value!==undefined&&value!==null)body.append(key,String(value));
};

const destinationId=(value:StripeTransfer["destination"])=>typeof value==="string"?value:value.id;
const cleanAttemptTag=(value:string)=>value.trim().replace(/[^A-Za-z0-9_-]/g,"-").slice(0,120)||"initial";

export function getCreatedCheckoutSessionId(session:unknown):string|null{
 if(!session||typeof session!=="object"||!("id" in session))return null;
 const id=session.id;
 return typeof id==="string"&&/^cs_[A-Za-z0-9_]{1,200}$/.test(id)?id:null;
}

export async function createCheckoutSession(input:{
 orderId:string;
 partTitle:string;
 partSlug:string;
 quantity:number;
 unitPricePence:number;
 totalPence:number;
 platformFeePence:number;
 shippingPence:number;
 deliveryMethod:"shipping"|"collection";
 customerEmail?:string|null;
 expiresAt:string;
 successUrl?:string;
 cancelUrl?:string;
}){
 const body=new URLSearchParams();
 append(body,"mode","payment");
 append(body,"payment_method_types[0]","card");
 append(body,"success_url",input.successUrl??`${getAppUrl()}/checkout/success?order=${encodeURIComponent(input.orderId)}&session_id={CHECKOUT_SESSION_ID}`);
 append(body,"cancel_url",input.cancelUrl??`${getAppUrl()}/checkout/cancel?order=${encodeURIComponent(input.orderId)}`);
 append(body,"client_reference_id",input.orderId);
 append(body,"customer_email",input.customerEmail);
 append(body,"metadata[order_id]",input.orderId);
 append(body,"payment_intent_data[transfer_group]",`order_${input.orderId}`);
 append(body,"payment_intent_data[metadata][order_id]",input.orderId);
 append(body,"expires_at",Math.floor(new Date(input.expiresAt).getTime()/1000));
 if(input.deliveryMethod==="shipping"){
  append(body,"shipping_address_collection[allowed_countries][0]","GB");
 }

 append(body,"line_items[0][price_data][currency]","gbp");
 append(body,"line_items[0][price_data][product_data][name]",input.partTitle);
 append(body,"line_items[0][price_data][unit_amount]",input.unitPricePence);
 append(body,"line_items[0][quantity]",input.quantity);

 if(input.shippingPence>0){
  append(body,"line_items[1][price_data][currency]","gbp");
  append(body,"line_items[1][price_data][product_data][name]","Delivery");
  append(body,"line_items[1][price_data][unit_amount]",input.shippingPence);
  append(body,"line_items[1][quantity]",1);
 }

 const goodsAndDelivery = input.unitPricePence * input.quantity + input.shippingPence;
 const buyerFee = input.totalPence - goodsAndDelivery;
 if (!Number.isSafeInteger(buyerFee) || buyerFee < 0 || (buyerFee > 0 && buyerFee !== input.platformFeePence)) {
  throw new Error("Order total does not reconcile with reserved amounts.");
 }
 if (buyerFee > 0) {
  const index = input.shippingPence > 0 ? 2 : 1;
  append(body,`line_items[${index}][price_data][currency]`,"gbp");
  append(body,`line_items[${index}][price_data][product_data][name]`,"SecondPart service fee");
  append(body,`line_items[${index}][price_data][unit_amount]`,buyerFee);
  append(body,`line_items[${index}][quantity]`,1);
 }

 const session=await stripeV1<StripeCheckoutSession>("/v1/checkout/sessions",{method:"POST",body,headers:{"Idempotency-Key":`secondpart-checkout-${input.orderId}`}});
 if(!getCreatedCheckoutSessionId(session))throw new Error("Invalid Stripe Checkout Session response.");
 return session;
}

export async function getCheckoutSession(sessionId:string){
 return stripeV1<StripeCheckoutSession>(`/v1/checkout/sessions/${encodeURIComponent(sessionId)}`,{method:"GET"});
}

export async function expireCheckoutSession(sessionId:string){
 return stripeV1<StripeCheckoutSession>(`/v1/checkout/sessions/${encodeURIComponent(sessionId)}/expire`,{
  method:"POST",
  headers:{"Idempotency-Key":`secondpart-checkout-expire-${sessionId}`}
 });
}

export async function getPaymentIntent(paymentIntentId:string){
 return stripeV1<StripePaymentIntent>(`/v1/payment_intents/${encodeURIComponent(paymentIntentId)}`,{method:"GET"});
}

export async function findSellerTransferForAttempt(input:{
 orderId:string;
 orderItemId:string;
 amountPence:number;
 destinationAccountId:string;
 attemptTag:string;
}){
 const params=new URLSearchParams({
  transfer_group:`order_${input.orderId}`,
  limit:"100"
 });
 const result=await stripeV1<StripeTransferList>(`/v1/transfers?${params.toString()}`,{method:"GET"});
 const attemptTag=cleanAttemptTag(input.attemptTag);
 return result.data.find(transfer=>
  transfer.amount===input.amountPence&&
  destinationId(transfer.destination)===input.destinationAccountId&&
  transfer.metadata?.order_item_id===input.orderItemId&&
  transfer.metadata?.payout_attempt===attemptTag
 )??null;
}

export async function getSellerTransferReversals(transferId:string){
 const params=new URLSearchParams({limit:"100"});
 return stripeV1<StripeTransferReversalList>(
  `/v1/transfers/${encodeURIComponent(transferId)}/reversals?${params.toString()}`,
  {method:"GET"}
 );
}

export async function getSellerTransferReversal(transferId:string,reversalId:string){
 return stripeV1<StripeTransferReversal>(
  `/v1/transfers/${encodeURIComponent(transferId)}/reversals/${encodeURIComponent(reversalId)}`,
  {method:"GET"}
 );
}

export async function createSellerTransfer(input:{
 orderId:string;
 orderItemId:string;
 amountPence:number;
 destinationAccountId:string;
 sourceChargeId:string;
 attemptTag:string;
}){
 const attemptTag=cleanAttemptTag(input.attemptTag);
 const body=new URLSearchParams();
 append(body,"amount",input.amountPence);
 append(body,"currency","gbp");
 append(body,"destination",input.destinationAccountId);
 append(body,"transfer_group",`order_${input.orderId}`);
 append(body,"source_transaction",input.sourceChargeId);
 append(body,"metadata[order_id]",input.orderId);
 append(body,"metadata[order_item_id]",input.orderItemId);
 append(body,"metadata[payout_attempt]",attemptTag);
 return stripeV1<StripeTransfer>("/v1/transfers",{
  method:"POST",
  body,
  headers:{"Idempotency-Key":`secondpart-transfer-${input.orderItemId}-${attemptTag}`.slice(0,255)}
 });
}

export async function reverseSellerTransfer(transferId:string,amountPence?:number,idempotencyKey?:string,disputeId?:string,refundRequestId?:string){
 const body=new URLSearchParams();
 append(body,"amount",amountPence);
 if(disputeId)append(body,"metadata[secondpart_dispute_id]",disputeId);
 if(refundRequestId)append(body,"metadata[secondpart_refund_request]",refundRequestId);
 return stripeV1<StripeTransferReversal>(`/v1/transfers/${encodeURIComponent(transferId)}/reversals`,{
  method:"POST",
  body,
  headers:idempotencyKey?{"Idempotency-Key":idempotencyKey}:undefined
 });
}

export async function listPaymentRefunds(paymentIntentId:string){
 const query=new URLSearchParams({payment_intent:paymentIntentId,limit:"100"});
 return stripeV1<{data:StripeRefund[];has_more:boolean}>("/v1/refunds?"+query,{method:"GET"});
}

export async function getRefund(refundId:string){
 return stripeV1<StripeRefund>(`/v1/refunds/${encodeURIComponent(refundId)}`,{method:"GET"});
}

export async function refundPlatformPayment(input:{paymentIntentId:string;amountPence?:number;idempotencyKey?:string;refundRequestId?:string}){
 const body=new URLSearchParams();
 append(body,"payment_intent",input.paymentIntentId);
 append(body,"amount",input.amountPence);
 append(body,"reason","requested_by_customer");
 if(input.refundRequestId)append(body,"metadata[secondpart_refund_request]",input.refundRequestId);
 return stripeV1<StripeRefund>("/v1/refunds",{
  method:"POST",
  body,
  headers:input.idempotencyKey?{"Idempotency-Key":input.idempotencyKey}:undefined
 });
}

export function verifyStripeWebhookSignature(payload:string,header:string|null){
 const secretValue=process.env.STRIPE_WEBHOOK_SECRET?.trim();
 if(!secretValue||!header)return false;
 const fields=header.split(",").map(part=>part.trim());
 const timestamp=fields.find(part=>part.startsWith("t="))?.slice(2);
 const signatures=fields.filter(part=>part.startsWith("v1=")).map(part=>part.slice(3));
 if(!timestamp||!signatures.length)return false;

 const timestampNumber=Number(timestamp);
 if(!Number.isFinite(timestampNumber))return false;
 const toleranceSeconds=300;
 if(Math.abs(Math.floor(Date.now()/1000)-timestampNumber)>toleranceSeconds)return false;

 const expected=createHmac("sha256",secretValue).update(`${timestamp}.${payload}`,"utf8").digest("hex");
 const expectedBuffer=Buffer.from(expected,"hex");

 return signatures.some(signature=>{
  try{
   const candidate=Buffer.from(signature,"hex");
   return candidate.length===expectedBuffer.length&&timingSafeEqual(candidate,expectedBuffer);
  }catch{return false;}
 });
}

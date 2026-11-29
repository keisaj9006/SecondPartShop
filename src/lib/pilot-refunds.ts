import "server-only";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getRefund, getSellerTransferReversal, getSellerTransferReversals, isStripeCheckoutConfigured,
 listPaymentRefunds, refundPlatformPayment, reverseSellerTransfer } from "@/lib/stripe-payments";
import { isUuid } from "@/lib/identifiers";
import type { ActionState } from "@/lib/types";

type RefundOperation={
 id:string; parts:number; shipping:number; fee:number; created_at:string; completed_at:string|null;
 transfer_id:string|null; refund_id:string|null; reversal_id:string|null; payment_intent:string;
};

function pence(value:string){
 if(!value)return 0;
 if(!/^\d{1,8}(?:\.\d{1,2})?$/.test(value))throw new Error("Enter an amount in pounds and pence.");
 const [pounds,fraction=""]=value.split(".");
 const amount=Number(pounds)*100+Number(fraction.padEnd(2,"0"));
 if(amount>2147483647)throw new Error("Amount exceeds supported total.");
 return amount;
}

async function save(operation:string,changes:{p_refund_id?:string;p_reversal_id?:string;p_complete?:boolean}){
 const {data,error}=await createSupabaseAdminClient().rpc("record_pilot_refund",{p_id:operation,...changes});
 if(error||data!==true)throw new Error("Refund reconciliation is pending.");
}

export async function processPilotRefund(op:RefundOperation):Promise<ActionState>{
 if(op.completed_at)return {status:"success",message:"This refund has already been recorded."};
 const sellerAmount=op.parts+op.shipping;
 const buyerAmount=sellerAmount+op.fee;
 // Beyond Stripe's guaranteed idempotency period, recover by the dedicated
 // immutable operation reference. Never repeat an ambiguous old POST.
 const stale=Date.now()-Date.parse(op.created_at)>=23*60*60*1000;
 if(op.transfer_id&&sellerAmount>0){
  let reversal;
  if(op.reversal_id)reversal=await getSellerTransferReversal(op.transfer_id,op.reversal_id);
  else if(stale){
   const list=await getSellerTransferReversals(op.transfer_id);
   reversal=list.data.find(entry=>entry.metadata?.secondpart_refund_request===op.id);
   if(!reversal&&list.has_more)throw new Error("The seller reversal needs reconciliation.");
  }
  if(!reversal)reversal=await reverseSellerTransfer(op.transfer_id,sellerAmount,"secondpart-pilot-reverse-"+op.id,undefined,op.id);
  if(!reversal||reversal.amount!==sellerAmount||reversal.currency!=="gbp"||reversal.metadata?.secondpart_refund_request!==op.id||
     (typeof reversal.transfer==="string"?reversal.transfer:reversal.transfer?.id)!==op.transfer_id)
   throw new Error("The seller reversal needs reconciliation.");
  await save(op.id,{p_reversal_id:reversal.id});
 }
 let refund;
 if(op.refund_id)refund=await getRefund(op.refund_id);
 else if(stale){
  const list=await listPaymentRefunds(op.payment_intent);
  refund=list.data.find(entry=>entry.metadata?.secondpart_refund_request===op.id);
  if(!refund&&list.has_more)throw new Error("The buyer refund needs reconciliation.");
 }
 if(!refund)refund=await refundPlatformPayment({paymentIntentId:op.payment_intent,amountPence:buyerAmount,
   idempotencyKey:"secondpart-pilot-refund-"+op.id,refundRequestId:op.id});
 if(!refund||refund.amount!==buyerAmount||refund.currency!=="gbp"||refund.payment_intent!==op.payment_intent||
   refund.metadata?.secondpart_refund_request!==op.id)throw new Error("The buyer refund needs reconciliation.");
 await save(op.id,{p_refund_id:refund.id,p_complete:refund.status==="succeeded"});
 if(refund.status!=="succeeded")return {status:"error",message:"Stripe has not confirmed this refund. Check its status before retrying."};
 return {status:"success",message:"Stripe confirmed the refund, including the applicable portion of the service fee."};
}

export async function issuePilotRefund(formData:FormData,returnless:boolean):Promise<ActionState>{
 const requestId=String(formData.get("pilotRefundRequestId")??"");
 if(!isUuid(requestId)||!isStripeCheckoutConfigured())return {status:"error",message:"Pilot refund processing is unavailable."};
 const expected=String(formData.get("pilotRefundExpectedPence")??"");
 if(!/^\d{1,10}$/.test(expected))return {status:"error",message:"Refresh the case to check its current refundable balance."};
 const parts=String(formData.get("pilotRefundPartsGbp")??"").trim();
 const shipping=String(formData.get("pilotRefundShippingGbp")??"").trim();
 let goods:number|null=null;
 let delivery:number|null=null;
 if(parts||shipping){
  try{goods=pence(parts);delivery=pence(shipping);}catch{return {status:"error",message:"Enter valid parts and delivery amounts in pounds and pence."};}
 }
 const supabase=await createSupabaseServerClient();
 const {data,error}=await supabase.rpc("admin_prepare_pilot_refund",{
  p_request_id:requestId,p_case_id:String(formData.get("caseId")??""),p_parts:goods,p_shipping:delivery,p_expected_refunded:Number(expected),
  p_notes:String(formData.get("notes")??"").trim(),p_returnless:returnless
 });
 if(error?.code==="SP001")return {status:"error",message:"Refresh the case to see its updated refund balance.",fieldErrors:{pilotRefundExpectedPence:"stale"}};
 if(error||!data||typeof data!=="object"||Array.isArray(data))return {status:"error",message:"Check the remaining refund amounts, case status and any pending refund."};
 try{return await processPilotRefund(data as unknown as RefundOperation);}
 catch{return {status:"error",message:"Reconcile the pending refund and seller transfer before retrying this operation."};}
}

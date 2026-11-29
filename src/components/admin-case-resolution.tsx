"use client";

import { useActionState,useRef,useState,useSyncExternalStore } from "react";
import { Ban,PackageCheck,Undo2 } from "lucide-react";
import { approveFullRefund,approveReturnlessRefund,authorizeReturn,rejectTransactionCase } from "@/app/admin/commerce/actions";
import type { ActionState,TransactionCase } from "@/lib/types";

type RefundBalance={buyer_service_fee_pence:number;total_pence:number;refunded_pence:number};
const pounds=(pence:number)=>new Intl.NumberFormat("en-GB",{style:"currency",currency:"GBP"}).format(pence/100);
const initial:ActionState={status:"idle"};

type RefundInput={parts:string;shipping:string};
const emptyAmounts:RefundInput={parts:"",shipping:""};
const subscribe=()=>()=>{};
function readFormSnapshot(key:string){
 try{return window.sessionStorage.getItem(key);}catch{return null;}
}

function ActionForm({
 caseId,
 action,
 title,
 button,
 danger=false,
 notesRequired=false,
 pilotRefund
}:{
 caseId:string;
 action:(previous:ActionState,formData:FormData)=>Promise<ActionState>;
 title:string;
 button:string;
 danger?:boolean;
 notesRequired?:boolean;
 pilotRefund?:RefundBalance;
}){
 const method=action===approveFullRefund?"refund":"returnless-refund";
 const draftKey=["secondpart-refund-form",caseId,method].join(":");
 const stored=useSyncExternalStore(subscribe,()=>pilotRefund?readFormSnapshot(draftKey):null,()=>null);
 const [edited,setEdited]=useState<RefundInput|null>(null);
 let restored:RefundInput|null=null;
 if(stored){
  try{
   const parsed=JSON.parse(stored);
   if(typeof parsed.parts==="string"&&typeof parsed.shipping==="string")restored=parsed;
  }catch{/* A malformed draft cannot be resumed. */}
 }
 const {parts,shipping}=edited??restored??emptyAmounts;
 const attempts=useRef(new Map<string,{id:string;expectedPence:number}>());
 const [state,formAction,pending]=useActionState(async(previous:ActionState,form:FormData)=>{
  if(!pilotRefund)return action(previous,form);
  // Keep the original operation ID if Stripe succeeded but the response was lost.
  const submitted=(field:string)=>String(form.get(field)??"").trim();
  const partsValue=submitted("pilotRefundPartsGbp");
  const deliveryValue=submitted("pilotRefundShippingGbp");
  const amounts=partsValue||deliveryValue ? [Number(partsValue),Number(deliveryValue)].join(":") : "full";
  const key=["secondpart-refund",caseId,method,amounts].join(":");
  let attempt=attempts.current.get(key);
  if(!attempt){
   try{
    const saved=JSON.parse(window.sessionStorage.getItem(key)??"null");
    if(typeof saved?.id==="string"&&Number.isSafeInteger(saved.expectedPence))attempt={id:saved.id,expectedPence:saved.expectedPence};
   }catch{/* Storage can be unavailable. */}
  }
  attempt??={id:crypto.randomUUID(),expectedPence:pilotRefund.refunded_pence};
  attempts.current.set(key,attempt);
  try{
   window.sessionStorage.setItem(key,JSON.stringify(attempt));
   window.sessionStorage.setItem(draftKey,JSON.stringify({parts:partsValue,shipping:deliveryValue}));
  }catch{/* The in-memory ID still protects retries. */}
  form.set("pilotRefundRequestId",attempt.id);
  form.set("pilotRefundExpectedPence",String(attempt.expectedPence));
  const result=await action(previous,form);
  if(result.status==="success"){
   setEdited(emptyAmounts);
  }
  if(result.status==="success"||result.fieldErrors?.pilotRefundExpectedPence==="stale"){
   attempts.current.delete(key);
   try{window.sessionStorage.removeItem(key);window.sessionStorage.removeItem(draftKey);}catch{/* No stored key to clear. */}
  }
  return result;
 },initial);
 return <form action={formAction} className="rounded-2xl border border-black/10 bg-[#f8f7f2] p-4">
  <input type="hidden" name="caseId" value={caseId}/>
  <label className="text-xs font-black uppercase tracking-wide text-[#63706a]">{title}
   <textarea required={notesRequired} minLength={notesRequired?10:undefined} name="notes" maxLength={2000} rows={3} className="mt-2 w-full rounded-xl border border-black/15 bg-white px-3 py-2 text-sm font-normal normal-case tracking-normal" placeholder={notesRequired?"Required rationale":"Resolution notes (optional)"}/>
  </label>
  {pilotRefund&&<input type="hidden" name="pilotRefundExpectedPence" value={pilotRefund.refunded_pence}/>}
  {pilotRefund&&<fieldset disabled={pending} className="mt-3 grid gap-2 text-sm">
   <legend className="font-black">Refund amount</legend>
   {restored&&!edited&&<p>Previous refund request restored. Review the amounts before retrying.</p>}
   <p>Remaining order balance {pounds(pilotRefund.total_pence-pilotRefund.refunded_pence)}. Leave both fields blank to refund the remaining balance.</p>
   <label>Parts to refund (£)<input type="number" name="pilotRefundPartsGbp" value={parts} onChange={event=>setEdited({parts:event.target.value,shipping})} min="0" step="0.01" className="mt-1 block w-full rounded-xl border border-black/15 bg-white px-3 py-2"/></label>
   <label>Delivery to refund (£)<input type="number" name="pilotRefundShippingGbp" value={shipping} onChange={event=>setEdited({parts,shipping:event.target.value})} min="0" step="0.01" className="mt-1 block w-full rounded-xl border border-black/15 bg-white px-3 py-2"/></label>
   <p>For a partial refund, enter the parts or delivery amount to return. SecondPart adds the share of the service fee for the parts refunded.</p>
  </fieldset>}
  {state.message&&<p className={"mt-2 text-xs font-bold "+(state.status==="error"?"text-red-700":"text-emerald-700")}>{state.message}</p>}
  <button disabled={pending} className={"mt-3 inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-black disabled:opacity-50 "+(danger?"border border-red-200 bg-white text-red-800":"bg-[#173c31] text-white")}>
   {button.includes("refund")?<Undo2 size={15}/>:button.includes("return")?<PackageCheck size={15}/>:<Ban size={15}/>}
   {pending?"Processing…":button}
  </button>
 </form>;
}

export function AdminCaseResolution({item,order}:{item:TransactionCase;order:RefundBalance|null}){
 const pilot=order&&order.buyer_service_fee_pence>0?order:undefined;
 const received=item.status==="returned"||Boolean(pilot&&item.caseType==="return"&&item.returnReceivedAt);
 const continuing=Boolean(pilot&&received&&item.status==="under_review");
 const active=["open","seller_response","under_review","return_authorized","return_shipped","returned"].includes(item.status);
 if(!active)return null;
 if(item.providerDisputeId)return <div className="mt-4 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-900"><p className="font-black">Stripe-managed payment dispute</p><p className="mt-1 leading-6">Manual refund and rejection controls are disabled while this provider dispute is open. SecondPart will update the case from Stripe&apos;s final outcome and reverse any released seller transfer if the dispute is lost.</p></div>;

 return <div className="mt-4 grid gap-3 md:grid-cols-2">
  {item.caseType==="return"&&!received&&["open","seller_response","under_review"].includes(item.status)&&
   <ActionForm caseId={item.id} action={authorizeReturn} title="Authorise physical return" button="Authorise return"/>}

  {order&&(item.caseType==="dispute"||item.caseType==="cancellation"||received)&&
   <ActionForm caseId={item.id} action={approveFullRefund} pilotRefund={pilot} title={continuing?"Refund for received return":pilot?"Approve refund":item.caseType==="cancellation"?"Approve cancellation refund":"Approve full refund"} button={continuing?"Continue refund":pilot?"Issue refund":item.caseType==="cancellation"?"Issue cancellation refund":"Issue full refund"}/>}

  {order&&item.caseType==="return"&&!received&&
   <ActionForm caseId={item.id} action={approveReturnlessRefund} pilotRefund={pilot} title="Refund without return" button="Issue refund without return" notesRequired/>}

  {["open","seller_response","under_review"].includes(item.status)&&
   <ActionForm caseId={item.id} action={rejectTransactionCase} title={pilot&&pilot.refunded_pence>0?"Record the case outcome":"Close without refund"} button={pilot&&pilot.refunded_pence>0?"Close case and retain the partial refund":"Reject case"} danger/>}
 </div>;
}

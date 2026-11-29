"use client";

import Link from "next/link";
import { useActionState,useEffect,useState } from "react";
import { AlertTriangle,CheckCircle2,CreditCard,LockKeyhole,MapPin,Truck,UsersRound } from "lucide-react";
import { startCheckout } from "@/app/checkout/actions";
import type { ActionState,BuyerQuote,CompatibilityInfo } from "@/lib/types";

const initial:ActionState={status:"idle"};

export function BuyNowForm({
 partId,
 initialQuote,
 stock,
 shippingPence,
 collectionAvailable,
 signedIn,
 ownListing,
 checkoutReady,
 returnTo,
 vehicleContext,
 garageVehicleId,
 garageVehicleIncomplete=false,
 compatibility
}:{
 partId:string;
 initialQuote:BuyerQuote|null;
 stock:number;
 shippingPence:number;
 collectionAvailable:boolean;
 signedIn:boolean;
 ownListing:boolean;
 checkoutReady:boolean;
 returnTo:string;
 vehicleContext?:{variantId:string;year:number;fuel?:string;engine?:number;registration?:string};
 garageVehicleId?:string;
 garageVehicleIncomplete?:boolean;
 compatibility?:CompatibilityInfo|null;
}){
 const [state,action,pending]=useActionState(startCheckout,initial);
 const [quantity,setQuantity]=useState(1);
 const initialMethod=collectionAvailable && shippingPence>0 ? "collection" : "shipping";
 const [method,setMethod]=useState(initialMethod);
 const [retry,setRetry]=useState(0);
 const [result,setResult]=useState<{key:string;quote:BuyerQuote|null}|null>(null);
 const key=[partId,quantity,method,retry].join(":");
 const useInitial=quantity===1 && method===initialMethod && retry===0;
 const resolved=useInitial || result?.key===key;
 const quote=useInitial ? initialQuote : result?.key===key ? result.quote : null;
 useEffect(()=>{
  if(useInitial || !signedIn || ownListing)return;
  const controller=new AbortController();
  const params=new URLSearchParams({part:partId,quantity:String(quantity),method});
  async function refresh(){
   let next:BuyerQuote|null=null;
   try{
    const response=await fetch("/api/buyer-quote?"+params,{cache:"no-store",signal:controller.signal});
    if(response.ok)next=(await response.json()).quote??null;
   }catch{/* A failed quote disables checkout until retry. */}
   if(!controller.signal.aborted)setResult({key,quote:next});
  }
  void refresh();
  return ()=>controller.abort();
 },[useInitial,signedIn,ownListing,partId,quantity,method,key]);
 const money=(pence:number)=>new Intl.NumberFormat("en-GB",{style:"currency",currency:"GBP"}).format(pence/100);
 const maxQuantity=Math.max(1,Math.min(stock,10));
 const uncertainFit=Boolean(vehicleContext&&compatibility&&(compatibility.level==="family_match"||compatibility.level==="unverified"));
 const verifiedCounts=compatibility?.verifiedFit;
 const fitEvidenceCount=(verifiedCounts?.exactFitCount??0)+(verifiedCounts?.modifiedFitCount??0)+(verifiedCounts?.didNotFitCount??0);

 if(ownListing)return <div className="mt-5 rounded-2xl bg-[#eef1eb] p-4 text-sm font-bold text-[#56625d]">This is your own listing, so purchase controls are hidden.</div>;

 if(!signedIn)return <Link href={"/account?reason=signin-required&returnTo="+encodeURIComponent(returnTo)} className="mt-5 flex items-center justify-center gap-2 rounded-xl bg-[#173c31] px-5 py-3.5 font-black text-white"><CreditCard size={18}/>Sign in to buy</Link>;

 return <form action={action} className="mt-5 rounded-2xl border border-black/10 bg-white p-4">
  <input type="hidden" name="partId" value={partId}/>
  <input type="hidden" name="returnTo" value={returnTo}/>
  {garageVehicleId&&<input type="hidden" name="garageVehicleId" value={garageVehicleId}/>}
  {vehicleContext&&<><input type="hidden" name="vehicleVariantId" value={vehicleContext.variantId}/><input type="hidden" name="vehicleYear" value={vehicleContext.year}/>{vehicleContext.fuel&&<input type="hidden" name="vehicleFuel" value={vehicleContext.fuel}/>} {vehicleContext.engine!==undefined&&<input type="hidden" name="vehicleEngine" value={vehicleContext.engine}/>} {vehicleContext.registration&&<input type="hidden" name="vehicleRegistration" value={vehicleContext.registration}/>}</>}
  <div className="grid gap-3 sm:grid-cols-[120px_1fr]">
   <label className="text-sm font-bold">Quantity
    <select name="quantity" value={quantity} onChange={event=>setQuantity(Number(event.target.value))} disabled={!checkoutReady||pending} className="mt-2 w-full rounded-xl border border-black/15 bg-white px-3 py-3">
     {Array.from({length:maxQuantity},(_,index)=>index+1).map(value=><option key={value} value={value}>{value}</option>)}
    </select>
   </label>
   <fieldset disabled={pending}>
    <legend className="text-sm font-bold">Delivery method</legend>
    <div className="mt-2 grid gap-2 sm:grid-cols-2">
     <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-black/10 p-3 text-sm font-bold"><input type="radio" name="deliveryMethod" value="shipping" checked={method==="shipping"} onChange={()=>setMethod("shipping")}/><Truck size={17}/>Delivery {shippingPence>0?"£"+(shippingPence/100).toFixed(2):"Free"}</label>
     {collectionAvailable&&<label className="flex cursor-pointer items-center gap-2 rounded-xl border border-black/10 p-3 text-sm font-bold"><input type="radio" name="deliveryMethod" value="collection" checked={method==="collection"} onChange={()=>setMethod("collection")}/><MapPin size={17}/>Collection · Free</label>}
    </div>
   </fieldset>
  </div>

  <div aria-live="polite" className="mt-4 rounded-xl bg-[#f8f7f2] p-4 text-sm">
   {quote?<dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
    <dt>Parts ({quantity})</dt><dd>{money(quote.subtotalPence)}</dd>
    {quote.buyerServiceFeePence>0&&<><dt>SecondPart service fee</dt><dd>{money(quote.buyerServiceFeePence)}</dd></>}
    <dt>{method==="collection"?"Collection":"Delivery"}</dt><dd>{money(quote.shippingPence)}</dd>
    <dt className="font-black">Order total</dt><dd className="font-black">{money(quote.totalPence)}</dd>
   </dl>:resolved?<p>Price currently unavailable. <button type="button" onClick={()=>setRetry(value=>value+1)} className="underline">Check price again</button></p>:<p>Updating order total…</p>}
  </div>
  {quote&&quote.buyerServiceFeePence>0&&<p className="mt-2 text-xs text-[#63706a]">A full refund includes the service fee. A partial refund includes the share of the fee for the parts refunded. <Link href="/terms" className="underline">Read the terms</Link></p>}
  {quote&&<input type="hidden" name="quotedTotalPence" value={quote.totalPence}/>}
  {vehicleContext&&compatibility&&<div className={"mt-3 rounded-xl border p-3 "+(compatibility.level==="confirmed"?"border-emerald-200 bg-emerald-50 text-emerald-950":compatibility.level==="buyer_verified"?"border-cyan-200 bg-cyan-50 text-cyan-950":"border-amber-200 bg-amber-50 text-amber-950")}>
   <div className="flex items-start gap-2">{compatibility.level==="confirmed"?<CheckCircle2 size={18} className="mt-0.5 shrink-0"/>:compatibility.level==="buyer_verified"?<UsersRound size={18} className="mt-0.5 shrink-0"/>:<AlertTriangle size={18} className="mt-0.5 shrink-0"/>}<div><p className="text-sm font-black">{compatibility.label}</p><p className="mt-1 text-xs leading-5">{compatibility.detail}</p>{fitEvidenceCount>0&&<p className="mt-1 text-[11px] leading-5">{verifiedCounts?.exactFitCount??0} exact fit · {verifiedCounts?.modifiedFitCount??0} modified fit · {verifiedCounts?.didNotFitCount??0} did not fit from completed SecondPart purchases.</p>}</div></div>
  </div>}
  {uncertainFit&&<label className="mt-3 flex cursor-pointer items-start gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm font-bold text-amber-950"><input required type="checkbox" name="compatibilityAcknowledged" value="1" className="mt-1 h-5 w-5 accent-[#173c31]"/><span>I understand that compatibility with my selected vehicle is not confirmed and I will verify OE/OEM number and seller evidence before ordering.</span></label>}
  {!vehicleContext&&!garageVehicleId&&<div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs font-bold leading-5 text-amber-950"><AlertTriangle size={16} className="mr-1 inline"/>No vehicle is linked to this checkout, so SecondPart cannot show vehicle-specific compatibility confidence or collect verified fitment evidence for this purchase.</div>}
  {garageVehicleId&&garageVehicleIncomplete&&<div role="status" className="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm font-bold leading-5 text-amber-950"><AlertTriangle size={16} className="mr-1 inline"/>Your selected Garage vehicle needs an exact catalogue version before checkout. Choose its engine/version in Garage, then return to this part.</div>}
  {(vehicleContext||garageVehicleId&&!garageVehicleIncomplete)&&<p className="mt-3 rounded-xl bg-[#eef1eb] p-3 text-xs font-bold text-[#56625d]">This purchase will be linked to your selected vehicle so SecondPart can ask for verified fitment feedback after the transaction.</p>}
  {!checkoutReady&&<p className="mt-3 rounded-xl bg-amber-50 p-3 text-sm font-bold text-amber-900">Checkout is not available for this seller yet.</p>}
  {state.message&&<p role="status" className={"mt-3 rounded-xl p-3 text-sm font-bold "+(state.status==="error"?"bg-red-50 text-red-800":"bg-emerald-50 text-emerald-800")}>{state.message}</p>}

  <button disabled={!quote||!checkoutReady||pending||stock<1||garageVehicleIncomplete} className="mt-4 flex w-full items-center justify-center gap-2 rounded-xl bg-[#d4f44d] px-5 py-3.5 font-black text-[#173c31] disabled:cursor-not-allowed disabled:opacity-50"><CreditCard size={18}/>{pending?"Opening secure checkout…":garageVehicleIncomplete?"Choose exact vehicle version":"Buy now"}</button>
  <p className="mt-3 flex items-center justify-center gap-1.5 text-xs text-[#63706a]"><LockKeyhole size={13}/>Secure marketplace checkout. Seller transfer is released through the SecondPart transaction flow.</p>
 </form>;
}

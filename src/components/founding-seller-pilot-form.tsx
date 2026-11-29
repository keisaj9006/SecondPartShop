"use client";

import {useActionState} from "react";
import {manageFoundingSellerPilot} from "@/app/admin/founding-sellers/actions";
import type {ActionState} from "@/lib/types";

type Pilot={seller_id:string;first_publication_at:string|null;partner_decision:string|null};
const initial:ActionState={status:"idle"};

export function FoundingSellerPilotForm({applicationId,pilot}:{applicationId:string;pilot:Pilot|null}){
 const [state,action,pending]=useActionState(manageFoundingSellerPilot,initial);
 const field="mt-1 block w-full rounded-xl border border-black/15 px-3 py-2";
 return <form action={action} className="mt-4 rounded-2xl bg-[#f8f7f2] p-4 text-sm">
  <h3 className="font-black">90-day Founding Seller Programme</h3>
  <input type="hidden" name="applicationId" value={applicationId}/>
  <input type="hidden" name="operation" value={pilot?"decision":"enrol"}/>
  {pilot?<div className="mt-2">
   <p>Enrolled seller <code>{pilot.seller_id}</code>.</p>
   <p>{pilot.first_publication_at?"First publication "+new Date(pilot.first_publication_at).toLocaleDateString("en-GB",{timeZone:"Europe/London"}):"The pilot starts on first publication."}</p>
   <input type="hidden" name="sellerId" value={pilot.seller_id}/>
   <label className="mt-3 block">Confirmed partner decision after the pilot
    <select required className={field} name="decision" defaultValue={pilot.partner_decision??""}>
     <option disabled value="">Choose the confirmed decision</option>
     <option value="continue">Continue on the same buyer-paid fee terms</option><option value="pause">Pause new purchases after the pilot</option>
    </select>
   </label>
  </div>:<label className="mt-2 block">Seller ID of the approved business
   <input required name="sellerId" autoComplete="off" className={field} placeholder="Seller UUID"/>
   <span className="text-xs">The verified account owner must match the application contact.</span>
  </label>}
  <button disabled={pending} className="mt-3 rounded-xl bg-[#173c31] px-4 py-2.5 font-black text-white disabled:opacity-50">{pilot?"Save confirmed decision":"Enrol approved business"}</button>
  {state.message&&<p role="status" className="mt-2">{state.message}</p>}
 </form>;
}

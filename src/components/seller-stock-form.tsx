"use client";

import {useActionState} from "react";
import {updateStock} from "@/app/dashboard/actions";
import type {ActionState,Listing} from "@/lib/types";

const initial:ActionState={status:"idle"};

export function SellerStockForm({item}:{item:Pick<Listing,"id"|"stock"|"status"|"title">}){
 const [result,action,pending]=useActionState((_previous:ActionState,data:FormData)=>updateStock(data),initial);
 return <form action={action}>
  <input type="hidden" name="partId" value={item.id}/>
  <input type="hidden" name="originalStock" value={item.stock}/>
  <input type="hidden" name="originalStatus" value={item.status}/>
  <div className="flex gap-1">
   <input required aria-label={`Stock for ${item.title}`} type="number" min="0" step="1" name="stock" defaultValue={item.stock} className="w-16 rounded-lg border border-black/15 px-2 py-1.5"/>
   <button disabled={pending} className="text-xs font-bold underline">Save</button>
  </div>
  {result.message&&<p role="status" className="mt-1 max-w-56 text-xs">{result.message}</p>}
 </form>;
}

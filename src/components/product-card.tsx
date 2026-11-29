import Link from "next/link";
import { ListingBuyerPrice } from "@/components/listing-buyer-price";
import { MapPin,ShieldCheck } from "lucide-react";
import type { Listing } from "@/lib/types";
import { CompatibilityBadge } from "./compatibility-badge";
import { conditionLabel,testingStatusLabel,warrantyLabel } from "@/lib/listing-trust";
import { ProductImage } from "./product-image";
import { SaveButton } from "./save-button";

export function ProductCard({item,viewerId,saved=false,contextQuery=""}:{item:Listing;viewerId:string|null;saved?:boolean;contextQuery?:string}){
 const href=`/parts/${item.slug}${contextQuery?`?${contextQuery}`:""}`;
 return <article className="group overflow-hidden rounded-[22px] border border-black/10 bg-white transition hover:-translate-y-1 hover:shadow-[0_18px_50px_rgba(18,34,29,.12)]">
  <div className="relative h-44 sm:h-52"><ProductImage url={item.images[0]?.url} alt={item.images[0]?.alt??item.title}/><div className="absolute right-3 top-3"><SaveButton key={viewerId??"anonymous"} partId={item.id} viewerId={viewerId} initialSaved={saved} compact/></div></div>
  <div className="p-4 sm:p-5">
   <div className="mb-3 flex flex-wrap items-center gap-2"><span className="rounded-full bg-[#eef1eb] px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide">{conditionLabel(item.condition)}</span>{item.testingStatus!=="not_specified"&&<span className="rounded-full bg-blue-50 px-2.5 py-1 text-[11px] font-black text-blue-800">{testingStatusLabel(item.testingStatus)}</span>}{item.warrantyDays>0&&<span className="rounded-full bg-violet-50 px-2.5 py-1 text-[11px] font-black text-violet-800">{warrantyLabel(item.warrantyDays)}</span>}{item.compatibility&&<CompatibilityBadge info={item.compatibility} compact/>}</div>
   <Link href={href}><h3 className="text-lg font-bold tracking-tight group-hover:underline">{item.title}</h3></Link>
   <p className="mt-1.5 text-sm text-[#63706a]">{item.oemNumber?`OEM ${item.oemNumber}`:item.partNumber??"Part number on request"}</p>
   <div className="mt-4 flex flex-wrap items-center gap-1.5 text-xs text-[#63706a]">{item.seller.verified&&<><ShieldCheck size={15} className="text-[#287154]"/><span className="font-semibold text-[#173c31]">Verified seller</span><span>·</span></>}<MapPin size={13}/>{item.seller.location}{typeof item.distanceMiles==="number"&&<><span>·</span><strong>{item.distanceApproximate?"~":""}{item.distanceMiles.toFixed(1)} mi away</strong></>}</div>
   <div className="mt-5 flex flex-col gap-3 border-t border-black/8 pt-4 min-[390px]:flex-row min-[390px]:items-end min-[390px]:justify-between"><div><ListingBuyerPrice item={item} className="text-2xl font-black"/><p className="text-xs text-[#63706a]">{item.stock} in stock{item.collectionAvailable?" · collection available":""}</p>{item.deliveryDaysMin!==null&&item.deliveryDaysMax!==null&&<p className="mt-1 text-xs font-bold text-[#287154]">Est. delivery {item.deliveryDaysMin}–{item.deliveryDaysMax} working days</p>}</div><Link href={href} className="inline-flex min-h-11 items-center justify-center rounded-full bg-[#173c31] px-4 py-2.5 text-sm font-bold text-white hover:bg-[#245b49]">View part</Link></div>
  </div>
 </article>;
}

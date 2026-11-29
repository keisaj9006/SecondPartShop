import type { Listing } from "@/lib/types";

export function ListingBuyerPrice({item,className}:{item:Listing;className:string}) {
 const quote = item.buyerQuote;
 if (!quote) return <p className="text-sm font-bold">Price currently unavailable</p>;
 const basis=item.collectionAvailable ? (item.shippingPence>0 ? "Total for collection" : "Total for collection or free delivery") : "Total including delivery";
 return <div>
  <p className={className}>{new Intl.NumberFormat("en-GB",{style:"currency",currency:"GBP"}).format(quote.totalPence / 100)}</p>
  <p className="text-xs text-[#63706a]">{basis}{quote.buyerServiceFeePence > 0 ? " · includes service fee" : ""}</p>
 </div>;
}

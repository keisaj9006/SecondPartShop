import "server-only";
import type { createSupabaseServerClient } from "@/lib/supabase/server";
import type { BuyerQuote } from "@/lib/types";

type QuoteClient = Awaited<ReturnType<typeof createSupabaseServerClient>>;
export type QuoteDelivery = "cheapest" | "shipping" | "collection";

export async function getBuyerQuotes(
 client: QuoteClient,
 partIds: string[],
 quantity = 1,
 deliveryMethod: QuoteDelivery = "cheapest",
): Promise<Map<string, BuyerQuote>> {
 const ids = [...new Set(partIds)];
 const quotes = new Map<string, BuyerQuote>();
 for (let offset = 0; offset < ids.length; offset += 100) {
  const {data, error} = await client.rpc("quote_listing_prices", {
   p_part_ids: ids.slice(offset, offset + 100),
   p_quantity: quantity,
   p_delivery_method: deliveryMethod,
  });
  if (error) continue;
  for (const row of data ?? []) {
   if (row.available) quotes.set(row.part_id, {
    subtotalPence: row.subtotal_pence,
    buyerServiceFeePence: row.buyer_service_fee_pence,
    shippingPence: row.shipping_pence,
    totalPence: row.total_pence,
   });
  }
 }
 return quotes;
}

import { getBuyerQuotes } from "@/lib/data/buyer-quotes";
import { createSupabasePublicServerClient } from "@/lib/supabase/public-server";
import { isUuid } from "@/lib/identifiers";

export async function GET(request: Request) {
 const params = new URL(request.url).searchParams;
 const id = params.get("part");
 const quantity = Number(params.get("quantity"));
 const method = params.get("method");
 const headers = {"Cache-Control":"no-store"};
 if (!isUuid(id) || !Number.isInteger(quantity) || quantity < 1 || quantity > 10 ||
     (method !== "shipping" && method !== "collection")) {
  return Response.json({quote:null},{status:400,headers});
 }
 const quotes = await getBuyerQuotes(createSupabasePublicServerClient(), [id], quantity, method);
 return Response.json({quote:quotes.get(id) ?? null},{headers});
}

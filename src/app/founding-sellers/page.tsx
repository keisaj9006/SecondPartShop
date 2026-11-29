import Link from "next/link";
import { Boxes,FileSpreadsheet,Rocket,ShieldCheck,Sparkles,Wrench } from "lucide-react";
import { Header } from "@/components/header";
import { FoundingSellerApplicationForm } from "@/components/founding-seller-application-form";
import { createSupabaseAdminClient } from "@/lib/supabase/admin";

export const dynamic="force-dynamic";
const first=(value:string|string[]|undefined)=>Array.isArray(value)?value[0]:value;

export default async function FoundingSellersPage({searchParams}:{searchParams:Promise<Record<string,string|string[]|undefined>>}){
 const params=await searchParams;
 const sourceRaw=first(params.source)??"website";
 const inviteToken=(first(params.invite)??"").trim().slice(0,200);
 let inviteInitial:Parameters<typeof FoundingSellerApplicationForm>[0]["initialValues"]={};
 let validInviteToken="";
 if(inviteToken){
  const supabase=createSupabaseAdminClient();
  const {data:invite}=await supabase.from("seller_prospect_invites").select("prospect_id,expires_at,used_at").eq("token",inviteToken).maybeSingle();
  if(invite&&!invite.used_at&&new Date(invite.expires_at)>new Date()){
   const {data:prospect}=await supabase.from("seller_prospects").select("business_name,business_kind,website_url,public_email,public_phone,postcode,estimated_inventory").eq("id",invite.prospect_id).maybeSingle();
   if(prospect){
    validInviteToken=inviteToken;
    const mappedKind=prospect.business_kind==="ebay_seller"?"parts_business":prospect.business_kind;
    inviteInitial={
     email:prospect.public_email??"",
     phone:prospect.public_phone??"",
     businessName:prospect.business_name,
     businessKind:["breaker","atf","garage","parts_business","other"].includes(mappedKind)?mappedKind:"other",
     postcode:prospect.postcode??"",
     website:prospect.website_url??"",
     estimatedActiveParts:prospect.estimated_inventory,
     channels:prospect.website_url?.includes("ebay.")?["ebay"]:[],
     importInterest:(prospect.estimated_inventory??0)>=250?"csv":"unsure"
    };
   }
  }
 }
 const source=validInviteToken?"outbound_invite":/^[a-zA-Z0-9._-]{1,80}$/.test(sourceRaw)?sourceRaw:"website";
 return <><Header/><main className="mx-auto max-w-7xl px-4 py-10 sm:px-6 sm:py-14">
  <section className="overflow-hidden rounded-[34px] bg-[#173c31] p-6 text-white sm:p-9 lg:p-11">
   <p className="flex items-center gap-2 text-xs font-black uppercase tracking-[.18em] text-[#d4f44d]"><Rocket size={16}/>Founding Seller Programme</p>
   <h1 className="mt-4 max-w-4xl text-4xl font-black tracking-[-.05em] sm:text-6xl">Sell your parts with zero seller fees during your 90-day pilot.</h1>
   <p className="mt-5 max-w-3xl text-base leading-7 text-white/72 sm:text-lg">Up to 50 UK breakers, dismantlers, garages and parts businesses can join in stages. Set your own prices and keep the full part price. Buyers pay the SecondPart service fee.</p>
   <div className="mt-7 flex flex-wrap gap-2"><a href="#apply" className="rounded-xl bg-[#d4f44d] px-5 py-3 font-black text-[#173c31]">Apply now</a><Link href="/sell" className="rounded-xl border border-white/20 bg-white/10 px-5 py-3 font-black text-white">See seller tools</Link></div>
  </section>

  <section className="mt-8 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
   {[
    [FileSpreadsheet,"Free first import","We check a sample of your CSV and help you import up to 500 parts as drafts. We agree the next batch after reviewing the first."],
    [Sparkles,"Keep your sales channels","Carry on selling on eBay, on your website and in your workshop. Agree who will update your SecondPart stock when a part sells elsewhere."],
    [ShieldCheck,"Your 90-day pilot","Your 90 days start when your business first publishes a listing. Joining, listing and selling are free throughout the pilot."],
    [Wrench,"You choose whether to continue","Confirm continuation to keep the same buyer-paid fees and receive the full part price after day 90. If you pause or have not confirmed, new purchases pause at expiry. We give you at least 30 days’ notice of new terms."]
   ].map(([Icon,title,body])=><article key={String(title)} className="rounded-3xl border border-black/10 bg-white p-5"><Icon size={21} className="text-[#287154]"/><h2 className="mt-5 text-lg font-black">{String(title)}</h2><p className="mt-2 text-sm leading-6 text-[#63706a]">{String(body)}</p></article>)}
  </section>

  <section className="mt-10 grid gap-7 lg:grid-cols-[.8fr_1.2fr] lg:items-start">
   <div>
    <p className="text-xs font-black uppercase tracking-[.18em] text-[#287154]">How onboarding works</p>
    <h2 className="mt-2 text-3xl font-black tracking-[-.04em]">From your first application to your first listings</h2>
    <div className="mt-6 grid gap-3">
     {[
      ["1","Seller profile","Set the correct business type and public identity."],
      ["2","Verification + payouts","Submit business verification and complete Stripe payout onboarding."],
      ["3","Inventory source","Add donor vehicles, use AI/manual entry or bulk CSV depending on your workflow."],
      ["4","Evidence remediation","Work through photos, fit evidence, technical data and stock queues."],
      ["5","Go live","Publish only listings that meet SecondPart publication rules."]
     ].map(([number,title,body])=><div key={number} className="flex gap-3 rounded-2xl bg-[#f4f7f2] p-4"><span className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-[#173c31] text-sm font-black text-[#d4f44d]">{number}</span><div><p className="font-black">{title}</p><p className="mt-1 text-sm leading-6 text-[#63706a]">{body}</p></div></div>)}
    </div>
    <div className="mt-5 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm leading-6 text-amber-950"><strong>Important:</strong> SecondPart does not silently publish imported stock. Real photos and sufficient part-identity / compatibility evidence remain publication gates.</div>
   </div>
   <div id="apply">{validInviteToken&&<div className="mb-3 rounded-2xl bg-emerald-50 p-4 text-sm font-bold text-emerald-900">You were invited to the Founding Seller Programme. We pre-filled the public business details we already had — please review and correct anything that has changed.</div>}<FoundingSellerApplicationForm source={source} inviteToken={validInviteToken} initialValues={inviteInitial}/></div>
  </section>

  <section className="mt-10 rounded-3xl border border-black/10 bg-white p-6">
   <div className="flex items-start gap-3"><Boxes className="mt-1 text-[#287154]"/><div><h2 className="text-xl font-black">Already have a SecondPart seller account?</h2><p className="mt-2 text-sm leading-6 text-[#63706a]">Use the seller dashboard launch path instead of submitting another programme application.</p><Link href="/dashboard" className="mt-4 inline-block text-sm font-black underline">Open seller dashboard</Link></div></div>
  </section>
 </main></>;
}

import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import test from "node:test";
import ts from "typescript";

const source=fs.readFileSync(new URL("../src/lib/pilot-refunds.ts",import.meta.url),"utf8");
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS}}).outputText;

function scenario(afterTransfer,options={}){
 const op={id:"test-op",parts:30000,shipping:1000,fee:990,created_at:new Date().toISOString(),completed_at:null,
   transfer_id:afterTransfer?"tr_original":null,refund_id:null,reversal_id:null,payment_intent:"pi_original"};
 const entries={refund:new Map(),reversal:new Map()};
 const metadata={secondpart_refund_request:op.id};
 const refund={id:"re_fixture",status:"succeeded",amount:31990,currency:"gbp",payment_intent:op.payment_intent,metadata};
 const reversal={id:"trr_fixture",amount:31000,currency:"gbp",transfer:op.transfer_id,metadata};
 const calls=[];
 const payments={
  refundPlatformPayment:async input=>{
   calls.push("refund");assert.equal(input.amountPence,31990);assert.equal(input.refundRequestId,op.id);
   entries.refund.set(input.idempotencyKey,refund);return refund;
  },
  reverseSellerTransfer:async(transfer,amount,key,dispute,request)=>{
   calls.push("reverse");assert.equal(transfer,op.transfer_id);assert.equal(amount,31000);assert.equal(request,op.id);
   entries.reversal.set(key,reversal);return reversal;
  },
  getRefund:async()=>refund,getSellerTransferReversal:async()=>reversal,
  getSellerTransferReversals:async()=>({data:[...entries.reversal.values()],has_more:options.hasMore??false}),
  listPaymentRefunds:async()=>({data:[...entries.refund.values()],has_more:options.hasMore??false})
 };
 const errors={...options};
 const admin={rpc:async(name,args)=>{
  assert.equal(name,"record_pilot_refund");
  if(args.p_refund_id&&errors.lostAck){errors.lostAck=false;return {error:"synthetic connection interruption"};}
  if(args.p_reversal_id)op.reversal_id=args.p_reversal_id;
  if(args.p_refund_id)op.refund_id=args.p_refund_id;
  if(args.p_complete)op.completed_at=new Date().toISOString();
  return {data:true,error:null};
 }};
 const exports={};vm.runInNewContext(compiled,{exports,Date,require:(specifier)=>{
  if(specifier==="@/lib/stripe-payments")return payments;
  if(specifier==="@/lib/supabase/admin")return {createSupabaseAdminClient:()=>admin};
  return {};
 }});
 return {op,refund,reversal,entries,calls,run:()=>exports.processPilotRefund({...op})};
}

for(const released of [true,false])test("full refund separates buyer fee from seller obligation, transfer="+released,async()=>{
 const f=scenario(released,{lostAck:true});
 await assert.rejects(f.run(),/reconciliation/);
 assert.equal((await f.run()).status,"success");
 assert.equal((await f.run()).status,"success");
 assert.equal(f.entries.refund.size,1);
 assert.equal(f.entries.reversal.size,released?1:0);
 assert.deepEqual(f.calls,released?["reverse","refund","refund"]:["refund","refund"]);
});

test("pending refund is recovered through its original provider ID",async()=>{
 const f=scenario(true);
 f.refund.status="pending";
 assert.equal((await f.run()).status,"error");
 assert.equal(f.op.refund_id,"re_fixture");
 assert.equal(f.op.completed_at,null);
 f.refund.status="succeeded";
 assert.equal((await f.run()).status,"success");
 assert.deepEqual(f.calls,["reverse","refund"]);
});

test("expired idempotency window finds a lost acknowledgment without another POST",async()=>{
 const f=scenario(true,{lostAck:true});
 await assert.rejects(f.run());
 f.op.created_at="2024-01-01T00:00:00Z";
 assert.equal((await f.run()).status,"success");
 assert.deepEqual(f.calls,["reverse","refund"]);
});

test("provider correlation mismatch never settles the refund",async()=>{
 const f=scenario(true);
 f.reversal.transfer="tr_unrelated";
 await assert.rejects(f.run(),/reconciliation/);
 assert.equal(f.op.completed_at,null);
 assert.deepEqual(f.calls,["reverse"]);
});

test("outside the idempotency window an incomplete listing cannot authorise a POST",async()=>{
 const f=scenario(false,{hasMore:true});
 f.op.created_at="2024-01-01T00:00:00Z";
 await assert.rejects(f.run(),/reconciliation/);
 assert.deepEqual(f.calls,[]);
});

test("a fully inventoried delayed operation can safely make its first provider request",async()=>{
 const f=scenario(false);f.op.created_at="2024-01-01T00:00:00Z";
 assert.equal((await f.run()).status,"success");
 assert.deepEqual(f.calls,["refund"]);
});

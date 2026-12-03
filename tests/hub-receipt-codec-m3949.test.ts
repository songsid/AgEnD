import {randomUUID} from "node:crypto";
import {expect,it} from "vitest";
import {z} from "zod";
import {encodeMemberFrame,encodeServerFrame,parseMemberFrame,parseServerFrame,receiptSchema} from "../src/hub/protocol.js";
import Database from "better-sqlite3";
import {HubRoomsService} from "../src/hub/rooms.js";
import {reason} from "../src/hub/validation.js";
import {receiptForPeer,HUB_NO_REPLY_RECEIPT_CAPABILITY} from "../src/hub/receipt-reason.js";

const receipt=()=>({v:1 as const,type:"receipt" as const,requestId:randomUUID(),linkEpoch:1,
 payload:{messageId:randomUUID(),contentDigest:"a".repeat(64),stage:"failed" as const,sequence:2,at:100,
  reasonCode:"finished-without-answer"}});

it("M3949 the no-reply reason survives both real wire encoders and its ACK",()=>{
 const frame=receipt();
 expect(parseMemberFrame(encodeMemberFrame(frame))).toEqual(frame);
 expect(parseServerFrame(encodeServerFrame(frame))).toEqual(frame);
});

it.each(["queued","delivered","consumed","answered","rejected","cancelled","uncertain"] as const)(
 "M3949 no-reply is not valid evidence for %s",stage=>{
  const frame={...receipt(),payload:{...receipt().payload,stage}};
  expect(()=>encodeMemberFrame(frame)).toThrow();expect(()=>encodeServerFrame(frame)).toThrow();
 });

it("M3949 arbitrary receipt reasons and authorization reasons remain closed",()=>{
 const frame=receipt();
 expect(()=>encodeMemberFrame({...frame,payload:{...frame.payload,reasonCode:"free-form exception"}})).toThrow();
 expect(()=>encodeServerFrame({...frame,type:"authorize.result",payload:{ok:false,reasonCode:"finished-without-answer"}} as never)).toThrow();
 expect(()=>encodeServerFrame({...frame,type:"revoke",payload:{revocationVersion:2,reasonCode:"finished-without-answer",scope:{kind:"fleet",fleetId:randomUUID()}}} as never)).toThrow();
 expect(()=>encodeServerFrame({...frame,type:"error",payload:{retryable:false,code:"finished-without-answer"}} as never)).toThrow();
});

it.each([true,false])("M3949 stored receipts reconcile to the negotiated strict peer (supports reason=%s)",supports=>{
 const db=new Database(":memory:");
 try{
  db.exec("CREATE TABLE hub_receipts(fleet_id TEXT,sequence INTEGER,message_id TEXT,content_digest TEXT,stage TEXT,at INTEGER,member_delivery_id TEXT,reason_code TEXT)");
  const fleetId=randomUUID(),frame=receipt();
  db.prepare("INSERT INTO hub_receipts VALUES(?,?,?,?,?,?,?,?)").run(fleetId,2,frame.payload.messageId,frame.payload.contentDigest,"failed",100,null,"finished-without-answer");
  const features=new Set(supports?[HUB_NO_REPLY_RECEIPT_CAPABILITY]:[]);
  const page=HubRoomsService.prototype.reconcile.call({core:{atomic:(fn:any)=>fn(db)}} as any,{messages:[],afterReceiptSequence:0},{fleetId,features} as any);
  const response={...frame,type:"reconcile" as const,payload:page};
  const parsed=parseServerFrame(encodeServerFrame(response));expect(parsed).toEqual(response);
  expect(page.receipts[0]?.reasonCode).toBe(supports?"finished-without-answer":undefined);
  // The old wire format differs here only in its closed generic reason enum.
  if(!supports)expect(z.strictObject({...receiptSchema.shape,reasonCode:reason.optional()}).parse(page.receipts[0])).toEqual(page.receipts[0]);
  expect(db.prepare("SELECT reason_code FROM hub_receipts").get()).toEqual({reason_code:"finished-without-answer"});
 }finally{db.close();}
});

it("M3949 peer projection omits unknown future reasons without changing durable receipt evidence",()=>{
 const original={...receipt().payload,reasonCode:"future-receipt-reason"};
 const projected=receiptForPeer(original,new Set([HUB_NO_REPLY_RECEIPT_CAPABILITY]));
 expect(projected.reasonCode).toBeUndefined();expect(original.reasonCode).toBe("future-receipt-reason");
 const {reasonCode:_,...evidence}=original;expect(projected).toEqual(evidence);
});

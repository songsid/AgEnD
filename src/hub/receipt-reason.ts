/** Informational receipt projection only; never a lease, permission or protocol-error code. */
import type {HubReceipt} from "./types.js";
import {reason} from "./validation.js";
export const HUB_NO_REPLY_RECEIPT_CAPABILITY="receipt-no-reply-v1";
export const FINISHED_WITHOUT_ANSWER="finished-without-answer";

/** Keep the durable evidence intact; older peers receive the existing failed stage without the new reason. */
export function receiptForPeer(receipt:HubReceipt,features:ReadonlySet<string>|undefined,finishedWithoutAnswer=false):HubReceipt {
 const reasonCode=receipt.stage==="failed"&&finishedWithoutAnswer?FINISHED_WITHOUT_ANSWER:receipt.reasonCode;
 const {reasonCode:_old,...evidence}=receipt;
 const known=reasonCode!==undefined&&(reason.safeParse(reasonCode).success
   ||reasonCode===FINISHED_WITHOUT_ANSWER&&receipt.stage==="failed"&&features?.has(HUB_NO_REPLY_RECEIPT_CAPABILITY));
 return {...evidence,...(known?{reasonCode}:{})};
}

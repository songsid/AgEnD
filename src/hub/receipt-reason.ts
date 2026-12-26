/** Informational receipt projection only; never a lease, permission or protocol-error code. */
import type {HubReceipt} from "./types.js";
import {reason} from "./validation.js";
import {HUB_TEST_QUESTION_CAPABILITY,TEST_AGENT_STOPPED,TEST_APPROVAL_EXPIRED,TEST_DECLINED,TEST_NO_POLICY,type HubTestEndReason} from "./test-question-model.js";
export const HUB_NO_REPLY_RECEIPT_CAPABILITY="receipt-no-reply-v1";
export const FINISHED_WITHOUT_ANSWER="finished-without-answer";
/** M-5468: this Hub also takes the reason below: the agent can take no Hub question at all, as it is set up. On the connect header. */
export const HUB_CANNOT_ANSWER_RECEIPT_CAPABILITY="receipt-cannot-answer-v1";
export const CANNOT_ANSWER="cannot-answer";
/** Why a question ended "failed", beyond the ordinary reasons; each only to a peer that knows it. */
export type HubEndReason=typeof FINISHED_WITHOUT_ANSWER|typeof CANNOT_ANSWER|HubTestEndReason;
const NEEDS:Readonly<Record<HubEndReason,string>>={[FINISHED_WITHOUT_ANSWER]:HUB_NO_REPLY_RECEIPT_CAPABILITY,[CANNOT_ANSWER]:HUB_CANNOT_ANSWER_RECEIPT_CAPABILITY,
 [TEST_NO_POLICY]:HUB_TEST_QUESTION_CAPABILITY,[TEST_DECLINED]:HUB_TEST_QUESTION_CAPABILITY,[TEST_APPROVAL_EXPIRED]:HUB_TEST_QUESTION_CAPABILITY,[TEST_AGENT_STOPPED]:HUB_TEST_QUESTION_CAPABILITY};
/** The feature a peer must have for this receipt's reason; null: none. */
export const receiptReasonFeature=(reasonCode:string|undefined):string|null=>reasonCode!==undefined&&Object.hasOwn(NEEDS,reasonCode)?NEEDS[reasonCode as HubEndReason]:null;

/** Keep the durable evidence intact; older peers receive the existing failed stage without the new reason. */
export function receiptForPeer(receipt:HubReceipt,features:ReadonlySet<string>|undefined,ended?:HubEndReason):HubReceipt {
 const reasonCode=receipt.stage==="failed"&&ended?ended:receipt.reasonCode,needs=receiptReasonFeature(reasonCode);
 const {reasonCode:_old,...evidence}=receipt;
 const known=reasonCode!==undefined&&(reason.safeParse(reasonCode).success
   ||needs!==null&&receipt.stage==="failed"&&features?.has(needs));
 return {...evidence,...(known?{reasonCode}:{})};
}

/**
 * S-1539: the names of the audit log's own record, and of the list that says who its codes stand for (it also holds the switch for
 * full IP addresses and what administrators were told). No imports: AgEnD's update
 * and its recovery bundle use this too.
 */
export const HUB_AUDIT_RECORD_FILE = "hub/audit/record.sqlite";
export const HUB_AUDIT_PEOPLE_FILE = "hub/audit/people.sqlite";
const NAME = /^hub\/audit\/(?:record|people)\.sqlite(?:-journal|-wal|-shm)?$/;
/** Of a path relative to the home. An earlier version finds them as the later one left them, so what the second one holds only ever gets additions. */
export const isAuditRecordFile = (rel: string): boolean => NAME.test(rel);

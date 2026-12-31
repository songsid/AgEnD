/**
 * S-1539: the names of the audit log's own record and of the list that says who its codes stand for. No imports: AgEnD's update
 * and its recovery bundle use this too.
 */
export const HUB_AUDIT_RECORD_FILE = "hub/audit/record.sqlite";
export const HUB_AUDIT_PEOPLE_FILE = "hub/audit/people.sqlite";
const NAME = /^hub\/audit\/(?:record|people)\.sqlite(?:-journal|-wal|-shm)?$/;
/** Of a path relative to the home. */
export const isAuditRecordFile = (rel: string): boolean => NAME.test(rel);

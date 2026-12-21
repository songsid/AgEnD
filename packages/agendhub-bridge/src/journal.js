import {DatabaseSync} from 'node:sqlite';
import {createHash} from 'node:crypto';

export const digest=value=>createHash('sha256').update(value).digest('hex');

// Keep mailbox addresses and unacknowledged replies only. Record intent
// before crossing the local delivery boundary, even if the CLI then exits.
export class Journal {
  constructor(file){
    this.db=new DatabaseSync(file);
    this.db.exec(`PRAGMA secure_delete=ON;
      CREATE TABLE IF NOT EXISTS work(
        agent TEXT NOT NULL, mid TEXT PRIMARY KEY, expires INTEGER NOT NULL,
        mailbox TEXT, answer TEXT, rules INTEGER, stage TEXT, UNIQUE(agent,mailbox)
      );`);
    // Migrations from earlier alpha journals: rules (M-4795) and stage (M-4850: 'uncertain' vs 'delivered').
    const cols=this.db.prepare('PRAGMA table_info(work)').all().map(c=>c.name);
    if(!cols.includes('rules'))this.db.exec('ALTER TABLE work ADD COLUMN rules INTEGER');
    if(!cols.includes('stage'))this.db.exec('ALTER TABLE work ADD COLUMN stage TEXT');
  }
  reserve(agent,mid,expires,rules=null){
    return this.db.prepare('INSERT OR IGNORE INTO work(agent,mid,expires,rules) VALUES(?,?,?,?)').run(agent,mid,expires,rules).changes===1;
  }
  // Persist the reply token or Orca request id BEFORE crossing the local send boundary.
  // Marks stage='uncertain' so reconnect never falsely claims 'delivered' if the write was ambiguous.
  attempt(mid,mailbox){
    this.db.prepare("UPDATE work SET mailbox=?, stage='uncertain' WHERE mid=? AND stage IS NULL").run(mailbox,mid);
  }
  delivered(mid,mailbox){
    this.db.prepare("UPDATE work SET mailbox=?, stage='delivered' WHERE mid=?").run(mailbox,mid);
  }
  answer(agent,mailbox,text){
    if(!text.trim()||Buffer.byteLength(text)>131072)throw Error('answer');
    return this.db.prepare('UPDATE work SET answer=? WHERE agent=? AND mailbox=? AND answer IS NULL AND expires>? RETURNING mid')
      .get(text,agent,mailbox,Date.now())?.mid;
  }
  findMailbox(mailbox){
    return this.db.prepare('SELECT agent, mid, expires, answer, stage FROM work WHERE mailbox=?').get(mailbox);
  }
  pending(agent){
    this.db.prepare('DELETE FROM work WHERE expires<=?').run(Date.now());
    return this.db.prepare('SELECT * FROM work WHERE agent=?').all(agent);
  }
  finish(mid){this.db.prepare('DELETE FROM work WHERE mid=?').run(mid);}
  close(){this.db.close();}
}

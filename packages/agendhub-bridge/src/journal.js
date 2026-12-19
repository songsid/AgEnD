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
        mailbox TEXT, answer TEXT, rules INTEGER, UNIQUE(agent,mailbox)
      );`);
    // A journal from 0.1.0-alpha.1 has no rules column: the answer rules version a delivery carried (M-4795).
    if(!this.db.prepare('PRAGMA table_info(work)').all().some(c=>c.name==='rules'))this.db.exec('ALTER TABLE work ADD COLUMN rules INTEGER');
  }
  reserve(agent,mid,expires,rules=null){
    return this.db.prepare('INSERT OR IGNORE INTO work(agent,mid,expires,rules) VALUES(?,?,?,?)').run(agent,mid,expires,rules).changes===1;
  }
  delivered(mid,mailbox){this.db.prepare('UPDATE work SET mailbox=? WHERE mid=?').run(mailbox,mid);}
  answer(agent,mailbox,text){
    if(!text.trim()||Buffer.byteLength(text)>131072)throw Error('answer');
    return this.db.prepare('UPDATE work SET answer=? WHERE agent=? AND mailbox=? AND answer IS NULL AND expires>? RETURNING mid')
      .get(text,agent,mailbox,Date.now())?.mid;
  }
  pending(agent){
    this.db.prepare('DELETE FROM work WHERE expires<=?').run(Date.now());
    return this.db.prepare('SELECT * FROM work WHERE agent=?').all(agent);
  }
  finish(mid){this.db.prepare('DELETE FROM work WHERE mid=?').run(mid);}
  close(){this.db.close();}
}

// Full-backup restore must be all or nothing, whatever fails and whenever it fails.
// Every case uses isolated fake data and compares every stored field before and after.
const test=require('node:test'), assert=require('node:assert/strict');
require('../storage-safety.js');
require('../portfolio-engine.js');
require('../portfolio-paper.js');
require('../workstation-core.js');
const s=globalThis.MoyStorageSafety, w=globalThis.MoyWorkstation, paper=globalThis.PortfolioPaper;

// localStorage stand-in: counts key and value characters against a quota, as browsers do,
// and can fail any chosen write to imitate a full disk, a crash or another tab taking space.
class FakeStorage {
  constructor(entries=[], quota=Infinity){this.map=new Map(entries);this.quota=quota;this.writes=0;this.fail=null;}
  used(){let n=0;for(const [k,v] of this.map)n+=k.length+v.length;return n;}
  getItem(k){return this.map.has(k)?this.map.get(k):null;}
  setItem(k,v){
    v=String(v);
    const n=++this.writes;
    if(this.fail?.(k,v,n)){const e=Error('injected write failure');e.name='InjectedError';throw e;}
    const old=this.map.has(k)?k.length+this.map.get(k).length:0;
    if(this.used()-old+k.length+v.length>this.quota){
      const e=Error('Setting the value exceeded the quota.');e.name='QuotaExceededError';throw e;
    }
    this.map.set(k,v);
  }
  removeItem(k){this.map.delete(k);}
  dump(){return Object.fromEntries([...this.map].sort(([a],[b])=>a.localeCompare(b)));}
}

function workstation(note){
  const state=w.fresh();
  state.rules.push({id:'r1',symbol:'TWSE:0050',kind:'price',op:'gte',level:200});
  state.journal.push({id:'j1',symbol:'TWSE:2330',time:'2026-12-01T13:00:00.000Z',action:'observe',basis:note,
    hypothesis:'假設',risk:'風險',invalid:'失效條件',horizon:20,snapshot:{day:'2026-12-01',value:1000,source:'測試'}});
  return JSON.stringify(state);
}
function lab(name){const book={...paper.create(name),id:'book-'+name.length};return JSON.stringify({version:1,active:book.id,books:[book]});}
// One isolated copy of every private store the full backup covers.
function dataset(tag, pad=0){
  const fill='x'.repeat(pad);
  return {
    [w.key]:workstation('決策日誌 '+tag+fill),
    [w.backupKey]:tag==='old'?'2026-11-01T00:00:00.000Z':'2026-12-01T00:00:00.000Z',
    'moy-treasury-v1':JSON.stringify({ledger:tag,positions:[{code:'2330',shares:10,note:fill}]}),
    'moy-study-v2':JSON.stringify(tag==='old'?[0,1]:[0,1,2,3]),
    'moy-treasury-reading-mode':tag==='old'?'both':'professional',
    'moy-screener-watch-v1':JSON.stringify(tag==='old'?['TWSE:0050']:['TWSE:0050','TPEx:6488']),
    'moy-portfolio-lab-v1':lab('模擬 '+tag)
  };
}
const unrelated={'other-app':'other','moy-unrelated':'keep'};
const validators=Object.fromEntries(w.stores.map(k=>[k,()=>true]));
validators[w.key]=x=>w.validateState(JSON.parse(x));
validators['moy-portfolio-lab-v1']=x=>paper.validate(JSON.parse(x));
validators['moy-study-v2']=x=>JSON.parse(x).every(Number.isInteger);
validators['moy-treasury-reading-mode']=x=>['both','professional'].includes(x);
const doc=values=>({version:1,app:'moy-workstation',values});
function setup(oldValues=dataset('old'), quota=Infinity){
  const storage=new FakeStorage(Object.entries({...oldValues,...unrelated}),quota);
  return {storage,before:storage.dump()};
}
// Compare field by field, so a failure names the store that was partly overwritten.
function same(storage, expected){
  const now=storage.dump();
  for(const k of new Set([...Object.keys(expected),...Object.keys(now)]))assert.equal(now[k],expected[k],'field '+k);
}
const backupSize=values=>Object.entries(values).reduce((n,[k,v])=>n+k.length+(v?.length??0),0);

test('the fixture covers every store and every value passes the real validators',()=>{
  for(const tag of ['old','new']){
    const values=dataset(tag);
    assert.deepEqual(Object.keys(values).sort(),[...w.stores].sort());
    for(const k of w.stores)assert.ok(validators[k](values[k]),k);
  }
  assert.ok(!w.stores.includes(s.JOURNAL));
});

test('successful restore replaces every store, leaves other keys and no journal',()=>{
  const {storage}=setup(), next=dataset('new');
  w.restore(storage,doc(next),validators);
  same(storage,{...next,...unrelated});
});

test('not enough space for the journal: nothing is written',()=>{
  const {storage,before}=setup();
  storage.quota=storage.used()+10;
  assert.throws(()=>w.restore(storage,doc(dataset('new')),validators),
    e=>e.state==='unchanged'&&/儲存空間不足/.test(e.message)&&/未變更任何資料/.test(e.message));
  same(storage,before);
});

test('quota runs out while new values are written: every original is put back',()=>{
  const {storage,before}=setup();
  const record=JSON.stringify({version:1,prev:Object.fromEntries(w.stores.map(k=>[k,storage.getItem(k)]))});
  // Room for the journal, but not for the larger new data set.
  storage.quota=storage.used()+s.JOURNAL.length+record.length+50;
  assert.throws(()=>w.restore(storage,doc(dataset('new',400)),validators),
    e=>e.state==='unchanged'&&/儲存空間不足/.test(e.message));
  same(storage,before);
});

test('a write failing midway for any reason: every original is put back',()=>{
  for(let failAt=2;failAt<=w.stores.length+1;failAt++){
    const {storage,before}=setup();
    let journalWritten=false;
    storage.fail=(k,v,n)=>{if(k===s.JOURNAL)journalWritten=true;return journalWritten&&n===failAt;};
    assert.throws(()=>w.restore(storage,doc(dataset('new')),validators),e=>e.state==='unchanged','write '+failAt);
    same(storage,before);
  }
});

test('rollback fails too: originals stay in the journal and the next load puts them back',()=>{
  const {storage,before}=setup();
  let rollback=false;
  // The third new value fails; then every rollback write fails as well.
  storage.fail=(k,v,n)=>{if(n===4){rollback=true;return true;}return rollback;};
  assert.throws(()=>w.restore(storage,doc(dataset('new')),validators),
    e=>e.state==='pending'&&/保護記錄/.test(e.message));
  assert.notEqual(storage.getItem(s.JOURNAL),null);
  const journal=JSON.parse(storage.getItem(s.JOURNAL)).prev;
  for(const k of w.stores)assert.equal(journal[k],before[k],'journal keeps '+k);
  // Still failing on the next load: the page must stop, and the journal must survive.
  assert.equal(s.recover(storage),'failed');
  assert.notEqual(storage.getItem(s.JOURNAL),null);
  assert.throws(()=>w.restore(storage,doc(dataset('new')),validators),e=>e.state==='unchanged'&&/上次還原/.test(e.message));
  // Once writes work again, recovery restores every original and clears the journal.
  storage.fail=null;
  assert.equal(s.recover(storage),'recovered');
  same(storage,before);
  assert.equal(s.recover(storage),'clean');
});

test('tab closed midway with no rollback at all: the next load puts every original back',()=>{
  const {storage,before}=setup(), next=dataset('new');
  // State left by a crash: journal written, old stores removed, only some new values written.
  storage.setItem(s.JOURNAL,JSON.stringify({version:1,prev:Object.fromEntries(w.stores.map(k=>[k,before[k]]))}));
  for(const k of w.stores)storage.removeItem(k);
  for(const k of w.stores.slice(0,3))storage.setItem(k,next[k]);
  assert.equal(s.recover(storage),'recovered');
  same(storage,before);
});

test('final size fits but a naive in-place order would overflow: restore succeeds',()=>{
  const oldValues=dataset('old');
  oldValues['moy-treasury-v1']=JSON.stringify({ledger:'old',note:'a'.repeat(3000)});
  const next=dataset('new');
  next[w.key]=workstation('b'.repeat(3000));
  const {storage}=setup(oldValues);
  const record=JSON.stringify({version:1,prev:Object.fromEntries(w.stores.filter(k=>oldValues[k]!==next[k]).map(k=>[k,oldValues[k]]))});
  const finalUse=backupSize(next)+backupSize(unrelated);
  // In key order the 3,000-character journal entry lands first while the old 3,000-character ledger is still stored.
  const naivePeak=backupSize(unrelated)+backupSize({...oldValues,[w.key]:next[w.key]});
  storage.quota=finalUse+s.JOURNAL.length+record.length;
  assert.ok(naivePeak+s.JOURNAL.length+record.length>storage.quota);
  w.restore(storage,doc(next),validators);
  same(storage,{...next,...unrelated});
});

test('final size fits but the journal does not: refused with nothing written',()=>{
  const oldValues=dataset('old');
  oldValues['moy-treasury-v1']=JSON.stringify({ledger:'old',note:'a'.repeat(3000)});
  const next=dataset('new');
  next[w.key]=workstation('b'.repeat(3000));
  const {storage,before}=setup(oldValues);
  storage.quota=backupSize(next)+backupSize(unrelated)+100;
  assert.ok(backupSize(next)+backupSize(unrelated)<=storage.quota);
  assert.throws(()=>w.restore(storage,doc(next),validators),e=>e.state==='unchanged'&&/KB/.test(e.message));
  same(storage,before);
});

test('unchanged stores are not rewritten or journaled',()=>{
  const {storage}=setup(), next={...dataset('old'),'moy-treasury-reading-mode':'professional'};
  const seen=[];storage.fail=k=>{seen.push(k);return false;};
  w.restore(storage,doc(next),validators);
  assert.deepEqual(seen,[s.JOURNAL,'moy-treasury-reading-mode']);
  same(storage,{...next,...unrelated});
});

test('older backups stay compatible: missing stores as null and a backup made by the previous version',()=>{
  const old={...dataset('old'),'moy-workstation-v1':null,'moy-portfolio-lab-v1':null,'moy-workstation-backup-at':null};
  const made=w.backup(new FakeStorage(Object.entries(old).filter(([,v])=>v!==null)));
  assert.deepEqual(Object.keys(made.values).sort(),[...w.stores].sort());
  const {storage}=setup(dataset('new'));
  w.restore(storage,made,validators);
  same(storage,{...Object.fromEntries(Object.entries(old).filter(([,v])=>v!==null)),...unrelated});
});

test('invalid backups are refused before any write',()=>{
  const {storage,before}=setup();
  storage.fail=()=>assert.fail('no write may happen');
  const bad=dataset('new');bad[w.key]='{}';
  assert.throws(()=>w.restore(storage,doc(bad),validators),/工作站資料格式無法驗證/);
  assert.throws(()=>w.restore(storage,doc({...dataset('new'),[s.JOURNAL]:'x'}),validators),/完整備份格式不符/);
  same(storage,before);
});

test('a damaged journal is never applied and keeps the page stopped',()=>{
  const {storage,before}=setup();
  storage.setItem(s.JOURNAL,'{"version":2}');
  assert.equal(s.recover(storage),'failed');
  same(storage,{...before,[s.JOURNAL]:'{"version":2}'});
});

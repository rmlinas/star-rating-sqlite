import assert from 'node:assert/strict';
import test from 'node:test';
import {RatingService} from '../src/server/rating-service.js';
import {StarRatingElement} from '../src/widget/star-rating.js';
import {HMAC_SECRET, ADMIN_TOKEN, votePayload, startApp, request} from './helpers.js';

test('replay returns current aggregate and current user vote without mutation', t => {
  const service = new RatingService({dbPath: ':memory:', hmacSecret: HMAC_SECRET});
  t.after(() => service.close());
  const a = votePayload({vote:5});
  service.submit(a);
  service.submit(votePayload({voterId:'independent-voter-B',submissionId:'independent-submit-B',vote:1}));
  service.submit({...a,submissionId:'updated-submit-A',vote:3});
  const replay = service.submit(a);
  assert.equal(replay.status,201);
  assert.equal(replay.response.replayed,true);
  assert.equal(replay.response.count,2);
  assert.equal(replay.response.average,2);
  assert.equal(replay.response.vote,3);
  assert.deepEqual(service.getAggregate(a.itemId),{itemId:a.itemId,count:2,average:2});
});

test('admin deletion prevents old retry and new vote from recreating an item', async t => {
  const {app,baseUrl,close}=await startApp();t.after(close);
  const a=votePayload({itemId:'deleted-item'});
  assert.equal((await request(baseUrl,'/api/v1/ratings',{method:'POST',json:a})).status,201);
  assert.equal((await request(baseUrl,'/api/v1/admin/ratings/deleted-item',{method:'DELETE',headers:{Authorization:'Bearer '+ADMIN_TOKEN}})).status,204);
  for(const payload of [a,{...a,submissionId:'new-submission-after-delete'}]){
    const response=await request(baseUrl,'/api/v1/ratings',{method:'POST',json:payload});
    assert.equal(response.status,410);assert.equal(response.data.error.code,'item_deleted');
  }
  assert.equal(app.service.getAggregate(a.itemId).count,0);
  assert.equal(app.service.store.db.prepare('select count(*) as n from votes').get().n,0);
  assert.equal(app.service.store.db.prepare('select count(*) as n from submissions').get().n,0);
  assert.equal(app.service.store.db.prepare('select count(*) as n from deleted_items').get().n,1);
});

test('item and individual record capacity are atomic and retries work at capacity',t=>{
  let now=1000;
  const s=new RatingService({dbPath:':memory:',hmacSecret:HMAC_SECRET,maxItems:2,maxRetainedRecords:4,retentionMs:1000,now:()=>now});t.after(()=>s.close());
  const a=votePayload({itemId:'one'}), b=votePayload({itemId:'two'});
  s.submit(a);s.submit(b);
  assert.equal(s.submit(a).response.replayed,true);
  assert.throws(()=>s.submit(votePayload({itemId:'three'})), e=>e.status===409&&e.code==='item_capacity');
  assert.throws(()=>s.submit({...a,submissionId:'second-active-intent',vote:2}),e=>e.status===503&&e.code==='record_capacity');
  assert.equal(s.getAggregate('one').average,5);
  now+=1001;
  s.submit({...a,submissionId:'after-purge-expiry'});
  assert.equal(s.getAggregate('one').count,2);
  s.deleteItem('two');
  assert.throws(()=>s.submit(votePayload({itemId:'three'})),e=>e.code==='item_capacity');
  assert.throws(()=>s.submit(b),e=>e.code==='item_deleted');
  assert.equal(s.store.db.prepare('select (select count(*) from votes)+(select count(*) from submissions) as n').get().n<=4,true);
});

test('allowed CORS responses expose Retry-After and replay headers',async t=>{
  const {baseUrl,close}=await startApp({allowedOrigins:['https://example.test'],rateLimits:{voteIdentity:{limit:1,windowMs:600000}}});t.after(close);
  const params={method:'POST',json:votePayload(),headers:{Origin:'https://example.test'}};
  const first=await request(baseUrl,'/api/v1/ratings',params);
  assert.match(first.headers.get('access-control-expose-headers'),/Idempotency-Replayed/i);
  const limited=await request(baseUrl,'/api/v1/ratings',params);
  assert.equal(limited.status,429);
  assert.match(limited.headers.get('access-control-expose-headers'),/Retry-After/i);
  assert.ok(Number(limited.headers.get('retry-after'))>0);
});

function fakeWidget(t) {
  const originalFetch=globalThis.fetch;
  const el=new StarRatingElement();
  Object.defineProperties(el,{apiUrl:{value:'https://synthetic.example.test/api/v1/ratings'},itemId:{value:'synthetic-item'},readOnly:{value:false},identityStorage:{value:'memory'},identityTtlMs:{value:3600000}});
  let identity=null;el.setMessage=()=>{};el.render=()=>{};el.dispatchEvent=()=>{};el.readIdentity=()=>identity;el.writeIdentity=x=>{identity=x;};
  el.submit={};
  t.after(()=>{globalThis.fetch=originalFetch;el.disconnectedCallback();});
  return {el,getIdentity:()=>identity};
}
test('in-flight initial GET cannot race a POST',async t=>{
  const {el}=fakeWidget(t);
  let releaseGet,posts=0;
  globalThis.fetch=async (url, opts={})=>opts.method==='POST'?(posts++,new Response(JSON.stringify({itemId:'synthetic-item',count:1,average:4,vote:4,changed:true,replayed:false}))):await new Promise(resolve=>{releaseGet=()=>resolve(new Response(JSON.stringify({itemId:'synthetic-item',count:0,average:null})))});
  const pendingLoad=el.load();el.selected=4;await el.submitRating();
  assert.equal(posts,0);
  releaseGet();await pendingLoad;
  el.selected=4;await el.submitRating();
  assert.equal(posts,1);assert.equal(el.aggregate.count,1);
});

test('long Retry-After is not shortened; pending identity survives manual retry',async t=>{
  const {el,getIdentity}=fakeWidget(t);
  let posts=0;
  globalThis.fetch=async()=>{posts++;return new Response(JSON.stringify({error:{code:'rate_limited',message:'Wait'}}),{status:429,headers:{'Retry-After':'600'}})};
  el.selected=4;await el.submitRating();
  assert.equal(posts,1);const pending=getIdentity().pending.submissionId;
  assert.ok(getIdentity().retryNotBefore>Date.now()+590000);
  await el.submitRating(el.pending);
  assert.equal(posts,1);assert.equal(getIdentity().pending.submissionId,pending);
});

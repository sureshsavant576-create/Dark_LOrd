const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const root=path.join(__dirname,'..');

async function startServer(dbPath,extraEnv={}){
  const port=35000+Math.floor(Math.random()*20000);
  const child=spawn(process.execPath,['server/index.js'],{cwd:root,env:{...process.env,PORT:String(port),LABLINK_DB_PATH:dbPath,OPENAI_API_KEY:'',GEMINI_API_KEY:'',TZ:'Asia/Kolkata',...extraEnv},stdio:['ignore','ignore','pipe']});
  let stderr='';child.stderr.on('data',d=>{stderr+=d;});
  const base=`http://127.0.0.1:${port}`;
  let healthy=false;for(let i=0;i<80;i++){try{const r=await fetch(base+'/api/health');if(r.ok){healthy=true;break;}}catch{}await new Promise(r=>setTimeout(r,100));}if(!healthy)throw new Error('server did not start: '+stderr);
  return {child,base};
}
const stop=async child=>{child.kill();await new Promise(r=>child.once('exit',r));};
function client(base){
  let cookie='';
  const req=async(method,p,b,headers={})=>{
    const r=await fetch(base+p,{method,headers:{'content-type':'application/json',...(cookie?{cookie}:{}),...headers},body:b===undefined?undefined:JSON.stringify(b)});
    let data=null;try{data=await r.json();}catch{}
    const setCookie=r.headers.get('set-cookie');
    if(setCookie)cookie=setCookie.split(';',1)[0];
    return {status:r.status,data,headers:r.headers};
  };
  return {req,get cookie(){return cookie;},set cookie(v){cookie=v;}};
}
// Server runs in Asia/Kolkata; format wall-clock times in that zone.
const fmtLocal=d=>{const parts=Object.fromEntries(new Intl.DateTimeFormat('en-GB',{timeZone:'Asia/Kolkata',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(d).map(x=>[x.type,x.value]));return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;};
const tomorrow=(h,m=0)=>{const d=new Date(Date.now()+86400000);d.setHours(h,m,0,0);return fmtLocal(d);};

test('real auth, demo labelling, and backend edge cases (Asia/Kolkata)',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lablink-hardening-'));
  const dbPath=path.join(dir,'test.sqlite');
  let {child,base}=await startServer(dbPath);
  t.after(async()=>{try{child.kill();}catch{}fs.rmSync(dir,{recursive:true,force:true});});
  const anon=client(base);

  // Bootstrap labels demo personas and never leaks password hashes.
  const boot=await anon.req('GET','/api/bootstrap');
  assert.equal(boot.status,200);assert.equal(boot.data.demoMode,true);
  assert.ok(boot.data.users.length>=10&&boot.data.users.every(u=>u.is_demo&&u.email.endsWith('@demo.lablink.local')));
  assert.ok(!JSON.stringify(boot.data).includes('password_hash'));
  const anonCatalog=await anon.req('GET','/api/equipment');
  assert.ok(anonCatalog.data.every(e=>e.qr_code===undefined),'anonymous catalog hides QR codes');

  // Registration forces student role; duplicate/weak rejected.
  const reg=client(base);
  assert.equal((await reg.req('POST','/api/auth/register',{name:'Test Student',email:'test@example.edu',password:'short'})).status,400);
  const created=await reg.req('POST','/api/auth/register',{name:'Test Student',email:'Test@Example.edu',password:'a-strong-password',role:'admin',studyYear:2});
  assert.equal(created.status,201,JSON.stringify(created.data));
  assert.equal(created.data.user.role,'student','self-registration cannot grant staff role');
  assert.equal(created.data.demo,false);
  assert.equal((await client(base).req('POST','/api/auth/register',{name:'Other',email:'test@example.edu',password:'a-strong-password'})).status,409);
  const me=await reg.req('GET','/api/auth/me');
  assert.equal(me.data.auth,'password');assert.equal(me.data.user.email,'test@example.edu');

  // Wrong password is a generic 401; demo seed account has real password login.
  assert.equal((await client(base).req('POST','/api/auth/login',{email:'test@example.edu',password:'wrong-password'})).status,401);
  assert.equal((await client(base).req('POST','/api/auth/login',{email:'nobody@example.edu',password:'wrong-password'})).status,401);
  const demoLogin=client(base);
  const dl=await demoLogin.req('POST','/api/auth/login',{email:'aarav@demo.lablink.local',password:'LabLinkDemo2026!'});
  assert.equal(dl.status,200,JSON.stringify(dl.data));assert.equal(dl.data.demo,true,'seed account is labelled demo');
  // Logout revokes the server-side session.
  const savedCookie=demoLogin.cookie;
  assert.equal((await demoLogin.req('POST','/api/auth/logout',{})).status,200);
  demoLogin.cookie=savedCookie;
  assert.equal((await demoLogin.req('GET','/api/auth/me')).status,401,'revoked session cannot be replayed');

  // Demo selector still works locally but is labelled not-authentication.
  const c=client(base);
  const demo=await c.req('POST','/api/demo/session',{userId:1});
  assert.equal(demo.status,200);assert.match(demo.data.authorization,/not authentication/);
  const as=async userId=>{await c.req('POST','/api/demo/session',{userId});};
  const post=(p,b)=>c.req('POST',p,b);

  // CSRF: cross-origin and cross-site fetch metadata are rejected.
  assert.equal((await c.req('POST','/api/projects',{userId:1,name:'CSRF project',description:'description long enough',deadline:tomorrow(0).slice(0,10)},{origin:'https://evil.example'})).status,403);
  assert.equal((await c.req('POST','/api/projects',{userId:1,name:'CSRF project',description:'description long enough',deadline:tomorrow(0).slice(0,10)},{'sec-fetch-site':'cross-site'})).status,403);

  // Invalid dates and slots.
  assert.equal((await post('/api/projects',{userId:1,name:'Bad date',description:'description long enough',deadline:'2027-02-30'})).status,400);
  assert.equal((await c.req('GET','/api/equipment/slots?equipmentId=1&date=2027-02-30')).status,400);
  assert.equal((await post('/api/planner/analyze',{userId:1,description:'Build an autonomous agricultural robot with sensor irrigation and wireless control.',deadline:'2027-02-30'})).status,400);
  const slot={startAt:tomorrow(10),endAt:tomorrow(11)};
  assert.equal((await post('/api/bookings',{userId:1,projectId:1,equipmentId:1,startAt:slot.endAt,endAt:slot.startAt,purpose:'greenhouse sensor prototype'})).status,400,'end before start');
  assert.equal((await post('/api/bookings',{userId:1,projectId:1,equipmentId:1,startAt:tomorrow(9),endAt:tomorrow(18),purpose:'greenhouse sensor prototype'})).status,400,'over 8 hours');
  const far=new Date(Date.now()+60*86400000);far.setHours(10,0,0,0);
  const farEnd=new Date(far.getTime()+3600000);
  assert.equal((await post('/api/bookings',{userId:1,projectId:1,equipmentId:1,startAt:fmtLocal(far),endAt:fmtLocal(farEnd),purpose:'greenhouse sensor prototype'})).status,409,'after project deadline');

  // Timezone capacity: CNC has 1 unit; once approved, a second request for
  // the same local slot must conflict even though stored instants are UTC.
  await as(1);
  const cnc=await post('/api/bookings',{userId:1,projectId:1,equipmentId:7,...slot,purpose:'CNC prototype work session'});
  assert.equal(cnc.status,201,JSON.stringify(cnc.data));
  await as(5);
  assert.equal((await post(`/api/bookings/${cnc.data.id}/approve`,{reviewerId:5,note:'ok'})).status,200);
  await as(2);
  assert.equal((await post('/api/bookings',{userId:2,projectId:2,equipmentId:7,...slot,purpose:'CNC rover chassis milling'})).status,409,'double booking same equipment/time blocked');
  // Faculty cannot create student bookings.
  await as(5);
  assert.equal((await post('/api/bookings',{userId:5,projectId:1,equipmentId:1,...slot,purpose:'faculty booking attempt here'})).status,403);

  // QR: impersonation, early collection, wrong code on collect and return.
  await as(1);
  const soonStart=new Date(Date.now()+10*60000),soonEnd=new Date(Date.now()+70*60000);
  const move=await post('/api/bookings',{userId:1,projectId:1,equipmentId:1,startAt:fmtLocal(soonStart),endAt:fmtLocal(soonEnd),purpose:'greenhouse sensor prototype'});
  assert.equal(move.status,201,JSON.stringify(move.data));
  await as(5);await post(`/api/bookings/${move.data.id}/approve`,{reviewerId:5,note:'ok'});
  await as(2);
  assert.equal((await post('/api/equipment/scan',{userId:1,bookingId:move.data.id,action:'collect',qrCode:'LABLINK-EQ-000001',scanMethod:'simulated'})).status,403,'another student cannot collect');
  await as(1);
  assert.equal((await post('/api/equipment/scan',{userId:1,bookingId:cnc.data.id,action:'collect',qrCode:'LABLINK-EQ-000007',scanMethod:'simulated'})).status,409,'collection before window (or supervision) blocked');
  assert.equal((await post('/api/equipment/scan',{userId:1,bookingId:move.data.id,action:'collect',qrCode:'LABLINK-EQ-000002',scanMethod:'simulated'})).status,403,'wrong QR on collect');
  assert.equal((await post('/api/equipment/scan',{userId:1,bookingId:move.data.id,action:'collect',qrCode:'LABLINK-EQ-000001',scanMethod:'simulated'})).status,200);
  assert.equal((await post('/api/equipment/scan',{userId:1,bookingId:move.data.id,action:'return',qrCode:'LABLINK-EQ-000002',scanMethod:'simulated'})).status,403,'wrong QR on return');
  assert.equal((await post('/api/equipment/scan',{userId:1,bookingId:move.data.id,action:'return',qrCode:'LABLINK-EQ-000001',scanMethod:'simulated'})).status,200);
  assert.equal((await post('/api/equipment/scan',{userId:1,bookingId:move.data.id,action:'return',qrCode:'LABLINK-EQ-000001',scanMethod:'simulated'})).status,409,'double return blocked');

  // Damage report blocks reservations, repeats do not 500, photo is private.
  await as(1);
  const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j3ioAAAAASUVORK5CYII=';
  assert.equal((await post('/api/equipment/condition-reports',{userId:1,equipmentId:3,reportType:'damage',description:'Cracked casing observed on bench',photoData:png})).status,201);
  assert.equal((await post('/api/equipment/condition-reports',{userId:1,equipmentId:3,reportType:'damage',description:'Cracked casing observed on bench',photoData:png})).status,201,'repeat report in same second');
  assert.equal((await post('/api/bookings',{userId:1,projectId:1,equipmentId:3,startAt:tomorrow(12),endAt:tomorrow(13),purpose:'greenhouse sensor prototype'})).status,409,'damage/maintenance blocks reservation');
  await as(2);
  const histStudent=await c.req('GET','/api/equipment/3/condition');
  assert.ok(histStudent.data.reports.every(r=>r.photo_data===null),'other students do not see report photos');
  await as(9);
  const histTech=await c.req('GET','/api/equipment/3/condition');
  assert.ok(histTech.data.reports.some(r=>r.photo_data===png),'technician sees report photo');
  assert.equal((await post('/api/equipment/3/condition',{actorId:9,conditionStatus:'available',note:'Repaired and inspected OK'})).status,200);
  await as(1);
  assert.equal((await post('/api/bookings',{userId:1,projectId:1,equipmentId:3,startAt:tomorrow(12),endAt:tomorrow(13),purpose:'greenhouse sensor prototype'})).status,201,'cleared equipment bookable again');

  // Equipment PATCH validation.
  await as(9);
  assert.equal((await c.req('PATCH','/api/equipment/1',{actorId:9,total_units:true})).status,400);
  assert.equal((await c.req('PATCH','/api/equipment/7',{actorId:9,total_units:0})).status,400);

  // Waitlist promotion offers every freed unit (2 units, 2 waiters).
  assert.equal((await c.req('PATCH','/api/equipment/1',{actorId:9,total_units:2})).status,200);
  const wSlot={startAt:tomorrow(14),endAt:tomorrow(15)};
  const holders=[];
  for(const uid of [1,2]){
    await as(uid);
    const b=await post('/api/bookings',{userId:uid,projectId:uid,equipmentId:1,...wSlot,purpose:'greenhouse sensor prototype work'});
    assert.equal(b.status,201,JSON.stringify(b.data));holders.push(b.data.id);
    await as(5);assert.equal((await post(`/api/bookings/${b.data.id}/approve`,{reviewerId:5,note:'ok'})).status,200);
  }
  for(const uid of [3,4]){
    await as(uid);
    const w=await post('/api/waitlist',{userId:uid,projectId:uid,equipmentId:1,preferredStart:wSlot.startAt,preferredEnd:wSlot.endAt,purpose:'Need this slot for my project work'});
    assert.equal(w.status,201,JSON.stringify(w.data));
  }
  for(const [i,uid] of [1,2].entries()){
    await as(uid);
    assert.equal((await post(`/api/bookings/${holders[i]}/cancel`,{userId:uid})).status,200);
  }
  let offered=0;
  for(const uid of [3,4]){await as(uid);const rows=await c.req('GET',`/api/waitlist?userId=${uid}`);offered+=rows.data.filter(w=>w.status==='offered').length;}
  assert.equal(offered,2,'both freed units are offered to waiters');

  // AI honesty without a provider key.
  await as(1);
  const search=await post('/api/assistant/search',{query:'iot sensor'});
  assert.match(search.data.mode,/not AI/);assert.equal(search.data.aiConfigured,false);
  const chat=await post('/api/assistant/chat',{userId:1,question:'Which equipment do I need?'});
  assert.match(chat.data.mode,/AI unavailable/);

  // Persistence + production demo gate: restart on same DB, demo off.
  await stop(child);
  ({child,base}=await startServer(dbPath,{NODE_ENV:'production'}));
  const prod=client(base);
  assert.equal((await prod.req('POST','/api/demo/session',{userId:7})).status,403,'demo personas disabled in production');
  const prodBoot=await prod.req('GET','/api/bootstrap');
  assert.equal(prodBoot.data.demoMode,false);assert.deepEqual(prodBoot.data.users,[]);
  const login=await prod.req('POST','/api/auth/login',{email:'test@example.edu',password:'a-strong-password'});
  assert.equal(login.status,200,'registered account persists across restart');
  assert.equal((await prod.req('POST','/api/auth/change-password',{currentPassword:'a-strong-password',newPassword:'a-new-strong-password'})).status,200);
  assert.equal((await client(base).req('POST','/api/auth/login',{email:'test@example.edu',password:'a-strong-password'})).status,401,'old password no longer works');
  assert.equal((await client(base).req('POST','/api/auth/login',{email:'test@example.edu',password:'a-new-strong-password'})).status,200);
  await stop(child);
});

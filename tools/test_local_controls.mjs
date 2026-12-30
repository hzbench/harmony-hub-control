import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
const source=fs.readFileSync(new URL('../payload/www/go.js',import.meta.url),'utf8');
new vm.Script(source);
const cut=(text,from,to)=>{const a=text.indexOf(from),b=text.indexOf(to,a);assert.ok(a>=0&&b>a,from);return text.slice(a,b);};
const code=cut(source,'async function tap(','// --- end command sending ---');
// The page's real api() and operation(), so a scenario meets the errors it really throws.
const apiCode=cut(source,'const TIMEOUT_MESSAGE','async function loadDevices(');
// The whole page without its start-up (that needs a #content element). The test's own versions of its functions can be
// put in place, and `nodes` holds the elements it asked for by ID.
function loadPage({state={},hash='',stored={},...replace}={}) {
  const nodes={},store=new Map(Object.entries(stored)),notices=[],listeners={};
  const node=id=>({id,dataset:{},value:'',textContent:'',innerHTML:'',hidden:false,disabled:false,isConnected:true,classList:{add(){},remove(){}},setAttribute(){},removeAttribute(){},focus(){},querySelector:()=>null,querySelectorAll:()=>[]});
  const context=vm.createContext({document:{getElementById:id=>id==='content'&&!context.started?null:nodes[id]||=node(id),body:{dataset:{}},hidden:false,addEventListener(){}},window:{addEventListener(){},scrollTo(){}},location:{hash},
    history:{replaceState(s,t,url){context.location.hash=url;},pushState(s,t,url){context.location.hash=url;},back(){}},localStorage:{getItem:key=>store.get(key)??null,setItem:(key,value)=>store.set(key,value)},
    confirm:()=>true,setTimeout:()=>0,clearTimeout(){},setInterval:()=>0,clearInterval(){},AbortController,AbortSignal,TextEncoder,structuredClone,fetch:async()=>{throw Error('no network in this test');}});
  vm.runInContext(source.replace('const state =','var state ='),context);context.started=true;
  Object.assign(context.state,{online:true,session:{role:'owner',csrf:'t'},config:{activities:[]}},state);
  Object.assign(context,{notice:(text,error)=>notices.push({text,error:!!error})},replace);
  return Object.assign(context,{nodes,store,notices});
}
// What a screen gets to draw in.
const screen=(...params)=>({params,content:{innerHTML:'',querySelector:()=>null,querySelectorAll:()=>[]},actions:{innerHTML:''},setTitle(text){this.title=text;}});
const target=(selector,node={})=>({dataset:{},value:'',textContent:'',...node,closest(sel){return sel===selector?this:null;}});
const plain=value=>JSON.parse(JSON.stringify(value));
// window.harmonyHardwareVolume() chains a .then()/.catch()/.finally() onto
// its api() call rather than being itself async/awaited, so tests that
// drive it need to drain enough queued microtasks for that whole chain to
// settle before asserting on its side effects.
async function flushMicrotasks(){for(let i=0;i<20;i++)await Promise.resolve();}
// The page runs against a stand-in hub that answers as local_api.h does: a keepalive returns the operation while it is
// unfinished and 409 after that; cancel always returns the operation as it was. `latency` delays every keepalive's reply.
function setup({delayQueue=false,latency=0}={}){
  let now=0, sequence=0, failRenew=false, queue, waiting=0;
  const hub={state:'running',result:undefined,terminalReply:false,reply:null,mostWaiting:0,renewedAt:[]};
  const notices=[], timers=new Map(), calls=[], handlers={}, globals={}, state={session:{csrf:'t'},online:true,hold:null,devices:[{id:'tv',transport:'ir'}]};
  const button={dataset:{device:'tv',command:'VolumeUp'},classList:{add(){},remove(){}},setAttribute(){},setPointerCapture(){},
    getBoundingClientRect:()=>({left:0,top:0,right:60,bottom:60}),addEventListener:(name,fn)=>handlers[name]=fn};
  const schedule=(fn,ms,repeat=false)=>{timers.set(++sequence,{fn,at:now+ms,ms,repeat});return sequence;};
  const surface={hidden:false,addEventListener:(name,fn)=>globals[name]=fn};
  const done=()=>['completed','failed','cancelled'].includes(hub.state);
  const answer=(status,body)=>({ok:status<400,status,json:async()=>typeof body==='string'?vm.runInContext(`JSON.parse(${JSON.stringify(body)})`,context):structuredClone(body)});
  const offline=()=>vm.runInContext("new TypeError('offline')",context);
  const context=vm.createContext({state,Date:{now:()=>now},AbortController,notice:(text,error)=>notices.push({text,error:!!error}),ensureOnline:async()=>state.online,OFFLINE_NOTICE:'offline',root:{querySelectorAll:()=>[button]},window:surface,document:surface,
    setTimeout:(fn,ms)=>schedule(fn,ms),clearTimeout:id=>timers.delete(id),
    setInterval:(fn,ms)=>schedule(fn,ms,true),clearInterval:id=>timers.delete(id),
    fetch:async(url,options)=>{
      const path=url.replace('/api/v1/',''), body=options.body?JSON.parse(options.body):undefined;
      calls.push({path,at:now,...body});
      if(path==='commands/send'){
        if(body.mode==='hold'&&delayQueue)await new Promise(resolve=>queue=resolve);
        return answer(202,{id:'operation-1',state:'queued'});
      }
      if(body?.action==='keepalive'){
        hub.mostWaiting=Math.max(hub.mostWaiting,++waiting);
        try {
          if(latency)await new Promise(resolve=>schedule(resolve,latency));
          if(failRenew)throw offline();
          if(hub.reply)return answer(...hub.reply);
          if(done()&&!hub.terminalReply)return answer(409,{ok:false,error:'Operation is already stopped or action is invalid.'});
          hub.renewedAt.push(now);
        } finally {waiting--;}
      }
      return answer(200,{id:'operation-1',state:hub.state,result:hub.result});
    }});
  // connection() as the page has it, less the drawing.
  vm.runInContext(`const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
    function connection(online){state.online=online;}`+apiCode+code+'\nbindCommands(root);',context);
  const flush=async()=>{for(let i=0;i<60;i++)await Promise.resolve();};
  async function advance(ms){
    const end=now+ms;
    while(true){
      const due=[...timers].filter(([,t])=>t.at<=end).sort((a,b)=>a[1].at-b[1].at)[0];
      if(!due)break;
      const [id,t]=due;now=t.at;
      if(t.repeat)t.at+=t.ms;else timers.delete(id);
      t.fn();await flush();
    }
    now=end;await flush();
  }
  function event(type,props={}){handlers[type]?.({button:0,pointerId:1,key:'Enter',repeat:false,clientX:30,clientY:30,preventDefault(){},...props});}
  return {event,advance,flush,calls,notices,state,timers,surface,hub,
    surfaceEvent:type=>globals[type]?.(),failRenew:()=>failRenew=true,
    // The hub ends the operation; the page finds out from its next request.
    finish:async(error=false)=>{hub.state=error?'failed':'completed';hub.result=error?{ok:false,error:'IR send failed'}:{ok:true};await advance(250);},
    queued:async()=>{queue();await flush();}};
}
{
const name='go.js';
let t=setup();t.event('pointerdown');await t.advance(100);t.event('pointerup');t.event('click');await t.flush();
assert.equal(t.calls.filter(c=>c.path==='commands/send').length,1);
assert.equal(t.calls[0].mode,'tap');
for(const stop of ['pointerup','keyup','pointercancel','lostpointercapture','blur','pointermove']){
  t=setup();t.event(stop==='keyup'?'keydown':'pointerdown');await t.advance(1600);
  assert.equal(t.calls[0].mode,'hold');
  t.event(stop,stop==='pointermove'?{clientX:100}:{});if(stop==='pointerup'||stop==='keyup')t.event('click');await t.flush();
  assert.equal(t.state.hold,null);
  assert.equal(t.calls.filter(c=>c.action==='cancel').length,1);
  assert.equal(t.calls.filter(c=>c.path==='commands/send').length,1,'release must not send an extra tap');
}
// Only IR has a held transmission: holding a Bluetooth or Roku button is one tap on release.
for(const transport of ['bluetooth','roku']){
  t=setup();t.state.devices[0].transport=transport;t.event('pointerdown');await t.advance(1600);t.event('pointerup');t.event('click');await t.flush();
  assert.deepEqual(t.calls.filter(c=>c.path==='commands/send').map(c=>[c.mode,c.transport]),[['tap',transport]],transport+' hold sends a single tap');
  assert.equal(t.state.hold,null);
}
{
  // A press that works says nothing; a stale message is cleared, and failures still show.
  t=setup();t.event('pointerdown');await t.advance(100);t.event('pointerup');t.event('click');await t.flush();await t.finish();
  assert.deepEqual(t.notices.filter(n=>n.text),[],'a tap that completes shows no message');
  t=setup();t.event('pointerdown');await t.advance(1600);t.event('pointerup');t.event('click');await t.flush();await t.finish();
  assert.deepEqual(t.notices.filter(n=>n.text),[],'a hold that completes shows no message');
}
console.log('New remote ('+name+'): touch, keyboard, long-hold release, pointer cancellation and synthetic-click suppression passed');

for(const stop of ['blur','pagehide','visibilitychange']){
  t=setup();t.event('pointerdown');await t.advance(550);
  assert.equal(t.calls.filter(c=>c.action==='keepalive').length,1);
  t.surface.hidden=true;t.surfaceEvent(stop);await t.advance(1000);
  assert.equal(t.calls.filter(c=>c.action==='cancel').length,1,stop);
  assert.equal(t.timers.size,0);
}
t=setup({delayQueue:true});t.event('pointerdown');await t.advance(300);t.event('pointerup');await t.queued();
assert.equal(t.calls.filter(c=>c.action==='cancel').length,1);
assert.equal(t.calls.filter(c=>c.mode==='tap').length,0);
assert.equal(t.timers.size,0);
t=setup();t.event('pointerdown');await t.advance(300);t.failRenew();await t.advance(250);
assert.equal(t.state.hold,null);assert.equal(t.calls.filter(c=>c.action==='cancel').length,1);
assert.equal(t.timers.size,0);
for(const error of [false,true]){
  t=setup();t.event('pointerdown');await t.advance(300);await t.finish(error);t.event('pointerup');await t.flush();
  assert.equal(t.state.hold,null);assert.equal(t.timers.size,0);
  assert.equal(t.calls.filter(c=>c.mode==='tap').length,0);
}
t=setup();t.state.online=false;t.event('pointerdown');await t.advance(1000);t.event('pointerup');await t.flush();
assert.equal(t.calls.length,0);
t=setup();t.event('pointerdown');t.event('pointermove',{clientX:100});await t.advance(1000);
assert.equal(t.calls.length,0);
const renewals=t=>t.calls.filter(c=>c.action==='keepalive'), cancels=t=>t.calls.filter(c=>c.action==='cancel'), reads=t=>t.calls.filter(c=>c.path.startsWith('operations?'));
const lastNotice=t=>t.notices.filter(n=>n.text).at(-1), stoppedNotice=undefined;   // an ordinary end says nothing
const FAILED={text:'IR send failed',error:true};
const held=async options=>{const t=setup(options);t.event('pointerdown');await t.advance(300);return t;};
// A hold sends keepalives and nothing else.
t=await held();await t.advance(5000);
assert.equal(renewals(t).length,20);assert.equal(reads(t).length,0,'no separate polling during a hold');assert.equal(t.calls.length,21);
t.event('pointerup');await t.flush();assert.deepEqual(lastNotice(t),stoppedNotice);assert.equal(cancels(t).length,1);
// The hub ends the hold: the next keepalive gets 409, and one read says how it ended.
for(const [state,expected] of [['completed',stoppedNotice],['cancelled',stoppedNotice],['failed',FAILED]]){
  for(const terminalReply of [false,true]){
    t=await held();await t.advance(1000);
    Object.assign(t.hub,{state,terminalReply,result:state==='failed'?{ok:false,error:'IR send failed'}:undefined});
    await t.advance(250);
    assert.equal(t.state.hold,null,state+' ends the hold');assert.deepEqual(lastNotice(t),expected,state);
    assert.equal(reads(t).length,terminalReply?0:1);assert.equal(cancels(t).length,0,'nothing is left to cancel');
    const count=t.calls.length;t.event('pointerup');t.event('click');await t.advance(3000);
    assert.equal(t.calls.length,count,'nothing is sent after the end');assert.equal(t.timers.size,0);
  }
}
// A send that failed just before the release is still reported, from the cancel's reply.
t=await held();Object.assign(t.hub,{state:'failed',result:{ok:false,error:'IR send failed'}});t.event('pointerup');await t.flush();
assert.deepEqual(lastNotice(t),FAILED);assert.equal(cancels(t).length,1);
// A slow hub: few keepalives wait, and it still handles one within every 1.2 s.
for(const [latency,most] of [[200,1],[400,1],[700,1],[1000,2],[2000,3],[3000,4]]){
  t=await held({latency});await t.advance(12000);
  assert.ok(t.state.hold,latency+' ms: still held');assert.ok(t.hub.mostWaiting<=most,`${latency} ms: ${t.hub.mostWaiting} waiting`);
  assert.ok(t.hub.renewedAt.length>8);
  t.hub.renewedAt.slice(1).forEach((at,i)=>assert.ok(at-t.hub.renewedAt[i]<=1200,`${latency} ms: lease renewed`));
}
// Late answers to the last hold's keepalives leave the next hold alone.
t=await held({latency:1000});await t.advance(600);t.event('pointerup');await t.flush();
t.event('pointerdown');await t.advance(300);const next=t.state.hold;t.hub.reply=[409,{ok:false,error:'late'}];
await t.advance(600);t.hub.reply=null;await t.advance(500);
assert.equal(t.state.hold,next);assert.equal(cancels(t).length,1);assert.ok(!t.notices.some(n=>n.error));
// Any other refusal, or no answer, ends the hold with its reason. Nothing is sent again.
t=await held();t.hub.reply=[503,'Hub is busy. Try again.\n'];await t.advance(3000);
assert.equal(t.state.hold,null);assert.equal(renewals(t).length,1);assert.equal(cancels(t).length,1);
assert.deepEqual(lastNotice(t),{text:'The hub is busy. Try again.',error:true});
t=await held();t.failRenew();await t.advance(3000);
assert.equal(renewals(t).length,1);assert.equal(cancels(t).length,1);assert.equal(lastNotice(t).error,true);assert.equal(t.timers.size,0);
// An operation the hub never finishes is cancelled after 45 s, as it was by operation().
t=await held();await t.advance(46000);
assert.equal(t.state.hold,null);assert.equal(cancels(t).length,1);assert.deepEqual(lastNotice(t),{text:'Operation timed out and was cancelled.',error:true});
assert.equal(t.calls.filter(c=>c.path==='commands/send').length,1);
console.log(name+': keepalives alone follow a hold, and a slow hub is not flooded');
console.log(name+': hold renewal failure, queued-release race, hidden pages, completion/failure and offline controls passed');
}

const remote=loadPage({state:{devices:[{id:'tv',commands:[{name:'VolumeUp'}]}]}});
// The part of a device remote above its All commands list, where the controls are; and the button of one command.
const controlsOf=()=>vm.runInContext('deviceRemoteHtml(state.devices[0])',remote).split('All commands')[0];
const buttonOf=slot=>vm.runInContext(`JSON.stringify(assignedCommand(state.devices[0],'${slot}').command||'')`,remote).slice(1,-1);
assert.match(vm.runInContext('deviceRemoteHtml(state.devices[0])',remote),/data-command="VolumeUp" data-device="tv"/);
assert.equal(buttonOf('volumeup'),'VolumeUp');assert.equal(buttonOf('ok'),'');
console.log('Remote buttons resolve commands via device aliases and hide unmatched controls');

// resolveCell() turns a stored {deviceId,command} cell back into a button, and is what the volume keys use below.
assert.equal(vm.runInContext("resolveCell({deviceId:'tv',command:'VolumeUp'}).device.id",remote),'tv');
assert.equal(vm.runInContext("resolveCell({deviceId:'tv',command:'VolumeUp'}).command.name",remote),'VolumeUp');
assert.equal(vm.runInContext("resolveCell({deviceId:'missing',command:'VolumeUp'})",remote),null);
assert.equal(vm.runInContext("resolveCell({deviceId:'tv',command:'Missing'})",remote),null);
console.log('resolveCell() resolves a screen cell to its live device/command and rejects stale references');

// The hardware volume keys: what one press sends.
const pressVolume=async(direction,options)=>{
  const sent=[],page=loadPage({...options,api:async(path,body)=>{if(path.startsWith('operations?'))return {state:'completed'};sent.push({path,...body});return {id:'op-1'};}});
  page.window.harmonyHardwareVolume(direction);await flushMicrotasks();return sent;
};
const watching={stored:{'harmony-activity':'watch'}}, tvWith=(...names)=>[{id:'tv',transport:'ir',commands:names.map(name=>({name}))}];
const volumeState={config:{activities:[{id:'watch',screen:{cells:[{deviceId:'tv',command:'VolumeUp',label:'Volume'},{deviceId:'tv',command:'VolumeDown',label:'Volume'}]}}]},devices:tvWith('VolumeUp','VolumeDown')};
for(const [direction,command] of [['up','VolumeUp'],['down','VolumeDown']])
  assert.deepEqual(await pressVolume(direction,{...watching,state:volumeState}),[{path:'commands/send',deviceId:'tv',command,transport:'ir',mode:'tap'}]);
console.log('Hardware volume keys resolve the right command from an active activity\'s custom screen');

// A saved custom layout that omits the volume slot must suppress the hardware key on that device's remote too.
const suppressed={activities:[],layouts:{tv:[{slot:'ok',command:'Select'}]}}, openTv={hash:'#/device/tv'};
assert.equal((await pressVolume('up',{...openTv,state:{config:suppressed,devices:tvWith('VolumeUp','Select')}})).length,0);
assert.equal((await pressVolume('up',{...openTv,state:{config:{activities:[],layouts:{}},devices:tvWith('VolumeUp','Select')}})).length,1);
console.log('Hardware volume key is suppressed by a custom layout the same way the on-screen button is');

// A screen cell referencing a deleted device/command must be skipped in favor of the next alias-matching cell,
// instead of silently sending to a stale target (or sending nothing at all).
const stale=await pressVolume('up',{...watching,state:{config:{activities:[{id:'watch',screen:{cells:[{deviceId:'missing',command:'VolumeUp'},{deviceId:'tv',command:'VolumeUp'}]}}]},devices:tvWith('VolumeUp')}});
assert.equal(stale.length,1);assert.equal(stale[0].deviceId,'tv');
console.log('Hardware volume key skips a screen cell with a deleted device and uses the next matching one');
// ---- Quick volume-key presses, against the page's real connection(), api() and operation() ----
const volumePress=cut(source,'const CONTROLS =','\n}\n')+'\n}\nconst activeActivity=()=>state.config.activities[0];\n'+cut(source,'const VOLUME_WAITING','function bindKeyboard(');
const connectionCode=cut(source,'function connection(','// Remotes hide');
{
  const file='go.js';
  const start=()=>{
    let now=0;const posts=[],notices=[],waiting=[],element={dataset:{},setAttribute(){}};
    const step={send:null,op:{state:'completed'}};
    const answer=(status,body)=>({ok:status<400,status,json:async()=>structuredClone(body)});
    const context=vm.createContext({state:{session:{csrf:'t'},online:true,config:{activities:[{id:'watch',steps:[],screen:{cells:[{deviceId:'tv',command:'VolumeUp'},{deviceId:'tv',command:'VolumeDown'}]}}]},
        devices:[{id:'tv',transport:'ir',commands:[{name:'VolumeUp'},{name:'VolumeDown'}]}]},
      window:{addEventListener(){}},document:{addEventListener(){}},$:()=>element,readLocal:()=>'watch',escape:String,icon:()=>'',stopHold(){},sleep:async()=>{},CONNECTION_LABEL:{},OFFLINE_NOTICE:'offline',
      ensureOnline:async()=>false,parseRoute:()=>({name:'activity',params:['watch']}),location:{hash:''},Date:{now:()=>now},AbortController,setTimeout:()=>0,clearTimeout(){},
      notice:(text,error)=>notices.push({text,error:!!error}),
      fetch:async(url,options)=>{
        if(options.method==='GET')return url.endsWith('/session')?step.session():answer(200,step.op);
        posts.push(JSON.parse(options.body).command);
        await new Promise(resolve=>waiting.push(resolve));   // each send stays in flight until the test answers it
        return step.send?step.send():answer(202,{id:'op-1'});
      }});
    vm.runInContext(connectionCode+apiCode+volumePress,context);
    const flush=async()=>{for(let i=0;i<60;i++)await Promise.resolve();};
    return {posts,notices,step,answer,flush,context,wait:ms=>{now+=ms;},press:direction=>vm.runInContext(`window.harmonyHardwareVolume('${direction}')`,context),
      next:async()=>{waiting.shift()?.();await flush();},error:(name)=>()=>{throw name==='TypeError'?vm.runInContext("new TypeError('offline')",context):Object.assign(Error('aborted'),{name});}};
  };
  // Three quick presses: three commands, in order, one at a time.
  let v=start();v.press('up');v.press('up');v.press('down');await v.flush();
  assert.deepEqual(v.posts,['VolumeUp'],file+': one in flight at a time');
  await v.next();assert.equal(v.posts.length,2);await v.next();await v.next();
  assert.deepEqual(v.posts,['VolumeUp','VolumeUp','VolumeDown'],file+': three quick presses send three commands');
  assert.deepEqual(v.notices,[]);
  // One in flight and five waiting is the most.
  v=start();for(let i=0;i<20;i++)v.press('up');for(let i=0;i<20;i++){await v.flush();await v.next();}
  assert.equal(v.posts.length,6,file+': the queue is capped');
  // Any failure drops what waits, sends nothing again, says so once, and the next press works.
  for(const [what,fail] of [['network error',v=>v.step.send=v.error('TypeError')],['timeout',v=>v.step.send=v.error('AbortError')],
      ['busy hub',v=>v.step.send=()=>v.answer(503,{ok:false,error:'busy'})],['signed out',v=>v.step.send=()=>v.answer(401,{ok:false,error:'no'})],
      ['failed send',v=>v.step.op={state:'failed',result:{error:'IR send failed'}}]]){
    v=start();fail(v);for(let i=0;i<4;i++)v.press('up');await v.flush();await v.next();await v.next();
    assert.equal(v.posts.length,1,`${file}: ${what} clears the queue`);
    assert.equal(v.notices.length,1);assert.equal(v.notices[0].error,true);
    v.step.send=null;v.step.op={state:'completed'};v.context.state.online=true;
    v.press('down');await v.flush();await v.next();
    assert.deepEqual(v.posts,['VolumeUp','VolumeDown'],`${file}: only the new press is sent after a ${what}`);
  }
  // A cancelled command is not a success either.
  v=start();v.step.op={state:'cancelled'};v.press('up');v.press('up');await v.flush();await v.next();await v.next();
  assert.equal(v.posts.length,1,file+': a cancelled command clears the queue');
  // Another request finds the hub gone while a press is in flight; that press then succeeds and the hub is back.
  v=start();v.press('up');v.press('up');v.press('up');await v.flush();
  v.step.session=v.error('TypeError');await vm.runInContext("api('session').catch(()=>{})",v.context);
  assert.equal(v.context.state.online,false);v.press('up');
  await v.next();await v.next();assert.equal(v.context.state.online,true);
  assert.equal(v.posts.length,1,file+': going offline clears the queue, and presses made offline are not kept');
  // A press stuck behind a slow one is not sent long after it was made; one made since is.
  v=start();v.press('up');v.press('up');await v.flush();v.wait(3001);v.press('down');await v.next();await v.next();
  assert.deepEqual(v.posts,['VolumeUp','VolumeDown'],file+': a press that waited too long is dropped');
}
console.log('Quick volume presses are queued in order and capped; errors, going offline and long waits drop them');
vm.runInContext("state.devices[0].commands=[{name:'Vol_dn'},{name:'Ch_next'},{name:'Ch_prev'}]",remote);
for(const [slot,command] of [['volumedown','Vol_dn'],['channelup','Ch_next'],['channeldown','Ch_prev']]){
  assert.equal(buttonOf(slot),command);
}
console.log('Imported LG volume-down and channel command aliases resolve correctly');
vm.runInContext("state.devices[0].commands=[{name:'Power On'},{name:'Power Off'}]",remote);
assert.match(controlsOf(),/data-command="Power On"[^]*>On<\/span>/);
assert.match(controlsOf(),/data-command="Power Off"[^]*>Off<\/span>/);

const ui=loadPage({state:{devices:[{id:'tv',name:'TV',transport:'ir',commands:[{name:'Power'}]}]}});
assert.match(vm.runInContext('deviceTypeOptions("TV & projector")',ui),/<option selected>TV &amp; projector<\/option>/);
assert.equal((vm.runInContext('deviceTypeOptions("Television")',ui).match(/>Television</g)||[]).length,1);
const delay=vm.runInContext('activityStepHtml({deviceId:"",delayMs:500},"steps",0,1)',ui);
assert.match(delay,/Delay \(ms\)/);assert.doesNotMatch(delay,/data-key="command"|data-key="role"/);
const action=vm.runInContext('activityStepHtml({deviceId:"tv",delayMs:500,role:"power-on"},"steps",0,1)',ui);
assert.match(action,/Delay after \(ms\)/);assert.match(action,/value="power-on" selected/);

const learn=screen('tv');ui.renderLearn(learn);
function canSave(mode,name,raw='',code='',protocol='2'){
  for(const [id,value] of Object.entries({'learn-mode':mode,'learn-name':name,'learn-raw':raw,'learn-code':code,'learn-protocol':protocol}))ui.document.getElementById(id).value=value;
  learn.content.oninput({});return !ui.nodes['save-learned'].disabled;
}
assert.equal(canSave('raw','Volume up','9000 4500 560'),true);
assert.equal(canSave('raw','Volume up','','20DF40BF'),false);
assert.equal(canSave('nec','Volume up','','20DF40BF'),true);
assert.equal(canSave('keycode','Volume up','','0020',''),false);
assert.equal(canSave('keycode','Volume up','','0020'),true);
assert.equal(canSave('nec',' ','','20DF40BF'),false);
console.log('Power labels, imported device types, activity fields and manual codes passed');

vm.runInContext("state.devices[0].commands=['VOL+','VOL-','UP_ARROW','DN_ARROW','LEFT_ARROW','RIGHT_ARROW','ENTER','HOME_MENU','PLAY PAUSE','INPUT-','INPUT+'].map(name=>({name}))",remote);
const layout=JSON.parse(vm.runInContext('JSON.stringify(defaultLayout(state.devices[0].commands))',remote));
for(const [slot,name] of [['volumeup','VOL+'],['volumedown','VOL-'],['up','UP_ARROW'],['down','DN_ARROW'],['menu','HOME_MENU'],['play','PLAY PAUSE'],['input','INPUT+']])assert.equal(layout.find(b=>b.slot===slot).command,name);
vm.runInContext('state.config.layouts={tv:[]}',remote);
assert.equal(buttonOf('volumeup'),'','explicitly hidden controls must stay hidden');assert.equal(controlsOf(),'<div class="section-label">');
const IR=path=>({type:'blob',path});
const pioneer=[IR('Air_Conditioners/Pioneer/Pioneer_AC.ir'),IR('Audio_and_Video_Receivers/Pioneer/Pioneer_VSX_LX52.ir'),IR('_Converted_/Pronto/P/Pioneer/VSX-52.ir'),IR('_Converted_/CSV/P/Pioneer/Projector/134_-1.ir')];
const search=(files,filters)=>JSON.parse(vm.runInContext(`JSON.stringify(findProfiles(${JSON.stringify(files)},${JSON.stringify(filters)}))`,remote));
let matches=search(pioneer,{brand:'Pioneer',model:'VSX-LX52'});
assert.equal(matches.length,1);assert.equal(matches[0].exact,true);assert.equal(matches[0].brand,'Pioneer');assert.equal(matches[0].model,'VSX LX52');assert.equal(matches[0].deviceType,'Audio');
matches=search(pioneer,{brand:'pioneer'});assert.equal(matches.length,4);assert.ok(matches[0].curated,'curated profiles rank before converted ones');
assert.deepEqual(search(pioneer,{brand:'Pioneer',type:'Audio'}).map(f=>f.path),['Audio_and_Video_Receivers/Pioneer/Pioneer_VSX_LX52.ir','_Converted_/Pronto/P/Pioneer/VSX-52.ir'],'a type keeps that type, then the profiles that do not say; other types are dropped');
assert.deepEqual(search(pioneer,{type:'Television'}).map(f=>f.path),['_Converted_/CSV/P/Pioneer/Projector/134_-1.ir','_Converted_/Pronto/P/Pioneer/VSX-52.ir'],'a converted CSV profile gets its type from its device folder, and comes before the profile that does not say');
assert.deepEqual(search(pioneer,{}),[],'an empty search matches nothing');
assert.equal(search([IR('SoundBars/Bose/Bose_Solo_5.ir')],{model:'Solo-5'}).length,1);
const vizio=['TVs/Vizio/Vizio.ir','TVs/Vizio/Vizio_D43-C1.ir','TVs/Vizio/Vizio_M70Q6-J03.ir','TVs/Vizio/Vizio_XRT122.ir','SoundBars/Vizio/Vizio_SB4551.ir','TVs/Samsung/Samsung_UN55.ir'].map(IR);
const closest=filters=>JSON.parse(vm.runInContext(`JSON.stringify(similarProfiles(${JSON.stringify(vizio)},${JSON.stringify(filters)}))`,remote));
assert.deepEqual(search(vizio,{brand:'Vizio',model:'M55-C2'}),[],'an unknown model has no exact match');
let near=closest({brand:'Vizio',type:'Television',model:'M55-C2'});
assert.deepEqual(near.map(f=>f.path.split('/').pop()),['Vizio.ir','Vizio_D43-C1.ir','Vizio_M70Q6-J03.ir','Vizio_XRT122.ir'],'the brand generic profile first, then the same generation, then the rest; only that brand and type');
assert.equal(near[0].model,'','a brand\'s generic profile has no model of its own');assert.equal(near[0].generic,true);assert.equal(near[1].sameGeneration,true);
assert.equal(closest({brand:'Vizio',model:'M55-C2'}).length,5,'without a type the soundbar is offered too');
assert.equal(closest({brand:'Nobody',model:'X1'}).length,0);
// A converted profile with no device folder may say what it is in its file name; the rest stay untyped.
const typeOf=path=>JSON.parse(vm.runInContext(`JSON.stringify(profileMeta(${JSON.stringify(path)}))`,remote)).deviceType;
assert.equal(typeOf('_Converted_/IR_Plus/V/VIZIO/TV-Generic.ir'),'Television');
assert.equal(typeOf('_Converted_/Pronto/S/Samsung/SOUNDBAR-HW.ir'),'Audio');
assert.equal(typeOf('_Converted_/Pronto/M/Marantz/RECEIVER.ir'),'Audio');
assert.equal(typeOf('_Converted_/Pronto/P/Panasonic/VCR_VTR_2.ir'),'Media Player');
assert.equal(typeOf('_Converted_/Pronto/Y/Yamaha/DVD-C900.ir'),'Media Player');
assert.equal(typeOf('_Converted_/Pronto/V/ViZIO/VO42LFHDTV.ir'),'','a model number that merely contains letters is not a word');
assert.equal(typeOf('_Converted_/Pronto/S/Samsung/PN64D8000.ir'),'');
assert.equal(typeOf('TVs/Samsung/Samsung_UN55.ir'),'Television','curated profiles still take their folder\'s type');
assert.equal(typeOf('_Converted_/CSV/P/Pioneer/Projector/AV_DVD_9.ir'),'Television','the device folder is checked before the file name');
const meta=path=>JSON.parse(vm.runInContext(`JSON.stringify(profileMeta(${JSON.stringify(path)}))`,remote));
assert.deepEqual(meta('TVs/Samsung/Samsung_UN55.ir'),{brand:'Samsung',model:'UN55',deviceType:'Television',curated:true});
assert.deepEqual(meta('Car_Multimedia/CD_Players/JVC/JVC_RM-RK50.ir'),{brand:'JVC',model:'RM-RK50',deviceType:'Audio',curated:true});
assert.deepEqual(meta('_Converted_/Pronto/S/Samsung/PN64D8000.ir'),{brand:'Samsung',model:'PN64D8000',deviceType:'',curated:false});
assert.deepEqual(meta('Fans/Generic_Fan_HS95104SK.ir'),{brand:'',model:'Generic Fan HS95104SK',deviceType:'Other',curated:true});
console.log('Profile search by brand, model and type, path-derived details, ranking, receiver aliases and hidden controls passed');

// The Wi-Fi lines under Settings > Wi-Fi.
{
  const code=cut(source,'function wifiStatusText(','function renderWifi(');
  const context=vm.createContext({});vm.runInContext(code,context);
  const text=net=>vm.runInContext(`wifiStatusText(${JSON.stringify(net)})`,context);
  assert.equal(text({available:true,ssid:'Home WiFi',state:'COMPLETED',ip:'192.168.1.50'}),'Connected to Home WiFi (192.168.1.50).');
  assert.equal(text({available:true,ssid:'Home WiFi',state:'ASSOCIATING',ip:''}),'Connected to Home WiFi, associating.');
  assert.equal(text({available:false,ssid:'',state:'',ip:''}),'The hub did not report its network.');
  assert.equal(text(null),'The hub did not report its network.');
  // Signal, reconnect count and history. Anything the hub does not report is left out.
  Object.assign(context,{escape:value=>String(value).replace(/</g,'&lt;')});
  const call=(name,value)=>vm.runInContext(`${name}(${JSON.stringify(value)})`,context);
  assert.equal(call('wifiHealthText',{state:'COMPLETED',signalDbm:-83,reconnects:1}),'Signal -83 dBm (very weak). 1 reconnect.');
  assert.match(call('wifiHealthText',{state:'SCANNING',signalDbm:-83,reconnects:3,reconnectsSince:1790000000}),/^3 reconnects since [^ ].*\.$/);
  assert.equal(call('wifiHealthText',{state:'COMPLETED',events:[]}),'');
  assert.equal(call('wifiHealthText',null),'');
  assert.equal(call('wifiEventText',{event:'down',reason:4,signalDbm:-80}),'Disconnected: reason 4, no activity seen. Signal before: -80 dBm');
  assert.equal(call('wifiEventText',{event:'down',reason:99,local:true}),'Disconnected: reason 99 (ended by the hub)');
  assert.equal(call('wifiEventText',{event:'down'}),'Disconnected: no reason reported');
  assert.equal(call('wifiEventText',{event:'down',silent:true}),'Disconnected: the Wi-Fi service on the hub stopped answering');
  assert.equal(call('wifiEventText',{event:'up'}),'Connected');
  const log=call('wifiLogHtml',{events:[{event:'start',time:0},{event:'up',time:1790000000,seconds:12}]});
  assert(log.indexOf('Reconnected after 12 s')<log.indexOf('Hub started')&&log.includes('Time not known'),'newest first');
  assert(!call('wifiLogHtml',{events:[{event:'down',reason:'<b>'}]}).includes('<b>'),'values from the hub are escaped');
  assert.equal(call('wifiLogHtml',{available:false}),'');
}
// ---- Search sources: the built-in Flipper-IRDB plus repositories the user adds ----
{
  const J=value=>JSON.parse(JSON.stringify(value));
  const run=(code,context=remote)=>J(vm.runInContext(code,context));
  const spec=input=>run(`parseSourceSpec(${JSON.stringify(input)})`);
  // What may be added: owner/name (or a github.com link), an optional branch and folder, one of three layouts.
  assert.deepEqual(spec({repo:'Someone/My-Remotes'}).source,{id:'someone/my-remotes||',name:'Someone/My-Remotes',repo:'Someone/My-Remotes',branch:'',folder:'',layout:'brand'});
  assert.equal(spec({repo:'https://github.com/Someone/My-Remotes.git/'}).source.repo,'Someone/My-Remotes','a pasted link and a .git ending are accepted');
  const full=spec({repo:'a/b',branch:'dev/v2',folder:'/Remotes/TVs/',layout:'category'}).source;
  assert.deepEqual([full.branch,full.folder,full.layout,full.name],['dev/v2','Remotes/TVs','category','a/b / Remotes/TVs']);
  assert.equal(spec({repo:'a/b',layout:'nonsense'}).source.layout,'brand','an unknown layout falls back to Brand/Model');
  for(const bad of [{repo:''},{repo:'justaname'},{repo:'a/b/c'},{repo:'-a/b'},{repo:'a/..'},{repo:'a b/c'},{repo:'a/b',branch:'x..y'},{repo:'a/b',branch:'/x'},{repo:'a/b',branch:'x y'},{repo:'a/b',folder:'../etc'},{repo:'a/b',folder:'a/./b'},{repo:'a/b',folder:'a;b'}])
    assert.equal(spec(bad).ok,false,'rejects '+JSON.stringify(bad));
  assert.match(spec({repo:'nope'}).error,/owner\/name/);

  // A source's own files: its folder, readable formats only, no tooling files; each remembers where it came from.
  const src=spec({repo:'a/b',folder:'Remotes',layout:'category'}).source;
  const tree=['Remotes/TVs/Sony/Bravia_X90.ir','Remotes/Audio/Bose/Solo_5.csv','Remotes/README.md','Remotes/Fans/fan.json','Remotes/package.json','Remotes/.github/x.json','Other/TVs/LG/LG_C1.ir','Remotes/notes.txt'].map(path=>({type:'blob',path}));
  tree.push({type:'tree',path:'Remotes/TVs'});
  const entries=run(`profileEntries(${JSON.stringify(src)},${JSON.stringify(tree)})`);
  assert.deepEqual(entries.map(e=>e.path),['Remotes/TVs/Sony/Bravia_X90.ir','Remotes/Audio/Bose/Solo_5.csv','Remotes/Fans/fan.json'],'only readable formats under the folder');
  assert.deepEqual(entries.map(e=>e.rel),['TVs/Sony/Bravia_X90.ir','Audio/Bose/Solo_5.csv','Fans/fan.json'],'details are read relative to the folder');
  assert.deepEqual([entries[0].repo,entries[0].sourceName,entries[0].key],['a/b','a/b / Remotes','a/b/Remotes/TVs/Sony/Bravia_X90.ir']);
  const builtin=run(`profileEntries(BUILTIN_SOURCE,${JSON.stringify([{type:'blob',path:'TVs/Vizio/Vizio.ir'},{type:'blob',path:'Notes/x.csv'}])})`);
  assert.equal(builtin.length,1,'the built-in source still lists only .ir files');assert.equal(builtin[0].key,'TVs/Vizio/Vizio.ir','and keeps its plain path as the key, so "already tried" is unchanged');

  // Brand, model and type from the folders, by the layout chosen for the source.
  const m=(path,layout)=>run(`profileMeta(${JSON.stringify(path)},${JSON.stringify(layout)})`);
  assert.deepEqual(m('Sony/Sony_Bravia_X90.ir','brand'),{brand:'Sony',model:'Bravia X90',deviceType:'',curated:true});
  assert.deepEqual(m('TVs/Sony/Bravia_X90.ir','category'),{brand:'Sony',model:'Bravia X90',deviceType:'Television',curated:true});
  assert.equal(m('Soundbars/Bose/Solo_5.csv','category').deviceType,'Audio');
  assert.equal(m('Sony/Bravia_TV_X90.ir','brand').deviceType,'Television','a type word in the file name counts when the folders say nothing');
  assert.deepEqual(m('Bravia_X90.ir','brand'),{brand:'',model:'Bravia X90',deviceType:'',curated:true},'a file with no folder has no brand and shows its path');
  assert.deepEqual(m('TVs/Vizio/Vizio_D43-C1.ir','flipper'),meta('TVs/Vizio/Vizio_D43-C1.ir'),'the Flipper layout is unchanged');

  // Searching merges the sources; the same profile in two sources is listed once, from the first.
  const fromFlipper=run(`profileEntries(BUILTIN_SOURCE,${JSON.stringify(['TVs/Sony/Sony_Bravia_X90.ir','TVs/Sony/Sony_KD55.ir'].map(path=>({type:'blob',path})))})`);
  const fromMine=run(`profileEntries(${JSON.stringify(src)},${JSON.stringify(['Remotes/TVs/Sony/Sony_Bravia_X90.ir','Remotes/TVs/Sony/Sony_A80J.ir'].map(path=>({type:'blob',path})))})`);
  const merged=run(`mergeProfiles([${JSON.stringify(fromFlipper)},${JSON.stringify(fromMine)}])`);
  assert.deepEqual(merged.map(e=>e.source+':'+e.path),['builtin:TVs/Sony/Sony_Bravia_X90.ir','builtin:TVs/Sony/Sony_KD55.ir',src.id+':Remotes/TVs/Sony/Sony_A80J.ir']);
  assert.deepEqual(run(`mergeProfiles([${JSON.stringify(fromMine)}])`).length,2,'one source needs no merging');
  const found=run(`findProfiles(${JSON.stringify(merged)},{brand:'Sony'})`);
  assert.equal(found.length,3);assert.ok(found.every(f=>f.brand==='Sony'));
  assert.equal(found.find(f=>f.path.endsWith('A80J.ir')).sourceName,'a/b / Remotes','each result says which source it is from');
  assert.equal(found.find(f=>f.path.endsWith('A80J.ir')).model,'A80J');
  assert.equal(run(`similarProfiles(${JSON.stringify(merged)},{brand:'Sony',model:'ZZ9',type:'',})`).length,3,'the closest-profiles fallback covers every source');

  // Where a file is fetched from, and how it is read.
  assert.equal(run(`rawUrl(${JSON.stringify(fromFlipper[0])})`),'https://raw.githubusercontent.com/Lucaslhm/Flipper-IRDB/main/TVs/Sony/Sony_Bravia_X90.ir');
  assert.equal(run(`rawUrl({repo:'a/b',branch:'dev/v2',path:'My Remotes/TV #1.ir'})`),'https://raw.githubusercontent.com/a/b/dev%2Fv2/My%20Remotes/TV%20%231.ir');
  assert.deepEqual(['x.ir','x.CSV','x.lircd','x.conf','x.json','x.girr'].map(f=>run(`profileHint(${JSON.stringify(f)})`)),['flipper','irdb','lirc','lirc','smartir','']);
  assert.equal(run(`profileTitle('a/b/Vizio_D43.json')`),'Vizio D43');
}

// The loader: sources kept on the phone, read one at a time, and a source that fails does not stop the others.
{
  const J=value=>JSON.parse(JSON.stringify(value));
  const pure=source.slice(source.indexOf('const profileNorm='),source.indexOf('let profileIndex,'));
  const loader=source.slice(source.indexOf('let profileIndex,'),source.indexOf('let searchFor ='));
  const make=(routes,stored={})=>{
    const store=new Map(Object.entries(stored)),calls=[];
    const context=vm.createContext({readLocal:(k,f='')=>store.get(k)||f,writeLocal:(k,v)=>store.set(k,v),AbortSignal,Error,JSON,
      fetch:async url=>{calls.push(url.replace('https://api.github.com/',''));
        const hit=Object.entries(routes).find(([key])=>url.endsWith(key));
        if(!hit)return {ok:false,status:404,json:async()=>({})};
        const [status,body]=typeof hit[1]==='function'?hit[1]():hit[1];
        if(status==='offline')throw new TypeError('offline');
        return {ok:status<300,status,json:async()=>body};}});
    vm.runInContext(pure+loader,context);context.calls=calls;context.store=store;return context;
  };
  const tree=(...paths)=>[200,{tree:paths.map(path=>({type:'blob',path}))}];
  const flipper=tree('TVs/Sony/Sony_X90.ir');
  const listed=ctx=>J(vm.runInContext('profileSources().map(({id,enabled,builtin})=>({id,enabled,builtin:!!builtin}))',ctx));
  let c=make({'repos/Lucaslhm/Flipper-IRDB/git/trees/main?recursive=1':flipper});
  assert.deepEqual(listed(c),[{id:'builtin',enabled:true,builtin:true}],'a fresh phone has just the built-in source');
  assert.equal((await vm.runInContext('loadProfileIndex()',c)).length,1);
  await vm.runInContext('loadProfileIndex()',c);assert.equal(c.calls.length,1,'the second search reuses what was read');

  const stored={'harmony-sources':JSON.stringify({builtinOff:false,custom:[{repo:'a/b',folder:'Remotes',layout:'category',enabled:true},{repo:'bad',enabled:true},{repo:'c/d',enabled:false}]})};
  const routes={'repos/Lucaslhm/Flipper-IRDB/git/trees/main?recursive=1':flipper,'repos/a/b':[200,{default_branch:'trunk'}],'repos/a/b/git/trees/trunk?recursive=1':tree('Remotes/TVs/LG/LG_C1.ir','Remotes/README.md')};
  c=make(routes,stored);
  assert.deepEqual(listed(c).map(x=>x.id),['builtin','a/b||remotes','c/d||'],'an invalid stored source is dropped; a turned-off one stays in the list');
  let index=await vm.runInContext('loadProfileIndex()',c);
  assert.deepEqual(J(index).map(f=>f.sourceName),['Flipper-IRDB','a/b / Remotes'],'the sources are merged in order');
  assert.deepEqual(c.calls,['repos/Lucaslhm/Flipper-IRDB/git/trees/main?recursive=1','repos/a/b','repos/a/b/git/trees/trunk?recursive=1'],'a repository added without a branch asks for its default; the turned-off one is not read');
  assert.equal(index.length,2);assert.equal(vm.runInContext('profileProblems.length',c),0);

  // A failing source is reported, the rest still search.
  c=make({...routes,'repos/a/b':[404,{}]},stored);
  index=await vm.runInContext('loadProfileIndex()',c);
  assert.equal(index.length,1);assert.match(J(vm.runInContext('profileProblems',c))[0].message,/not found, or it is private/);
  c=make({...routes,'repos/a/b/git/trees/trunk?recursive=1':[200,{truncated:true,tree:[]}]},stored);
  await vm.runInContext('loadProfileIndex()',c);assert.match(J(vm.runInContext('profileProblems',c))[0].message,/too large to read completely/);
  c=make({...routes,'repos/a/b':[403,{}]},stored);
  await vm.runInContext('loadProfileIndex()',c);assert.match(J(vm.runInContext('profileProblems',c))[0].message,/limiting requests/);
  c=make({...routes,'repos/a/b':['offline',{}]},stored);
  await vm.runInContext('loadProfileIndex()',c);assert.match(J(vm.runInContext('profileProblems',c))[0].message,/could not be reached/);
  // With only one source on, its own message is shown as before; with none on, the person is told what to do.
  c=make({},{});await assert.rejects(()=>vm.runInContext('loadProfileIndex()',c),/Community search is unavailable/);
  c=make({'repos/Lucaslhm/Flipper-IRDB/git/trees/main?recursive=1':[200,{truncated:true,tree:[]}]});await assert.rejects(()=>vm.runInContext('loadProfileIndex()',c),/Community index is incomplete/);
  c=make(routes,{'harmony-sources':JSON.stringify({builtinOff:true,custom:[]})});await assert.rejects(()=>vm.runInContext('loadProfileIndex()',c),/turned off/);
  c=make({},stored);await assert.rejects(()=>vm.runInContext('loadProfileIndex()',c),/No search source could be read/);

  // Adding checks that the repository exists and has profiles; saving keeps the list on the phone.
  c=make(routes);
  const added=await vm.runInContext(`fetchSource(parseSourceSpec({repo:'a/b',folder:'Remotes',layout:'category'}).source)`,c);
  assert.deepEqual([added.source.branch,added.entries.length],['trunk',1]);
  vm.runInContext(`saveProfileSources([...profileSources(),{...parseSourceSpec({repo:'a/b',folder:'Remotes',layout:'category'}).source,enabled:true}])`,c);
  assert.deepEqual(listed(c).map(x=>x.id),['builtin','a/b||remotes']);
  vm.runInContext(`{const l=profileSources();l[0].enabled=false;saveProfileSources(l);}`,c);
  assert.deepEqual(listed(c).map(x=>x.enabled),[false,true],'the built-in source can be turned off and the choice is kept');
  assert.equal(JSON.parse(c.store.get('harmony-sources')).custom[0].branch,'','the default branch is looked up each time, not frozen');
  await assert.rejects(()=>vm.runInContext(`fetchSource({repo:'x/y',branch:'main'})`,make({})),/branch was not found/);
}

// The Search sources panel in the wizard: list, turn on/off, remove, add (with the repository checked first).
{
  const routes={'repos/o/r':[200,{default_branch:'main'}],'repos/o/r/git/trees/main?recursive=1':[200,{tree:[{type:'blob',path:'Sony/Bravia.ir'}]}],
    'repos/Lucaslhm/Flipper-IRDB/git/trees/main?recursive=1':[200,{tree:[{type:'blob',path:'TVs/Sony/Sony_X90.ir'}]}],'repos/o/empty':[200,{default_branch:'main'}],'repos/o/empty/git/trees/main?recursive=1':[200,{tree:[{type:'blob',path:'README.md'}]}]};
  const context=loadPage({state:{draft:{}},hash:'#/find-profile',
    fetch:async url=>{const hit=Object.entries(routes).find(([key])=>url.endsWith(key));if(!hit)return {ok:false,status:404,json:async()=>({})};return {ok:true,status:hit[1][0],json:async()=>hit[1][1]};}});
  const {store}=context,notices={at:i=>{const {text,error}=context.notices.filter(n=>n.text).at(i);return {m:text,e:error};}},page=screen();
  context.$=id=>context.document.getElementById(id);context.renderFindProfile(page);
  const body=context.$('sources-body');
  assert.match(page.content.innerHTML,/<details id="sources" class="card-form"><summary>Search sources<\/summary>/);
  assert.match(body.innerHTML,/Flipper-IRDB<\/strong>/);assert.match(body.innerHTML,/data-source-on="0" checked/);assert.doesNotMatch(body.innerHTML,/data-source-remove/,'the built-in source cannot be removed');
  assert.match(body.innerHTML,/belong to their owners/);assert.match(body.innerHTML,/id="source-form"/);
  const submit=async (repo,extra={})=>{context.$('source-repo').value=repo;context.$('source-branch').value=extra.branch||'';context.$('source-folder').value=extra.folder||'';context.$('source-layout').value=extra.layout||'brand';
    await page.content.onsubmit({preventDefault(){},target:{id:'source-form'}});};
  await submit('nonsense');assert.match(notices.at(-1).m,/owner\/name/);
  await submit('o/missing');assert.match(notices.at(-1).m,/not found/);
  await submit('o/empty');assert.match(notices.at(-1).m,/No profile files were found in that repository/);
  assert.equal(store.has('harmony-sources'),false,'nothing is saved for a source that failed');
  await submit('o/r');assert.match(notices.at(-1).m,/Added o\/r: 1 profile file\./);
  assert.match(body.innerHTML,/o\/r<\/strong>/);assert.match(body.innerHTML,/data-source-remove="1"/);assert.match(body.innerHTML,/Brand\/Model/);
  await submit('O/R');assert.match(notices.at(-1).m,/already in the list/,'the same repository is not added twice');
  // Turn the built-in source off, then back on; remove the added one.
  page.content.onchange({target:target('[data-source-on]',{dataset:{sourceOn:'0'},checked:false})});
  assert.equal(JSON.parse(store.get('harmony-sources')).builtinOff,true);assert.doesNotMatch(body.innerHTML,/data-source-on="0" checked/);
  page.content.onchange({target:target('[data-source-on]',{dataset:{sourceOn:'0'},checked:true})});assert.equal(JSON.parse(store.get('harmony-sources')).builtinOff,false);
  page.content.onclick({target:target('[data-source-remove]',{dataset:{sourceRemove:'1'}})});
  assert.deepEqual(JSON.parse(store.get('harmony-sources')).custom,[]);assert.doesNotMatch(body.innerHTML,/data-source-remove/);
  // At the limit the form gives way to a note.
  for(let i=1;i<=5;i++){routes[`repos/o/r${i}`]=[200,{default_branch:'main'}];routes[`repos/o/r${i}/git/trees/main?recursive=1`]=[200,{tree:[{type:'blob',path:'A/B.ir'}]}];await submit('o/r'+i);}
  assert.doesNotMatch(body.innerHTML,/id="source-form"/);assert.match(body.innerHTML,/You can have 5 sources of your own/);
}
// The activity editor offers the volume-device choice only when there is something to choose.
{
  const dev=(id,names)=>({id,name:id.toUpperCase(),commands:names.map(name=>({name}))});
  const context=loadPage({state:{devices:[dev('tv',['VolumeUp','VolumeDown','Mute']),dev('bar',['VolUp','VolDn']),dev('box',['Play']),dev('lamp',['VOL+'])]}});
  const html=value=>vm.runInContext(`volumeChoiceHtml(${JSON.stringify(value)})`,context);
  const step=id=>({deviceId:id});
  const two={steps:[step('tv'),step('bar'),step('tv')],exitSteps:[]};
  assert.match(html(two),/<option value="" selected>Automatic/);assert.match(html(two),/<option value="tv">TV<\/option><option value="bar">BAR<\/option>/,'each device with volume once, in step order');
  assert.match(html({...two,volumeDeviceId:'bar'}),/<option value="bar" selected>BAR<\/option>/,'the saved choice is selected');
  assert.equal(html({steps:[step('tv'),step('box')]}),'','one device with volume: nothing to choose');
  assert.equal(html({steps:[step('box')]}),'');
  assert.doesNotMatch(html({steps:[step('tv'),step('box'),step('lamp')]}),/value="box"/,'a device with no volume is not offered');
  assert.match(html({steps:[step('tv'),step('box'),step('lamp')]}),/value="lamp"/);
  // A choice that no longer fits shows as Automatic and the editor says so; it is kept until saving, so undoing restores it.
  const stale={steps:[step('tv'),step('box')],volumeDeviceId:'bar'};
  context.value=stale;const out=vm.runInContext('volumeChoiceHtml(value)',context);
  assert.match(out,/no longer in this activity/);assert.match(out,/<option value="" selected>Automatic/);
  assert.equal(vm.runInContext('value.volumeDeviceId',context),'bar');
  assert.equal(vm.runInContext("volumeDevices(value).some(d=>d.id===value.volumeDeviceId)",context),false,'so saving drops it');
}
console.log('Search sources: spec checks, folder and format filtering, layouts, merging, duplicates, per-source failures and phone storage passed');

// A Roku is a kind of device: Add device offers it next to Infrared and Bluetooth and hands over to the Roku screen.
{
  const context=loadPage({state:{devices:[{id:'r1',name:'Den',transport:'roku',model:'tv',commands:[]},{id:'1',name:'TV',transport:'ir',commands:[]}]},hash:'#/add-device',show(){}}),page=screen();
  context.renderAddDevice(page);
  assert.match(page.content.innerHTML,/<option value="roku">Roku \(on your network\)<\/option>/,'Add device offers Roku');
  page.content.onchange({target:target('#transport',{value:'ir'})});assert.equal(context.location.hash,'#/add-device','Infrared stays on this screen');
  page.content.onchange({target:target('#transport',{value:'roku'})});assert.equal(context.location.hash,'#/roku','choosing it opens the Roku screen');
  // The list of devices lets the owner manage a Roku from its row.
  assert.match(vm.runInContext('manageHtml()',context),/<a class="row-main" href="#\/roku" title="Edit Den">[^]*<a class="row-main" href="#\/device-edit\/1" title="Edit TV">/);
  const choose=()=>vm.runInContext("chooseProfile(null,()=>true,'text','TVs/Vizio/Vizio_D43-C1.ir','flipper','find-profile',{brand:'Vizio',model:'D43-C1',deviceType:'Television'})",context);
  // After "Try another profile" a newly chosen profile does not overwrite what the user entered.
  context.state.draft={flow:'profile',detailsLocked:true,manufacturer:'Vizio',model:'M55-C2',type:'Television',nameInput:'Den TV',profilePath:'TVs/Vizio/Vizio.ir'};
  await choose();
  assert.deepEqual([context.state.draft.manufacturer,context.state.draft.model,context.state.draft.nameInput,context.state.draft.profilePath],['Vizio','M55-C2','Den TV','TVs/Vizio/Vizio_D43-C1.ir'],'the details stay, the profile changes');
  assert.equal(context.state.draft.pending.path,'TVs/Vizio/Vizio_D43-C1.ir');
  context.state.draft={flow:'profile',manufacturer:'Vizio',model:'M55-C2',type:'Television',profilePath:'TVs/Vizio/Vizio.ir'};
  await choose();
  assert.equal(context.state.draft.model,'D43-C1','without a retry a new profile still fills the details in');
  console.log('Add device offers Roku, and a Roku in the device list opens its screen');
}
// "Try another profile": only for the device just made, only while no activity uses it, and it keeps what was entered.
{
  const calls=[],opened=[];
  const mk=(config,retry)=>{
    const context=loadPage({state:{config:{revision:4,...config},retry,devices:[{id:'7',name:'Den <TV>',transport:'ir',commands:[{name:'Up'}]}]},
      api:async(path,body)=>{if(!body)return structuredClone(context.state.config);calls.push({path,...body});return {ok:true};},loadDevices:async()=>{},show(){opened.push(context.location.hash);}});
    return context;
  };
  const retry={deviceId:'7',tried:['TVs/Vizio/Vizio.ir'],details:{nameInput:'Den TV',name:'Den TV',manufacturer:'Vizio',model:'M55-C2',type:'Television',typeKnown:false}};
  const device={id:'7',name:'Den TV',transport:'ir'};
  let c=mk({activities:[]},structuredClone(retry));
  assert.equal(vm.runInContext('retryAvailable({id:"7"})',c),true);
  assert.equal(vm.runInContext('retryAvailable({id:"8"})',c),false,'only the device just made');
  for(const [what,activity] of [['a start step',{steps:[{deviceId:'7'}]}],['an exit step',{exitSteps:[{deviceId:'7'}]}],['a button on its remote',{screen:{cells:[{deviceId:'7',command:'Up'}]}}],['its fixed row',{screen:{pinned:[{deviceId:'7',command:'Up'}]}}]]) {
    c=mk({activities:[activity]},structuredClone(retry));
    assert.equal(vm.runInContext('retryAvailable({id:"7"})',c),false,'not offered when an activity uses it as '+what);
    await assert.rejects(()=>vm.runInContext('tryAnotherProfile({id:"7"},()=>true)',c),/activity uses this device/);
  }
  assert.equal(calls.length,0,'nothing is deleted when it is in use');
  c=mk({activities:[]},structuredClone(retry));
  await vm.runInContext('tryAnotherProfile({id:"7",transport:"ir"},()=>true)',c);
  assert.deepEqual(calls,[{path:'devices',action:'delete',deviceId:'7',transport:'ir',revision:4}],'the unused device is removed');
  assert.deepEqual(JSON.parse(JSON.stringify(c.state.draft)),{flow:'profile',detailsLocked:true,...retry.details},'what was entered is kept for the next profile');
  assert.deepEqual(JSON.parse(JSON.stringify(c.state.retry)),{deviceId:null,tried:['TVs/Vizio/Vizio.ir'],details:retry.details},'the tried profiles are remembered');
  assert.deepEqual(opened,['#/find-profile'],'back to the search');assert.equal(vm.runInContext('searchAgain',c),true,'the same one, run again');assert.match(plain(vm.runInContext('arriving',c))[0],/Choose another profile/);
  await assert.rejects(()=>vm.runInContext('tryAnotherProfile({id:"7"},()=>true)',c),/not just created/,'it cannot be done twice');
  c=mk({activities:[]},structuredClone(retry));const failed=screen('7');c.renderTestFailed(failed);
  assert.equal(failed.title,'No response from Den <TV>');assert.match(failed.content.innerHTML,/id="try-another"/);assert.match(failed.content.innerHTML,/data-keep-device/);
  console.log('Try another profile: offered only for a new, unused device, it removes it and keeps the details and the tried profiles');
}
for(const failRefresh of [false,true]){
  const saveCalls=[];
  const context=loadPage({hash:'#/add-review',show(){},loadDevices:async()=>{},api:async(path,body)=>{saveCalls.push({path,body});if(path==='devices')return {deviceId:'2'};if(failRefresh&&saveCalls.some(c=>c.path==='devices'))throw Error('offline');return {revision:7};},
    state:{config:{revision:7},devices:[{id:'2'}],draft:{name:'Receiver',nameInput:'Receiver',manufacturer:'Pioneer',model:'VSX-LX52',type:'Audio',typeKnown:true,flow:'profile',profilePath:'Audio/Pioneer/VSX.ir',commands:[{name:'VOL+'}],layout:[],source:'candidate.ir'},retry:{deviceId:'old',tried:['Audio/Pioneer/Older.ir']}}});
  const setupState=context.state,page=screen();context.renderAddReview(page);
  const event={target:{id:'setup-review'},submitter:{value:'later'},preventDefault(){}};
  const saving=page.content.onsubmit(event);
  await page.content.onsubmit(event);await saving;
  assert.equal(saveCalls.filter(c=>c.path==='devices').length,1);
  assert.equal(saveCalls.find(c=>c.path==='devices').body.action,'create-profile');assert.equal(saveCalls.find(c=>c.path==='devices').body.revision,7);
  assert.equal(setupState.draft,null,'a saved draft must never be resubmitted after a refresh failure');
  await page.content.onsubmit(event).catch(()=>{});assert.equal(saveCalls.filter(c=>c.path==='devices').length,1);
  if(failRefresh)assert.match(plain(vm.runInContext('arriving',context))[0],/^Device saved, but the view could not refresh/);
  assert.deepEqual(plain(setupState.retry),{deviceId:'2',tried:['Audio/Pioneer/Older.ir','Audio/Pioneer/VSX.ir'],details:{nameInput:'Receiver',name:'Receiver',manufacturer:'Pioneer',model:'VSX-LX52',type:'Audio',typeKnown:true}},'what "Try another profile" needs is kept, with every profile tried so far');
  assert.ok(!saveCalls.some(c=>c.path==='commands/send'),'saving never transmits');
}
console.log('Single-save setup, double-submit suppression and refresh-failure handling passed');

// api(): the hub's plain-text "busy" reply is put in words, and nothing is sent again.
{
  let sent=0,online=null;
  const context=vm.createContext({state:{session:{csrf:'t'}},AbortController,setTimeout:()=>0,clearTimeout(){},connection:value=>online=value,stopHold(){},
    fetch:async()=>{sent++;return new Response('Hub is busy. Try again.\n',{status:503,headers:{'Content-Type':'text/plain'}});}});
  vm.runInContext(apiCode,context);
  await assert.rejects(()=>vm.runInContext("api('commands/send',{})",context),{message:'The hub is busy. Try again.'});
  assert.equal(sent,1);assert.equal(online,true);
}
console.log('A plain-text busy reply is reported in words');

// api(): a GET is sent once more after a network error; a POST never is.
{
  let sent=[],failures=0,online=[],stopped=0;
  const context=vm.createContext({state:{session:{csrf:'t'}},AbortController,setTimeout:()=>0,clearTimeout(){},connection:value=>online.push(value),stopHold(){stopped++;},
    fetch:async(url,options)=>{sent.push(options.method);if(sent.length<=failures)throw vm.runInContext("new TypeError('offline')",context);return new Response('{"devices":[]}');}});
  vm.runInContext(apiCode,context);
  const run=async(call,fail)=>{sent=[];online=[];failures=fail;return vm.runInContext(call,context);};
  await run("api('devices')",1);
  assert.deepEqual(sent,['GET','GET']);assert.deepEqual(online,[true],'a retry that works never shows as offline');
  await assert.rejects(()=>run("api('devices')",2),{unreachable:true});
  assert.deepEqual(sent,['GET','GET'],'only one retry');assert.deepEqual(online,[false]);
  for(const path of ['commands/send','activities/run','operations','commands/learn']){
    await assert.rejects(()=>run(`api('${path}',{})`,1),{unreachable:true});
    assert.deepEqual(sent,['POST'],path+' is not sent again');assert.deepEqual(online,[false]);
  }
}
console.log('A GET is retried once after a network error, never a POST');

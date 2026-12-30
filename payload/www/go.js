'use strict';
// Daily-use UI shell: three bottom tabs, a connectivity icon and hash routing.
// Screens plug in through `screens` below (Activities home, Devices list,
// remotes and the layout editor each register themselves in later steps).
const $ = id => document.getElementById(id);
// state.online: null = connecting (first load / retrying), true, false.
// Falsy for null and false, so `!state.online` covers both.
// gate: the pairing or first-run screen (a key of GATES) shown instead of the address, or ''.
// draft: the new device being set up; retry: what "Try another profile" needs; pick: a profile chosen for a saved device.
const state = {gate:'', session:null, config:null, devices:[], online:null, hold:null, draft:null, retry:null, pick:null};
const owner = () => state.session?.role === 'owner';
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const readLocal = (key, fallback='') => {try{return localStorage.getItem(key) || fallback;}catch{return fallback;}};
const writeLocal = (key, value) => {try{localStorage.setItem(key,value);}catch{}};
const sleep = ms => new Promise(resolve => setTimeout(resolve,ms));
const icon = name => `<svg aria-hidden="true"><use href="#icon-${escape(name)}"></use></svg>`;
const CONNECTION_LABEL = {connecting:'Connecting to the hub',online:'Connected to the hub',offline:'Disconnected from the hub. Retrying.'};

// '#/activity/watch%20tv' -> {name:'activity', params:['watch tv']}; anything
// unrecognised falls back to the landing tab.
function parseRoute(hash) {
  const parts = String(hash||'').replace(/^#\/?/,'').split('/').filter(Boolean);
  try {
    const name = Object.hasOwn(screens, parts[0]) ? parts[0] : 'activities';
    return {name, params: name===parts[0] ? parts.slice(1).map(decodeURIComponent) : []};
  } catch {return {name:'activities', params:[]};}
}
// What is on screen: the address, unless a pairing or first-run screen (state.gate) stands in for every address.
const currentRoute = () => state.gate ? {name:state.gate, params:[]} : parseRoute(location.hash);
const routeHash = (name, ...params) => '#/'+[name,...params.map(encodeURIComponent)].join('/');

function notice(message, error=false) {$('notice').textContent=message;$('notice').hidden=!message;$('notice').dataset.error=String(error);}
// On the Activities and Devices tabs the notice floats over the page (CSS); a tap puts it away.
const dismissFloatingNotice = () => {if(document.body.dataset.reserveNotice==='false')notice('');};
// The icons come from one sprite file. The hub serves it with `no-cache`, so a page drawn while the hub is
// unreachable would lose every icon. The page puts the sprite in its own markup (and keeps a copy for next
// time), so `<use href="#icon-X">` never needs the network.
const SPRITE_KEY = 'harmony-sprite';
function placeSprite(text) {const holder=$('sprite');if(holder&&text)holder.innerHTML=text.replace(/<\?xml[^>]*\?>|<!--[\s\S]*?-->/g,'');}
async function loadSprite() {
  const cached = readLocal(SPRITE_KEY);if(cached)placeSprite(cached);
  try {
    const response = await fetch('/icons.svg',{credentials:'same-origin'});
    if(!response.ok)return;
    const text = await response.text();
    if(text!==cached){placeSprite(text);writeLocal(SPRITE_KEY,text);}
  } catch {/* offline: the cached copy is already in place */}
}
function connection(online) {
  state.online = online;
  if(!online)dropVolumeQueue();
  const name = online===null ? 'connecting' : online ? 'online' : 'offline', button = $('connection');
  button.dataset.state = name;
  button.setAttribute('aria-label',CONNECTION_LABEL[name]);button.title=CONNECTION_LABEL[name];
  // The Android app draws this icon in its own toolbar; anywhere else it does nothing.
  try {window.HarmonyNative?.setConnection?.(name);} catch {/* no native bridge */}
}
// Remotes hide the app's toolbar (and its connection icon), so the page header carries the icon there.
const REMOTE_ROUTES = ['activity','edit','device'];
const toolbarHasConnection = () => typeof window.HarmonyNative?.setConnection==='function';
// Before refusing a press because the hub looks offline, ask it once: it may have come back since
// the last poll. api() updates state.online, so this just reports the result.
let probing = null;
const CHECKING_NOTICE = 'Checking the hub…';
function ensureOnline() {
  if(state.online)return Promise.resolve(true);
  // A dead connection can take up to 12 s to give up: say that something is happening. The caller then
  // shows its own result; this only removes the message if nothing replaced it.
  if(!probing){
    notice(CHECKING_NOTICE);
    probing = api('session').then(()=>true,()=>false).finally(()=>{probing=null;if($('notice').textContent===CHECKING_NOTICE)notice('');});
  }
  return probing;
}
const OFFLINE_NOTICE = 'The hub is disconnected. Check the connection and try again.';
const TIMEOUT_MESSAGE = 'The hub did not answer in time. Try again.', UNREACHABLE_MESSAGE = 'Could not reach the hub. Check the connection and try again.';
const BUSY_MESSAGE = 'The hub is busy. Try again.';
async function api(path, body) {
  const controller=new AbortController(), timeout=setTimeout(()=>controller.abort(),path==='commands/learn'?25000:12000);
  try {
    const attempt=async()=>{
      const response=await fetch('/api/v1/'+path,{credentials:'same-origin',cache:'no-store',signal:controller.signal,
        method:body?'POST':'GET',headers:body?{'Content-Type':'application/json','X-Harmony-CSRF':state.session?.csrf||''}:{},body:body?JSON.stringify(body):undefined});
      const result=await response.json().catch(error=>{
        if(error.name!=='SyntaxError')throw error;
        // Not every refusal is JSON: an older hub says it is busy in plain text.
        if(response.status===503||response.status===413)connection(true);
        throw Object.assign(Error(response.status===503?BUSY_MESSAGE:`Request failed (${response.status})`),{status:response.status});
      });
      return {response,result};
    };
    // A GET only reads, so it gets one more try after a network error. A POST is never sent again: the hub may have acted on it.
    const {response,result}=await attempt().catch(error=>{if(body||!(error instanceof TypeError))throw error;return attempt();});
    connection(true);
    if(!response.ok || result.ok===false) {throw Object.assign(Error(result.error||`Request failed (${response.status})`),{status:response.status});}
    return result;
  } catch(error) {
    // The browser's own wording ("signal is aborted without reason", "Failed to fetch", "Load failed") means nothing to a person.
    if(error.name==='AbortError') {connection(false);throw Object.assign(Error(TIMEOUT_MESSAGE),{timedOut:true});}
    if(error instanceof TypeError) {connection(false);throw Object.assign(Error(UNREACHABLE_MESSAGE),{unreachable:true});}
    throw error;
  }
  finally {clearTimeout(timeout);}
}
// Resolves with the finished operation, throws if the hub reports it failed.
async function operation(id, seconds=45) {
  const deadline=Date.now()+seconds*1000;
  while(Date.now()<deadline) {
    const op=await api('operations?id='+encodeURIComponent(id));
    if(['failed','cancelled','completed'].includes(op.state)) {
      if(op.state==='failed')throw Error(op.result?.error||'The hub could not complete this.');
      return op;
    }
    await sleep(80);
  }
  await api('operations',{id,action:'cancel'});throw Error('Operation timed out and was cancelled.');
}
async function loadDevices() {
  const listRevision = state.config?.revision;
  const inventory=await api('devices'), bluetooth=await api('bluetooth/devices');
  // Built aside and swapped in whole: this runs again on every reconnect, and a remote that is already on screen
  // looks its devices up here, so the list must never be half filled while the requests are in flight.
  const list=[...(inventory.devices||[]).map(d=>({...d,transport:'ir'})),...(bluetooth.devices||[]).map(d=>({...d,transport:'bluetooth'}))];
  // Rokus are an extra: if this one request fails the other devices still show, and the Rokus already known stay
  // (their buttons are still on screen). An answer, even an empty one, is the truth: a removed Roku goes.
  try {const network=await api('network/devices');list.push(...(network.devices||[]).map(d=>({...d,transport:'roku'})));}
  catch {list.push(...state.devices.filter(d=>d.transport==='roku'));}   // api() has flagged the connection
  state.devices=list;
  // The devices decide what the lock-screen buttons press (a removed Roku, say), so the app hears again.
  announceRunning();
  state.devicesRevision = listRevision;
}

const SCREEN_HANDLERS = ['onclick','onpointerdown','onpointermove','onpointerup','onpointercancel','onpointerleave','oncontextmenu','onkeydown','onsubmit','onchange','oninput'];
// Back from a screen about a saved device goes to its editor; without a device, to `otherwise`.
const ofDevice = otherwise => ([id]) => id ? routeHash('device-edit',id) : routeHash(otherwise);
const screens = {
  // render(ctx) fills ctx.content; ctx.params are the decoded route params.
  // tab: which bottom tab it belongs to (tab screens show the connectivity
  // icon and no back arrow); parent: where a drill-in screen's back arrow goes.
  activities: {title:'Activities', tab:'activities', render:renderActivities},
  devices: {title:'Devices', tab:'devices', render:renderDevices},
  setup: {title:'Setup', tab:'setup', reserveNotice:true, render:renderSetup},
  // Devices as the owner sets them up (the Devices tab is for using them).
  manage: {title:'Devices', parent:'setup', reserveNotice:true, render:renderManage},
  'device-edit': {title:'Edit device', parent:'manage', reserveNotice:true, render:renderDeviceEdit},
  'add-device': {title:'Add device', parent:'manage', reserveNotice:true, render:renderAddDevice},
  'add-bluetooth': {title:'Add device', parent:'add-device', reserveNotice:true, render:renderAddBluetooth},
  // Find, import and pick commands: with a device ID for that saved device, without one for the device being set up.
  'find-profile': {title:'Find a profile', parent:'add-device', backTo:ofDevice('add-device'), reserveNotice:true, render:renderFindProfile},
  'import-profile': {title:'Import a profile', parent:'add-device', backTo:ofDevice('add-device'), reserveNotice:true, render:renderImportProfile},
  'add-learn': {title:'Learn a command', parent:'add-device', reserveNotice:true, render:renderAddLearn},
  'add-details': {title:'Device details', parent:'add-device', backTo:()=>state.draft?.flow==='learn'?'#/add-learn':routeHash(state.draft?.pending?.from||'add-device'), reserveNotice:true, render:renderAddDetails},
  'pick-commands': {title:'Choose commands', parent:'add-details', backTo:([id])=>id?routeHash(state.pick?.from||'device-edit',id):'#/add-details', reserveNotice:true, render:renderPickCommands},
  'add-review': {title:'Review', parent:'add-details', backTo:()=>state.draft?.flow!=='learn'&&state.draft?.pending?.reviewed?'#/pick-commands':'#/add-details', reserveNotice:true, render:renderAddReview},
  'test-device': {title:'Test', parent:'manage', backTo:ofDevice('manage'), reserveNotice:true, render:renderTestDevice},
  'test-failed': {title:'No response', parent:'manage', backTo:ofDevice('manage'), reserveNotice:true, render:renderTestFailed},
  learn: {title:'Learn a command', parent:'manage', backTo:ofDevice('manage'), reserveNotice:true, render:renderLearn},
  'bluetooth-key': {title:'Add key command', parent:'manage', backTo:ofDevice('manage'), reserveNotice:true, render:renderBluetoothKey},
  'device-buttons': {title:'Remote buttons', parent:'manage', backTo:ofDevice('manage'), reserveNotice:true, render:renderDeviceButtons},
  // Rokus are devices: they are added from Add device, and Back goes to the device list.
  roku: {title:'Roku', parent:'manage', reserveNotice:true, render:renderRoku},
  update: {title:'Software update', parent:'setup', reserveNotice:true, render:renderUpdate},
  settings: {title:'Settings', parent:'setup', reserveNotice:true, render:renderSettings},
  controllers: {title:'Controllers', parent:'settings', reserveNotice:true, render:renderControllers},
  backups: {title:'Backups', parent:'settings', reserveNotice:true, render:renderBackups},
  mqtt: {title:'Home Assistant', parent:'settings', reserveNotice:true, render:renderMqtt},
  wifi: {title:'Wi-Fi', parent:'settings', reserveNotice:true, render:renderWifi},
  recovery: {title:'Reboot and recovery', parent:'settings', reserveNotice:true, render:renderRecovery},
  activity: {title:'Activity', parent:'activities', reserveNotice:true, render:renderActivityRemote},
  // Activities as the owner sets them up (the Activities tab is for using them).
  'manage-activities': {title:'Activities', parent:'setup', reserveNotice:true, render:renderManageActivities},
  'activity-new': {title:'Add activity', parent:'manage-activities', reserveNotice:true, render:renderActivityEdit},
  'activity-edit': {title:'Edit activity', parent:'manage-activities', reserveNotice:true, render:renderActivityEdit},
  'activity-order': {title:'Activity order', parent:'manage-activities', reserveNotice:true, render:renderActivityOrder},
  // The layout editor is a part of editing an activity, so Back goes there.
  edit: {title:'Edit remote', parent:'manage-activities', backTo:([id])=>routeHash('activity-edit',id), reserveNotice:true, render:renderEditor},
  device: {title:'Device', parent:'devices', reserveNotice:true, render:renderDeviceRemote},
};
// Shown instead of any address while this browser is not paired or the hub is not set up. The address is kept, so
// that page opens afterwards.
const GATES = {
  pairing: {title:'Harmony Hub', reserveNotice:true, render:renderPairing},
  waiting: {title:'Harmony Hub', reserveNotice:true, render:renderWaiting},
  'first-setup': {title:'Harmony Hub', reserveNotice:true, render:renderFirstSetup},
};
// The client remembers the last activity it started in localStorage, and checks it against the hub's
// own estimate (activities/state) so a change made elsewhere (Home Assistant, another phone) shows too.
const ACTIVITY_KEY = 'harmony-activity';
const activeActivity = () => state.config?.activities?.find(a=>a.id===readLocal(ACTIVITY_KEY));
// The Android app keeps Play / Mute / Volume − / Volume + / OK buttons on the lock screen while an
// activity runs. It cannot work out which command each one sends, so the page does:
// the same choice the hardware volume keys make. An empty string means nothing is running.
// OK is last so that released versions of the app, which keep the first four, never lose one of those to it.
const LOCK_SCREEN_BUTTONS = [['play','Play'],['mute','Mute'],['volumedown','Volume down'],['volumeup','Volume up'],['ok','OK']];
function announceRunning() {
  const activity = activeActivity();
  const buttons = activity ? LOCK_SCREEN_BUTTONS.flatMap(([slot,label])=>{
    const target = volumeTarget(activity,slot);
    return target ? [{key:slot, label, deviceId:target.device.id, command:target.command, transport:target.device.transport||'ir'}] : [];
  }) : [];
  try {window.HarmonyNative?.setRunningActivity?.(buttons.length ? JSON.stringify({id:activity.id, name:activity.name, buttons}) : '');} catch {/* no native bridge */}
}
// Remember which activity is running (or none, with '') and tell the app.
let lastLocalChange = 0;
let restoredActivity = false;   // the hub restarted and read what was running back from its memory: nothing has confirmed it since
function setRunningActivity(id) {lastLocalChange=Date.now();restoredActivity=false;writeLocal(ACTIVITY_KEY,id);announceRunning();}
// Take the hub's estimate of what is running. Empty or "-1" (stopped), an unknown id and a restarted
// hub all mean nothing is running. The hub writes its estimate a moment after a start or stop is
// reported done, so for a few seconds after this phone changes it the hub's answer is not trusted yet.
// Returns true when what the page shows changed.
const ACTIVITY_SETTLE_MS = 3000, ACTIVITY_POLL_MS = 5000;
async function syncHubActivity() {
  if(activityOperation||!state.config||Date.now()-lastLocalChange<ACTIVITY_SETTLE_MS)return false;
  const hub=await api('activities/state');
  if(activityOperation||Date.now()-lastLocalChange<ACTIVITY_SETTLE_MS)return false;   // a start or stop finished while asking
  const id=(state.config.activities||[]).some(a=>a.id===hub.activityId) ? hub.activityId : '';
  const restored=hub.restored===true, noticed=restored!==restoredActivity;
  restoredActivity=restored;
  if(id===readLocal(ACTIVITY_KEY))return noticed;
  writeLocal(ACTIVITY_KEY,id);announceRunning();
  return true;
}
const activityDevices = activity => [...new Set((activity.steps||[]).map(s=>s.deviceId).filter(Boolean))]
  .map(id=>state.devices.find(d=>d.id===id)?.name).filter(Boolean);
// A start, stop or fix that is in flight: {id, activityId, kind, shown}. `id` is empty until the hub has accepted it.
// Its progress is drawn on the row that was tapped, and only once it has run for BUSY_SHOW_MS, so a quick start
// shows nothing at all. Nothing is added to the list, so nothing moves.
let activityOperation = null;
let unknownActivity = '';   // the activity whose last start, stop or fix was cancelled or failed: its devices may be half switched
const BUSY_SHOW_MS = 400;
const SPINNER = '<svg class="spinner" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3a9 9 0 1 1-6.36 2.64"/></svg>';
const BUSY_WORDS = {start:'Starting…', fix:'Fixing device state…', stop:'Powering off…'};
const CANCEL_WORDS = {start:'Stop starting', fix:'Stop starting', stop:'Stop powering off'};
const NOT_UNDONE = 'Devices already switched stay as they are.';
// A stop is asked of the hub as "-1" and acts on whatever is running.
const busyActivityId = () => activityOperation ? (activityOperation.activityId==='-1' ? activeActivity()?.id : activityOperation.activityId) : null;
function announceStatus(text) {const live=$('sr-status');if(live)live.textContent=text;}

// After a hub restart the list starts with what the hub remembered, until the next start or stop. When the restart came
// in the middle of a switch no activity is claimed to be running, so no row has a Stop: it is offered here instead.
function restoredHtml() {
  // While a start or fix runs, what was restored is out of date.
  if(!restoredActivity||(activityOperation?.shown&&activityOperation.kind!=='stop'))return '';
  const running = activeActivity(), stopping = !running && activityOperation?.shown && activityOperation.kind==='stop';
  const text = running ? `The hub restarted and restored “${escape(running.name)}” as running. Nothing was sent. If it is off, say so.`
    : 'The hub restarted and restored the last activity, but not whether its devices are still on. Nothing was sent.';
  const buttons = stopping ? `<button class="row-cancel" type="button" data-cancel title="${NOT_UNDONE}"${activityOperation.id?'':' disabled'}>${CANCEL_WORDS.stop}</button>`
    : `${running?'':'<button type="button" data-stop>Power off</button>'}<button type="button" data-forget title="Forgets the activity. Nothing is sent.">It’s off</button>`;
  return `<div class="placeholder restored"><p>${stopping?BUSY_WORDS.stop:text}</p><div class="restored-actions">${buttons}</div></div>`;
}
function activityRow(activity) {
  const running = activeActivity()?.id===activity.id, id = escape(activity.id), name = escape(activity.name);
  const drawn = !!activityOperation?.shown, mine = drawn && busyActivityId()===activity.id;
  const unknown = !mine && unknownActivity===activity.id;
  const text = mine ? BUSY_WORDS[activityOperation.kind] : unknown ? 'Device state is unknown' : activityDevices(activity).join(' · ')||'No devices';
  const subtitle = `<small${unknown?' class="unknown"':''}>${escape(text)}</small>`;
  const lead = mine ? SPINNER : icon(running?'Power':'Play');
  const power = running ? (mine ? `<span class="row-icon row-power">${lead}</span>`
    : `<button class="row-icon row-power" type="button" data-stop aria-label="Stop ${name}" title="Stop">${lead}</button>`) : '';
  const action = mine
    ? `<button class="row-cancel" type="button" data-cancel title="${NOT_UNDONE}"${activityOperation.id?'':' disabled'}>${CANCEL_WORDS[activityOperation.kind]}</button>`
    : `<button class="row-action" type="button" data-fix="${id}" aria-label="Fix device state for ${name}" title="Fix device state">${icon('RefreshCw')}</button>`;
  return `<div class="row" data-running="${running}"${drawn&&!mine?' data-dim="true"':''}>
    ${power}
    <button class="row-main" type="button" data-open="${id}">${running?'':`<span class="row-icon">${lead}</span>`}<span class="row-text"><strong>${name}</strong>${subtitle}</span>${icon('ChevronRight')}</button>
    ${action}
  </div>`;
}
// Setup is a short list of links to screens here.
// The fifth column says the hub only lets the owner use it, so a controller is never shown it (it would
// only answer "Only the hub owner can..."). A new owner-only screen is hidden from controllers by
// adding it here with `true`; the screens themselves keep their message for a direct address.
const SETUP_LINKS = [
  ['#/update','Archive','Software update','Install a new version of the hub’s software',true],
  ['#/manage','Radio','Devices','Add infrared, Bluetooth or Roku devices; learn IR codes',true],
  ['#/manage-activities','SlidersHorizontal','Activities','Create activities; edit their steps and remote layouts',true],
  ['#/settings','Settings','Settings','Controllers, backups, Home Assistant, Wi-Fi and reboot',true],
];
// What this person can use in Setup. Pending and unpaired browsers never get here: they see the pairing screens.
const setupLinks = () => SETUP_LINKS.filter(link=>owner()||!link[4]);
// A controller can ask to become the owner by pressing the hub's Pair button, unless the hub says it has none.
const canGetFullAccess = () => !!state.session && !owner() && state.session.buttonAvailable!==false;
const hasHubAddress = () => typeof window.HarmonyNative?.changeHubAddress==='function';
const setupHasContent = () => owner() || canGetFullAccess() || hasHubAddress();
const HUB_NAME_MAX = 40;
// The Android app shows the hub's name in its toolbar; anywhere else this does nothing.
function announceHub() {
  try {window.HarmonyNative?.setHubName(state.config?.hubName||'');} catch {/* no native bridge */}
}
function hubNameForm() {
  return `<form class="hub-name"><label for="hub-name">Hub name</label>
    <div class="hub-name-row"><input id="hub-name" name="hub-name" value="${escape(state.config?.hubName||'')}" maxlength="${HUB_NAME_MAX}" placeholder="Living room" autocomplete="off" autocapitalize="words"><button class="save-button" type="submit">Save</button></div>
    <small>Shown at the top of the app. Leave blank to show the hub’s address.</small></form>`;
}
async function saveHubName(name) {
  const fresh = await api('configuration');
  fresh.hubName = name;
  await api('configuration',{revision:fresh.revision, configuration:fresh});
  state.config = await api('configuration');
  announceHub();
}
const linkRow = ([href,glyph,name,hint]) => `<div class="row"><a class="row-main" href="${href}"><span class="row-icon neutral">${icon(glyph)}</span><span class="row-text"><strong>${name}</strong><small>${hint}</small></span>${icon('ChevronRight')}</a></div>`;
const fullAccessRow = () => canGetFullAccess() ? `<div class="row"><button class="row-main" type="button" data-full-access><span class="row-icon neutral">${icon('LogIn')}</span><span class="row-text"><strong>Get full access</strong><small>Ask to become an owner; you will be asked to press the hub’s Pair button</small></span>${icon('ChevronRight')}</button></div>` : '';
// The hub starts a 90 s wait for its Pair button; boot() then shows the waiting screen.
async function askFullAccess() {try {await api('controllers/upgrade',{});await boot();} catch(error) {notice(error.message,true);}}
function renderSetup(ctx) {
  if(!setupHasContent())return placeholder(ctx,'There is nothing to set up here.');
  const hubAddress = hasHubAddress() ? `<div class="row"><button class="row-main" type="button" data-hub-address><span class="row-icon neutral">${icon('Wifi')}</span><span class="row-text"><strong>Hub address</strong><small>Change which hub this app connects to</small></span>${icon('ChevronRight')}</button></div>` : '';
  ctx.content.onclick = async event => {
    if(event.target.closest('[data-hub-address]')){try {window.HarmonyNative.changeHubAddress();} catch {/* no native bridge */}}
    else if(event.target.closest('[data-full-access]'))await askFullAccess();
  };
  ctx.content.innerHTML = (owner()?hubNameForm():'')+setupLinks().map(linkRow).join('')+fullAccessRow()+hubAddress;
  if(!owner())return;
  ctx.content.onsubmit = async event => {
    event.preventDefault();
    const name = ctx.content.querySelector('#hub-name').value.trim();
    try {await saveHubName(name);notice(name?'Hub name saved.':'Hub name cleared.');}
    catch(error) {notice(error.message,true);}
  };
}
// ---- Settings ----
// The theme is this browser's own choice.
const THEME_KEY = 'harmony-theme', THEMES = [['system','System'],['light','Light'],['dark','Dark']];
const currentTheme = () => readLocal(THEME_KEY,'system');
function applyTheme() {const root = document.documentElement;if(root)root.dataset.theme = currentTheme();}
const SETTINGS_LINKS = [
  ['#/controllers','LogIn','Controllers','Approve or revoke phones, browsers and Home Assistant'],
  ['#/backups','Archive','Backups','Export or restore this setup'],
  ['#/mqtt','House','Home Assistant','MQTT connection'],
  ['#/wifi','Wifi','Wi-Fi','Status, history and changing the network'],
  ['#/recovery','Power','Reboot and recovery','Restart the hub; recovery and security notes'],
];
const OWNER_ONLY_SETTINGS = 'Only the owner can change settings, pair controllers or export backups.';
// What a controller sees on every settings screen, `before` it whatever is not owner-only.
function refuseSettings(ctx, before='') {
  ctx.content.innerHTML = `${before}<div class="placeholder"><p>${OWNER_ONLY_SETTINGS}</p></div>${fullAccessRow()}`;
  ctx.content.onclick = async event => {if(event.target.closest('[data-full-access]'))await askFullAccess();};
}
// Runs an action once: its button is off until the hub has answered, so a second tap sends nothing. Failures are shown.
async function runOnce(button, task) {
  if(button?.disabled)return;
  if(button)button.disabled = true;
  try {await task();} catch(error) {notice(error.message,true);}
  finally {if(button)button.disabled = false;}
}
const settingField = (label, id, attributes='') => `<label for="${id}">${label}</label><input id="${id}" name="${id}" autocomplete="off" autocapitalize="none" spellcheck="false" ${attributes}>`;
function renderSettings(ctx) {
  const theme = `<div class="card-form"><h2>Appearance</h2><label for="theme">Theme</label><select id="theme" name="theme">${THEMES.map(([value,label])=>`<option value="${value}"${value===currentTheme()?' selected':''}>${label}</option>`).join('')}</select><small>For this browser only.</small></div>`;
  ctx.content.onchange = event => {if(event.target.closest('#theme')){writeLocal(THEME_KEY,event.target.value);applyTheme();}};
  if(!owner())return refuseSettings(ctx,theme);
  ctx.content.innerHTML = `<div class="list">${SETTINGS_LINKS.map(linkRow).join('')}</div>${theme}`;
}
function controllerRow(controller) {
  const name = escape(controller.name), action = controller.role==='pending' ? 'approve' : 'revoke', label = action==='approve' ? 'Approve' : 'Revoke';
  // The hub refuses to revoke the browser that asks, so it gets no button.
  const button = controller.id===state.session?.id ? '' : `<button class="row-button" type="button" data-controller="${escape(controller.id)}" data-does="${action}" aria-label="${label} ${name}">${label}</button>`;
  return `<div class="row"><div class="row-main"><span class="row-text"><strong>${name}</strong><small>${escape(controller.role)}</small></span></div>${button}</div>`;
}
function renderControllers(ctx) {
  if(!owner())return refuseSettings(ctx);
  ctx.content.innerHTML = '<div class="list" id="controllers"><div class="placeholder"><p>Loading paired controllers…</p></div></div>';
  const load = async () => {
    try {
      const controllers = await api('controllers');
      if(currentRoute().name==='controllers')$('controllers').innerHTML = controllers.map(controllerRow).join('');
    } catch(error) {
      if(currentRoute().name!=='controllers')return;
      $('controllers').innerHTML = '<div class="placeholder"><p>The paired controllers could not be read.</p></div>';
      notice(error.message,true);
    }
  };
  ctx.content.onclick = async event => {
    const button = event.target.closest('[data-controller]');if(!button)return;
    await runOnce(button,async()=>{await api('controllers',{id:button.dataset.controller, action:button.dataset.does});notice('');await load();});
  };
  return load();
}
const RESTORE_LIMIT_BYTES = 500000;
async function exportBackup(full) {
  if(full&&!confirm('This backup contains Wi-Fi and MQTT credentials and travels over local HTTP. Continue?'))return;
  const backup = await api('backups/'+(full?'full':'portable'));
  const url = URL.createObjectURL(new Blob([JSON.stringify(backup,null,2)],{type:'application/json'})), link = document.createElement('a');
  link.href = url;link.download = `harmony-${full?'sensitive-backup':'setup'}.json`;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
async function restoreBackup(file) {
  if(file.size>RESTORE_LIMIT_BYTES)throw Error('Backup exceeds the browser restore limit. Use the desktop installer.');
  const backup = JSON.parse(await file.text());
  if(!confirm('Replace the local setup with this backup? Existing native activities are restored only from the supplied backup.'))return;
  // This page can have been open for days, so the revision is read now: the hub refuses an old one.
  const {revision} = await api('configuration');
  await api('backups/restore',{backup, revision});
  try {
    state.config = await api('configuration');
    announceHub();
    await loadDevices();
  } catch {return notice('Setup restored, but the page could not refresh. Reload it to see the result.',true);}
  notice('Setup restored.');
}
function renderBackups(ctx) {
  if(!owner())return refuseSettings(ctx);
  ctx.content.innerHTML = `<div class="card-form"><h2>Export</h2>
      <button class="card-button" type="button" data-export="portable">Export setup</button><small>Devices, activities and remote layouts.</small>
      <button class="card-button" type="button" data-export="full">Sensitive hub backup</button><small>Also holds the Wi-Fi and MQTT passwords. Keep it private.</small></div>
    <div class="card-form"><h2>Restore</h2><label for="restore-file">Restore setup</label><input id="restore-file" type="file" accept=".json,application/json">
      <small>Replaces the devices, activities and layouts on the hub. You are asked first. Wi-Fi and MQTT passwords are not restored here; that needs the desktop installer.</small></div>`;
  ctx.content.onclick = async event => {
    const button = event.target.closest('[data-export]');
    if(button)await runOnce(button,()=>exportBackup(button.dataset.export==='full'));
  };
  ctx.content.onchange = async event => {
    const input = event.target.closest('#restore-file'), file = input?.files?.[0];if(!file)return;
    await runOnce(input,()=>restoreBackup(file));
    input.value = '';   // so the same file can be chosen again
  };
}
const MQTT_LABELS = {connected:'MQTT connected', connecting:'Connecting to MQTT...', waiting_for_hub:'Waiting for the hub service...', disconnected:'MQTT disconnected', disabled:'MQTT disabled'};
function mqttStatusText(mqtt) {
  if(!mqtt.enabled)return 'MQTT disabled';
  return (MQTT_LABELS[mqtt.status?.state]||'MQTT is starting...')+(mqtt.status?.error?`: ${mqtt.status.error}`:'');
}
// Also called by pollSession(), so the line follows the connection while the screen is open.
function showMqttStatus(text) {const line = $('mqtt-status');if(line)line.textContent = text;}
function renderMqtt(ctx) {
  if(!owner())return refuseSettings(ctx);
  ctx.content.innerHTML = `<form class="card-form"><h2>MQTT</h2><p class="card-status" id="mqtt-status" role="status">Checking MQTT connection...</p>
    <label class="check-row"><input id="mqtt-enabled" name="mqtt-enabled" type="checkbox">Enable MQTT</label>
    ${settingField('Broker','mqtt-host')}${settingField('Port','mqtt-port','type="number" inputmode="numeric" value="1883" min="1" max="65535"')}
    ${settingField('Username','mqtt-user')}${settingField('Password','mqtt-password','type="password"')}
    <small>The hub never shows the saved password. Leave it blank to keep it.</small>
    <button class="save-button" type="submit" id="mqtt-save" disabled>Save integration</button>
    <button class="card-button" type="button" data-mqtt-retry hidden>Try again</button></form>`;
  let loaded = false;
  ctx.content.onclick = event => {if(event.target.closest('[data-mqtt-retry]'))return renderMqtt(ctx);};
  ctx.content.onsubmit = async event => {
    event.preventDefault();
    if(!loaded)return;
    await runOnce($('mqtt-save'),async()=>{
      const mqtt = await api('integrations/mqtt',{enabled:$('mqtt-enabled').checked, host:$('mqtt-host').value, port:Number($('mqtt-port').value), username:$('mqtt-user').value, password:$('mqtt-password').value});
      showMqttStatus(mqttStatusText(mqtt));notice('MQTT settings saved.');
    });
  };
  return api('integrations/mqtt').then(mqtt=>{
    if(currentRoute().name!=='mqtt')return;
    showMqttStatus(mqttStatusText(mqtt));
    $('mqtt-enabled').checked = !!mqtt.enabled;$('mqtt-host').value = mqtt.broker?.host||'';
    $('mqtt-port').value = mqtt.broker?.port||1883;$('mqtt-user').value = mqtt.broker?.username||'';
    loaded = true;$('mqtt-save').disabled = false;
  }).catch(error=>{
    if(currentRoute().name!=='mqtt')return;
    showMqttStatus('MQTT connection status unavailable');notice(error.message,true);
    const retry = ctx.content.querySelector?.('[data-mqtt-retry]');if(retry)retry.hidden = false;
  });
}
// The network the hub is on now: name, address, and its state while it is not yet connected.
function wifiStatusText(net) {
  if(!net?.available||!net.ssid)return 'The hub did not report its network.';
  return `Connected to ${net.ssid}${net.ip?` (${net.ip})`:''}${net.state&&net.state!=='COMPLETED'?`, ${net.state.toLowerCase()}`:''}.`;
}
// Signal and reconnect count. Empty when the hub reports neither.
function wifiHealthText(net) {
  const parts = [];
  if(net?.state==='COMPLETED'&&Number.isFinite(net.signalDbm))parts.push(`Signal ${net.signalDbm} dBm (${net.signalDbm>=-60?'strong':net.signalDbm>=-70?'fair':net.signalDbm>=-80?'weak':'very weak'}).`);
  if(Number.isFinite(net?.reconnects))parts.push(`${net.reconnects===1?'1 reconnect':`${net.reconnects} reconnects`}${net.reconnectsSince?` since ${new Date(net.reconnectsSince*1000).toLocaleDateString()}`:''}.`);
  return parts.join(' ');
}
// The usual IEEE 802.11 reason codes in plain words; others show as their number only.
const WIFI_REASONS = {1:'unspecified',2:'authentication expired',3:'left the network',4:'no activity seen',5:'access point is full',6:'not authenticated',7:'not associated',8:'left the network',14:'message integrity failure',15:'key handshake timed out',16:'group key update timed out',23:'802.1X login failed'};
function wifiEventText(event) {
  if(event.event==='start')return 'Hub started';
  if(event.event==='up')return Number.isFinite(event.seconds)?`Reconnected after ${event.seconds} s`:'Connected';
  const why = event.silent ? 'the Wi-Fi service on the hub stopped answering' : event.reason ? `reason ${event.reason}${WIFI_REASONS[event.reason]?`, ${WIFI_REASONS[event.reason]}`:''}${event.local?' (ended by the hub)':''}` : 'no reason reported';
  return `Disconnected: ${why}${Number.isFinite(event.signalDbm)?`. Signal before: ${event.signalDbm} dBm`:''}`;
}
// Newest first.
const wifiLogHtml = net => [...(net?.events||[])].reverse().map(event=>`<li><strong>${escape(wifiEventText(event))}</strong><small>${event.time?escape(new Date(event.time*1000).toLocaleString()):'Time not known'}</small></li>`).join('');
function renderWifi(ctx) {
  if(!owner())return refuseSettings(ctx);
  ctx.content.innerHTML = `<div class="card-form"><h2>Current network</h2><p class="card-status" id="wifi-status" role="status">Checking the current network...</p>
      <p class="card-status" id="wifi-health" hidden></p>
      <details id="wifi-log" hidden><summary>Wi-Fi history</summary><ul class="event-list" id="wifi-events"></ul></details></div>
    <form class="card-form"><h2>Change Wi-Fi</h2>${settingField('Wi-Fi name','wifi-ssid')}${settingField('Wi-Fi password','wifi-password','type="password"')}
      <button class="save-button" type="submit" id="wifi-save">Change Wi-Fi</button>
      <small>The hub tries the new network for 90 seconds. Reconnect to it, come back here and confirm in that time, or it restores the old network.</small>
      <button class="card-button" type="button" data-confirm-wifi>Confirm new connection</button></form>`;
  ctx.content.onsubmit = async event => {
    event.preventDefault();
    await runOnce($('wifi-save'),async()=>{
      await api('network/wifi',{ssid:$('wifi-ssid').value, password:$('wifi-password').value});
      notice('Trying the new network. Reconnect and confirm it within 90 seconds, or the hub will restore the old network.');
    });
  };
  ctx.content.onclick = async event => {
    const button = event.target.closest('[data-confirm-wifi]');
    if(button)await runOnce(button,async()=>{await api('network/confirm',{});notice('New Wi-Fi connection confirmed.');await status();});
  };
  const status = () => api('network/status').then(net=>{
    if(currentRoute().name!=='wifi')return;
    const health = wifiHealthText(net), events = wifiLogHtml(net);
    $('wifi-status').textContent = wifiStatusText(net);
    $('wifi-health').textContent = health;$('wifi-health').hidden = !health;
    $('wifi-events').innerHTML = events;$('wifi-log').hidden = !events;
  },()=>{if(currentRoute().name==='wifi')$('wifi-status').textContent = 'The current network could not be read.';});
  return status();
}
function renderRecovery(ctx) {
  if(!owner())return refuseSettings(ctx);
  ctx.content.innerHTML = `<div class="card-form"><h2>Reboot</h2><button class="card-button" type="button" data-reboot>Reboot hub</button></div>
    <div class="card-form"><h2>Recovery</h2><p>USB recovery remains available through the desktop tool. A stock factory reset can remove this installation.</p>
      <p>Fresh setup is experimental until the separate blank-hub recovery test passes.</p></div>
    <div class="card-form"><h2>Security</h2><p class="warning">This connection uses local HTTP. Pairing does not encrypt traffic. Do not expose this hub to the internet.</p></div>`;
  ctx.content.onclick = async event => {
    const button = event.target.closest('[data-reboot]');
    if(!button||button.disabled||!confirm('Reboot the hub?'))return;
    await runOnce(button,async()=>{await api('maintenance/reboot',{});connection(false);notice('Hub is rebooting.');});
  };
}
// ---- Roku (network devices) ----
const ROKU_MODELS = {tv:'Roku TV', player:'Roku player or box'};
const ROKU_LIMIT = 8;  // the hub enforces the same limit
// The same rule the hub applies: only addresses on the home network.
const privateAddress = host => {
  const octet = '(0|[1-9]\\d{0,2})', m = new RegExp(`^${[octet,octet,octet,octet].join('\\.')}$`).exec(host);
  if(!m)return false;
  const [a,b,c,d] = m.slice(1).map(Number);
  return [a,b,c,d].every(n=>n<=255) && (a===10 || (a===172&&b>=16&&b<=31) || (a===192&&b===168));
};
const newRokuId = () => 'roku_'+Array.from({length:4},()=>Math.floor(Math.random()*256).toString(16).padStart(2,'0')).join('');
// Every change starts from the hub's current configuration and is one revision-checked write.
async function changeNetworkDevices(change) {
  const fresh = await api('configuration');
  fresh.networkDevices = change([...(fresh.networkDevices||[])]);
  await api('configuration',{revision:fresh.revision, configuration:fresh});
  // The write succeeded. Show it even if the refresh below fails (the next poll catches up).
  state.config = {...fresh, revision:fresh.revision+1};
  try {state.config = await api('configuration');await loadDevices();} catch {/* api() has flagged the connection */}
}
// ---- Favorite channels ----
const ROKU_CHANNELS_MAX = 12;
// A favorite becomes a command named after the channel, so it can't reuse a built-in command's name.
// Keep in step with local_roku.h (test_go_shell fails if they drift), plus the two hidden commands.
const ROKU_BUILTIN_NAMES = ['home','back','up','down','left','right','ok','menu','replay','rewind','play','fast forward','search',
  'power','power on','power off','volume up','volume down','mute','channel up','channel down','tv tuner','hdmi 1','hdmi 2','hdmi 3','hdmi 4','av','deviceinfo','listapps'];
// What the favorites sheet lists. `favorites` is the selection (id → name); `installed` is what the
// Roku reported, or null before it was asked. A channel can't be picked when its name would clash
// with a built-in command or another pick, or when the limit is reached.
function channelChoices(favorites, installed) {
  const list = installed ? installed.filter(c=>c&&typeof c.id==='string'&&typeof c.name==='string').map(c=>({...c})) : [...favorites].map(([id,name])=>({id,name}));
  if(installed)for(const [id,name] of favorites)if(!list.some(c=>c.id===id))list.push({id,name,gone:true});
  const builtin = new Set(ROKU_BUILTIN_NAMES), taken = new Set([...favorites.values()].map(name=>name.toLowerCase()));
  return list.map(c=>{
    const checked = favorites.has(c.id), lower = c.name.toLowerCase();
    let blocked = '';
    if(!checked) {
      if(builtin.has(lower))blocked = 'Name is used by a button';
      else if(taken.has(lower))blocked = 'Same name as another channel';
      else if(favorites.size>=ROKU_CHANNELS_MAX)blocked = `Up to ${ROKU_CHANNELS_MAX}`;
    }
    return {...c, checked, blocked};
  });
}
const channelRowHtml = (c, deviceId) => `<li><label class="channel-row${c.blocked?' blocked':''}"><input type="checkbox" data-channel="${escape(c.id)}" data-name="${escape(c.name)}"${c.checked?' checked':''}${c.blocked?' disabled':''}>${deviceId&&c.checked?`<img class="channel-icon" src="${escape(rokuIconUrl(deviceId,c.id))}" alt="" draggable="false">`:''}<span>${escape(c.name)}${c.gone?' <small>(not installed)</small>':''}${c.blocked?` <small>${escape(c.blocked)}</small>`:''}</span></label></li>`;
const channelsSheetHtml = name => `<div class="sheet-handle" aria-hidden="true"></div><h2 id="sheet-title">Favorite channels</h2>
  <p class="sheet-note" data-channel-status>Choose up to ${ROKU_CHANNELS_MAX} channels to show as buttons for ${escape(name)}.</p>
  <button class="add-row" type="button" data-find-channels>${icon('RefreshCw')}Find channels on the Roku</button>
  <ul class="channel-list" data-channel-list></ul>
  <div class="sheet-actions"><button class="save-button" type="button" data-save-channels>Save</button><button type="button" class="sheet-cancel sheet-done" data-sheet-cancel>Cancel</button></div>`;
function rokuRow(device) {
  const id = escape(device.id), name = escape(device.name);
  return `<div class="row"><div class="row-main"><span class="row-icon neutral">${icon('MonitorPlay')}</span><span class="row-text"><strong>${name}</strong><small>${escape(ROKU_MODELS[device.model]||'Roku')} · ${escape(device.host)}</small></span></div>
    <button class="row-action" type="button" data-roku-channels="${id}" aria-label="Favorite channels for ${name}" title="Favorite channels">${icon('LayoutGrid')}</button>
    <button class="row-action" type="button" data-roku-test="${id}" aria-label="Test ${name}" title="Test the connection">${icon('RefreshCw')}</button>
    <button class="row-action" type="button" data-roku-remove="${id}" aria-label="Remove ${name}" title="Remove">${icon('Minus')}</button></div>`;
}
function rokuHtml() {
  const list = state.config?.networkDevices||[];
  return `<div class="list">${list.map(rokuRow).join('')||'<div class="placeholder"><p>No Roku yet. Add one below.</p></div>'}</div>
    <form class="card-form"><h2>Add a Roku</h2>
      <label for="roku-name">Name</label><input id="roku-name" name="roku-name" maxlength="64" placeholder="Living room Roku" autocomplete="off" autocapitalize="words" required>
      <label for="roku-model">Type</label><select id="roku-model" name="roku-model">${Object.entries(ROKU_MODELS).map(([value,label])=>`<option value="${value}">${label}</option>`).join('')}</select>
      <label for="roku-host">Address</label><input id="roku-host" name="roku-host" inputmode="decimal" placeholder="192.168.1.50" autocomplete="off" required>
      <small>Find it on the Roku under Settings › Network › About, and reserve it in your router so it doesn’t change. Turn on network control on the Roku (Settings › System › Advanced system settings › Control by mobile apps).</small>
      <button class="save-button" type="submit"${list.length>=ROKU_LIMIT?' disabled':''}>Add Roku</button>${list.length>=ROKU_LIMIT?`<small>The hub holds up to ${ROKU_LIMIT} Rokus.</small>`:''}</form>`;
}
// ---- Software update ----
// Installs a signed release file the way tools/push_release.py does: the hub verifies the signature
// against the key it was given, restarts, runs its startup health check, and goes back to the old
// software on its own if that fails. This page only uploads the file and reports which happened.
const UPDATE_CHUNK_BYTES = 8192;   // sent as hex, so twice as long; the hub takes up to 32768 hex characters
const pauses = {wait: ms=>sleep(ms), now: ()=>Date.now()};   // the tests replace these so waiting costs nothing
let updateBusy = false;   // one install at a time, even if the screen is left and opened again
const base64Bytes = text => Uint8Array.from(atob(text), ch=>ch.charCodeAt(0));
const hexOf = bytes => Array.from(bytes, b=>b.toString(16).padStart(2,'0')).join('');
function parseRelease(text) {
  const notBundle = Error('That file is not a hub release bundle.');
  let release;
  try {release = JSON.parse(text);} catch {throw Error('That file is not a hub release (it is not JSON).');}
  const isObject = value => value!==null&&typeof value==='object'&&!Array.isArray(value);
  if(!isObject(release)||typeof release.manifest!=='string'||typeof release.signature!=='string'||!isObject(release.files))throw notBundle;
  let manifest;
  try {manifest = JSON.parse(release.manifest);} catch {throw Error('That release’s manifest is damaged.');}
  if(!isObject(manifest)||!manifest.version||!Array.isArray(manifest.files)||!manifest.files.length||!manifest.files.every(f=>isObject(f)&&typeof f.name==='string'))
    throw Error('That release has no version or file list.');
  const missing = manifest.files.filter(f=>typeof release.files[f.name]!=='string').map(f=>f.name);
  if(missing.length)throw Error(`The release is missing files it lists: ${missing.join(', ')}.`);
  return {release, manifest};
}
// The hub goes down, comes back, and finishes its health check. Each wait has a time limit.
async function waitForHub(version, say) {
  const answers = async () => {try {await api('session');return true;} catch {return false;}};
  const within = seconds => {const end = pauses.now()+seconds*1000;return () => pauses.now()<end;};
  say('The hub is restarting…');
  for(let open=within(60);open()&&await answers();)await pauses.wait(2000);
  let back = false;
  for(let open=within(300);!(back=await answers())&&open();)await pauses.wait(2000);
  if(!back)throw Error('The hub has not come back after five minutes. If the new software fails to start it restores the old one by itself; check the hub.');
  say('The hub is back. Waiting for its startup check…');
  let status = null;
  for(let open=within(180);;) {
    try {status = await api('updates/status');} catch {status = null;}
    if((status&&!status.pending)||!open())break;
    await pauses.wait(2000);
  }
  if(!status||status.pending)throw Error('The hub is running but its startup check has not finished. Open this page again later to see the result.');
  const result = status.result||'';
  if(result.startsWith('Rolled back'))return {outcome:'rolled-back', version:status.version, result};
  return {outcome:status.version===version?'ok':'unclear', version:status.version, result};
}
async function installRelease({release, manifest}, say) {
  // Decode everything first: a damaged file is found before the hub is told anything.
  const blobs = manifest.files.map(entry => {
    let raw;
    try {raw = base64Bytes(release.files[entry.name]);} catch {throw Error(`${entry.name} in that release is damaged.`);}
    if(entry.size!==undefined&&raw.length!==entry.size)throw Error(`${entry.name} in that release is not the size it should be.`);
    return {name:entry.name, raw};
  });
  await api('updates/begin',{manifest:release.manifest, signature:release.signature});
  for(const {name, raw} of blobs) {
    for(let offset=0;offset<raw.length;offset+=UPDATE_CHUNK_BYTES) {
      await api('updates/chunk',{name, offset, hex:hexOf(raw.slice(offset,offset+UPDATE_CHUNK_BYTES))});
      say(`Uploading ${name}… ${Math.min(100,Math.round((offset+UPDATE_CHUNK_BYTES)/raw.length*100))}%`);
    }
  }
  await api('updates/apply',{});
  return waitForHub(manifest.version, say);
}
// The Android app lets the screen go off outside remotes; an upload must not be cut short by that.
function keepScreenOn(busy) {try {window.HarmonyNative?.setKeepScreenOn?.(busy);} catch {/* no native bridge */}}
function renderUpdate(ctx) {
  if(!owner())return placeholder(ctx,'Only the hub owner can install software updates.');
  ctx.content.innerHTML = `<div class="card-form"><h2>Hub software</h2>
    <p class="update-version" data-update-version>Checking the installed version…</p>
    <label for="update-file">Update file</label>
    <input id="update-file" type="file" accept=".json,application/json">
    <small>Choose the <strong>hub-release-….json</strong> file you were given. The hub checks that it is signed with its trusted key, restarts, and goes back to its previous software by itself if the new software doesn’t start properly.</small>
    <button class="save-button" type="button" data-install-update disabled>Install update</button>
    <p class="update-status" role="status" data-update-status></p>
    <button class="add-row" type="button" data-reload hidden>Reload to use the new version</button></div>`;
  const node = sel => ctx.content.querySelector(sel);
  const onScreen = () => ctx.content.isConnected && currentRoute().name==='update';
  let chosen = null;
  const say = text => {if(onScreen())node('[data-update-status]').textContent = text;};
  const showVersion = status => {
    if(!onScreen())return;
    node('[data-update-version]').textContent = status
      ? `Installed: ${status.version?`version ${status.version}`:'version not recorded'}${status.pending?' (still being checked)':''}.`
      : 'The installed version could not be read.';
  };
  api('updates/status').then(showVersion,()=>showVersion(null));
  ctx.content.onchange = async event => {
    if(!event.target.closest?.('#update-file'))return;
    chosen = null;node('[data-install-update]').disabled = true;
    const file = event.target.files?.[0];
    if(!file)return say('');
    try {
      if(file.size>6_000_000)throw Error('That file is too large to be a hub release.');
      chosen = parseRelease(await file.text());
      say(`Ready to install version ${chosen.manifest.version}.`);
      node('[data-install-update]').disabled = false;
    } catch(error) {say(error.message);notice('',false);}
  };
  ctx.content.onclick = async event => {
    if(event.target.closest('[data-reload]'))return location.reload();
    if(!event.target.closest('[data-install-update]')||!chosen||updateBusy)return;
    if(!await ensureOnline())return say(OFFLINE_NOTICE);
    const version = chosen.manifest.version;
    if(!confirm(`Install version ${version}? The hub will restart, which takes a minute or two.`))return;
    updateBusy = true;node('[data-install-update]').disabled = true;
    keepScreenOn(true);
    try {
      const done = await installRelease(chosen, say);
      if(done.outcome==='ok') {
        say(`Updated: the hub is running version ${done.version}.`);
        chosen = null;   // installing the same file again needs choosing it again
        if(onScreen())node('[data-reload]').hidden = false;
      } else if(done.outcome==='rolled-back') {
        say(`The hub went back to ${done.version?`version ${done.version}`:'its previous software'}: ${done.result}.`);
        if(onScreen())notice('The update did not start properly, so the hub restored its previous software.',true);
      } else say(`The hub reports version ${done.version||'(unknown)'}, not ${version}. ${done.result}`);
      api('updates/status').then(showVersion,()=>{});
    } catch(error) {say(error.message);if(onScreen())notice(error.message,true);}
    finally {keepScreenOn(false);updateBusy = false;if(onScreen()&&chosen)node('[data-install-update]').disabled = false;}
  };
}
function renderRoku(ctx) {
  if(!owner())return placeholder(ctx,'Only the hub owner can add or change a Roku.');
  const draw = () => {ctx.content.innerHTML = rokuHtml();};
  draw();
  const onScreen = () => ctx.content.isConnected && currentRoute().name==='roku';
  const say = (message, error=false) => {if(onScreen())notice(message,error);};
  // Pick which of the Roku's channels get a button of their own.
  const openChannels = device => {
    const sheet = $('sheet'), favorites = new Map((device.channels||[]).map(c=>[c.id,c.name]));
    let installed = null, busy = false;
    // An answer can arrive after the sheet was closed (or reused for something else): then there is nothing to update.
    const status = text => {const node = sheet.open && sheet.querySelector('[data-channel-status]');if(node)node.textContent = text;};
    const redraw = () => {const node = sheet.open && sheet.querySelector('[data-channel-list]');if(node)node.innerHTML = channelChoices(favorites,installed).map(c=>channelRowHtml(c,device.id)).join('') || '<li class="sheet-note">None chosen yet.</li>';};
    presentSheet(sheet, channelsSheetHtml(device.name), async event => {
      if(busy)return;
      if(event.target.closest('[data-find-channels]')) {
        busy = true;status('Asking the Roku…');
        try {
          const queued = await api('commands/send',{deviceId:device.id, command:'ListApps', transport:'roku', mode:'tap'});
          const answer = (await operation(queued.id,15)).result, apps = answer?.apps;
          // No list at all means the Roku did not answer properly, which is not the same as having no channels.
          if(!Array.isArray(apps))throw Error('The Roku did not list its channels.');
          installed = apps;
          const unusable = Number(answer.skipped)||0;
          status(`Found ${installed.length} channel${installed.length===1?'':'s'}.${unusable?` ${unusable} more can't be used as buttons.`:''}`);redraw();
        } catch(error) {status(error.message);}
        finally {busy = false;}
      } else if(event.target.closest('[data-save-channels]')) {
        busy = true;
        const channels = [...favorites].map(([id,name])=>({id,name}));
        try {
          await changeNetworkDevices(list=>list.map(d=>d.id===device.id?{...d,channels}:d));
          sheet.close();
          if(onScreen()){draw();say('Favorite channels saved.');}
        } catch(error) {status(error.message);}
        finally {busy = false;}
      }
    }, event => {
      const box = event.target.closest?.('[data-channel]');
      if(!box||busy)return;  // not while a save is running: what is saved is what was ticked when it started
      if(box.checked)favorites.set(box.dataset.channel,box.dataset.name);else favorites.delete(box.dataset.channel);
      redraw();
    });
    redraw();
  };
  ctx.content.onclick = async event => {
    const test = event.target.closest('[data-roku-test]'), remove = event.target.closest('[data-roku-remove]'), channels = event.target.closest('[data-roku-channels]');
    if(channels) {
      const device = (state.config?.networkDevices||[]).find(d=>d.id===channels.dataset.rokuChannels);
      if(device)openChannels(device);
    } else if(test) {
      const id = test.dataset.rokuTest;
      try {
        say('Asking the Roku…');
        const queued = await api('commands/send',{deviceId:id, command:'DeviceInfo', transport:'roku', mode:'tap'});
        const result = await operation(queued.id,15);
        say(`Connected to ${result.result?.reply||'the Roku'}.`);
      } catch(error) {say(error.message,true);}
    } else if(remove) {
      const id = remove.dataset.rokuRemove, name = (state.config?.networkDevices||[]).find(d=>d.id===id)?.name||'this Roku';
      const using = (state.config?.activities||[]).filter(a=>[...(a.steps||[]),...(a.exitSteps||[]),...(a.screen?.cells||[]),...(a.screen?.pinned||[])].some(x=>x.deviceId===id)).map(a=>a.name);
      if(!confirm(using.length?`Remove ${name}? ${using.join(', ')} still ${using.length===1?'uses':'use'} it and will stop working there until you change ${using.length===1?'it':'them'}.`:`Remove ${name}?`))return;
      try {await changeNetworkDevices(list=>list.filter(d=>d.id!==id));if(onScreen()){draw();say('Removed.');}}
      catch(error) {say(error.message,true);}
    }
  };
  ctx.content.onsubmit = async event => {
    event.preventDefault();
    const name = ctx.content.querySelector('#roku-name').value.trim(), model = ctx.content.querySelector('#roku-model').value, host = ctx.content.querySelector('#roku-host').value.trim();
    if(!name)return say('Give the Roku a name.',true);
    if(!privateAddress(host))return say('Use the Roku’s address on your home network, like 192.168.1.50.',true);
    try {
      await changeNetworkDevices(list=>[...list,{id:newRokuId(), name, kind:'roku', model, host}]);
      if(onScreen()){draw();say('Roku added. Use the refresh button to test it.');}
    } catch(error) {say(error.message,true);}
  };
}
// ---- Devices: the list to edit, the editor, adding, learning and testing ----
// Every step is a screen of its own, so the phone's Back goes one step back. What a new infrared device has so far is
// kept in state.draft until it is saved or discarded; nothing reaches the hub before the last step.
const OWNER_ONLY_DEVICES = 'Only the hub owner can add or change devices.';
const DISCARD_SETUP = 'Discard this unsaved device setup?';
// A device ID after these names means commands for that saved device; without one they are steps of a new device's setup.
const SETUP_ROUTES = ['add-device','add-bluetooth','add-learn','add-details','add-review','find-profile','import-profile','pick-commands'];
const inSetup = ({name, params}) => SETUP_ROUTES.includes(name)&&!params.length;
let screenVisit = 0;   // counts the screens shown: an answer that arrives after leaving its screen must not touch the next one
let arriving = null;   // the message to show on the screen that is opened next
let setupHash = '';    // the setup step on screen, to stay on when someone declines to discard the setup
const onThisScreen = () => {const visit = screenVisit;return () => visit===screenVisit;};
// Opens a screen, with a message on it. `replace` leaves the current one out of the Back history.
function go(hash, message='', {error=false, replace=false}={}) {
  arriving = message ? [message,error] : null;
  if(replace||hash===location.hash)history.replaceState(null,'',hash);else history.pushState(null,'',hash);
  show();
}
// Runs a button's action once, saying what it is doing. An error is shown only while its screen is still there.
async function work(button, label, task) {
  if(button.disabled)return;
  const here = onThisScreen(), text = button.textContent;
  button.disabled = true;button.textContent = label;
  try {await task(here);} catch(error) {if(here())notice(error.message,true);}
  finally {button.disabled = false;button.textContent = text;}
}
async function refreshDevices() {
  // Read first and put in place last: an editor opened in between has the old revision with the old or new devices, so
  // the hub can still refuse what it saves. An answer that was overtaken by a save is older than what the page has.
  const fresh = await api('configuration');
  await loadDevices();
  if(!(fresh.revision<state.config?.revision)){state.config = fresh;state.devicesRevision = fresh.revision;}
}
// One revision-checked write. Without a `revision` it uses the hub's current one: this page can have been open for
// days, and adding or removing something overwrites nobody's work. The write is reported as done even if reading the
// result back fails (`stale`), so nobody is led to send it twice.
async function saveChange(path, body, revision) {
  const result = await api(path,{...body, revision:revision??(await api('configuration')).revision});
  try {await refreshDevices();return {result, stale:false};} catch {return {result, stale:true};}
}
// The same for a change to the configuration itself. `change` gets the hub's current one; false gives up.
async function saveConfiguration(change) {
  const fresh = await api('configuration');
  if(change(fresh)===false)return false;
  await api('configuration',{revision:fresh.revision, configuration:fresh});
  state.config = {...fresh, revision:fresh.revision+1};
  try {await refreshDevices();} catch {/* api() has flagged the connection */}
  return true;
}
const NOT_REFRESHED = 'but the view could not refresh. Reconnect to open it.';
const goSaved = (hash, what, stale, options={}) => go(hash, stale?`${what}, ${NOT_REFRESHED}`:`${what}.`, {...options, error:stale});
const editHash = device => routeHash('device-edit',device.id);
// The saved device a screen is about. Null (and an explanation on screen) when there is none to work on.
function ownDevice(ctx, transport='') {
  const device = owner() && state.devices.find(d=>d.id===ctx.params[0]);
  if(device&&(!transport||device.transport===transport))return device;
  placeholder(ctx, !owner()?OWNER_ONLY_DEVICES:device?'This is not available for this device.':'This device no longer exists.');
  return null;
}
// A setup step without its setup: the phone's Back after saving or discarding, or a reload. Back goes on to the screen before.
function staleStep(ctx, wasOpen) {
  ctx.content.innerHTML = '<div class="placeholder"><p>This device setup is no longer open.</p><a href="#/manage">Devices</a></div>';
  if(wasOpen)history.back();
}
const inputField = (label, id, value='', attributes='') => `<label for="${id}">${escape(label)}</label><input id="${id}" name="${id}" value="${escape(value)}" autocomplete="off" ${attributes}>`;
const actionRow = (href, glyph, name) => `<div class="row compact"><a class="row-main" href="${href}"><span class="row-icon neutral">${icon(glyph)}</span><span class="row-text"><strong>${name}</strong></span>${icon('ChevronRight')}</a></div>`;
const CANCEL_SETUP = '<button class="card-button" type="button" data-cancel-setup>Cancel setup</button>';
function deviceTypeOptions(selected='Television') {
  const types=['Television','Audio','Media Player','Other'];
  if(!types.includes(selected))types.unshift(selected);
  return types.map(type=>`<option ${type===selected?'selected':''}>${escape(type)}</option>`).join('');
}
function defaultLayout(commands) {
  return CONTROLS.map(([slot,label,,aliases])=>{const command=matchCommand(commands,aliases)?.name;
    if(slot==='play'&&norm(command)==='playpause')label='Play / pause';
    if(slot==='input'&&['inputup','inputnext'].includes(norm(command)))label='Next input';
    return {slot,label,command};}).filter(b=>b.command);
}
function deviceTestStatus(device) {
  if(!device.commands.length)return 'No commands yet';
  const record=state.config.deviceSetup?.[device.id];
  return record?.status==='responded'?`${record.testedCommand} confirmed`:record?.status==='no-response'?'Test did not respond':'Not tested here';
}
// ---- The list ----
function manageRow(device) {
  const name = escape(device.name), roku = device.transport==='roku', count = (device.commands||[]).length;
  const model = device.name===`${device.manufacturer} ${device.model}` ? '' : roku ? (device.model==='tv'?'Roku TV':'Roku player') : `${device.manufacturer||'Bluetooth'} ${device.model||device.type||''}`;
  const facts = `${count} ${count===1?'command':'commands'}${device.transport==='ir'?` · ${deviceTestStatus(device)}`:''}`;
  const inside = `<span class="row-icon neutral">${icon(Object.hasOwn(DEVICE_ICONS,device.type)?DEVICE_ICONS[device.type]:'Radio')}</span><span class="row-text"><strong>${name}</strong>${model?`<small>${escape(model)}</small>`:''}<small>${escape(facts)}</small></span>${icon('ChevronRight')}`;
  const remote = routeHash('device',device.id);
  if(!owner())return `<div class="row"><a class="row-main" href="${remote}" title="Open ${name} remote">${inside}</a></div>`;
  return `<div class="row"><a class="row-main" href="${roku?'#/roku':editHash(device)}" title="Edit ${name}">${inside}</a><a class="row-action" href="${remote}" aria-label="Open ${name} remote" title="Open ${name} remote">${icon('Radio')}</a></div>`;
}
const manageHtml = () => `${owner()?`<a class="add-row" href="#/add-device">${icon('Plus')}Add device</a>`:''}
  <div class="list">${state.devices.map(manageRow).join('')||'<div class="placeholder"><p>No saved devices.</p></div>'}</div>
  ${owner()&&state.devices.some(d=>d.transport==='roku')?'<p class="edit-hint">Rokus are managed on the <a href="#/roku">Roku screen</a>.</p>':''}`;
function renderManage(ctx) {
  const here = onThisScreen();let shown = '';
  const draw = () => {const html = manageHtml();if(html!==shown)ctx.content.innerHTML = shown = html;};
  draw();
  // The page may have been open for days: what is edited next starts from what the hub has now.
  return refreshDevices().then(()=>{if(here())draw();}, error=>{if(here()&&!$('notice').textContent)notice(error.message,true);});
}
// ---- The editor of a saved device, and the Bluetooth form ----
const BLUETOOTH_TYPES = [['btkeyboard','Bluetooth keyboard'],['fire','Fire TV'],['btkeyboard-nexus','Nexus keyboard'],['ps3','PlayStation 3'],['wii','Nintendo Wii']];
const BLUETOOTH_ACTIONS = [['pairing_on','Start pairing'],['adapter_status','Check pairing'],['pairing_off','Finish pairing']];
const bluetoothFields = (type, address) => `<label for="bt-type">Profile</label><select id="bt-type">${BLUETOOTH_TYPES.map(([value,label])=>`<option value="${value}"${value===type?' selected':''}>${label}</option>`).join('')}</select>
  ${inputField('Paired address','bt-address',address,'pattern="[0-9A-Fa-f:]{17}" autocapitalize="none" spellcheck="false"')}
  <div class="form-actions">${BLUETOOTH_ACTIONS.map(([action,label])=>`<button class="card-button" type="button" data-bluetooth="${action}">${label}</button>`).join('')}</div><pre id="bt-result" class="result" hidden></pre>`;
const bluetoothAction = button => work(button,'Asking the hub…',async here=>{
  const result = await api('bluetooth/pair',{action:button.dataset.bluetooth, type:$('bt-type').value, name:'Harmony Keyboard', bdaddr:$('bt-address').value});
  if(!here())return;
  notice('');$('bt-result').hidden = false;$('bt-result').textContent = result.responseRaw||result.error||'Pairing request sent.';
});
const makeFields = (manufacturer, model, type) => `<div class="fields"><div>${inputField('Brand','manufacturer',manufacturer,'required')}</div><div>${inputField('Model','model',model,'required')}</div></div>
  <label for="device-type">Device type</label><select id="device-type">${deviceTypeOptions(type||undefined)}</select>`;
function renderDeviceEdit(ctx) {
  const device = ownDevice(ctx);if(!device)return;
  if(device.transport==='roku')return go('#/roku','',{replace:true});   // changed on its own screen
  searchFor = '';   // Find profile starts again from this device
  const bluetooth = device.transport==='bluetooth', id = escape(device.id), revision = Math.min(state.devicesRevision ?? state.config.revision, state.config.revision), source = state.config.deviceSetup?.[device.id]?.source;
  const to = name => routeHash(name,device.id);
  ctx.setTitle(device.name);
  ctx.content.innerHTML = `<form class="card-form" id="device-form">${inputField('Name','device-name',device.name,'required maxlength="100"')}
      ${bluetooth?bluetoothFields(device.type||'btkeyboard',device.bdaddr||''):makeFields(device.manufacturer||'',device.model||'',device.type)}
      <div class="form-actions"><button class="save-button" type="submit" id="device-save">Save device</button><button class="card-button danger" type="button" data-delete-device>Delete device</button></div></form>
    ${bluetooth?'':`<div class="card-form"><h2>Test</h2><p class="card-status">${escape(deviceTestStatus(device))}</p>${source?`<small>${escape(source)}</small>`:''}<button class="card-button" type="button" data-test-device${device.commands.length?'':' disabled'}>Test a command</button></div>`}
    <h2 class="section-label">Commands</h2>
    <div class="list">${bluetooth?actionRow(to('bluetooth-key'),'Plus','Add key command'):actionRow(to('learn'),'Radio','Learn a command')+actionRow(to('find-profile'),'Search','Find profile')+actionRow(to('import-profile'),'Archive','Import profile')}${actionRow(to('device-buttons'),'SlidersHorizontal','Assign buttons')}</div>
    <div class="command-list">${device.commands.map(c=>`<div class="command-row"><span>${escape(c.name)}</span><button class="row-action" type="button" data-device="${id}" data-command="${escape(c.name)}" aria-label="Send ${escape(c.name)}" title="Send ${escape(c.name)}">${icon('Play')}</button></div>`).join('')}</div>`;
  bindCommands(ctx.content);
  ctx.content.onsubmit = event => {
    event.preventDefault();
    return work($('device-save'),'Saving…',async here=>{
      const text = name => bluetooth ? device[name]||'' : $(name).value;
      // These fields replace what the hub has, so the revision the form was opened with counts: the hub refuses it after a change elsewhere.
      const {stale} = await saveChange('devices',{action:'update', deviceId:device.id, name:$('device-name').value, transport:device.transport, manufacturer:text('manufacturer'), model:text('model'),
        type:bluetooth?$('bt-type').value:$('device-type').value, bdaddr:bluetooth?$('bt-address').value:''},revision);
      if(here())goSaved(editHash(device),'Device saved',stale);
    });
  };
  ctx.content.onclick = event => {
    const pairing = event.target.closest('[data-bluetooth]'), remove = event.target.closest('[data-delete-device]');
    if(pairing)return bluetoothAction(pairing);
    if(event.target.closest('[data-test-device]'))return go(to('test-device'));
    if(remove&&!remove.disabled&&confirm('Delete this device from the hub?'))return work(remove,'Deleting…',async here=>{
      const {stale} = await saveChange('devices',{action:'delete', deviceId:device.id, transport:device.transport});
      if(here())go('#/manage',stale?`Device deleted, ${NOT_REFRESHED}`:'',{error:stale, replace:true});
    });
  };
}
const transportSelect = selected => `<label for="transport">Control type</label><select id="transport">${[['ir','Infrared'],['bluetooth','Bluetooth keyboard / supported HID profile'],['roku','Roku (on your network)']].map(([value,label])=>`<option value="${value}"${value===selected?' selected':''}>${label}</option>`).join('')}</select>`;
function changeTransport(event, current) {
  const select = event.target.closest('#transport'), value = select?.value;
  if(!select||value===current)return;
  select.value = current;   // still right if the setup is kept, or on the way back
  if(value==='roku')location.hash = '#/roku';else go(value==='bluetooth'?'#/add-bluetooth':'#/add-device','',{replace:true});
}
function renderAddBluetooth(ctx) {
  if(!owner())return placeholder(ctx,OWNER_ONLY_DEVICES);
  ctx.content.innerHTML = `<form class="card-form" id="device-form">${transportSelect('bluetooth')}${inputField('Name','device-name','','required maxlength="100"')}${bluetoothFields('btkeyboard','')}
    <div class="form-actions"><button class="save-button" type="submit" id="device-save">Save Bluetooth device</button><button class="card-button" type="button" data-cancel-setup>Cancel</button></div></form>`;
  ctx.content.onchange = event => changeTransport(event,'bluetooth');
  ctx.content.onclick = event => {
    const pairing = event.target.closest('[data-bluetooth]');
    if(pairing)return bluetoothAction(pairing);
    if(event.target.closest('[data-cancel-setup]'))cancelSetup();
  };
  ctx.content.onsubmit = event => {
    event.preventDefault();
    return work($('device-save'),'Saving…',async here=>{
      const name = $('device-name').value;
      const {result, stale} = await saveChange('devices',{action:'create', deviceId:'', name, transport:'bluetooth', manufacturer:'', model:'', type:$('bt-type').value, bdaddr:$('bt-address').value});
      if(!here())return;
      state.draft = null;
      const saved = state.devices.find(d=>d.id===result.deviceId)||state.devices.filter(d=>d.transport==='bluetooth'&&d.name===name).at(-1);
      goSaved(saved?editHash(saved):'#/manage','Device saved',stale,{replace:true});
    });
  };
}
// ---- Setup of a new infrared device ----
// The steps the user sees. Learning replaces choosing commands from a profile, so it has one fewer.
const SETUP_FLOWS={profile:['Profile','Details','Commands','Review'],learn:['Learn','Details','Review']};
function setupProgress(name) {
  const steps=SETUP_FLOWS[state.draft?.flow==='learn'?'learn':'profile'],current=name==='Learn'||name==='Profile'?0:steps.indexOf(name);
  return `<ol class="setup-progress" aria-label="Device setup">${steps.map((label,i)=>`<li ${i===current?'aria-current="step"':''}>${i+1}. ${label}</li>`).join('')}</ol>`;
}
// A draft that holds something worth a "discard?" prompt (opening the add flow alone does not).
const draftStarted=()=>!!(state.draft&&(state.draft.commands?.length||state.draft.pending||state.draft.manufacturer||state.draft.model||state.draft.nameInput));
let setupSeen = false;   // a setup was opened since the page loaded, so its steps can be in the Back history
function startSetup() {setupSeen = true;state.retry = null;profileSearch = {};return {};}
function discardSetup() {
  if(state.draft?.saving){notice('Still saving the device. Wait for the hub to answer.',true);return false;}
  if(draftStarted()&&!confirm(DISCARD_SETUP))return false;
  state.draft = null;return true;
}
function cancelSetup() {if(discardSetup())go('#/manage');}
// The address changed: Back, a link or the back arrow. Leaving an unsaved setup asks first; declining puts its step back.
function routeChanged() {
  if(!state.config||state.gate)return;
  if(location.hash!==shownHash&&!mayLeave()){history.pushState(null,'',shownHash);return;}
  if(state.draft&&!inSetup(currentRoute())&&!discardSetup()){history.pushState(null,'',setupHash);return;}
  show();
}
// Whether a step of the setup can be drawn. `ready` says if the draft has got this far.
function setupReady(ctx, ready=()=>true) {
  if(!owner()){placeholder(ctx,OWNER_ONLY_DEVICES);return false;}
  if(state.draft&&ready(state.draft))return true;
  staleStep(ctx,setupSeen);return false;
}
const hasDetails = draft => !!(draft.manufacturer&&draft.model);
function renderAddDevice(ctx) {
  if(!owner())return placeholder(ctx,OWNER_ONLY_DEVICES);
  const draft = state.draft ||= startSetup();
  draft.flow = 'profile';searchAgain = false;
  ctx.content.innerHTML = `${setupProgress('Profile')}<div class="card-form">${transportSelect('ir')}</div>
    <p class="edit-hint">Start from a profile or a remote. You will check the device details next.</p>
    <div class="list">${actionRow('#/find-profile','Search','Find a profile')}${actionRow('#/import-profile','Archive','Import a profile file')}${actionRow('#/add-learn','Radio','Learn from a remote')}
      ${draft.commands?.length?actionRow(hasDetails(draft)?'#/add-review':'#/add-details','Check','Review selected commands'):''}</div>
    <div class="form-actions">${CANCEL_SETUP}</div>`;
  ctx.content.onchange = event => changeTransport(event,'ir');
  ctx.content.onclick = event => {if(event.target.closest('[data-cancel-setup]'))cancelSetup();};
}
let parserLoading = null;
// The file readers are large and only needed here, so the daily screens do not load them.
function loadProfileParser() {
  if(window.harmonyParseProfile)return Promise.resolve();
  return parserLoading ||= new Promise((resolve,reject)=>{
    const script = document.createElement('script');script.src = '/profiles.js';script.onload = resolve;
    script.onerror = () => {script.remove();reject(Error(UNREACHABLE_MESSAGE));};
    document.head.append(script);
  }).catch(error=>{parserLoading = null;throw error;});
}
const PROFILE_LIMIT = 2*1024*1024;
// The commands of a chosen profile file: the ones the hub can send, basic controls first.
async function readProfile({text, path, source}) {
  if(text.length>PROFILE_LIMIT)throw Error('Profile is too large.');
  await loadProfileParser();
  const rows=window.harmonyParseProfile(text,source,path),supported=rows.filter(r=>r.keycode||r.raw);
  if(!supported.length)throw Error('No supported commands found in this file.');
  const basics=new Set(defaultLayout(supported).map(b=>b.command));
  supported.sort((a,b)=>Number(basics.has(b.name))-Number(basics.has(a.name)));
  return {supported, basics, excluded:rows.length-supported.length,
    selected:new Set(supported.flatMap((r,i)=>supported.length<=40||basics.has(r.name)?[i]:[]))};
}
// A profile (found or imported) is chosen: show the details it implies, then pick its commands.
// For a saved device that is getting more commands, go straight to them. `from` is the screen it was chosen on.
async function chooseProfile(device, here, text, path, source, from, meta=null) {
  const pending = {text, path, source, from}, draft = state.draft;
  if(device) {
    const chosen = {...pending, deviceId:device.id, ...await readProfile(pending)};
    if(here()){state.pick = chosen;go(routeHash('pick-commands',device.id));}
    return;
  }
  // After "Try another profile" the details the user already entered stay; otherwise a new profile fills them in.
  if(draft.profilePath!==path)Object.assign(draft,draft.detailsLocked?{profilePath:path}:{profilePath:path,nameInput:'',nameHint:meta?'':path.split('/').pop().replace(/\.[^.]+$/,''),
    manufacturer:meta?.brand||'',model:meta?.model||'',type:meta?.deviceType||profileSearch.type||'',typeKnown:!!meta?.deviceType});
  draft.flow = 'profile';draft.pending = pending;
  go('#/add-details');
}
const learning = draft => draft.flow==='learn'||!draft.pending;
function renderAddDetails(ctx) {
  if(!setupReady(ctx,draft=>draft.pending||draft.commands?.length))return;
  const draft = state.draft, learn = learning(draft);
  ctx.content.innerHTML = `${setupProgress('Details')}<form class="card-form" id="details-form">${draft.profilePath&&!learn?`<p class="card-status">${escape(profileTitle(draft.profilePath))}</p>`:''}
    ${inputField('Name (optional)','device-name',draft.nameInput||'',`maxlength="100" placeholder="${escape(draft.nameHint||'Brand and model')}"`)}${makeFields(draft.manufacturer||'',draft.model||'',draft.type)}
    ${draft.profilePath&&!learn&&!draft.typeKnown?'<small>This profile does not say what kind of device it is. Check the type.</small>':''}
    <div class="form-actions"><button class="save-button" type="submit" id="details-next">Continue</button>${CANCEL_SETUP}</div></form>`;
  const keep = () => {
    const manufacturer=$('manufacturer').value.trim(),model=$('model').value.trim(),nameInput=$('device-name').value.trim();
    Object.assign(draft,{nameInput,name:nameInput||`${manufacturer} ${model}`,manufacturer,model,type:$('device-type').value});
  };
  ctx.content.oninput = ctx.content.onchange = keep;   // kept as it is typed: Back can leave this screen at any time
  ctx.content.onclick = event => {if(event.target.closest('[data-cancel-setup]'))cancelSetup();};
  ctx.content.onsubmit = event => {
    event.preventDefault();keep();
    if(!draft.manufacturer||!draft.model)return notice('Enter a brand and a model.',true);
    if(learn)return go('#/add-review');
    return work($('details-next'),'Loading…',async here=>{
      const {text, path, source, from} = draft.pending, read = await readProfile(draft.pending);
      if(!here())return;
      draft.pending = {text, path, source, from, ...read};   // a fresh choice of commands
      go('#/pick-commands');
    });
  };
}
function profilePayload(rows) {return rows.map(r=>`${String(r.name).replace(/[|"\r\n\\]/g,' ').slice(0,96).trim()}|${r.raw?'raw|'+r.raw:r.keycode}`).join('\n');}
function renderPickCommands(ctx) {
  const saved = ctx.params.length>0, device = saved ? ownDevice(ctx,'ir') : null;
  if(saved&&!device)return;
  if(saved&&(!state.pick||state.pick.deviceId!==device.id))return staleStep(ctx,!!state.pick);
  if(!saved&&!setupReady(ctx,draft=>draft.pending?.supported))return;
  const draft = state.draft, chosen = saved ? state.pick : draft.pending, {supported, basics, selected, excluded, path} = chosen;
  ctx.content.innerHTML = `${saved?'':setupProgress('Commands')}<form id="profile-form" class="pick-form">
      <p class="card-status">${escape(profileTitle(path))}</p><small>${supported.length} available${excluded?`; ${excluded} unsupported, excluded`:''}</small>
      ${inputField('Filter commands','profile-filter','','type="search"')}
      <div class="form-actions">${[['basic','Basic controls'],['all','Select all'],['none','Clear']].map(([value,label])=>`<button class="card-button" type="button" data-select="${value}">${label}</button>`).join('')}</div>
      <div id="profile-commands" class="channel-list">${supported.map((r,i)=>`<label class="channel-row"><input type="checkbox" name="command" value="${i}"${selected.has(i)?' checked':''}><span>${escape(r.name)}</span></label>`).join('')}</div>
      <div class="pinned"><p id="selection-count" class="card-status" role="status"></p><button class="save-button" type="submit" id="accept-profile">${saved?'Save selected commands':'Review remote'}</button></div></form>`;
  const update = () => {$('selection-count').textContent = `${selected.size} ${selected.size===1?'command':'commands'} selected`;$('accept-profile').disabled = !selected.size;};
  update();
  ctx.content.onchange = event => {
    const box = event.target.closest('[name=command]');if(!box)return;
    if(box.checked)selected.add(+box.value);else selected.delete(+box.value);
    update();
  };
  ctx.content.oninput = event => {
    const filter = event.target.closest('#profile-filter');if(!filter)return;
    $('profile-commands').querySelectorAll('label').forEach((row,i)=>{row.hidden = !supported[i].name.toLowerCase().includes(filter.value.toLowerCase());});
  };
  ctx.content.onclick = event => {
    const which = event.target.closest('[data-select]')?.dataset.select;if(!which)return;
    selected.clear();supported.forEach((r,i)=>{if(which==='all'||which==='basic'&&basics.has(r.name))selected.add(i);});
    $('profile-commands').querySelectorAll('input').forEach(input=>{input.checked = selected.has(+input.value);});update();
  };
  ctx.content.onsubmit = event => {
    event.preventDefault();
    const commands = supported.filter((r,i)=>selected.has(i));
    if(!commands.length)return;
    if(!saved) {
      // Coming back from the review keeps the buttons assigned there, less those whose command is gone.
      const layout = chosen.reviewed ? draft.layout.filter(b=>commands.some(c=>c.name===b.command)) : defaultLayout(commands);
      chosen.reviewed = true;Object.assign(draft,{commands, source:path, layout});
      return go('#/add-review');
    }
    return work($('accept-profile'),'Saving…',async here=>{
      const before = commandNames(device.id);
      let {stale} = await saveChange('commands/import',{deviceId:device.id, payload:profilePayload(commands)});
      stale = !(await addButtons(device.id,before)) || stale;
      state.pick = {};
      if(here())goSaved(editHash(device),'Commands saved locally',stale,{replace:true});
    });
  };
}
// Find and Import work for a new device (its setup) and for a saved one. Undefined: neither, and the screen says why.
function profileTarget(ctx) {
  if(ctx.params.length)return ownDevice(ctx,'ir')||undefined;
  return setupReady(ctx) ? null : undefined;
}
function renderImportProfile(ctx) {
  const device = profileTarget(ctx);if(device===undefined)return;
  ctx.content.innerHTML = `${device?'':setupProgress('Profile')}<div class="card-form"><label for="profile-file">Profile file (up to 2 MB)</label><input id="profile-file" type="file" accept=".json,.ir,.csv,.conf,.xml,.txt,.girr"><small>Flipper IR, Pronto, LIRC, GIRR, CSV or JSON</small></div>`;
  ctx.content.onchange = async event => {
    const file = event.target.closest('#profile-file')?.files[0], here = onThisScreen();if(!file)return;
    try {
      if(file.size>PROFILE_LIMIT)throw Error('Profile exceeds the 2 MB import limit.');
      const text = await file.text();
      if(here())await chooseProfile(device,here,text,file.name,'custom','import-profile');
    } catch(error) {if(here())notice(error.message,true);}
  };
}
const profileNorm=value=>String(value).toLowerCase().replace(/[^a-z0-9]/g,'');
function profileTitle(path) {return path.split('/').pop().replace(/\.(ir|csv|json|lircd?|conf|girr)$/i,'').replace(/_/g,' ');}
// The community index (Flipper-IRDB) is a git tree. Hand-curated profiles are Category/Brand/Model.ir (a few have
// an extra level). _Converted_/Format/Letter/Brand[/Kind]/File.ir holds ~7,000 converted ones with no category;
// the CSV ones name a kind of device in the folder before the file.
const PROFILE_TYPES=['Television','Audio','Media Player','Other'];
const TYPE_BY_CATEGORY={TVs:'Television',Projectors:'Television',Monitors:'Television',Touchscreen_Displays:'Television',Digital_Signs:'Television',
  Audio_and_Video_Receivers:'Audio',SoundBars:'Audio',Speakers:'Audio',CD_Players:'Audio',MiniDisc:'Audio',Car_Multimedia:'Audio',
  'Blu-Ray':'Media Player',DVD_Players:'Media Player',Streaming_Devices:'Media Player',Cable_Boxes:'Media Player',VCR:'Media Player',Laserdisc:'Media Player',Consoles:'Media Player',TV_Tuner:'Media Player','DVB-T':'Media Player'};
const KIND_WORDS=[['Media Player',['dvd','vcr','bluray','blu','cable','catv','satellite','sat','stb','dvr','tivo','player','streaming','console','settop']],
  ['Television',['tv','tvs','hdtv','television','projector','monitor','display']],['Audio',['audio','receiver','amplifier','amp','stereo','tuner','cd','speaker','soundbar']]];
// What a device-kind word in a folder or file name says it is ('' when it says nothing).
const typeOfWords = text => {const words=text.toLowerCase().split(/[^a-z0-9]+/);return KIND_WORDS.find(([,list])=>list.some(w=>words.includes(w)||words.includes(w+'s')))?.[0]||'';};
// A repository the user added is read by folder depth: 'brand' is Brand/Model.ext, 'category' is Category/Brand/Model.ext
// (paths are counted from the source's folder). Anything shallower has no brand, and the path is shown instead.
function genericProfileMeta(path,layout) {
  const folders=path.split('/').slice(0,-1),category=layout==='category'?folders[0]||'':'',brand=((layout==='category'?folders[1]:folders[0])||'').replace(/_/g,' ');
  const title=profileTitle(path),bn=profileNorm(brand);
  let model=title;
  if(bn&&profileNorm(title).startsWith(bn)){let seen='',n=0;while(n<title.length&&seen.length<bn.length){seen+=profileNorm(title[n]);n++;}model=title.slice(n).replace(/^[\s_:-]+/,'')||title;}
  if(bn&&profileNorm(model)===bn)model='';
  return {brand,model,deviceType:TYPE_BY_CATEGORY[category]||typeOfWords(category)||typeOfWords(`${folders.join(' ')} ${title}`),curated:true};
}
function profileMeta(path,layout='flipper') {
  if(layout!=='flipper')return genericProfileMeta(path,layout);
  const p=path.split('/'),converted=p[0]==='_Converted_';
  let brand='',kind='';
  if(converted){brand=p[3]||'';kind=p.length>5?p[4]:'';}
  else if(p[0]==='Car_Multimedia'&&p.length>3)brand=p[2];
  else if(p.length>2)brand=p[1];
  brand=brand.replace(/_/g,' ');
  const title=profileTitle(path),bn=profileNorm(brand);
  let model=title;
  if(bn&&profileNorm(title).startsWith(bn)){let seen='',n=0;while(n<title.length&&seen.length<bn.length){seen+=profileNorm(title[n]);n++;}model=title.slice(n).replace(/^[\s_:-]+/,'')||title;}
  if(kind&&!/^unknown/i.test(kind))model=`${kind.replace(/_/g,' ')} ${model}`;
  if(bn&&profileNorm(model)===bn)model='';   // the brand's generic profile has no model of its own
  // A converted profile has no category. Its device-kind folder (CSV ones) or else its file name may say what it is.
  const deviceType=converted?(typeOfWords(kind)||typeOfWords(title)):TYPE_BY_CATEGORY[p[0]]||'Other';
  return {brand,model,deviceType,curated:!converted};
}
// ---- Search sources: the built-in Flipper-IRDB plus up to MAX_CUSTOM_SOURCES repositories the user adds ----
const MAX_CUSTOM_SOURCES=5;
const SOURCE_LAYOUTS=[['brand','Brand/Model'],['category','Category/Brand/Model'],['flipper','Flipper-IRDB style']];
const BUILTIN_SOURCE={id:'builtin',name:'Flipper-IRDB',repo:'Lucaslhm/Flipper-IRDB',branch:'main',folder:'',layout:'flipper',builtin:true};
// Only formats the page can already read. Other files in a repository are ignored, as are the usual tooling files.
const PROFILE_FILE=/\.(ir|csv|json|lircd?|conf|girr)$/i;
const NOT_PROFILES=/(^|\/)(\.[^/]*|package(-lock)?\.json|tsconfig[^/]*\.json|composer\.json|manifest\.json|renovate\.json|node_modules)(\/|$)/i;
function parseSourceSpec(input) {
  const repo=String(input.repo||'').trim().replace(/^https?:\/\/(www\.)?github\.com\//i,'').replace(/\/+$/,'').replace(/\.git$/i,'');
  const m=/^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9._-]{1,100})$/.exec(repo);
  if(!m||m[2]==='.'||m[2]==='..')return {ok:false,error:'Enter the repository as owner/name, for example Lucaslhm/Flipper-IRDB.'};
  const branch=String(input.branch||'').trim();
  if(branch&&(!/^[A-Za-z0-9._/-]{1,100}$/.test(branch)||branch.includes('..')||branch.startsWith('/')||branch.endsWith('/')))return {ok:false,error:'That branch name is not valid. Leave it empty to use the default branch.'};
  const folder=String(input.folder||'').trim().replace(/^\/+|\/+$/g,'');
  if(folder&&(!/^[A-Za-z0-9 ._()+&,'-]+(\/[A-Za-z0-9 ._()+&,'-]+)*$/.test(folder)||folder.split('/').some(part=>part==='.'||part==='..')))return {ok:false,error:'That folder is not valid. Use a path such as Remotes/TVs, or leave it empty.'};
  const layout=SOURCE_LAYOUTS.some(([key])=>key===input.layout)?input.layout:'brand';
  return {ok:true,source:{id:`${m[1]}/${m[2]}|${branch}|${folder}`.toLowerCase(),name:`${m[1]}/${m[2]}${folder?` / ${folder}`:''}`,repo:`${m[1]}/${m[2]}`,branch,folder,layout}};
}
// The profile files of one source out of its git tree. Each entry remembers where it came from, so it can be fetched,
// labelled and read by that source's rule. `key` is what "already tried" remembers: unchanged for the built-in source.
function profileEntries(source,tree) {
  const prefix=source.folder?source.folder+'/':'';
  const wanted=source.builtin?(path=>/\.ir$/.test(path)):(path=>PROFILE_FILE.test(path)&&!NOT_PROFILES.test(path));
  return tree.filter(f=>f.type==='blob'&&f.path.startsWith(prefix)&&wanted(f.path.slice(prefix.length))).map(f=>({type:'blob',path:f.path,rel:f.path.slice(prefix.length),
    source:source.id,sourceName:source.name,repo:source.repo,branch:source.branch,layout:source.layout,key:source.builtin?f.path:`${source.repo}/${f.path}`}));
}
const isProfileEntry=f=>f.type==='blob'&&(f.layout?true:f.path.endsWith('.ir'));
const entryMeta=f=>profileMeta(f.rel??f.path,f.layout||'flipper');
const profileFileName=f=>(f.rel??f.path).split('/').pop().replace(PROFILE_FILE,'');
// The same profile in two sources (same brand, model and file name) is listed once, from the source that comes first.
function mergeProfiles(lists) {
  if(lists.length<2)return lists[0]||[];
  const seen=new Set(),out=[];
  for(const list of lists)for(const f of list){
    const {brand,model}=entryMeta(f),key=[brand,model,profileFileName(f)].map(profileNorm).join('|');
    if(seen.has(key))continue;seen.add(key);out.push(f);
  }
  return out;
}
const rawUrl=f=>`https://raw.githubusercontent.com/${f.repo||BUILTIN_SOURCE.repo}/${encodeURIComponent(f.branch||BUILTIN_SOURCE.branch)}/${f.path.split('/').map(encodeURIComponent).join('/')}`;
// How the parser should read a file that a search found, from its name (the page detects the rest from the text).
const profileHint=path=>/\.ir$/i.test(path)?'flipper':/\.csv$/i.test(path)?'irdb':/\.(lircd?|conf)$/i.test(path)?'lirc':/\.json$/i.test(path)?'smartir':'';
function findProfiles(tree,{type='',brand='',model=''}) {
  const b=profileNorm(brand),m=profileNorm(model),tokens=model.split(/\s+/).map(profileNorm).filter(Boolean);
  if(!type&&!b&&!tokens.length)return [];
  return tree.filter(isProfileEntry).map(f=>({...f,...entryMeta(f)}))
    // A chosen type keeps profiles of that type, and also those that do not say (listed after the ones that do).
    .filter(f=>(!type||f.deviceType===type||!f.deviceType)&&(!b||profileNorm(f.brand).includes(b))&&tokens.every(t=>profileNorm(f.path).includes(t)))
    .map(f=>({...f,brandExact:!!b&&profileNorm(f.brand)===b,exact:!!m&&profileNorm(f.model)===m,typed:!type||f.deviceType===type}))
    .sort((a,c)=>Number(c.typed)-Number(a.typed)||Number(c.brandExact)-Number(a.brandExact)||Number(c.exact)-Number(a.exact)||Number(c.curated)-Number(a.curated)||a.path.localeCompare(c.path));
}
// The model isn't in the index, but the brand often is: rank that brand's profiles by how likely they are to
// match, so a near miss is still a short list. This is a guess from the names, which is why the user tests.
function similarProfiles(tree,filters) {
  const m=profileNorm(filters.model),b=profileNorm(filters.brand),generation=(filters.model.match(/[-_ ]?([a-z])\d*$/i)||[])[1]?.toLowerCase();
  const prefix=(a,c)=>{let n=0;while(n<a.length&&a[n]===c[n])n++;return n;};
  const files=findProfiles(tree,{type:filters.type,brand:filters.brand}).map(f=>{
    const name=profileNorm(f.model),generic=!name||name===b||/generic|universal/i.test(f.model);
    const sameGeneration=!!generation&&new RegExp(`[-_ ]${generation}\\d*$`,'i').test(f.model);
    return {...f,generic,sameGeneration,score:(generic?6:0)+(sameGeneration?4:0)+prefix(m,name)+(f.curated?1:0)};
  });
  return files.sort((a,c)=>c.score-a.score||a.path.localeCompare(c.path));
}
const profileLabel=f=>`${`${f.brand} ${f.model||'generic profile'}`.trim()}${f.deviceType?` (${f.deviceType})`:''}`;
let profileIndex,profileIndexKey='',profileProblems=[],profileSearch={};
const sourceEntries=new Map();   // each source's profile files, kept for this visit (the browser's own cache answers repeats cheaply)
// The list lives on this phone: the built-in source can be turned off, and up to MAX_CUSTOM_SOURCES others added.
function profileSources() {
  let saved={};try{saved=JSON.parse(readLocal('harmony-sources','{}'))||{};}catch{}
  const custom=(Array.isArray(saved.custom)?saved.custom:[]).map(c=>({parsed:parseSourceSpec(c||{}),enabled:c?.enabled!==false}))
    .filter(c=>c.parsed.ok).map(c=>({...c.parsed.source,enabled:c.enabled})).slice(0,MAX_CUSTOM_SOURCES);
  return [{...BUILTIN_SOURCE,enabled:saved.builtinOff!==true},...custom];
}
function saveProfileSources(list) {
  writeLocal('harmony-sources',JSON.stringify({builtinOff:list.find(x=>x.builtin)?.enabled===false,
    custom:list.filter(x=>!x.builtin).map(x=>({repo:x.repo,branch:x.branch,folder:x.folder,layout:x.layout,enabled:x.enabled}))}));
}
async function githubJson(path,missing) {
  let response;
  try {response=await fetch('https://api.github.com/'+path,{signal:AbortSignal.timeout(15000)});}
  catch {throw Error('GitHub could not be reached. Check the connection and try again.');}
  if(response.status===404)throw Error(missing);
  if(response.status===403||response.status===429)throw Error('GitHub is limiting requests from this connection. Try again in a while.');
  if(!response.ok)throw Error(`GitHub answered with an error (${response.status}).`);
  return response.json();
}
// Reads one source's file list. Fills in the default branch of a repository added without one.
async function fetchSource(source) {
  if(!source.branch)source={...source,branch:(await githubJson(`repos/${source.repo}`,'That repository was not found, or it is private. Only public repositories can be used.')).default_branch};
  const index=await githubJson(`repos/${source.repo}/git/trees/${encodeURIComponent(source.branch)}?recursive=1`,source.builtin?'Community search is unavailable. Go back to import a profile file.':'That branch was not found in the repository.');
  if(index.truncated)throw Error(source.builtin?'Community index is incomplete. Import a profile file instead.':'That repository is too large to read completely, so it cannot be used as a source.');
  return {source,entries:profileEntries(source,index.tree||[])};
}
async function sourceFiles(source) {
  if(sourceEntries.has(source.id))return sourceEntries.get(source.id);
  const {entries}=await fetchSource(source);
  sourceEntries.set(source.id,entries);return entries;
}
// Every turned-on source, merged. A source that cannot be read is listed in profileProblems and the others still work.
async function loadProfileIndex() {
  const sources=profileSources().filter(x=>x.enabled),key=sources.map(x=>x.id).join('\n');
  if(profileIndex&&profileIndexKey===key)return profileIndex;
  if(!sources.length)throw Error('Every search source is turned off. Turn one on under Search sources, or import a profile file.');
  const lists=[],problems=[];
  for(const source of sources){try{lists.push(await sourceFiles(source));}catch(error){problems.push({name:source.name,message:error.message});}}
  if(!lists.length)throw Error(sources.length===1?problems[0].message:`No search source could be read. ${problems.map(x=>`${x.name}: ${x.message}`).join(' ')}`);
  profileProblems=problems;profileIndexKey=key;
  return profileIndex=mergeProfiles(lists);
}
let searchFor = '';        // the saved device the search fields were filled in from
let searchAgain = false;   // coming back from a later step shows the same results again
function renderFindProfile(ctx) {
  const device = profileTarget(ctx);if(device===undefined)return;
  // Changing an existing device's commands starts from that device; a new one starts from what was last searched.
  if(device&&searchFor!==device.id){searchFor = device.id;searchAgain = false;profileSearch = {type:device.type||'',brand:device.manufacturer||'',model:device.model||''};}
  const filters = profileSearch, here = onThisScreen();
  ctx.content.innerHTML = `${device?'':setupProgress('Profile')}<form class="card-form" id="search-form"><label for="profile-type">Device type</label><select id="profile-type"><option value="">Any type</option>${PROFILE_TYPES.map(t=>`<option${t===filters.type?' selected':''}>${t}</option>`).join('')}</select>
      <div class="suggest">${inputField('Brand','profile-brand',filters.brand||'','type="search"')}<div id="brand-suggestions" class="suggestions" role="listbox" aria-label="Matching brands" hidden></div></div>
      ${inputField('Model or keywords','profile-model',filters.model||'','type="search"')}
      <small>Fill in any of these. Many community profiles do not say what type of device they are. With a type chosen, those are listed after the ones that match.</small>
      <button class="save-button" type="submit" id="search-go">Search</button></form>
    <div id="profile-results" class="list"></div>
    <details id="sources" class="card-form"><summary>Search sources</summary><div id="sources-body"></div></details>`;
  const results = $('profile-results');results.innerHTML = '';
  // Brand suggestions come from the index; fetching it early is a convenience, and a failure shows up on Search.
  let brands = [], files = [], limit = 20, closest = false, tried = new Set();
  const suggest = () => {
    const box = $('brand-suggestions'), typed=profileNorm($('profile-brand').value),matches=!typed?[]:[...brands.filter(b=>profileNorm(b).startsWith(typed)),...brands.filter(b=>!profileNorm(b).startsWith(typed)&&profileNorm(b).includes(typed))].filter(b=>profileNorm(b)!==typed).slice(0,8);
    box.innerHTML = matches.map(b=>`<button type="button" role="option" data-brand="${escape(b)}">${escape(b)}</button>`).join('');box.hidden = !matches.length;
  };
  const loadBrands = () => loadProfileIndex().then(tree=>{
    const seen = new Map();
    for(const f of tree)if(isProfileEntry(f)){const {brand}=entryMeta(f);if(brand&&!seen.has(profileNorm(brand)))seen.set(profileNorm(brand),brand);}
    brands = [...seen.values()].sort((a,b)=>a.localeCompare(b));
    if(here()&&document.activeElement===$('profile-brand'))suggest();
  }).catch(()=>{brands = [];});
  // The sources this search reads: turn them on or off, add a repository, remove one. The list is kept on this phone.
  const drawSources = () => {
    const list = profileSources(), open = list.length-1<MAX_CUSTOM_SOURCES;
    $('sources-body').innerHTML = `<small>Profiles are fetched live from public GitHub repositories and belong to their owners. The hub keeps none of this.</small>
      ${list.map((x,i)=>`<div class="source-row"><label class="check-row"><input type="checkbox" data-source-on="${i}"${x.enabled?' checked':''}><span class="row-text"><strong>${escape(x.name)}</strong><small>${x.builtin?'Built in':escape(SOURCE_LAYOUTS.find(l=>l[0]===x.layout)[1]+(x.branch?' · branch '+x.branch:''))}</small></span></label>${x.builtin?'':`<button class="row-button" type="button" data-source-remove="${i}" aria-label="Remove ${escape(x.name)}">Remove</button>`}</div>`).join('')}
      ${open?`<form id="source-form" class="source-form"><h2>Add a source</h2>${inputField('Repository','source-repo','','placeholder="owner/name" autocapitalize="none" spellcheck="false" required')}${inputField('Branch (optional)','source-branch','','autocapitalize="none" spellcheck="false"')}${inputField('Folder (optional)','source-folder','','autocapitalize="none" spellcheck="false"')}<label for="source-layout">How the folders are arranged</label><select id="source-layout">${SOURCE_LAYOUTS.map(([key,label])=>`<option value="${key}">${label}</option>`).join('')}</select><small>Brand and model are read from the folder names. Only files this page can read are listed (.ir, .csv, .json, .lircd, .conf, .girr).</small><button class="save-button" type="submit" id="source-add">Add source</button></form>`
        :`<small>You can have ${MAX_CUSTOM_SOURCES} sources of your own. Remove one to add another.</small>`}`;
  };
  const sourcesChanged = () => {profileIndex = null;results.innerHTML = '';drawSources();return loadBrands();};
  const addSource = () => {
    const parsed = parseSourceSpec({repo:$('source-repo').value, branch:$('source-branch').value, folder:$('source-folder').value, layout:$('source-layout').value});
    if(!parsed.ok)return notice(parsed.error,true);
    const list = profileSources();
    if(list.some(x=>x.id===parsed.source.id))return notice('That source is already in the list.',true);
    if(list.length-1>=MAX_CUSTOM_SOURCES)return notice(`You can have ${MAX_CUSTOM_SOURCES} sources of your own.`,true);
    return work($('source-add'),'Checking…',async()=>{
      const {entries} = await fetchSource(parsed.source);
      if(!here())return;
      if(!entries.length)throw Error(`No profile files were found${parsed.source.folder?' in that folder':' in that repository'}. Check the folder, or the branch.`);
      sourceEntries.set(parsed.source.id,entries);
      list.push({...parsed.source,enabled:true});saveProfileSources(list);
      notice(`Added ${parsed.source.name}: ${entries.length} profile ${entries.length===1?'file':'files'}.`);sourcesChanged();
    });
  };
  const wasTried = f => tried.has(f.key||f.path);
  const drawResults = () => {
    const several = profileSources().filter(x=>x.enabled).length>1;
    const why = f => wasTried(f)?'Already tried: no response':closest?(f.generic?'Generic profile for this brand':f.sameGeneration?'Same generation as '+profileSearch.model:'Other model from this brand'):f.exact?'Model name matches':'Other model / generic profile';
    const summary = closest?`No profile for ${profileSearch.model}. These are the closest ${profileSearch.brand||''} profiles, best guess first. Try one and test it.`:files.length?`${files.length} ${files.length===1?'profile':'profiles'}. Compatibility needs a device test.`:profileSearch.model&&!profileSearch.brand&&!profileSearch.type?'No matching profile. Add the brand to see that brand’s profiles.':'No matching profile.';
    results.innerHTML = `${profileProblems.map(x=>`<p class="source-problem">${escape(x.name)}: ${escape(x.message)}</p>`).join('')}<p class="edit-hint">${escape(summary)}</p>
      ${files.slice(0,limit).map((f,i)=>`<div class="row"><div class="row-main"><span class="row-text"><strong>${escape(profileLabel(f))}</strong><small>${escape(why(f))}</small><small>${escape((several&&f.sourceName?f.sourceName+': ':'')+(f.rel??f.path).split('/').slice(0,-1).join(' / ').replace(/_/g,' '))}</small></span></div><button class="row-button" type="button" data-profile="${i}" aria-label="Choose ${escape(profileLabel(f))}">Choose</button></div>`).join('')}
      ${files.length>limit?`<button class="card-button" type="button" data-more-profiles>Show more (${files.length-limit} remaining)</button>`:''}`;
  };
  const search = () => work($('search-go'),'Searching…',async()=>{
    results.innerHTML = '';
    const tree = await loadProfileIndex();
    if(!here())return;
    $('brand-suggestions').hidden = true;searchAgain = true;
    files = findProfiles(tree,profileSearch);closest = false;
    // A model that is not in the index: show what the brand (and type) does have, closest first.
    if(!files.length&&profileSearch.model&&(profileSearch.brand||profileSearch.type)){files = similarProfiles(tree,profileSearch);closest = files.length>0;}
    // Profiles already tried on this device that did not respond go to the end, marked.
    tried = new Set(state.retry?.tried||[]);
    files = [...files.filter(f=>!wasTried(f)),...files.filter(wasTried)];
    limit = 20;drawResults();
  });
  const choose = button => work(button,'Loading…',async()=>{
    const file = files[+button.dataset.profile], path = file.key||file.path;
    const response = await fetch(rawUrl(file),{signal:AbortSignal.timeout(15000)});
    if(!response.ok)throw Error('Profile download failed. Choose another profile or import a file.');
    const text = await response.text();
    // A stand-in for a model that isn't indexed: the details are the user's device, not the profile's.
    if(here())await chooseProfile(device,here,text,path,profileHint(file.path)||'flipper','find-profile',closest?{...file,model:profileSearch.model}:file);
  });
  ctx.content.oninput = event => {if(event.target.closest('#profile-brand'))suggest();};
  ctx.content.onchange = event => {
    const box = event.target.closest('[data-source-on]');if(!box)return;
    const list = profileSources();list[+box.dataset.sourceOn].enabled = box.checked;saveProfileSources(list);sourcesChanged();
  };
  ctx.content.onclick = event => {
    const brand = event.target.closest('[data-brand]'), profile = event.target.closest('[data-profile]'), remove = event.target.closest('[data-source-remove]');
    if(brand){$('profile-brand').value = brand.dataset.brand;$('brand-suggestions').hidden = true;$('profile-model').focus();}
    else if(profile)return choose(profile);
    else if(event.target.closest('[data-more-profiles]')){limit += 20;drawResults();}
    else if(remove) {
      const list = profileSources(), [gone] = list.splice(+remove.dataset.sourceRemove,1);
      sourceEntries.delete(gone.id);saveProfileSources(list);sourcesChanged();
    }
  };
  ctx.content.onsubmit = event => {
    event.preventDefault();notice('');
    if(event.target.id==='source-form')return addSource();
    profileSearch = {type:$('profile-type').value, brand:$('profile-brand').value.trim(), model:$('profile-model').value.trim()};
    if(!profileSearch.type&&!profileSearch.brand&&!profileSearch.model)return notice('Enter a brand, a model or a device type.',true);
    return search();
  };
  drawSources();loadBrands();
  if(searchAgain&&profileIndex&&(filters.type||filters.brand||filters.model))return search();
}
function renderAddLearn(ctx) {
  if(!setupReady(ctx))return;
  const draft = state.draft;
  draft.flow = 'learn';
  ctx.content.innerHTML = `${setupProgress('Learn')}<form class="card-form" id="draft-learn-form">${inputField('Command name','draft-command','','required maxlength="96"')}
      <small>Point the original remote at the hub, tap Capture signal, then press the button once.</small><button class="save-button" type="submit" id="draft-capture">Capture signal</button></form>
    <div class="card-form"><h2>Learned commands</h2><p id="learned-commands" class="card-status"></p><button class="save-button" type="button" id="review-learned" data-review-learned>Continue</button></div>`;
  const draw = () => {$('learned-commands').textContent = (draft.commands||[]).map(c=>c.name).join(', ')||'None yet.';$('review-learned').disabled = !draft.commands?.length;};
  draw();
  ctx.content.onclick = event => {if(event.target.closest('[data-review-learned]')&&draft.commands?.length)go('#/add-details');};
  ctx.content.onsubmit = event => {
    event.preventDefault();
    const name = $('draft-command').value.trim();
    if(draft.commands?.some(c=>c.name===name))return notice('That command name is already in this profile.',true);
    notice('');
    return work($('draft-capture'),'Listening…',async here=>{
      const result = await api('commands/learn',{});
      if(!here())return;
      if(!result.raw)throw Error('No replayable signal captured. Try again.');
      draft.commands||=[];draft.commands.push({name,raw:result.raw});draft.source=draft.source&&draft.source!=='Learned from remote'?'Imported profile and learned commands':'Learned from remote';draft.layout=defaultLayout(draft.commands);
      draw();notice('Command captured.');
    });
  };
}
const CREATE_LIMIT_BYTES = 500000;
function renderAddReview(ctx) {
  if(!setupReady(ctx,draft=>draft.commands?.length&&hasDetails(draft)))return;
  const draft = state.draft, assigned = new Set(draft.layout.map(b=>b.slot));
  const row = ([slot,label,image]) => `<label class="review-control" for="review-${slot}"><span>${icon(image)}${label}</span><select id="review-${slot}" data-review="${slot}"><option value="">Not on remote</option>${draft.commands.map(c=>`<option value="${escape(c.name)}"${draft.layout.some(b=>b.slot===slot&&b.command===c.name)?' selected':''}>${escape(c.name)}</option>`).join('')}</select></label>`;
  ctx.setTitle(`Review ${draft.name}`);
  ctx.content.innerHTML = `${setupProgress('Review')}<form id="setup-review" class="pick-form"><p class="card-status">${draft.commands.length} ${draft.commands.length===1?'command':'commands'} - not tested</p><small>${escape(profileTitle(draft.source||''))}</small>
      <div class="card-form">${CONTROLS.filter(c=>assigned.has(c[0])).map(row).join('')}<details><summary>More remote buttons</summary>${CONTROLS.filter(c=>!assigned.has(c[0])).map(row).join('')}</details></div>
      <div class="pinned"><div class="form-actions"><button class="save-button" type="submit" id="save-test" value="test">Save and test</button><button class="card-button" type="submit" id="save-later" value="later">Save without testing</button></div></div></form>`;
  const lock = locked => {for(const id of ['save-test','save-later'])$(id).disabled = locked;};
  lock(!!draft.saving);
  ctx.content.onchange = event => {
    const input = event.target.closest('[data-review]');if(!input)return;
    draft.layout = draft.layout.filter(b=>b.slot!==input.dataset.review);
    if(input.value)draft.layout.push({slot:input.dataset.review,label:CONTROLS.find(c=>c[0]===input.dataset.review)[1],command:input.value});
  };
  ctx.content.onsubmit = async event => {
    event.preventDefault();
    // Lock both save buttons, on the draft so that going back and forth does not unlock them: a second tap must not create a second device.
    if(draft.saving)return;
    const test = event.submitter?.value==='test';
    draft.saving = true;lock(true);notice('Saving device…');
    try {
      const payload = {action:'create-profile',transport:'ir',name:draft.name,manufacturer:draft.manufacturer,model:draft.model,type:draft.type,payload:profilePayload(draft.commands),layout:draft.layout,source:draft.source||''};
      if(new TextEncoder().encode(JSON.stringify(payload)).length>CREATE_LIMIT_BYTES)throw Error('Selected commands exceed the hub request limit. Choose fewer commands.');
      draft.revision ??= (await api('configuration')).revision;
      let saved;
      try {saved = await saveChange('devices',payload,draft.revision);}
      catch(error) {
        // An answer from the hub means nothing was saved. Without one it may have been, so the revision is kept.
        if(error.status&&error.status!==409){delete draft.revision;throw error;}
        if(error.status!==409)throw error;
        delete draft.revision;await refreshDevices().catch(()=>{});
        throw Error('The hub’s setup changed. Check Devices for this one before saving again.');
      }
      const {result, stale} = saved;
      // Someone who has left the setup by now is told, but not taken anywhere.
      const open = state.draft===draft&&inSetup(currentRoute());
      if(state.draft===draft)state.draft = null;
      // If the test finds no response, "Try another profile" needs the details entered and the profiles already tried.
      if(open)state.retry = draft.flow==='profile'?{deviceId:result.deviceId,tried:[...(state.retry?.tried||[]),draft.profilePath].filter(Boolean),
        details:{nameInput:draft.nameInput||'',name:draft.name,manufacturer:draft.manufacturer,model:draft.model,type:draft.type,typeKnown:draft.typeKnown}}:null;
      if(stale)return open ? goSaved('#/manage','Device saved',true,{replace:true}) : notice(`Device saved, ${NOT_REFRESHED}`,true);
      if(!open)return notice('Device saved. No commands were sent.');
      if(test)go(routeHash('test-device',result.deviceId),'',{replace:true});
      else go(routeHash('device',result.deviceId),'Device saved. No commands were sent.',{replace:true});
    } catch(error) {
      delete draft.saving;
      if(state.draft===draft){notice(error.message,true);if(currentRoute().name==='add-review')lock(false);}
    }
  };
}
// ---- Testing ----
function renderTestDevice(ctx) {
  const device = ownDevice(ctx,'ir');if(!device)return;
  const preferred = matchCommand(device.commands,['volumedown','voldown','voldn']);
  ctx.setTitle(`Test ${device.name}`);
  ctx.content.innerHTML = `<div class="card-form"><p class="card-status">${escape(deviceTestStatus(device))}</p><label for="test-command">Command</label><select id="test-command"><option value="">Choose a command</option>${device.commands.map(c=>`<option${c.name===preferred?.name?' selected':''}>${escape(c.name)}</option>`).join('')}</select>
      <button class="save-button" type="button" id="send-test" data-send-test>Send once</button>
      <div id="test-response" hidden><p class="card-status">Did the device respond?</p><div class="form-actions"><button class="card-button" type="button" data-answer="responded">Yes</button><button class="card-button" type="button" data-answer="no-response">No</button></div></div></div>
    <div class="list">${actionRow(routeHash('device',device.id),'Radio','Open remote')}${actionRow(editHash(device),'SlidersHorizontal','Back to device')}</div>`;
  const select = $('test-command'), response = $('test-response');let sent = '';
  select.value = preferred?.name||'';select.disabled = false;
  $('send-test').disabled = !select.value;
  ctx.content.onchange = event => {if(event.target.closest('#test-command')){sent = '';response.hidden = true;$('send-test').disabled = !select.value;}};
  ctx.content.onclick = event => {
    const answer = event.target.closest('[data-answer]');
    if(event.target.closest('[data-send-test]'))return work($('send-test'),'Sending…',async here=>{
      response.hidden = true;sent = '';notice('');
      const command = select.value;select.disabled = true;
      try {
        const op = await api('commands/send',{deviceId:device.id,command,transport:'ir',mode:'tap'}), result = await operation(op.id);
        if(!here())return;
        if(result.state!=='completed')throw Error('Command was cancelled.');
        sent = command;response.hidden = false;notice('Sent to the hub.');
      } finally {select.disabled = false;}
    });
    if(answer)return work(answer,'Saving…',async here=>{
      if(!sent)return;
      const command = sent, status = answer.dataset.answer;sent = '';
      try {
        await saveConfiguration(config=>{config.deviceSetup||={};config.deviceSetup[device.id]={...config.deviceSetup[device.id],status,testedCommand:command};});
      } catch(error) {sent = command;throw error;}
      if(status==='responded')state.retry = null;
      if(!here())return;
      if(status==='no-response'&&retryAvailable(device))return go(routeHash('test-failed',device.id),'',{replace:true});
      go(editHash(device),status==='responded'?`${command} confirmed. Other commands are not yet tested.`:NO_RESPONSE,{replace:true});
    });
  };
}
const NO_RESPONSE = 'No response recorded. Check the profile and try again.';
// A device just made in the setup can be swapped for another profile, but only while nothing uses it.
function deviceInUse(id) {
  return (state.config.activities||[]).some(a=>[...(a.steps||[]),...(a.exitSteps||[])].some(step=>step.deviceId===id)
    ||[...(a.screen?.cells||[]),...(a.screen?.pinned||[])].some(cell=>cell.deviceId===id));
}
const retryAvailable = device => state.retry?.deviceId===device.id&&!deviceInUse(device.id);
function renderTestFailed(ctx) {
  const device = ownDevice(ctx,'ir');if(!device)return;
  ctx.setTitle(`No response from ${device.name}`);
  ctx.content.innerHTML = `<div class="card-form"><p>The profile may not match this device. Try another one: this device is removed, and the details you entered are kept.</p>
    <div class="form-actions"><button class="save-button" type="button" id="try-another" data-try-another>Try another profile</button><button class="card-button" type="button" data-keep-device>Keep this device</button></div></div>`;
  ctx.content.onclick = event => {
    if(event.target.closest('[data-try-another]'))return work($('try-another'),'Removing…',here=>tryAnotherProfile(device,here));
    if(event.target.closest('[data-keep-device]'))go(editHash(device),NO_RESPONSE,{replace:true});
  };
}
async function tryAnotherProfile(device, here) {
  const retry = state.retry;
  if(!retry||retry.deviceId!==device.id)throw Error('This device was not just created, so it cannot be swapped here.');
  state.config = await api('configuration');   // an activity made elsewhere can use it by now
  if(deviceInUse(device.id))throw Error('An activity uses this device. Remove it there first, or keep it.');
  await saveChange('devices',{action:'delete',deviceId:device.id,transport:device.transport||'ir'},state.config.revision);
  state.retry = {...retry,deviceId:null};
  setupSeen = searchAgain = true;state.draft = {flow:'profile',...retry.details,detailsLocked:true};
  if(!here())return;
  go('#/find-profile','Removed. Choose another profile; your details are kept.',{replace:true});
}
// ---- Commands of a saved device ----
const commandNames = id => (state.devices.find(d=>d.id===id)?.commands||[]).map(c=>c.name);
// A device with saved buttons gets one for each new command that fills an empty control. Only new commands count, so a
// button the owner removed stays removed. False if that could not be saved; the command itself already is.
async function addButtons(id, before) {
  const added = (state.devices.find(d=>d.id===id)?.commands||[]).filter(c=>!before.includes(c.name));
  if(!state.config.layouts?.[id]||!added.length)return true;
  try {
    await saveConfiguration(config=>{
      const layout = config.layouts?.[id];
      const rows = defaultLayout(added).filter(row=>layout&&!layout.some(b=>b.slot===row.slot));
      if(!rows.length)return false;
      layout.push(...rows);
    });
    return true;
  } catch {return false;}
}
function renderLearn(ctx) {
  const device = ownDevice(ctx,'ir');if(!device)return;
  ctx.content.innerHTML = `<form class="card-form" id="learn-form">${inputField('Command name','learn-name','','required maxlength="96"')}
      <button class="card-button" type="button" id="learn-capture" data-capture>Capture signal</button><p id="capture-result" class="card-status" role="status">Waiting for a signal.</p>
      <details><summary>Advanced</summary><div class="stack"><label for="learn-mode">Format</label><select id="learn-mode"><option value="raw">Raw timing</option><option value="keycode">Harmony code</option><option value="nec">NEC</option></select>
        ${inputField('Protocol','learn-protocol','2')}${inputField('Code','learn-code')}<label for="learn-raw">Captured data</label><textarea id="learn-raw" rows="5" spellcheck="false"></textarea></div></details>
      <div class="form-actions"><button class="save-button" type="submit" id="save-learned" disabled>Save command</button><button class="card-button" type="button" data-cancel-learn>Cancel</button></div></form>`;
  const update = () => {
    const mode=$('learn-mode').value;
    $('save-learned').disabled=!$('learn-name').value.trim()||!(mode==='raw'?$('learn-raw').value.trim():$('learn-code').value.trim())||(mode==='keycode'&&!$('learn-protocol').value.trim());
  };
  ctx.content.oninput = ctx.content.onchange = update;
  ctx.content.onclick = event => {
    if(event.target.closest('[data-cancel-learn]'))return go(editHash(device));
    if(event.target.closest('[data-capture]'))return work($('learn-capture'),'Listening…',async here=>{
      notice('');
      const result = await api('commands/learn',{});if(!here())return;
      $('learn-raw').value=result.raw||'';$('learn-mode').value=result.mode||'raw';$('learn-protocol').value=result.protocolId||'2';$('learn-code').value=result.keycode||result.nec||'';
      $('capture-result').textContent=result.analysis||'Capture received. Verify the signal before saving.';update();
    });
  };
  ctx.content.onsubmit = event => {
    event.preventDefault();
    return work($('save-learned'),'Saving…',async here=>{
      const mode = $('learn-mode').value, code = $('learn-code').value;
      const before = commandNames(device.id);
      let {stale} = await saveChange('commands/save',{deviceId:device.id,name:$('learn-name').value,mode,protocol:$('learn-protocol').value,nec:mode==='nec'?code:'',keycode:mode==='keycode'?code:'',raw:$('learn-raw').value});
      stale = !(await addButtons(device.id,before)) || stale;
      if(here())goSaved(editHash(device),'Command saved',stale,{replace:true});
    });
  };
}
const BLUETOOTH_KEYS = ['up','down','left','right','enter','escape','backspace','home','space','tab','menu','pageup','pagedown'];
function renderBluetoothKey(ctx) {
  const device = ownDevice(ctx,'bluetooth');if(!device)return;
  ctx.content.innerHTML = `<form class="card-form" id="key-form">${inputField('Command name','key-name','','required maxlength="96"')}<label for="key-choice">Key</label><select id="key-choice">${BLUETOOTH_KEYS.map(k=>`<option>${k}</option>`).join('')}</select>
    <div class="form-actions"><button class="save-button" type="submit" id="key-save">Save command</button><button class="card-button" type="button" data-cancel-key>Cancel</button></div></form>`;
  ctx.content.onclick = event => {if(event.target.closest('[data-cancel-key]'))go(editHash(device));};
  ctx.content.onsubmit = event => {
    event.preventDefault();
    return work($('key-save'),'Saving…',async here=>{
      const {stale} = await saveChange('commands/save',{transport:'bluetooth',deviceId:device.id,name:$('key-name').value,script:'KEY '+$('key-choice').value,delayMs:35});
      if(here())goSaved(editHash(device),'Key saved',stale,{replace:true});
    });
  };
}
const rowTool = (attribute, value, glyph, label, off=false) => `<button type="button" class="row-tool" data-${attribute}="${value}" aria-label="${label}" title="${label}"${off?' disabled':''}>${icon(glyph)}</button>`;
// Which command each remote button of this device sends.
function renderDeviceButtons(ctx) {
  const device = ownDevice(ctx);if(!device)return;
  const saved = config => config.layouts?.[device.id], base = JSON.stringify(saved(state.config));
  const rows = structuredClone(saved(state.config)||defaultLayout(device.commands));
  const options = selected => `<option value="">Choose command</option>${device.commands.map(c=>`<option value="${escape(c.name)}"${c.name===selected?' selected':''}>${escape(c.name)}</option>`).join('')}`;
  const draw = () => {
    ctx.content.innerHTML = `<form id="layout-form" class="pick-form"><p class="edit-hint">These buttons come first on this device’s remote, with the labels given here. Commands without a button stay under All commands.</p>
      ${rows.map((r,i)=>`<div class="card-form assignment"><div class="row-tools"><select aria-label="Remote control" data-slot="${i}">${CONTROLS.map(([slot,label])=>`<option value="${slot}"${slot===r.slot?' selected':''}>${label}</option>`).join('')}</select>${rowTool('up',i,'ChevronUp','Move up',!i)}${rowTool('down',i,'ChevronDown','Move down',i===rows.length-1)}${rowTool('unassign',i,'Minus','Remove assignment')}</div>
        <div class="fields"><input aria-label="Button label" data-label="${i}" value="${escape(r.label)}" maxlength="64" autocomplete="off"><select aria-label="Command" data-assign="${i}">${options(r.command)}</select></div></div>`).join('')}
      <button class="add-row" type="button" data-add-assignment>${icon('Plus')}Assign a button</button>
      <div class="pinned"><div class="form-actions"><button class="save-button" type="submit" id="layout-save">Save buttons</button><button class="card-button" type="button" data-cancel-layout>Cancel</button></div></div></form>`;
  };
  draw();
  ctx.content.oninput = event => {const label = event.target.closest('[data-label]');if(label)rows[+label.dataset.label].label = label.value;};
  ctx.content.onchange = event => {
    const slot = event.target.closest('[data-slot]'), command = event.target.closest('[data-assign]');
    const row = slot ? rows[+slot.dataset.slot] : command ? rows[+command.dataset.assign] : null;if(!row)return;
    const filledIn = !ownLabel(row);
    if(slot)row.slot = slot.value;else row.command = command.value;
    if(filledIn){row.label = defaultLayout([{name:row.command}]).find(b=>b.slot===row.slot)?.label||CONTROLS.find(c=>c[0]===row.slot)[1];draw();}
  };
  ctx.content.onclick = event => {
    const up = event.target.closest('[data-up]'), down = event.target.closest('[data-down]'), remove = event.target.closest('[data-unassign]');
    if(event.target.closest('[data-cancel-layout]'))return go(editHash(device));
    if(up||down) {
      const i = +(up?up.dataset.up:down.dataset.down), j = up?i-1:i+1;
      [rows[i],rows[j]] = [rows[j],rows[i]];draw();
    } else if(remove){rows.splice(+remove.dataset.unassign,1);draw();}
    else if(event.target.closest('[data-add-assignment]')) {
      const control = CONTROLS.find(c=>!rows.some(r=>r.slot===c[0]));
      if(!control)return notice('Every remote control has an assignment.',true);
      rows.push({slot:control[0],label:control[1],command:''});draw();
    }
  };
  ctx.content.onsubmit = event => {
    event.preventDefault();
    return work($('layout-save'),'Saving…',async here=>{
      const done = await saveConfiguration(config=>{
        if(JSON.stringify(saved(config))!==base&&!confirm('These buttons were changed on another device since you started editing. Replace them with your version?'))return false;
        config.layouts||={};config.layouts[device.id] = rows.filter(r=>r.command);
      });
      if(done&&here())go(routeHash('device',device.id),'Remote buttons saved.',{replace:true});
    });
  };
}
// ---- Activities as the owner sets them up: the list, the editor and the order ----
const OWNER_ONLY_ACTIVITIES = 'Only the hub owner can add or change activities.';
const MAX_ACTIONS = 32;
const LEAVE_MESSAGE = 'Leave without saving? Your changes will be lost.';
// Asks before the back arrow, or the phone's Back in the app, leaves a screen while `dirty()`.
// Asks once: after a yes nothing asks again, whichever way the screen is then left.
function mayLeave() {
  if(!unsaved?.())return true;
  if(!confirm(LEAVE_MESSAGE))return false;
  unsaved = null;return true;
}
function guardLeaving(dirty) {
  unsaved = dirty;leaveGuard = mayLeave;
  window.harmonyHandleBack = () => !mayLeave();
}
function manageActivityRow(activity) {
  const name = escape(activity.name), remote = routeHash('activity',activity.id);
  const inside = `<span class="row-icon neutral">${icon('Play')}</span><span class="row-text"><strong>${name}</strong><small>${escape(activityDevices(activity).join(' · ')||'No devices')}</small></span>${icon('ChevronRight')}`;
  if(!owner())return `<div class="row"><a class="row-main" href="${remote}" title="Open ${name} remote">${inside}</a></div>`;
  return `<div class="row"><a class="row-main" href="${routeHash('activity-edit',activity.id)}" title="Edit ${name}">${inside}</a><a class="row-action" href="${remote}" aria-label="Open ${name} remote" title="Open ${name} remote">${icon('Radio')}</a></div>`;
}
function manageActivitiesHtml() {
  const activities = state.config.activities||[];
  return `${owner()?`<a class="add-row" href="#/activity-new">${icon('Plus')}Add activity</a>`:''}
    <div class="list">${activities.map(manageActivityRow).join('')||'<div class="placeholder"><p>No local activities.</p></div>'}</div>
    ${owner()&&activities.length>1?`<div class="list">${actionRow('#/activity-order','List','Change order')}</div>`:''}
    ${owner()?'<div class="card-form"><details><summary>Imported native activities</summary><button class="card-button" type="button" data-native>Show original configuration</button><pre id="native-activities" class="result" hidden></pre></details></div>':''}`;
}
function renderManageActivities(ctx) {
  const here = onThisScreen();let shown = '';
  const draw = () => {const html = manageActivitiesHtml();if(html!==shown)ctx.content.innerHTML = shown = html;};
  draw();
  ctx.content.onclick = event => {
    const native = event.target.closest('[data-native]');
    if(native)return work(native,'Reading…',async here=>{
      const original = await api('activities/native');if(!here())return;
      $('native-activities').hidden = false;$('native-activities').textContent = JSON.stringify(original,null,2);
    });
  };
  // The page may have been open for days: what is edited next starts from what the hub has now.
  return refreshDevices().then(()=>{if(here())draw();}, error=>{if(here()&&!$('notice').textContent)notice(error.message,true);});
}
const ACTION_TYPES = [['command','Command'],['power-on','Discrete power on'],['power-off','Power off'],['input','Input']];
const optionHtml = (value, label, selected) => `<option value="${escape(value)}"${selected?' selected':''}>${escape(label)}</option>`;
// A device or command that was deleted stays in the step until something else is chosen, so it is listed as such.
function stepDeviceOptions(selected) {
  const gone = selected&&!state.devices.some(d=>d.id===selected);
  return optionHtml('','Delay only',!selected)+(gone?optionHtml(selected,'Deleted device',true):'')+state.devices.map(d=>optionHtml(d.id,d.name,d.id===selected)).join('');
}
function stepCommandOptions(deviceId, selected) {
  const commands = state.devices.find(d=>d.id===deviceId)?.commands||[], gone = selected&&!commands.some(c=>c.name===selected);
  return optionHtml('','Choose command',!selected)+(gone?optionHtml(selected,`${selected} (deleted)`,true):'')+commands.map(c=>optionHtml(c.name,c.name,c.name===selected)).join('');
}
function activityStepHtml(step, group, index, count) {
  const ref = `${group}:${index}`, id = `${group}-${index}`;
  const select = (key, label, options) => `<div><label for="${id}-${key}">${label}</label><select id="${id}-${key}" data-step="${ref}" data-key="${key}">${options}</select></div>`;
  const device = select('deviceId','Device',stepDeviceOptions(step.deviceId));
  const delay = `<div><label for="${id}-delayMs">${step.deviceId?'Delay after (ms)':'Delay (ms)'}</label><input id="${id}-delayMs" type="number" inputmode="numeric" min="0" max="30000" step="1" data-step="${ref}" data-key="delayMs" value="${escape(step.delayMs||0)}"></div>`;
  return `<div class="card-form assignment"><div class="row-tools"><span class="row-tools-label">Action ${index+1}</span>${rowTool('step-up',ref,'ChevronUp','Move action up',!index)}${rowTool('step-down',ref,'ChevronDown','Move action down',index===count-1)}${rowTool('step-remove',ref,'Minus','Remove action')}</div>
    <div class="fields">${step.deviceId?device+select('command','Command',stepCommandOptions(step.deviceId,step.command))+select('role','Action type',ACTION_TYPES.map(([value,label])=>optionHtml(value,label,value===(step.role||'command'))).join(''))+delay:device+delay}</div></div>`;
}
// With two or more devices that have volume, the owner says which one the phone's volume keys (and the lock-screen
// volume buttons) drive; "Automatic" keeps the first device in the start steps. Stored as `volumeDeviceId` on the activity.
function volumeDevices(value) {
  const ids = [...new Set((value.steps||[]).map(s=>s.deviceId).filter(Boolean))];
  const hasVolume = d => d&&['volumeup','volumedown'].some(slot=>matchCommand(d.commands||[],CONTROLS.find(c=>c[0]===slot)[3]));
  return ids.map(id=>state.devices.find(d=>d.id===id)).filter(hasVolume);
}
function volumeChoiceHtml(value) {
  const options = volumeDevices(value);
  const stale = !!value.volumeDeviceId&&!options.some(d=>d.id===value.volumeDeviceId);
  // A stale choice is shown as Automatic but kept while editing, so undoing the change brings it back. Saving drops it.
  if(options.length<2&&!stale)return '';
  return `<div class="card-form"><h2>Volume keys</h2><label for="activity-volume">Device for the phone’s volume keys and the lock-screen volume buttons</label><select id="activity-volume">${optionHtml('','Automatic (first device with volume)',!value.volumeDeviceId||stale)}${options.map(d=>optionHtml(d.id,d.name,d.id===value.volumeDeviceId)).join('')}</select>${stale?'<small>The device chosen before is no longer in this activity or has no volume commands, so Automatic is used.</small>':''}</div>`;
}
// An arrow that reached the end is off: focus goes to the one pointing the other way.
function focusControl(ctx, selector) {
  let control = ctx.content.querySelector(selector);
  if(control?.disabled)control = ctx.content.querySelector(selector.replace(/(up|down)=/,(_,way)=>way==='up'?'down=':'up='));
  control?.focus();
}
const ACTION_GROUPS = [['steps','Start actions'],['exitSteps','Power-off actions']];
// What this editor changes, as a string to compare. The remote layout is left out: it has its own editor.
const activityShape = activity => JSON.stringify([activity.name,activity.steps||[],activity.exitSteps||[],activity.volumeDeviceId||'']);
function renderActivityEdit(ctx) {
  if(!owner())return placeholder(ctx,OWNER_ONLY_ACTIVITIES);
  const adding = currentRoute().name==='activity-new', activity = adding ? null : (state.config.activities||[]).find(a=>a.id===ctx.params[0]);
  if(!adding&&!activity)return placeholder(ctx,'This activity no longer exists.');
  const value = structuredClone(activity||{id:'activity-'+Date.now().toString(36),name:'',steps:[],exitSteps:[]});
  value.steps ||= [];value.exitSteps ||= [];
  const base = activityShape(value), tried = [base];   // versions this editor may find on the hub as its own
  // `focus` is the control to go on from, as drawing replaces the one that was used.
  const draw = focus => {
    ctx.content.innerHTML = `<form id="activity-form" class="pick-form">
      <div class="card-form">${inputField('Name','activity-name',value.name,'required maxlength="64"')}</div>
      ${activity?`<div class="list">${actionRow(routeHash('edit',value.id),'LayoutGrid','Edit remote layout')}</div>`:'<p class="edit-hint">Once the activity is saved, open it again to lay out its remote.</p>'}
      ${volumeChoiceHtml(value)}
      ${ACTION_GROUPS.map(([group,title])=>`<h2 class="section-label">${title}</h2>${value[group].map((step,i)=>activityStepHtml(step,group,i,value[group].length)).join('')}<button class="add-row" type="button" data-add-step="${group}">${icon('Plus')}Add action</button>`).join('')}
      ${activity?'<div class="form-actions"><button class="card-button danger" type="button" data-delete-activity>Delete activity</button></div>':''}
      <div class="pinned"><div class="form-actions"><button class="save-button" type="submit" id="activity-save">Save activity</button><button class="card-button" type="button" data-cancel-activity>Cancel</button></div></div></form>`;
    if(focus)focusControl(ctx,focus);
  };
  draw();
  const start = activityShape(value), dirty = () => activityShape(value)!==start;
  const at = ref => {const [group,index] = ref.split(':');return [value[group],+index,group];};
  guardLeaving(dirty);
  ctx.content.oninput = event => {
    const name = event.target.closest('#activity-name'), delay = event.target.closest('[data-key=delayMs]');
    if(name)value.name = name.value;
    if(delay){const [steps,i] = at(delay.dataset.step);steps[i].delayMs = Number(delay.value);}
  };
  ctx.content.onchange = event => {
    const volume = event.target.closest('#activity-volume'), choice = event.target.closest('select[data-step]');
    if(volume){if(volume.value)value.volumeDeviceId = volume.value;else delete value.volumeDeviceId;}
    if(!choice)return;
    const {step:ref, key} = choice.dataset, [steps,i] = at(ref), step = steps[i];
    step[key] = choice.value;
    if(key==='deviceId') {
      step.command = '';step.transport = state.devices.find(d=>d.id===choice.value)?.transport||'ir';step.kind = choice.value?'command':'delay';
      draw(`[data-step="${ref}"][data-key=deviceId]`);
    }
  };
  ctx.content.onclick = event => {
    const up = event.target.closest('[data-step-up]'), down = event.target.closest('[data-step-down]'), gone = event.target.closest('[data-step-remove]');
    const add = event.target.closest('[data-add-step]'), remove = event.target.closest('[data-delete-activity]');
    if(event.target.closest('a[href]')){if(!leaveGuard())event.preventDefault();return;}
    if(up||down) {
      const [steps,i,group] = at(up?up.dataset.stepUp:down.dataset.stepDown), j = up?i-1:i+1;
      [steps[i],steps[j]] = [steps[j],steps[i]];draw(`[data-step-${up?'up':'down'}="${group}:${j}"]`);
    } else if(gone){const [steps,i,group] = at(gone.dataset.stepRemove);steps.splice(i,1);draw(`[data-add-step=${group}]`);}
    else if(add) {
      const steps = value[add.dataset.addStep];
      if(steps.length>=MAX_ACTIONS)return notice('Activity has reached the action limit.',true);
      steps.push({kind:'delay',deviceId:'',command:'',transport:'ir',delayMs:500,role:'command'});draw(`[data-step="${add.dataset.addStep}:${steps.length-1}"]`);
    } else if(event.target.closest('[data-cancel-activity]')){if(!dirty()||confirm('Discard your unsaved changes?')){unsaved=null;go('#/manage-activities','',{replace:true});}}
    else if(remove&&!remove.disabled&&confirm('Delete this local activity?'))return work(remove,'Deleting…',async here=>{
      await saveConfiguration(config=>{config.activities = (config.activities||[]).filter(a=>a.id!==value.id);});
      if(here())go('#/manage-activities','',{replace:true});
    });
  };
  ctx.content.onsubmit = event => {
    event.preventDefault();
    return work($('activity-save'),'Saving…',async here=>{
      const mine = structuredClone(value);
      if(mine.volumeDeviceId&&!volumeDevices(mine).some(d=>d.id===mine.volumeDeviceId))delete mine.volumeDeviceId;
      tried.push(activityShape(mine));
      const done = await saveConfiguration(config=>{
        config.activities ||= [];
        const saved = config.activities.find(a=>a.id===mine.id);
        if(!saved&&activity)throw Error('This activity no longer exists on the hub.');
        if(!saved){config.activities.push(mine);return;}
        // Already the same as this version when an earlier try was saved but its answer got lost.
        if(!tried.includes(activityShape(saved))&&!confirm('This activity was changed on another device since you started editing. Replace it with your version?'))return false;
        // Only what is edited here: a remote layout changed meanwhile stays.
        Object.assign(saved,{name:mine.name,steps:mine.steps,exitSteps:mine.exitSteps});
        if(mine.volumeDeviceId)saved.volumeDeviceId = mine.volumeDeviceId;else delete saved.volumeDeviceId;
      });
      if(done&&here())go('#/manage-activities','Activity saved.',{replace:true});
    });
  };
}
// The order of the activities, on the Activities tab and everywhere else they are listed. One write, on Save.
function renderActivityOrder(ctx) {
  if(!owner())return placeholder(ctx,OWNER_ONLY_ACTIVITIES);
  const rows = (state.config.activities||[]).map(({id,name})=>({id,name})), order = () => rows.map(r=>r.id).join('\n'), start = order();
  const draw = focus => {
    ctx.content.innerHTML = `<form id="order-form" class="pick-form"><div class="command-list">${rows.map((r,i)=>`<div class="command-row"><span>${escape(r.name)}</span>${rowTool('up',i,'ChevronUp',`Move ${escape(r.name)} up`,!i)}${rowTool('down',i,'ChevronDown',`Move ${escape(r.name)} down`,i===rows.length-1)}</div>`).join('')}</div>
      <div class="pinned"><div class="form-actions"><button class="save-button" type="submit" id="order-save">Save order</button><button class="card-button" type="button" data-cancel-order>Cancel</button></div></div></form>`;
    if(focus)focusControl(ctx,focus);
  };
  draw();
  guardLeaving(()=>order()!==start);
  ctx.content.onclick = event => {
    const up = event.target.closest('[data-up]'), down = event.target.closest('[data-down]');
    if(event.target.closest('[data-cancel-order]')){unsaved=null;return go('#/manage-activities','',{replace:true});}
    if(!up&&!down)return;
    const i = +(up?up.dataset.up:down.dataset.down), j = up?i-1:i+1;
    [rows[i],rows[j]] = [rows[j],rows[i]];draw(`[data-${up?'up':'down'}="${j}"]`);
  };
  ctx.content.onsubmit = event => {
    event.preventDefault();
    return work($('order-save'),'Saving…',async here=>{
      // An activity added elsewhere meanwhile goes last; one deleted there stays deleted.
      const place = a => {const i = rows.findIndex(r=>r.id===a.id);return i<0?rows.length:i;};
      await saveConfiguration(config=>{(config.activities||[]).sort((a,b)=>place(a)-place(b));});
      if(here())go('#/manage-activities','Order saved.',{replace:true});
    });
  };
}
// What an empty list says: the owner is pointed at the Setup screens, a controller is told who can fill it.
const emptyList = (what, advice) => `<div class="placeholder"><p>${owner()?`No ${what} yet. ${advice}`:`No ${what} yet. The owner has not set any up.`}</p></div>`;
function renderActivities(ctx) {
  const activities = state.config.activities||[];
  ctx.content.innerHTML = `${restoredHtml()}<div class="list">${activities.map(activityRow).join('')||emptyList('activities','Add one under Setup › Activities.')}</div>`;
  // Starting an activity takes seconds and the user may have navigated away
  // by the time it finishes: only touch the screen while it is still showing.
  const onScreen = () => ctx.content.isConnected && currentRoute().name==='activities';
  const redraw = () => {if(onScreen())renderActivities(ctx);};
  const say = (message, error=false) => {if(onScreen())notice(message,error);};
  async function run(activityId, {fixState=false}={}) {
    if(activityOperation)return;
    if(!await ensureOnline())return say(OFFLINE_NOTICE,true);
    if(activityOperation)return;   // a second tap while the hub was being asked
    const kind = activityId==='-1' ? 'stop' : activityId==='-2' ? 'forget' : fixState ? 'fix' : 'start', current = activityOperation = {id:'', activityId, kind, shown:false};
    current.timer = setTimeout(()=>{
      if(activityOperation!==current||kind==='forget')return;   // sends nothing, so there is no progress to show
      current.shown = true;redraw();
      announceStatus(`${BUSY_WORDS[kind]} ${state.config?.activities?.find(a=>a.id===busyActivityId())?.name||''}`.trim());
    },BUSY_SHOW_MS);
    const target = () => busyActivityId() || activityId;
    let accepted = false;
    try {
      const op=await api('activities/run',{activityId,fixState});current.id = op.id;accepted = true;
      if(current.shown)redraw();say('');
      const result=await operation(op.id,180);
      if(result.state==='completed'){unknownActivity = '';return true;}
      if(kind==='forget'){say('Cancelled.',true);return;}
      unknownActivity = target();
      say(`Cancelled. ${NOT_UNDONE} Device state is unknown.`,true);
    } catch(error) {
      if(accepted&&kind!=='forget')unknownActivity = target();
      say(error.message,true);
    }
    finally {clearTimeout(current.timer);activityOperation=null;announceStatus('');redraw();}
  }
  ctx.content.onclick = async event => {
    const button = event.target.closest('button');if(!button)return;
    if('cancel' in button.dataset){if(activityOperation?.id)await api('operations',{id:activityOperation.id,action:'cancel'}).catch(error=>say(error.message,true));return;}
    if(activityOperation)return;
    if(button.dataset.open){
      if(activeActivity()?.id===button.dataset.open){location.hash=routeHash('activity',button.dataset.open);return;}
      if(await run(button.dataset.open)){setRunningActivity(button.dataset.open);location.hash=routeHash('activity',button.dataset.open);}
    } else if(button.dataset.fix) {
      // Re-sends the activity's start steps without the usual skip-if-already-on
      // logic; the activity counts as running afterwards, and we stay on the list.
      if(await run(button.dataset.fix,{fixState:true})){setRunningActivity(button.dataset.fix);redraw();say('Device state fixed. It is still an estimate.');}
    } else if('stop' in button.dataset) {
      // "-1" is the hub's power-off request: it runs the running activity's exit steps.
      if(await run('-1')){setRunningActivity('');redraw();}
    } else if('forget' in button.dataset) {
      // "-2" makes the hub forget the activity it restored, without sending anything.
      if(await run('-2')){setRunningActivity('');redraw();say('Marked as off. Nothing was sent.');}
    }
  };
}
const DEVICE_ICONS = {Television:'Tv', Audio:'Speaker', 'Media Player':'MonitorPlay', Roku:'MonitorPlay'};
function deviceRow(device) {
  const count = (device.commands||[]).length, type = device.type || (device.transport==='bluetooth' ? 'Bluetooth' : 'IR');
  return `<div class="row"><a class="row-main" href="${routeHash('device',device.id)}"><span class="row-icon neutral">${icon(Object.hasOwn(DEVICE_ICONS,device.type)?DEVICE_ICONS[device.type]:'Radio')}</span><span class="row-text"><strong>${escape(device.name)}</strong><small>${escape(type)} · ${count} ${count===1?'command':'commands'}</small></span>${icon('ChevronRight')}</a></div>`;
}
function renderDevices(ctx) {
  ctx.content.innerHTML = `<div class="list">${state.devices.map(deviceRow).join('')||emptyList('devices','Add one under Setup › Devices.')}</div>`;
}
// [slot, label, icon, command-name aliases]. Saved button layouts name these slots, and Home Assistant matches
// names by the same aliases (custom_components/harmony_owner/matching.py), so test_go_shell.mjs pins them.
const CONTROLS = [
  ['power','Power','Power',['power','powertoggle','onoff']],
  ['poweron','Power on','Power',['poweron','on']],
  ['poweroff','Power off','Power',['poweroff','off']],
  ['input','Input','LogIn',['inputnext','inputup','input','source']],
  ['up','Up','ChevronUp',['directionup','up','arrowup','uparrow']],
  ['left','Left','ChevronLeft',['directionleft','left','arrowleft','leftarrow']],
  ['ok','OK','Check',['ok','select','enter']],
  ['right','Right','ChevronRight',['directionright','right','arrowright','rightarrow']],
  ['down','Down','ChevronDown',['directiondown','down','arrowdown','dnarrow','downarrow']],
  ['back','Back','Undo2',['back','return']],
  ['home','Home','House',['home','smarthome']],
  ['menu','Menu','Menu',['menu','settings','homemenu']],
  ['volumeup','Volume up','Plus',['volumeup','volup']],
  ['volumedown','Volume down','Minus',['volumedown','voldown','voldn']],
  ['mute','Mute','VolumeX',['mute']],
  ['channelup','Channel up','ChevronUp',['channelup','programup','pageup','chnext']],
  ['channeldown','Channel down','ChevronDown',['channeldown','programdown','pagedown','chprev']],
  ['rewind','Rewind','Rewind',['rewind','rew']],
  ['play','Play','Play',['play','playpause']],
  ['pause','Pause','Pause',['pause']],
  ['stop','Stop','Square',['stop']],
  ['guide','Guide','LayoutGrid',['guide','tvguide','epg']],
  ['forward','Fast forward','FastForward',['fastforward','forward']]
];
const norm = name => String(name).toLowerCase().replace(/\+/g,'up').replace(/-\s*$/,'down').replace(/[^a-z0-9]/g,'');
// The Keyboard button is a cell like the others: it names the device that types and this stand-in for a command.
const KEYBOARD_COMMAND = '(keyboard)', KEYBOARD_CONTROL = ['keyboard','Keyboard','Keyboard',[]];
const isKeyboardCell = cell => cell?.command===KEYBOARD_COMMAND;
const controlFor = command => command===KEYBOARD_COMMAND ? KEYBOARD_CONTROL : CONTROLS.find(c=>c[3].includes(norm(command)));
const matchCommand = (commands,aliases) => aliases.map(alias=>commands.find(c=>norm(c.name)===alias)).find(Boolean);
// Turn a stored {deviceId,command} back into the live device/command it
// refers to; null when either has since been deleted.
function resolveCell(c) {
  const device=state.devices.find(d=>d.id===c.deviceId);
  if(isKeyboardCell(c))return device?.keyboard?{device,command:{name:KEYBOARD_COMMAND}}:null;   // only while the device can still type
  const command=device?.commands.find(cmd=>cmd.name===c.command);
  return command?{device,command}:null;
}

// The remote *view* of a screen's flat cell list. The editor stores a plain
// uniform grid; here Up/Down/Left/Right(/OK) cells are pulled out, in whatever
// order they were placed, and drawn as a cross where the first of them sat.
// Volume is left to the hardware keys, and cells whose device or command no
// longer exist are skipped.
const CROSS = ['up','left','ok','right','down'];
const CORNERS = ['tl','tr','bl','br'];
const CROSS_SQUARES = ['tl','up','tr','left','ok','right','bl','down','br'];   // the 3x3 block, in reading order
const HARDWARE_ONLY = ['volumeup','volumedown'];
// Icons that read as something else out of context (a bare chevron, +, -): the
// exhaustive device list names these instead.
const NAMED_IN_LIST = ['volumeup','volumedown','channelup','channeldown'];
const GRID_SLOTS = 32;  // keep in step with the server's 32-cell limit
// Buttons carry the grid slot they sit in (`slot`, 0-based). Lists saved before
// that existed fill the lowest free slots in order. Returns copies, sorted by slot.
function withSlots(list, capacity) {
  const used = new Set(), placed = [], loose = [];
  for(const c of list||[]) {
    const copy = {...c};
    if(Number.isInteger(copy.slot)&&copy.slot>=0&&copy.slot<capacity&&!used.has(copy.slot)){used.add(copy.slot);placed.push(copy);}
    else loose.push(copy);
  }
  let next = 0;
  for(const copy of loose){while(used.has(next))next++;if(next>=capacity)break;copy.slot=next;used.add(next);placed.push(copy);}
  return placed.sort((a,b)=>a.slot-b.slot);
}
// The fixed row has no gaps: its buttons sit in slots 0..n-1 in order, so the "+" at
// its right end is also where a new button goes. Sorts and renumbers `list` in place.
function packSlots(list) {
  list.sort((a,b)=>a.slot-b.slot).forEach((c,i)=>{c.slot = i;});
  return list;
}
const visibleEntries = (cells, capacity) => withSlots(cells,capacity).map(cell=>({cell,control:controlFor(cell.command),slot:cell.slot}))
  .filter(e=>resolveCell(e.cell)&&!HARDWARE_ONLY.includes(e.control?.[0]));
// The cross (when all four arrows exist) comes first. Every other button keeps
// its place in the grid, so gaps left on purpose stay gaps; the squares the
// cross's own buttons occupied are not gaps, so they are closed up.
// The editor draws the same split, so what it shows is what the remote shows.
// A complete cross is a 3x3 block: the five cross buttons plus up to four
// corner buttons (cells marked `corner`, which keep a grid slot of their own so
// they return to the grid if the cross breaks up). A square with no button
// reserves the highest unused slot (`spare`, where the editor adds one), at the
// far end of the grid so it never swallows a gap left on purpose.
function crossSplit(entries, occupied) {
  const pick = {};
  for(const key of CROSS)pick[key]=entries.find(e=>e.control?.[0]===key);
  const crossed = ['up','down','left','right'].every(key=>pick[key]);
  const members = crossed ? new Set(Object.values(pick).filter(Boolean)) : new Set();
  const corner = {};
  if(crossed)for(const key of CORNERS){const e=entries.find(x=>!members.has(x)&&x.cell.corner===key);if(e){corner[key]=e;members.add(e);}}
  const vacated = [...members].map(e=>e.slot), spare = {};
  if(crossed){
    const taken = new Set(occupied);
    for(const key of ['ok',...CORNERS]){
      if(pick[key]||corner[key])continue;
      const slot = Array.from({length:GRID_SLOTS},(_,n)=>GRID_SLOTS-1-n).find(n=>!taken.has(n));
      if(slot!==undefined){spare[key]=slot;taken.add(slot);vacated.push(slot);}
    }
  }
  const rest = entries.filter(e=>!members.has(e)).map(e=>({...e, slot:e.slot-vacated.filter(v=>v<e.slot).length}));
  return {crossed, pick, corner, spare, vacated, rest};
}
// `crossRow` is how many grid rows sit above the cross (0: at the top).
// Buttons per row. `screen.rowCounts` maps a grid row (as drawn, the arrow pad's squares closed up) to 1..columns
// buttons; a row not listed has `columns`. In a row of n, only the first n columns are used and the buttons share
// the width. `screen.pinnedCount` is the same for the fixed bottom row. Slots stay numbered on the `columns`-wide
// canvas, so a short row still uses `columns` slot numbers and every saved layout stays valid.
const rowCountsOf = (screen, columns=screen?.columns||4) => Object.fromEntries(Object.entries(screen?.rowCounts||{})
  .filter(([row,n])=>/^\d+$/.test(row)&&Number.isInteger(n)&&n>=1&&n<columns).map(([row,n])=>[+row,n]));
const pinnedCountOf = (screen, columns=screen?.columns||4) => Number.isInteger(screen?.pinnedCount)&&screen.pinnedCount>=1&&screen.pinnedCount<columns ? screen.pinnedCount : columns;
// How many squares a row is drawn with: its count, or more if buttons already sit further along (never hide one).
const rowSize = (counts, columns, row, entries) => Math.max(counts[row]??columns, ...entries.filter(e=>Math.floor(e.slot/columns)===row).map(e=>e.slot%columns+1));
const crossRowOf = screen => Number.isInteger(screen?.crossRow)&&screen.crossRow>0 ? Math.min(screen.crossRow,GRID_SLOTS) : 0;
function remoteBlocks(cells, crossRow=0, columns=4) {
  const {crossed, pick, corner, rest} = crossSplit(visibleEntries(cells, GRID_SLOTS), new Set(withSlots(cells,GRID_SLOTS).map(c=>c.slot)));
  const rowOf = e => Math.floor(e.slot/columns), last = rest.reduce((most,e)=>Math.max(most,rowOf(e)),-1);
  // A block is the grid rows `from` to `to`, empty ones included: a row left empty on purpose stays a blank row.
  const grid = (entries, from, to) => to>=from?[{kind:'grid',entries,from,to}]:[];
  return crossed ? [...grid(rest.filter(e=>rowOf(e)<crossRow),0,crossRow-1), {kind:'cross',pick,corner}, ...grid(rest.filter(e=>rowOf(e)>=crossRow),crossRow,last)]
    : grid(rest,0,last);
}
// A Roku favorite channel shows its picture, which the hub fetches from the Roku and serves from its own address (the
// page may not talk to the Roku). The name stays as the button's label, and is shown instead if the picture cannot load.
const rokuIconUrl = (deviceId, channelId) => `/api/v1/roku/icon?deviceId=${encodeURIComponent(deviceId)}&id=${encodeURIComponent(channelId)}`;
function channelFace(cell) {
  const live = resolveCell(cell);
  return live?.command.channel ? `<img class="cell-icon" src="${escape(rokuIconUrl(live.device.id,live.command.channel))}" alt="" draggable="false" data-name="${escape(cell.command)}">` : '';
}
function cellButton({cell,control}, extra='', customFace='') {
  if(isKeyboardCell(cell)) {
    const device = state.devices.find(d=>d.id===cell.deviceId), label = `Type on ${device?.name||'the device'}`;
    return `<button class="cell ${extra}" type="button" data-keyboard data-device="${escape(cell.deviceId)}" aria-label="${escape(label)}" title="${escape(label)}">${icon('Keyboard')}</button>`;
  }
  const label = control?.[1] || cell.command;
  // A command with no known icon shows its own name instead of a generic glyph.
  const face = customFace || (control?.[2] ? icon(control[2]) : channelFace(cell) || `<span class="cell-text">${escape(cell.command)}</span>`);
  return `<button class="cell ${extra}" type="button" data-command="${escape(cell.command)}" data-device="${escape(cell.deviceId)}" aria-label="${escape(label)}" title="${escape(label)}">${face}</button>`;
}
const crossHtml = (pick, corner={}) => `<div class="dpad">${CROSS_SQUARES.map(key=>{const e=pick[key]||corner[key];return e?cellButton(e,key):'<span></span>';}).join('')}</div>`;
// Rows `from` to `to` of `columns` slots. A row with no buttons stays as a blank row, like a gap inside one.
function gridHtml(entries, columns, from=0, to=-1, counts={}) {
  if(Object.keys(counts).length)return spanGridHtml(entries, columns, from, to, counts);
  const rows = new Map();
  for(const e of entries){const row=Math.floor(e.slot/columns);if(!rows.has(row))rows.set(row,[]);rows.get(row).push(e);}
  const cells = Array.from({length:Math.max(0,to-from+1)},(_,i)=>from+i).flatMap(row=>Array.from({length:columns},(_,col)=>{
    const e = rows.get(row)?.find(x=>x.slot===row*columns+col);return e?cellButton(e):'<span></span>';}));
  return `<div class="cells" data-columns="${escape(String(columns))}">${cells.join('')}</div>`;
}
// Rows with their own button counts: a 12-column grid, so a row of 1, 2, 3 or 4 divides it evenly.
function spanGridHtml(entries, columns, from, to, counts) {
  const cells = [];
  for(let row=from;row<=to;row++){
    const size = rowSize(counts,columns,row,entries), width = `w${12/size}`;
    for(let col=0;col<size;col++){
      const e = entries.find(x=>x.slot===row*columns+col);
      cells.push(e?cellButton(e,width):`<span class="${width}"></span>`);
    }
  }
  return `<div class="cells spans" data-columns="12">${cells.join('')}</div>`;
}
// The fixed row: its buttons share the whole width, whether there are four or one.
function pinnedRowHtml(entries) {
  return `<div class="cells pinned-row">${[...entries].sort((a,b)=>a.slot-b.slot).map(e=>cellButton(e)).join('')}</div>`;
}
function remoteHtml(screen) {
  const columns = screen?.columns || 4;
  const body = remoteBlocks(screen?.cells,crossRowOf(screen),columns).map(block=>block.kind==='cross'?crossHtml(block.pick,block.corner):gridHtml(block.entries,columns,block.from,block.to,rowCountsOf(screen,columns))).join('');
  // The pinned footer is one row in the order set (no cross), the buttons filling its width.
  const pinned = visibleEntries(screen?.pinned, columns);
  return {body, pinned: pinned.length ? pinnedRowHtml(pinned) : ''};
}

// What a control sends on a device's own remote. The buttons saved under Assign buttons decide; a control left out
// there has no command here. A device without saved buttons is matched by command name.
function assignedCommand(device, slot) {
  const control = CONTROLS.find(c=>c[0]===slot), layout = state.config?.layouts?.[device.id], commands = device.commands||[];
  if(!layout)return {command:matchCommand(commands,control[3])?.name, label:control[1]};
  const row = layout.find(b=>b.slot===slot);
  return {command:commands.find(c=>c.name===row?.command)?.name, label:row?.label||control[1]};
}
// A label the owner typed, or '' for one that was filled in by itself.
const ownLabel = ({slot, label, command}) => label&&label!==CONTROLS.find(c=>c[0]===slot)?.[1]&&label!==defaultLayout([{name:command}]).find(b=>b.slot===slot)?.label ? label : '';
// A device remote shows every command the device has: the usual controls first (power, cross, back/input/mute),
// everything else in "All commands", assigned buttons before the rest.
function deviceRemoteParts(device) {
  const commands = device.commands||[], layout = state.config?.layouts?.[device.id]||[];
  const withLabel = (control, label) => [control[0],label,control[2],control[3]];
  const slot = key => {
    const {command, label} = assignedCommand(device,key);
    return command&&{cell:{deviceId:device.id,command},control:withLabel(CONTROLS.find(c=>c[0]===key),label)};
  };
  const shown = new Set(), use = e => {if(e)shown.add(e.cell.command);return e;};
  const on = slot('poweron')||slot('power'), off = slot('poweroff');
  const powerText = (e, text) => ownLabel({slot:e.control[0],label:e.control[1],command:e.cell.command})||text;
  const power = [on&&[on,powerText(on,on.control[0]==='power'?'Power':'On')], off&&[off,powerText(off,'Off')]].filter(Boolean);
  let main = power.length ? `<div class="cells power" data-columns="${power.length}">${power.map(([e,text])=>cellButton(use(e),'',`${icon('Power')}<span class="cell-label">${escape(text)}</span>`)).join('')}</div>` : '';
  const pick = Object.fromEntries(CROSS.map(key=>[key,slot(key)]));
  if(['up','down','left','right'].every(key=>pick[key])) main += crossHtml(Object.fromEntries(Object.entries(pick).map(([key,e])=>[key,use(e)])));
  const row = ['back','input','mute'].map(slot).filter(Boolean);
  if(row.length) main += `<div class="cells" data-columns="3">${row.map(e=>cellButton(use(e))).join('')}</div>`;
  // In the list an assigned command has its control's icon, or the owner's own label.
  const listed = ({name}) => {
    const assigned = layout.find(b=>b.command===name), control = assigned&&CONTROLS.find(c=>c[0]===assigned.slot);
    const e = {cell:{deviceId:device.id,command:name},control:control?withLabel(control,assigned.label||control[1]):controlFor(name)};
    const text = (control&&ownLabel(assigned))||(NAMED_IN_LIST.includes(e.control?.[0])?e.control[1]:'');
    return {name, label:e.control?.[1]||name, html:cellButton(e,'',text?`<span class="cell-text">${escape(text)}</span>`:'')};
  };
  const place = c => {const i = layout.findIndex(b=>b.command===c.name);return i<0?layout.length:i;};
  const all = [...commands].sort((a,b)=>place(a)-place(b)).map(listed);
  return {main, all, rest:all.filter(c=>!shown.has(c.name))};
}
const SEARCH_FROM = 9;   // more than two rows of further commands get a search box
const cellsOf = list => list.map(c=>c.html).join('');
function deviceRemoteHtml(device) {
  const {main, rest} = deviceRemoteParts(device);
  if(!rest.length)return main;
  const search = rest.length<SEARCH_FROM ? '' : '<input id="command-search" class="command-search" type="search" placeholder="Search commands" aria-label="Search commands" autocomplete="off" autocapitalize="none" spellcheck="false">';
  return `${main}<div class="section-label">All commands</div>${search}<div id="command-list" class="cells all" data-columns="4">${cellsOf(rest)}</div>`;
}
// Fills the list with the commands whose name or label has `query` in it, the ones shown further up included.
function searchCommands(device, query) {
  const wanted = query.trim().toLowerCase(), list = $('command-list'), {all, rest} = deviceRemoteParts(device);
  stopHold(false);   // the button being held is about to go
  list.innerHTML = !wanted ? cellsOf(rest) : cellsOf(all.filter(c=>c.name.toLowerCase().includes(wanted)||c.label.toLowerCase().includes(wanted)))||'<p class="no-results">No matching commands.</p>';
  bindCommands(list);
}

// --- command sending ---
// A button whose device is not in the list (the hub no longer has it, or the list is being reloaded): say so and
// look again, rather than failing on the missing device. Not boot(): that redraws the screen and clears the notice.
function deviceMissing() {
  notice('That device isn\u2019t available right now. Try again in a moment.',true);
  loadDevices().catch(()=>{/* api() has flagged the connection */});
}
async function tap(button) {
  if(!await ensureOnline())return notice(OFFLINE_NOTICE,true);
  const device=state.devices.find(d=>d.id===button.dataset.device);
  if(!device)return deviceMissing();
  if(button.volumeKey)return sendVolume({deviceId:device.id,command:button.dataset.command,transport:device.transport||'ir',mode:'tap'});
  try {notice('');const op=await api('commands/send',{deviceId:device.id,command:button.dataset.command,transport:device.transport,mode:'tap'});const result=await operation(op.id);if(result.state!=='completed')notice('Command cancelled.');}
  catch(error){notice(error.message,true);}
}
function stopHold(tapOnRelease=false) {
  const hold=state.hold;if(!hold)return;
  state.hold=null;hold.stopped=true;clearTimeout(hold.timer);clearInterval(hold.renew);
  hold.button.classList.remove('is-held');hold.button.setAttribute('aria-pressed','false');
  // The cancel reply carries the operation too, so a send that failed just before the release is still reported.
  if(hold.id)api('operations',{id:hold.id,action:'cancel'}).then(op=>{if(!hold.reported)holdOutcome(op);},error=>{if(!hold.reported)notice(error.message,true);});
  else if(tapOnRelease&&!hold.started)tap(hold.button);
}
// Says how a hold ended, unless the next one is already under way.
function holdOutcome(op) {
  if(state.hold)return;
  if(op.state==='failed')notice(op.result?.error||'The hub could not complete this.',true);
}
// The hub ended this hold itself (30 s limit, failed send, lost lease): nothing is left to cancel.
function finishHold(hold) {hold.id=null;stopHold(false);}
function failHold(hold,message) {hold.reported=true;if(!hold.stopped)stopHold(false);notice(message,true);}
// The hub drops a hold 1.2 s after the last keepalive it handled. A quick hub gets one every 250 ms. While a reply is
// outstanding the next one goes out after 750 ms, and never more than four wait, so a hub that answers up to about
// 3 s late keeps the lease without a growing queue. The replies carry the operation's state, so nothing else polls during a hold.
const KEEPALIVE_MS = 250, KEEPALIVE_SLOW_MS = 750, KEEPALIVE_WAITING = 4, HOLD_LIMIT_MS = 45000;
async function renewHold(hold) {
  const now=Date.now(), id=hold.id;
  if(now-hold.queuedAt>=HOLD_LIMIT_MS)return failHold(hold,'Operation timed out and was cancelled.');
  // Half a tick of slack, so a timer that fires slightly early does not skip a turn.
  if(hold.waiting>=KEEPALIVE_WAITING||(hold.waiting&&now-hold.renewedAt<KEEPALIVE_SLOW_MS-KEEPALIVE_MS/2))return;
  hold.waiting++;hold.renewedAt=now;
  try {
    const op=await api('operations',{id,action:'keepalive'});
    if(!hold.stopped&&['failed','cancelled','completed'].includes(op.state)){finishHold(hold);holdOutcome(op);}
  } catch(error) {
    if(hold.stopped)return;  // a late reply: the release has been dealt with
    if(error.status!==409)return failHold(hold,error.message);
    // The hub refuses to renew an operation that is over, without saying how it ended: read that once.
    finishHold(hold);
    try {holdOutcome(await api('operations?id='+encodeURIComponent(id)));}catch(failure){notice(failure.message,true);}
  } finally {
    hold.waiting--;
    // A slow reply may have held the next keepalive back: send that now rather than at the next tick.
    if(!hold.stopped&&Date.now()-hold.renewedAt>=KEEPALIVE_SLOW_MS)renewHold(hold);
  }
}
function beginHold(button,pointerId=null) {
  // A volume key replaced before its tap went out still sends it.
  stopHold(!!state.hold?.button.volumeKey);
  // A press that finds the hub offline checks once instead of sending; a hold can't wait for that, so press again.
  if(!state.online){ensureOnline().then(ok=>notice(ok?'Reconnected. Press again.':OFFLINE_NOTICE,!ok));return;}
  const hold={button,pointerId,stopped:false,started:false};state.hold=hold;
  button.classList.add('is-held');button.setAttribute('aria-pressed','true');
  hold.timer=setTimeout(async()=>{
    const device=state.devices.find(d=>d.id===button.dataset.device);
    if(!device){stopHold(false);deviceMissing();return;}
    if(device.transport!=='ir'){   // only IR has a held transmission
      if(button.volumeKey)repeatVolume(hold);else stopHold(true);
      return;
    }
    hold.started=true;
    try {
      const queued=await api('commands/send',{deviceId:device.id,command:button.dataset.command,transport:'ir',mode:'hold'});hold.id=queued.id;
      if(hold.stopped){await api('operations',{id:hold.id,action:'cancel'});return;}
      hold.waiting=0;hold.queuedAt=Date.now();hold.renew=setInterval(()=>renewHold(hold),KEEPALIVE_MS);
    }catch(error){if(state.hold===hold)stopHold(false);notice(error.message,true);}
  },300);
}
// A volume key held on a Roku or Bluetooth device sends tap after tap, each only once the one before has finished,
// so nothing piles up behind a slow hub. A failed send ends it.
const VOLUME_REPEAT_MS = 400;
function repeatVolume(hold) {
  hold.started=true;hold.repeating=true;
  const since=Date.now();
  tap(hold.button);
  hold.renew=setInterval(()=>{
    if(Date.now()-since>=HOLD_LIMIT_MS)return stopHold(false);
    if(!volumeSending)tap(hold.button);
  },VOLUME_REPEAT_MS);
}
function bindCommands(root) {
  root.querySelectorAll('[data-command]').forEach(button=>{
    let suppressUntil=0;
    button.addEventListener('pointerdown',event=>{if(event.button!==0)return;event.preventDefault();suppressUntil=Date.now()+800;button.setPointerCapture?.(event.pointerId);beginHold(button,event.pointerId);});
    button.addEventListener('pointerup',event=>{suppressUntil=Date.now()+800;if(state.hold?.button===button&&state.hold.pointerId===event.pointerId)stopHold(true);});
    button.addEventListener('pointermove',event=>{if(state.hold?.button!==button)return;const b=button.getBoundingClientRect();if(event.clientX<b.left||event.clientX>b.right||event.clientY<b.top||event.clientY>b.bottom)stopHold(false);});
    ['pointercancel','lostpointercapture'].forEach(name=>button.addEventListener(name,()=>{if(state.hold?.button===button)stopHold(false);}));
    button.addEventListener('keydown',event=>{if(![' ','Enter'].includes(event.key))return;event.preventDefault();if(event.repeat)return;suppressUntil=Date.now()+800;beginHold(button);});
    button.addEventListener('keyup',event=>{if([' ','Enter'].includes(event.key)){suppressUntil=Date.now()+800;event.preventDefault();if(state.hold?.button===button)stopHold(true);}});
    button.addEventListener('blur',()=>{if(state.hold?.button===button)stopHold(false);});
    button.addEventListener('click',event=>{event.preventDefault();if(Date.now()>suppressUntil)tap(button);});
    button.addEventListener('contextmenu',event=>event.preventDefault());
  });
}
['blur','pagehide','offline'].forEach(name=>window.addEventListener(name,()=>stopHold(false)));
document.addEventListener('visibilitychange',()=>{if(document.hidden)stopHold(false);});
// A channel picture that cannot be loaded (the Roku is off and the hub has none kept) falls back to the channel's name.
// The hub fetches only a couple of pictures at a time and says "busy" to the rest, so a picture is asked for again a few
// times, a moment apart, before giving up. An image's error event does not bubble, hence the capture; the page's security
// policy rules out an inline handler.
const ICON_RETRIES = 3, ICON_RETRY_MS = 1500;
document.addEventListener('error',event=>{
  const image = event.target;
  if(image?.tagName!=='IMG')return;
  if(image.classList.contains('cell-icon')) {
    const tries = Number(image.dataset.tries||0);
    if(tries<ICON_RETRIES) {
      image.dataset.tries = String(tries+1);
      setTimeout(()=>{if(image.isConnected!==false)image.src = image.getAttribute('src').replace(/&r=\d+$/,'')+'&r='+(tries+1);},ICON_RETRY_MS);
      return;
    }
    const text = document.createElement('span');text.className = 'cell-text';text.textContent = image.dataset.name||'';image.replaceWith(text);
  } else if(image.classList.contains('channel-icon'))image.remove();
},true);
// --- end command sending ---

// Quick volume-key presses wait their turn and are sent one at a time, each once its predecessor has finished.
// Nothing may reach the hub late: any failure, or the hub going offline, drops everything still waiting, and a
// press that waited longer than VOLUME_LATE_MS behind a slow one is dropped too. A press is never sent twice.
const VOLUME_WAITING = 5, VOLUME_LATE_MS = 3000;
const volumeQueue = [];
let volumeSending = false;
function dropVolumeQueue() {volumeQueue.length=0;}
function endVolume() {dropVolumeQueue();if(state.hold?.repeating)stopHold(false);}
async function sendVolume(press) {
  if(volumeQueue.length<VOLUME_WAITING)volumeQueue.push({press,at:Date.now()});
  if(volumeSending)return;
  volumeSending=true;
  try {
    while(volumeQueue.length) {
      const {press:next,at}=volumeQueue.shift();
      if(Date.now()-at>VOLUME_LATE_MS)continue;
      const op=await api('commands/send',next), result=await operation(op.id);
      if(result.state!=='completed')endVolume();
    }
  } catch(error) {endVolume();notice(error.message,true);}
  finally {volumeSending=false;}
}

// Android wrapper hook (MainActivity.onKeyDown): the volume keys act on the
// running activity. A volume cell on its screen wins (first one whose device
// and command still exist); the editor can't place volume,
// so otherwise fall back to the first start-step device with a volume command.
// A device the owner chose for the activity (Setup > Activities) owns the volume keys and Mute, ahead of everything
// below. If it was deleted or has lost its volume commands, the choice is ignored and the order below applies.
const VOLUME_SLOTS = ['volumeup','volumedown','mute'];
function chosenVolumeDevice(activity) {
  const device = activity.volumeDeviceId && state.devices.find(d=>d.id===activity.volumeDeviceId);
  return device && ['volumeup','volumedown'].some(slot=>matchCommand(device.commands||[],CONTROLS.find(c=>c[0]===slot)[3])) ? device : null;
}
function volumeTarget(activity, slot) {
  const aliases = CONTROLS.find(c=>c[0]===slot)[3];
  const chosen = VOLUME_SLOTS.includes(slot) && chosenVolumeDevice(activity);
  if(chosen) {   // no Mute on the chosen device means no Mute button, not a different device's
    const command = matchCommand(chosen.commands||[],aliases);
    return command ? {device:chosen, command:command.name} : null;
  }
  // What the person sees on the remote comes first: the grid, then the fixed row. Only then the devices'
  // own commands, so the lock screen's Play is the Roku's Play when that is what the remote shows,
  // not a sound bar's Play_Pause that happens to come first in the start steps.
  const cells=activity.screen?.cells||[], pinned=activity.screen?.pinned||[], columns=activity.screen?.columns||4;
  // OK is read in the order the remote draws it (by grid slot), so with two on the screen it is the page's OK button.
  const onScreen = slot==='ok' ? [...visibleEntries(cells,GRID_SLOTS),...visibleEntries(pinned,columns)].map(e=>e.cell) : [...cells,...pinned];
  const fromScreen = onScreen.filter(c=>aliases.includes(norm(c.command))).map(c=>resolveCell(c)).find(Boolean);
  if(fromScreen)return {device:fromScreen.device, command:fromScreen.command.name};
  if(slot==='ok') {   // never guessed from the start steps: only the device the remote's arrows drive
    const arrows = ['up','down','left','right'].flatMap(key=>CONTROLS.find(c=>c[0]===key)[3]);
    const device = onScreen.filter(c=>arrows.includes(norm(c.command))).map(c=>resolveCell(c)).find(Boolean)?.device;
    const command = device&&matchCommand(device.commands||[],aliases);
    return command ? {device, command:command.name} : null;
  }
  for(const id of new Set((activity.steps||[]).map(s=>s.deviceId).filter(Boolean))) {
    const device=state.devices.find(d=>d.id===id), command=device&&matchCommand(device.commands||[],aliases);
    if(command)return {device, command:command.name};
  }
  return null;
}
// What the volume keys would act on: {device, command}, or null.
function hardwareTarget(direction) {
  if(!state.config||!state.devices.length)return null;
  const slot=direction==='up'?'volumeup':'volumedown', route=parseRoute(location.hash);
  // On a device remote the keys drive that device, if it has a volume command;
  // otherwise (or elsewhere) they drive the running activity.
  const device=route.name==='device'&&state.devices.find(d=>d.id===route.params[0]);
  const command=device&&assignedCommand(device,slot).command;
  if(command)return {device,command};
  const fallback = activeActivity()&&volumeTarget(activeActivity(),slot);
  return fallback&&!(fallback.device===device&&state.config.layouts?.[device.id]) ? fallback : null;
}
// One tap per call, for app versions that do not report the key's release.
window.harmonyHardwareVolume = function(direction) {
  if(!state.config||!state.devices.length)return;
  if(!state.online){ensureOnline().then(ok=>notice(ok?'Reconnected. Press again.':OFFLINE_NOTICE,!ok));return;}
  const target=hardwareTarget(direction);
  if(!target)return;
  sendVolume({deviceId:target.device.id,command:target.command,transport:target.device.transport||'ir',mode:'tap'});
};
// The key going down and coming up ('up' or 'down' names which volume key). It behaves like a button on the remote:
// a quick release is a tap, an IR device is held from 300 ms. Both return whether there is a volume target.
// A key already down ignores further calls (auto-repeat), so a hold that ended or failed is not started again.
const keysDown = new Set();
window.harmonyVolumeDown = function(direction) {
  if(keysDown.has(direction))return true;
  const target=hardwareTarget(direction);
  if(!target)return false;
  keysDown.add(direction);
  beginHold({volumeKey:direction, dataset:{device:target.device.id,command:target.command}, classList:{add(){},remove(){}}, setAttribute(){}});
  return true;
};
window.harmonyVolumeUp = function(direction) {
  keysDown.delete(direction);
  if(state.hold?.button.volumeKey!==direction)return !!hardwareTarget(direction);
  stopHold(true);
  return true;
};
// A hidden page may never hear the release. The hold itself is ended by the listeners above.
['blur','pagehide'].forEach(name=>window.addEventListener(name,()=>keysDown.clear()));
document.addEventListener('visibilitychange',()=>{if(document.hidden)keysDown.clear();});

function bindKeyboard(ctx) {
  ctx.content.querySelectorAll?.('[data-keyboard]').forEach(button=>button.addEventListener('click',()=>{
    const device = state.devices.find(d=>d.id===button.dataset.device);
    if(device)openKeyboard(device);
  }));
}
function renderDeviceRemote(ctx) {
  const device=state.devices.find(d=>d.id===ctx.params[0]);
  if(!device){ctx.setTitle('Device');return placeholder(ctx,'This device no longer exists.');}
  ctx.setTitle(device.name);
  const html=deviceRemoteHtml(device);
  const typing=keyboardButton(device);
  ctx.content.innerHTML=`<div class="remote">${html||'<div class="placeholder"><p>This device has no commands yet.</p></div>'}</div>${typing?`<div class="pinned">${typing}</div>`:''}`;
  bindCommands(ctx.content);bindKeyboard(ctx);
  ctx.content.oninput=event=>{
    const search=event.target.closest('#command-search');
    if(search)searchCommands(state.devices.find(d=>d.id===device.id)||device,search.value);
  };
}
function renderActivityRemote(ctx) {
  const activity=(state.config.activities||[]).find(a=>a.id===ctx.params[0]);
  if(!activity){ctx.setTitle('Activity');return placeholder(ctx,'This activity no longer exists.');}
  ctx.setTitle(activity.name);
  // Older activities name their keyboard device on the activity and get the button above the fixed row;
  // once the remote has its own Keyboard button that one is used instead.
  const placed = [...(activity.screen?.cells||[]),...(activity.screen?.pinned||[])].some(isKeyboardCell);
  const typing = placed ? '' : keyboardButton(state.devices.find(d=>d.id===activity.keyboard?.deviceId));
  const {body,pinned}=remoteHtml(activity.screen);
  ctx.content.innerHTML=`<div class="remote">${body||'<div class="placeholder"><p>No buttons on this remote yet.</p></div>'}</div>${pinned||typing?`<div class="pinned">${typing}${pinned}</div>`:''}`;
  bindCommands(ctx.content);bindKeyboard(ctx);
}
// ---- Keyboard: type on a device from the phone ----
const TYPE_CHUNK = 64;  // the hub accepts this many characters per request
// What to send so a device that holds `sent` ends up with `next`: Backspaces for
// what changed, then the new text. Works the same for typing, deleting and a
// keyboard's autocorrect replacing a word.
function typingPlan(sent, next) {
  const a = Array.from(sent), b = Array.from(next);
  let k = 0;
  while(k<a.length&&k<b.length&&a[k]===b[k])k++;
  return '\b'.repeat(a.length-k)+b.slice(k).join('');
}
// One typing session. Changes are sent in order, one request at a time; whatever
// is typed while a request is running goes out together in the next one.
function createTyper(deviceId, onReset=()=>{}) {
  let sent = '', pending = [], busy = false;
  async function flush() {
    if(busy)return;
    busy = true;
    try {
      while(pending.length) {
        const text = pending.splice(0,TYPE_CHUNK).join('');
        try {const queued=await api('commands/type',{deviceId,text});await operation(queued.id,15);}
        catch(error) {
          // What reached the device is unknown now, so start over rather than type relative to a guess.
          pending = [];sent = '';onReset();
          notice(`${error.message} The box was cleared; check what reached the device.`,true);
        }
      }
    } finally {busy = false;}
  }
  const send = text => {if(text){pending.push(...Array.from(text));flush();}};
  return {
    change(value) {send(typingPlan(sent,value));sent = value;},
    enter() {send('\n');sent = '';},
  };
}
function openKeyboard(device) {
  const sheet = $('sheet');
  presentSheet(sheet, `<div class="sheet-handle" aria-hidden="true"></div><h2 id="sheet-title">Type on ${escape(device.name)}</h2>
    <input id="keyboard-input" class="keyboard-input" type="text" enterkeyhint="send" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Text to type on ${escape(device.name)}">
    <p class="sheet-note">Open a text field on the device first. Letters go as you type them, and Enter presses Enter.</p>
    <button type="button" class="sheet-cancel sheet-done" data-sheet-cancel>Done</button>`);
  const input = sheet.querySelector('#keyboard-input'), typer = createTyper(device.id,()=>{input.value = '';});
  const enter = event => {event.preventDefault();typer.enter();input.value = '';};
  input.oninput = () => typer.change(input.value);
  input.onkeydown = event => {if(event.key==='Enter')enter(event);};
  // Some soft keyboards report their Enter key only as a line-break edit.
  input.onbeforeinput = event => {if(event.inputType==='insertLineBreak')enter(event);};
  // The Android app asks the page before it acts on the hardware Back key.
  window.harmonyHandleBack = () => {if(sheet.open){sheet.close();return true;}return false;};
  input.focus();
}
// The remote's Keyboard button, shown above the fixed row when this device (or the
// activity's keyboard device) can type. Empty when it can't. bindKeyboard() wires it
// up once the markup is on the page.
function keyboardButton(device) {
  if(!device?.keyboard)return '';
  return `<button type="button" class="keyboard-button" data-keyboard data-device="${escape(device.id)}" aria-label="Type on ${escape(device.name)}">${icon('Keyboard')}Keyboard</button>`;
}
// ---- Edit remote layout (activities only) ----
// The editor works on a local draft of activity.screen: `cells` (the scrolling
// grid) and `pinned` (the footer, at most `columns` buttons). Each button has a
// fixed `slot`; empty slots are only drawn, so removing a button leaves a hole and
// adding goes into the slot that was tapped. Edits change the draft only, which
// lives while the editor is open; Save is the one write to the hub.
const MAX_CELLS = GRID_SLOTS;
const screenOf = activity => {
  activity.screen ||= {columns:4, cells:[]};
  activity.screen.cells ||= [];
  activity.screen.pinned ||= [];
  return activity.screen;
};
const zoneList = (activity, zone) => screenOf(activity)[zone];
const zoneCapacity = (activity, zone) => zone==='pinned' ? pinnedSize(screenOf(activity)) : MAX_CELLS;
// The fixed row offers its count of squares, or more if it already holds more.
const pinnedSize = screen => Math.max(pinnedCountOf(screen), (screen.pinned||[]).length);
const isPlaced = (activity, deviceId, command) => ['cells','pinned'].some(zone=>zoneList(activity,zone).some(c=>c.deviceId===deviceId&&c.command===command));
// Commands of the devices this activity starts, minus ones already on the remote
// and the volume pair (the hardware keys handle those).
// What the add sheet offers: each command of the activity's devices not yet on the remote, then a Keyboard
// button for each device that can type (a Roku, say), which need not be one of the activity's devices.
function availableCommands(activity) {
  const ids = [...new Set((activity.steps||[]).map(s=>s.deviceId).filter(Boolean))];
  const keyboards = keyboardDevices().filter(d=>!isPlaced(activity,d.id,KEYBOARD_COMMAND))
    .map(device=>({device, command:KEYBOARD_COMMAND, control:KEYBOARD_CONTROL}));
  return ids.flatMap(id=>{
    const device = state.devices.find(d=>d.id===id);
    return (device?.commands||[])
      .filter(c=>!HARDWARE_ONLY.includes(controlFor(c.name)?.[0]) && !isPlaced(activity,device.id,c.name))
      .map(c=>({device, command:c.name, control:controlFor(c.name)}));
  }).concat(keyboards);
}
const optionLabel = o => `${o.device.name}: ${o.command===KEYBOARD_COMMAND?'Keyboard':o.command}`;
function addButton(activity, zone, slot, deviceId, command, corner) {
  const list = zoneList(activity, zone);
  if(!(Number.isInteger(slot)&&slot>=0&&slot<zoneCapacity(activity,zone))||list.some(c=>c.slot===slot)||isPlaced(activity,deviceId,command))return false;
  list.push({deviceId, command, slot, ...(CORNERS.includes(corner)?{corner}:{})});
  list.sort((a,b)=>a.slot-b.slot);return true;
}
// Removing leaves the slot empty; nothing else moves. The exception: taking OK
// or a corner button out of a complete cross leaves its square empty but still
// part of the cross, so the slots after it close up and the grid below looks
// exactly as it did.
function removeButton(activity, zone, slot) {
  const list = zoneList(activity, zone), at = list.findIndex(c=>c.slot===slot);
  if(at<0)return false;
  let closeUp = false;
  if(zone==='cells'){
    const all = list.map(cell=>({cell,control:controlFor(cell.command),slot:cell.slot}));
    const {crossed, pick, corner} = crossSplit(all, new Set(all.map(e=>e.slot)));
    closeUp = crossed && [pick.ok,...Object.values(corner)].some(e=>e?.cell===list[at]);
  }
  list.splice(at,1);
  if(closeUp)for(const c of list)if(c.slot>slot)c.slot--;
  if(zone==='pinned')packSlots(list);
  return true;
}
// "Add arrow pad": puts the whole cross on the remote in one tap. Arrows already
// in the grid stay; the missing ones (and OK, when a device has it) come from the
// activity's devices (or the bottom row) and take the highest free slots, which leaves the grid as it
// was because a cross member's slot never shows as a grid square.
// An arrow on the bottom row can't be offered again, so the pad takes it from there.
function pinnedArrow(activity, key) {
  const cell = zoneList(activity,'pinned').find(c=>controlFor(c.command)?.[0]===key);
  return cell && {device:{id:cell.deviceId}, command:cell.command, control:controlFor(cell.command), pinnedSlot:cell.slot};
}
function arrowPadPlan(activity) {
  const list = zoneList(activity,'cells'), offered = availableCommands(activity);
  const has = key => list.some(c=>controlFor(c.command)?.[0]===key);
  if(['up','down','left','right'].every(has))return {add:[], reason:'', crossed:true};
  const add = [];
  for(const key of CROSS){
    if(has(key))continue;
    const found = offered.find(o=>o.control?.[0]===key) || pinnedArrow(activity,key);
    if(found)add.push(found);
    else if(key!=='ok')return {add:[], reason:'This activity’s devices don’t have all four arrow keys.'};
  }
  if(list.length+add.length>MAX_CELLS)return {add:[], reason:'There isn’t room for the arrow pad. Remove a few buttons first.'};
  return {add, reason:''};
}
// Puts an empty row before row `row` of the scrolling grid, as the editor draws it. Buttons from that row down
// move one row later. `side` only matters at the arrow pad's own place: above it, or below it. Rows are counted
// the way the editor shows them (the squares the arrow pad holds are closed up), so the new slots are worked out
// there and mapped back. Returns {moved: how many buttons moved}, or false when one would be pushed past the end.
// Rows are renumbered by an edit; their button counts follow. `to(row)` gives the new row, or -1 to drop its count.
function remapRowCounts(screen, to) {
  const next = {};
  for(const [row,n] of Object.entries(rowCountsOf(screen))){const at=to(+row);if(at>=0)next[at]=n;}
  if(Object.keys(next).length)screen.rowCounts = next;else delete screen.rowCounts;
}
function insertRow(activity, row, side, extraRows=0) {
  const screen = screenOf(activity), columns = screen.columns||4;
  const all = withSlots(screen.cells,MAX_CELLS).map(cell=>({cell,control:controlFor(cell.command),slot:cell.slot}));
  const {crossed, vacated, rest} = crossSplit(all, new Set(all.map(e=>e.slot)));
  const free = Array.from({length:MAX_CELLS},(_,slot)=>slot).filter(slot=>!vacated.includes(slot));
  const moving = rest.filter(e=>e.slot>=row*columns);
  if(moving.some(e=>e.slot+columns>=free.length))return false;
  const to = new Map(moving.map(e=>[e.cell,free[e.slot+columns]]));
  screen.cells = all.map(e=>to.has(e.cell)?{...e.cell,slot:to.get(e.cell)}:e.cell).sort((a,b)=>a.slot-b.slot);
  remapRowCounts(screen,r=>r>=row?r+1:r);
  if(crossed) {
    const extent = rest.reduce((most,e)=>Math.max(most,e.slot+1),0);
    const at = Math.min(crossRowOf(screen), Math.ceil(editorSlots('cells',extent,columns,extraRows,free.length)/columns));
    if(row<at||(row===at&&side==='above'))screen.crossRow = at+1;
  }
  return {moved:moving.length};
}
// The scrolling grid as the editor draws it: the squares the arrow pad holds are closed up, `free[n]` is the real
// slot behind drawn position n, `rowCount` the rows drawn (including `extraRows` of room) and `at` the drawn row the
// arrow pad sits before. The row edits below renumber slots in that drawn space and map back.
function gridRows(activity, extraRows=0) {
  const screen = screenOf(activity), columns = screen.columns||4;
  const all = withSlots(screen.cells,MAX_CELLS).map(cell=>({cell,control:controlFor(cell.command),slot:cell.slot}));
  const {crossed, vacated, rest} = crossSplit(all, new Set(all.map(e=>e.slot)));
  const free = Array.from({length:MAX_CELLS},(_,slot)=>slot).filter(slot=>!vacated.includes(slot));
  const extent = rest.reduce((most,e)=>Math.max(most,e.slot+1),0);
  const rowCount = Math.ceil(editorSlots('cells',extent,columns,extraRows,free.length)/columns);
  const rowOf = e => Math.floor(e.slot/columns);
  return {screen, columns, all, crossed, rest, free, rowCount, rowOf, at:crossed?Math.min(crossRowOf(screen),rowCount):rowCount,
    last:rest.reduce((most,e)=>Math.max(most,rowOf(e)),-1)};
}
// Moves every button to the drawn position mapSlot() gives it; false (and nothing changed) if one would fall off the grid.
function applyRowMap(g, mapSlot) {
  const to = new Map();
  for(const e of g.rest){const n=mapSlot(e.slot);if(n<0||n>=g.free.length)return false;if(n!==e.slot)to.set(e.cell,g.free[n]);}
  g.screen.cells = g.all.map(e=>to.has(e.cell)?{...e.cell,slot:to.get(e.cell)}:e.cell).sort((a,b)=>a.slot-b.slot);
  return true;
}
// Swaps drawn row `row` with the one above (dir -1) or below (dir 1), buttons and gaps together. A row never moves
// across the arrow pad (move the pad to change which side a row is on).
function moveRow(activity, row, dir, extraRows=0) {
  const g = gridRows(activity,extraRows), other = row+dir;
  if(!(dir===1||dir===-1)||row<0||other<0||row>=g.rowCount||other>=g.rowCount)return false;
  if(g.crossed&&(row<g.at)!==(other<g.at))return false;
  if(!applyRowMap(g,s=>{const r=Math.floor(s/g.columns);return r===row?s+dir*g.columns:r===other?s-dir*g.columns:s;}))return false;
  remapRowCounts(g.screen,r=>r===row?other:r===other?row:r);
  return true;
}
// Closes up a blank row: the rows below move up one (and the arrow pad with them if the row was above it).
function removeRow(activity, row, extraRows=0) {
  const g = gridRows(activity,extraRows);
  if(row<0||row>=g.rowCount||g.rest.some(e=>g.rowOf(e)===row))return false;
  if(!applyRowMap(g,s=>Math.floor(s/g.columns)>row?s-g.columns:s))return false;
  remapRowCounts(g.screen,r=>r===row?-1:r>row?r-1:r);
  if(g.crossed&&row<g.at)g.screen.crossRow = g.at-1;
  return true;
}
// Sets how many buttons a row holds (1 to `columns`). Buttons that no longer fit the row's new squares are packed
// into its first ones in order; if there are more buttons than squares nothing changes and it returns false.
function setRowCount(activity, row, n, extraRows=0) {
  const g = gridRows(activity,extraRows), {columns, screen} = g;
  if(!Number.isInteger(n)||n<1||n>columns||row<0||row>=g.rowCount)return false;
  const here = g.rest.filter(e=>g.rowOf(e)===row).sort((a,b)=>a.slot-b.slot);
  if(here.length>n)return false;
  if(here.some(e=>e.slot%columns>=n)) {
    const packed = new Map(here.map((e,i)=>[e.slot,row*columns+i]));
    if(!applyRowMap(g,s=>packed.get(s)??s))return false;
  }
  const counts = rowCountsOf(screen,columns);
  if(n<columns)counts[row]=n;else delete counts[row];
  if(Object.keys(counts).length)screen.rowCounts = counts;else delete screen.rowCounts;
  return true;
}
// The same for the fixed bottom row: false (nothing changed) when it holds more buttons than the new count.
function setPinnedCount(activity, n) {
  const screen = screenOf(activity), columns = screen.columns||4;
  if(!Number.isInteger(n)||n<1||n>columns||screen.pinned.length>n)return false;
  if(n<columns)screen.pinnedCount = n;else delete screen.pinnedCount;
  return true;
}
function addArrowPad(activity) {
  const {add} = arrowPadPlan(activity), list = zoneList(activity,'cells');
  const free = Array.from({length:MAX_CELLS},(_,n)=>MAX_CELLS-1-n).filter(n=>!list.some(c=>c.slot===n));
  if(!add.length||free.length<add.length)return false;
  let allAdded = true;
  add.forEach((o,i)=>{
    if(o.pinnedSlot!==undefined) {
      // Look it up now: taking an earlier one out of the fixed row has already shifted the rest.
      const held = zoneList(activity,'pinned').find(c=>c.deviceId===o.device.id&&c.command===o.command);
      if(held)removeButton(activity,'pinned',held.slot);
    }
    allAdded = addButton(activity,'cells',free[i],o.device.id,o.command) && allAdded;
  });
  return allAdded;
}
// How many slots to draw: out to a full row beyond the last used slot (so there
// is always somewhere to add), plus any "Add row" rows. `extent` is the highest
// used slot + 1.
function editorSlots(zone, extent, columns, extraRows=0, capacity=MAX_CELLS) {
  if(zone==='pinned')return columns;
  const total = Math.ceil((extent+1)/columns)*columns + extraRows*columns;
  // Only whole rows are offered: the squares an arrow pad holds can leave room for a short last row, which would
  // look like a mistake. A button already out there is still drawn, with the squares of its row.
  const whole = Math.floor(capacity/columns)*columns, used = Math.min(Math.ceil(extent/columns)*columns, capacity);
  return Math.min(total, Math.max(whole, used));
}
// Whether Add row can still make a row of squares (the grid is out of room at the hub's 32 positions, less what
// the arrow pad holds).
const canAddRow = (activity, extraRows=0) => gridRows(activity,extraRows+1).rowCount>gridRows(activity,extraRows).rowCount;

// ---- Draft and save ----
// Compared as strings to tell whether a layout changed.
const layoutShape = screen => {const s=cloneScreen(screen);return JSON.stringify([s.columns,s.crossRow,s.cells,s.pinned,s.rowCounts||null,s.pinnedCount||null]);};
// What the editor compares: the layout as the editor would start from it.
const editedShape = activity => layoutShape(startDraft(activity).draft);
const cloneScreen = screen => {
  const columns = screen?.columns||4, counts = rowCountsOf(screen,columns), pinnedCount = pinnedCountOf(screen,columns);
  return {columns, crossRow:crossRowOf(screen), cells:withSlots(screen?.cells,MAX_CELLS), pinned:packSlots(withSlots(screen?.pinned,columns)),
    ...(Object.keys(counts).length?{rowCounts:counts}:{}), ...(pinnedCount<columns?{pinnedCount}:{})};
};
// The editor always starts from the hub's current layout. `base` is that
// layout: Save later compares the hub against it, not against whatever it is
// by then, to notice someone else's change.
function startDraft(activity) {
  const draft = cloneScreen(activity.screen);
  // An activity from before the Keyboard was a button names its keyboard device on the activity. The draft
  // shows it as a button in the first free slot; saving then drops the old setting. With no room it stays as it is.
  const legacy = activity.keyboard?.deviceId;
  if(legacy&&![...draft.cells,...draft.pinned].some(isKeyboardCell)) {
    const slot = Array.from({length:MAX_CELLS},(_,n)=>n).find(n=>!draft.cells.some(c=>c.slot===n));
    if(slot!==undefined&&draft.cells.length<MAX_CELLS){draft.cells.push({deviceId:legacy,command:KEYBOARD_COMMAND,slot});draft.cells.sort((a,b)=>a.slot-b.slot);draft.movedKeyboard=true;}
  }
  return {draft, base:layoutShape(draft)};
}
// The single write to the hub. It works from the hub's *current* configuration
// (this tab's copy may be hours old), refuses to silently overwrite a layout
// someone else changed since the draft began, and replaces only this
// activity's layout.
async function submitLayout(id, draft, base, confirmReplace) {
  const fresh = await api('configuration');
  const activity = (fresh.activities||[]).find(a=>a.id===id);
  if(!activity)throw Error('This activity no longer exists on the hub.');
  if(editedShape(activity)!==base&&!confirmReplace())return false;
  activity.screen = {...(activity.screen||{}), columns:draft.columns, crossRow:draft.crossRow, cells:draft.cells, pinned:draft.pinned};
  for(const key of ['rowCounts','pinnedCount'])if(draft[key]!==undefined)activity.screen[key] = draft[key];else delete activity.screen[key];
  if(draft.movedKeyboard)delete activity.keyboard;
  await api('configuration',{revision:fresh.revision, configuration:fresh});
  state.config = await api('configuration');
  return true;
}

function editCellHtml(entry, zone, slot, extra='') {
  if(!entry)return `<button class="cell empty${extra?' '+extra:''}" type="button" data-zone="${zone}" data-slot="${slot}"${CORNERS.includes(extra)?` data-corner="${extra}"`:''} aria-label="Empty slot. Tap to add a button."><svg aria-hidden="true"><use href="#icon-Plus"></use></svg></button>`;
  const control = controlFor(entry.command), live = resolveCell(entry);
  const label = control?.[1] || entry.command;
  const face = control?.[2] ? icon(control[2]) : channelFace(entry) || `<span class="cell-text">${escape(entry.command)}</span>`;
  const note = live ? '' : ' (its device or command no longer exists)';
  return `<button class="cell${extra?' '+extra:''}${live?'':' missing'}" type="button" data-zone="${zone}" data-slot="${slot}" aria-label="${escape(label)}${note}. Press and hold to remove." title="${escape(label)}${note}">${face}</button>`;
}
// The scrolling grid is drawn like the remote: the cross (when all four arrows
// are on the remote) first, then the other buttons with the cross's own squares
// closed up. Squares are numbered by display position; each carries its real slot.
function editGridHtml(activity, ui) {
  const columns = screenOf(activity).columns||4;
  const all = withSlots(zoneList(activity,'cells'),MAX_CELLS).map(cell=>({cell,control:controlFor(cell.command),slot:cell.slot}));
  const {crossed, pick, corner, spare, vacated, rest} = crossSplit(all, new Set(all.map(e=>e.slot)));
  const free = Array.from({length:MAX_CELLS},(_,slot)=>slot).filter(slot=>!vacated.includes(slot));
  const extent = rest.reduce((most,e)=>Math.max(most,e.slot+1),0);
  const slots = editorSlots('cells', extent, columns, ui.extraRows, free.length);
  const counts = rowCountsOf(activity.screen,columns), spans = Object.keys(counts).length>0;
  const rows = Array.from({length:Math.ceil(slots/columns)},(_,row)=>{
    const size = rowSize(counts,columns,row,rest), width = spans?`w${12/size}`:'';
    return Array.from({length:size},(_,col)=>row*columns+col).filter(at=>at<slots).map(at=>{
      const e = rest.find(x=>x.slot===at);return e?editCellHtml(e.cell,'cells',e.cell.slot,width):editCellHtml(null,'cells',free[at],width);});
  });
  const crossCell = key => {const e=pick[key]||corner[key];return e?editCellHtml(e.cell,'cells',e.cell.slot,key):spare[key]!==undefined?editCellHtml(null,'cells',spare[key],key):'<span></span>';};
  const at = Math.min(crossRowOf(activity.screen),rows.length);
  // Items top to bottom: grid rows, the cross at its row, and (while choosing a
  // spot) a bar before each row and after the last. Neighbouring rows share one grid.
  const items = [];
  for(let row=0;row<=rows.length;row++){
    if(ui.placing==='row'){
      // A new row can go anywhere, including either side of the arrow pad.
      if(crossed&&row===at){items.push({bar:row,side:'above'},{cross:true},{bar:row,side:'below'});}
      else items.push({bar:row});
    } else {
      if(ui.placing&&!(crossed&&row===at))items.push({bar:row});
      if(crossed&&row===at)items.push({cross:true});
    }
    if(row<rows.length){if(ui.editRows)items.push({tools:row});items.push({row:rows[row]});}
  }
  const out = [];let run = [];
  const flush = () => {if(run.length)out.push(`<div class="cells edit-grid${spans?' spans':''}" data-columns="${spans?12:escape(String(columns))}">${run.join('')}</div>`);run=[];};
  // Row-editing mode: a strip above each row. Up and down stay on their side of the arrow pad; only a blank row
  // with something after it can be removed (the room after the last button is not a row to remove).
  const g = ui.editRows ? gridRows(activity,ui.extraRows) : null;
  const toolsHtml = row => {
    const blank = !g.rest.some(e=>g.rowOf(e)===row);
    const up = row>0&&!(g.crossed&&row===g.at), down = row+1<g.rowCount&&!(g.crossed&&row+1===g.at), remove = blank&&(row<g.last||(g.crossed&&row<g.at));
    const tool = (attr,glyph,label,on) => `<button type="button" class="row-tool" data-row-${attr}="${row}" aria-label="${label} row ${row+1}"${on?'':' disabled'}>${icon(glyph)}</button>`;
    const size = rowSize(counts,columns,row,g.rest), held = g.rest.filter(e=>g.rowOf(e)===row).length;
    const perRow = Array.from({length:columns},(_,i)=>i+1).map(n=>`<button type="button" class="row-count" data-row-count="${row}" data-n="${n}" aria-label="${n} per row, row ${row+1}" aria-pressed="${n===size}"${held>n?' disabled':''}>${n}</button>`).join('');
    return `<div class="row-tools"><span class="row-tools-label">Row ${row+1}${blank?' (blank)':''}</span><span class="row-counts" role="group" aria-label="Buttons in row ${row+1}">${perRow}</span>${tool('up','ChevronUp','Move up',up)}${tool('down','ChevronDown','Move down',down)}${tool('insert','Plus','Add a row above',true)}${tool('remove','Minus','Remove blank',remove)}</div>`;
  };
  for(const item of items){
    if(item.row){run.push(...item.row);continue;}
    if(item.tools!==undefined){flush();out.push(toolsHtml(item.tools));continue;}
    flush();
    out.push(item.cross?`<div class="dpad">${CROSS_SQUARES.map(crossCell).join('')}</div>`:`<button class="place-bar" type="button" data-place-row="${item.bar}"${item.side?` data-place-side="${item.side}"`:''}>${ui.placing==='row'?'Add a row here':'Place arrow pad here'}</button>`);
  }
  flush();
  return out.join('');
}
// The editor's fixed row matches the remote: the buttons share the width, plus one
// "+" square for the next free slot while there is room.
function editPinnedHtml(activity) {
  const list = zoneList(activity,'pinned'), size = pinnedSize(screenOf(activity));
  const cells = [...list].sort((a,b)=>a.slot-b.slot).map(c=>editCellHtml(c,'pinned',c.slot));
  if(list.length<size)cells.push(editCellHtml(null,'pinned',list.length));
  return `<div class="cells pinned-row edit-grid">${cells.join('')}</div>`;
}
// The devices that can type (a Roku, say), which the Keyboard button can be for.
const keyboardDevices = () => state.devices.filter(d=>d.keyboard);
// What used to be a paragraph above the grid, which pushed the buttons down.
function editorHelpHtml() {
  return `<div class="sheet-handle" aria-hidden="true"></div><h2 id="sheet-title">Editing your remote</h2>
    <ul class="help-list">
      <li>Tap an empty square to add a button.</li>
      <li>Press and hold a button to remove it.</li>
      <li>Add arrow pad puts the arrow keys in a cross; Move arrow pad changes where it sits.</li>
      <li>Add row puts an empty row where you tap: above, between or below your buttons.</li>
      <li>Edit rows moves a row up or down, adds a row above it, removes a blank one, or sets how many buttons a row holds (they share its width). The fixed bottom row has its own count.</li>
      <li>The bottom row stays on screen while you use the remote.</li>
      <li>Nothing changes until you tap Save.</li>
    </ul>
    <button type="button" class="sheet-cancel sheet-done" data-sheet-cancel>Done</button>`;
}
function pinnedCountHtml(model) {
  const screen = screenOf(model), columns = screen.columns||4, size = pinnedSize(screen);
  return `<div class="row-tools"><span class="row-tools-label">Buttons in this row</span><span class="row-counts" role="group" aria-label="Buttons in the fixed row">${Array.from({length:columns},(_,i)=>i+1).map(n=>`<button type="button" class="row-count" data-pinned-count="${n}" aria-label="${n} in the fixed row" aria-pressed="${n===size}"${screen.pinned.length>n?' disabled':''}>${n}</button>`).join('')}</span></div>`;
}
function editorHtml(model, ui) {
  const full = zoneList(model,'cells').length>=MAX_CELLS, pad = arrowPadPlan(model), room = canAddRow(model,ui.extraRows||0);
  return `${ui.placing?`<p class="edit-hint">${ui.placing==='row'?'Tap where the new row should go.':'Tap where the arrow pad should go.'}</p>`:ui.editRows?'<p class="edit-hint">Move a row with the arrows, add a row above it with +, remove a blank row with −, or pick how many buttons it holds. Rows stay on their side of the arrow pad.</p>':''}
    ${editGridHtml(model,ui)}
    ${ui.editRows?'<button class="add-row" type="button" data-rows-done>Done</button>':ui.placing?'<button class="add-row" type="button" data-place-cancel>Cancel</button>'
      :pad.crossed?`<button class="add-row" type="button" data-move-pad>${icon('Plus')}Move arrow pad</button>`
      :`<button class="add-row" type="button" data-add-pad ${pad.add.length?'':'disabled'}>${icon('Plus')}Add arrow pad</button>${pad.reason?`<p class="edit-hint">${pad.reason}</p>`:''}`}
    ${ui.placing||ui.editRows?'':(full?'<p class="edit-hint">The remote has reached its button limit.</p>':!room?`<p class="edit-hint">There is no room for another row${pad.crossed?`: the arrow pad uses ${MAX_CELLS-gridRows(model).free.length} of the ${MAX_CELLS} positions`:''}.</p>`:'<button class="add-row" type="button" data-add-row>'+icon('Plus')+'Add row</button>')+'<button class="add-row" type="button" data-edit-rows>'+icon('List')+'Edit rows</button>'}
    <div class="pinned"><p class="pinned-caption">Fixed bottom row</p>${ui.editRows?pinnedCountHtml(model):''}${editPinnedHtml(model)}</div>`;
}

const LONG_PRESS_MS = 350, MOVE_SLOP = 10;
let sheetPushed = false;  // the open add sheet owns one history entry, so Back closes just the sheet
// Shows `html` in the shared bottom sheet. The open sheet owns one history entry, so
// the Back gesture closes just the sheet. Callers deal with their own Back hook.
// Tapping the backdrop or a [data-sheet-cancel] button closes it; `onClick` sees the other taps.
function presentSheet(sheet, html, onClick, onChange=null) {
  sheet.innerHTML = html;
  sheet.onchange = onChange;
  sheet.onclick = event => {
    if(event.target===sheet||event.target.closest('[data-sheet-cancel]'))return sheet.close();
    return onClick?.(event);
  };
  sheet.showModal();
  history.pushState({sheet:true},'');sheetPushed = true;
  sheet.onclose = () => {if(sheetPushed){sheetPushed = false;history.back();}};
  window.onpopstate = () => {if(sheet.open){sheetPushed = false;sheet.close();}};
}
let unsaved = null, shownHash = '';  // whether this screen holds unsaved work, and its address
let leaveGuard = null;  // asked before the back arrow leaves a screen; false keeps you there
function renderEditor(ctx) {
  const id = ctx.params[0];
  const activity = () => (state.config.activities||[]).find(a=>a.id===id);
  const first = activity();
  if(!first){ctx.setTitle('Edit remote');return placeholder(ctx,'This activity no longer exists.');}
  ctx.setTitle('Edit remote');
  if(!owner())return placeholder(ctx,'Only the hub owner can change remote layouts.');
  let {draft, base} = startDraft(first);
  const ui = {extraRows:0, dirty:false, saving:false, placing:false}, sheet = $('sheet');
  // The helpers below take an activity-shaped object; the draft stands in for its screen.
  const model = () => ({id, steps:activity()?.steps||first.steps||[], screen:draft});
  const here = () => ctx.content.isConnected && currentRoute().name==='edit' && currentRoute().params[0]===id;
  const draw = focus => {
    if(!here())return;
    ui.dirty = layoutShape(draft)!==base;
    ctx.actions.innerHTML = `<button type="button" class="header-action" data-help aria-label="How editing works" title="How editing works" ${ui.saving?'disabled':''}>${icon('CircleHelp')}</button><button type="button" class="cancel-button" data-cancel ${ui.saving?'disabled':''}>Cancel</button><button type="button" class="save-button" data-save ${ui.dirty&&!ui.saving?'':'disabled'}>${ui.saving?'Saving…':'Save'}</button>`;
    ctx.content.innerHTML = `<div class="editor">${editorHtml(model(),ui)}</div>`;
    if(focus)ctx.content.querySelector(`[data-zone="${focus.zone}"][data-slot="${focus.slot}"]`)?.focus();
  };
  // A new edit makes any earlier "Saved." message untrue.
  const changed = focus => {notice('');draw(focus);};
  unsaved = () => layoutShape(draft)!==base;leaveGuard = mayLeave;
  // The Android app asks the page before it acts on the hardware Back key: true
  // means the page dealt with it (closed the add sheet, or the user chose to stay).
  window.harmonyHandleBack = () => {
    if(sheet.open){sheet.close();return true;}
    return !mayLeave();
  };
  const save = async () => {
    if(ui.saving||layoutShape(draft)===base)return;
    ui.saving = true;draw();
    try {
      const saved = await submitLayout(id,draft,base,()=>confirm('This remote was changed on another device since you started editing. Replace it with your version?'));
      if(saved){base=layoutShape(draft);notice('Saved.');if(id===activeActivity()?.id)announceRunning();}
    } catch(error) {notice(`Not saved: ${error.message}`,true);}
    finally {ui.saving=false;draw();}
  };
  // Cancel drops the draft and returns to editing the activity.
  const cancel = () => {
    if(ui.saving)return;
    if(layoutShape(draft)!==base&&!confirm('Discard your unsaved changes?'))return;
    notice('');location.hash = routeHash('activity-edit',id);
  };
  const openSheet = (zone, slot, corner) => {
    const options = availableCommands(model());
    presentSheet(sheet, `<div class="sheet-handle" aria-hidden="true"></div><h2 id="sheet-title">Add a button</h2>
      ${options.length?`<ul class="sheet-list">${options.map((o,i)=>`<li><button type="button" data-pick="${i}"><span class="sheet-icon">${o.control?.[2]?icon(o.control[2]):''}</span>${escape(optionLabel(o))}</button></li>`).join('')}</ul>`
        :`<p>${(model().steps).some(s=>s.deviceId)?'Every command from this activity’s devices is already on the remote.':'This activity has no devices yet. Add one to its start actions under Setup › Activities.'}</p>`}
      <button type="button" class="sheet-cancel" data-sheet-cancel>Cancel</button>`,
    event => {
      const pick = event.target.closest('[data-pick]');if(!pick)return;
      const o = options[+pick.dataset.pick];sheet.close();
      if(addButton(model(),zone,slot,o.device.id,o.command,corner))changed({zone,slot});
    });
  };
  const openHelp = () => presentSheet(sheet, editorHelpHtml());
  // Removing leaves an empty slot where the finger was: ignore the click that
  // the finger lifting would otherwise send to it.
  let suppressClickUntil = 0;
  const remove = (button, how) => {
    if(!here())return;
    const zone = button.dataset.zone, slot = +button.dataset.slot;
    if(removeButton(model(),zone,slot)){
      if(how==='hold'){navigator.vibrate?.(20);suppressClickUntil=Date.now()+700;}
      changed({zone,slot});
    }
  };
  // Press-and-hold, shorter than Android's own ~400 ms long-press so our haptic is the first one felt.
  let press = null;
  const cancelPress = () => {if(press){clearTimeout(press.timer);press=null;}};
  ctx.content.onpointerdown = event => {
    const button = event.target.closest('[data-zone]');if(!button||event.button!==0||button.classList.contains('empty'))return;
    cancelPress();
    // Chrome sends pointercancel as soon as a pan starts, even for a few pixels of finger
    // drift, so a cancel alone doesn't end the press; only an actual scroll does.
    const scrollY = window.scrollY;
    press = {button, x:event.clientX, y:event.clientY, timer:setTimeout(()=>{const b=press.button;press=null;if(window.scrollY===scrollY)remove(b,'hold');},LONG_PRESS_MS)};
  };
  ctx.content.onpointermove = event => {if(press&&Math.hypot(event.clientX-press.x,event.clientY-press.y)>MOVE_SLOP)cancelPress();};
  ['onpointerup','onpointerleave'].forEach(name=>{ctx.content[name]=cancelPress;});
  ctx.content.oncontextmenu = event => event.preventDefault();
  // Keyboard has no long-press: Delete/Backspace removes the focused button. An
  // empty slot opens the add sheet from its normal click (Enter/Space included).
  ctx.content.onkeydown = event => {
    const button = event.target.closest?.('[data-zone]');
    if(!button||button.classList.contains('empty')||!['Delete','Backspace'].includes(event.key))return;
    event.preventDefault();remove(button,'key');
  };
  ctx.content.onclick = event => {
    const slotButton = event.target.closest('[data-zone]');
    if(slotButton?.classList.contains('empty')){
      if(Date.now()>=suppressClickUntil&&here())openSheet(slotButton.dataset.zone,+slotButton.dataset.slot,slotButton.dataset.corner);
    } else if(event.target.closest('[data-add-pad]')){ui.placing='add';draw();}
    else if(event.target.closest('[data-move-pad]')){ui.placing='move';draw();}
    else if(event.target.closest('[data-place-cancel]')){ui.placing=false;draw();}
    else if(event.target.closest('[data-place-row]')){
      const bar = event.target.closest('[data-place-row]'), row = +bar.dataset.placeRow;
      if(ui.placing==='row'){
        const result = insertRow(model(),row,bar.dataset.placeSide,ui.extraRows);
        ui.placing = false;
        if(!result){notice(`There is no room for another row: the remote holds ${MAX_CELLS} positions.`,true);draw();return;}
        if(!result.moved)ui.extraRows++;   // after the last button: just more room to add buttons
        changed();return;
      }
      if(ui.placing==='add'&&!addArrowPad(model())){ui.placing=false;draw();return;}
      draft.crossRow = row;ui.placing = false;changed();
    }
    else if(event.target.closest('[data-add-row]')){ui.placing='row';draw();}
    else if(event.target.closest('[data-edit-rows]')){ui.editRows=true;draw();}
    else if(event.target.closest('[data-rows-done]')){ui.editRows=false;draw();}
    else if(event.target.closest('[data-row-count]')){
      const button = event.target.closest('[data-row-count]');
      if(!setRowCount(model(),+button.dataset.rowCount,+button.dataset.n,ui.extraRows)){notice('Move or remove a button first: this row holds more than that.',true);draw();}
      else changed();
    }
    else if(event.target.closest('[data-pinned-count]')){
      if(!setPinnedCount(model(),+event.target.closest('[data-pinned-count]').dataset.pinnedCount)){notice('Remove a button from the fixed row first: it holds more than that.',true);draw();}
      else changed();
    }
    else if(event.target.closest('[data-row-up],[data-row-down],[data-row-insert],[data-row-remove]')){
      const tool = event.target.closest('[data-row-up],[data-row-down],[data-row-insert],[data-row-remove]');
      const row = +(tool.dataset.rowUp??tool.dataset.rowDown??tool.dataset.rowInsert??tool.dataset.rowRemove);
      const done = tool.dataset.rowUp!==undefined?moveRow(model(),row,-1,ui.extraRows):tool.dataset.rowDown!==undefined?moveRow(model(),row,1,ui.extraRows)
        :tool.dataset.rowInsert!==undefined?insertRow(model(),row,'below',ui.extraRows):removeRow(model(),row,ui.extraRows);
      if(!done)notice(tool.dataset.rowInsert!==undefined?`There is no room for another row: the remote holds ${MAX_CELLS} positions.`:'That row cannot move there.',true);
      else changed();
      if(!done)draw();
    }
  };
  ctx.actions.onclick = event => {if(event.target.closest('[data-save]'))save();else if(event.target.closest('[data-cancel]'))cancel();else if(event.target.closest('[data-help]'))openHelp();};
  draw();
}
function placeholder(ctx, text) {ctx.content.innerHTML=`<div class="placeholder"><p>${escape(text)}</p></div>`;}

function show() {
  const {name, params} = currentRoute(), screen = state.gate ? GATES[name] : screens[name], ctx = {params, content:$('content'), actions:$('header-actions'), setTitle};
  screenVisit++;
  if(inSetup({name,params}))setupHash=location.hash;
  stopHold(false);
  for(const handler of SCREEN_HANDLERS)ctx.content[handler]=null;
  ctx.actions.onclick=null;leaveGuard=null;unsaved=null;shownHash=location.hash;
  window.onpopstate=null;window.harmonyHandleBack=null;sheetPushed=false;
  if($('sheet')){$('sheet').onclose=null;if($('sheet').open)$('sheet').close();}
  function setTitle(text) {$('title').textContent=text;document.title=text+' · Harmony Remote';}
  $('header-actions').innerHTML='';
  setTitle(screen.title);
  $('back').hidden = !screen.parent;
  $('back').dataset.parent = screen.parent||'';
  $('back').dataset.href = (typeof screen.backTo==='function' ? screen.backTo(params) : screen.backTo) || (screen.parent ? routeHash(screen.parent,...(screen.parentParams?.(params)||[])) : '');
  document.body.dataset.reserveNotice = String(!!screen.reserveNotice);
  document.body.dataset.screen = name;
  const remote = REMOTE_ROUTES.includes(name);
  // The editor's header already holds Help, Cancel and Save and would truncate its title, so it goes without the icon.
  // Wi-Fi and reboot keep it on a child screen: it shows when the hub is back.
  $('connection').hidden = name==='edit' || (remote ? false : ((!!screen.parent&&!['wifi','recovery'].includes(name)) || toolbarHasConnection()));
  try {window.HarmonyNative?.setToolbarVisible?.(!remote);window.HarmonyNative?.setConnection?.($('connection').dataset.state);} catch {/* no native bridge */}
  $('tabs').hidden = !!screen.parent||!!state.gate;
  $('tabs').querySelector('[data-tab=setup]').hidden = !setupHasContent();
  $('tabs').querySelectorAll('[data-tab]').forEach(a=>{if(a.dataset.tab===screen.tab)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
  const message=arriving;arriving=null;
  notice('');
  $('content').innerHTML='';
  if(message)notice(...message);
  screen.render(ctx);
  $('content').setAttribute('aria-busy','false');
  $('content').focus({preventScroll:true});window.scrollTo(0,0);
}

// ---- Pairing and first-run setup ----
const CONTROLLER_NAME_KEY = 'harmony-controller-name';
// One request at a time, whichever of a screen's buttons is tapped.
function oneAtATime() {
  let busy = false;
  return async (button, label, task) => {if(busy)return;busy = true;try {await work(button,label,task);} finally {busy = false;}};
}
function renderPairing(ctx) {
  const {claimed, buttonAvailable} = state.session, once = oneAtATime();
  ctx.content.innerHTML = `<form class="card-form" id="pair-form"><h2>${claimed?'Pair this browser':'Claim your hub'}</h2>
    <label for="controller-name">Browser name</label><input id="controller-name" name="controller-name" value="${escape(readLocal(CONTROLLER_NAME_KEY))}" required maxlength="64" autocomplete="nickname">
    ${buttonAvailable?'<div class="form-actions"><button class="save-button" type="submit" name="pair-method" value="button">Pair with hub button</button></div>':''}
    <details${buttonAvailable?'':' open'}><summary>${claimed?'Ask the owner instead':'Use installer code instead'}</summary><div class="stack">${claimed?'':inputField('Single-use installer code','claim-code','','autocapitalize="none" spellcheck="false"')}
      <div class="form-actions"><button class="card-button" type="submit" name="pair-method" value="fallback">${claimed?'Request owner approval':'Claim ownership'}</button></div></div></details></form>`;
  ctx.content.onsubmit = event => {
    event.preventDefault();
    const press = event.submitter, name = $('controller-name').value.trim(), code = claimed ? '' : $('claim-code').value;
    // Enter submits with the first button, which is not what someone who typed a code means.
    const button = press?.value==='button'&&!code.trim();
    writeLocal(CONTROLLER_NAME_KEY,name);
    return once(press||{},'Asking the hub…',async()=>{
      notice('');
      state.session = await api('controllers/'+(button||claimed?'request':'claim'),{name,button,code});
      await boot();
    });
  };
}
// Drawn again by pollSession() when the hub's answer changes; it asks every 1.5 s meanwhile.
function renderWaiting(ctx) {
  const pressing = state.session.buttonPending, once = oneAtATime();
  ctx.content.innerHTML = `<div class="card-form"><h2>${pressing?'Press the hub’s Pair button':'Waiting for approval'}</h2>
    <p>${pressing?'Briefly press and release Pair on the back of the hub to grant this browser full access. This request expires after 90 seconds.':'Ask the owner to approve this browser under Setup › Settings › Controllers, or cancel and try the Pair button again.'}</p>
    <div class="form-actions"><button class="save-button" type="button" data-check>Check approval</button><button class="card-button" type="button" data-cancel-pairing>Cancel</button></div></div>`;
  ctx.content.onclick = event => {
    const check = event.target.closest('[data-check]'), cancel = event.target.closest('[data-cancel-pairing]');
    if(check)return once(check,'Checking…',boot);
    if(cancel)return once(cancel,'Cancelling…',async()=>{await api('controllers/cancel',{});await boot();});
  };
}
function renderFirstSetup(ctx) {
  const once = oneAtATime();
  ctx.content.innerHTML = `<div class="card-form choices"><h2>Your local setup</h2>
    <button class="save-button" type="button" data-mode="keep">Keep existing setup</button><button class="card-button" type="button" data-mode="restore">Restore backup</button><button class="card-button" type="button" disabled>Start fresh: blank-hub verification pending</button>
    <p>Existing handheld configurations stay intact. Unsupported native activities remain available as their original configuration.</p></div>`;
  ctx.content.onclick = event => {
    const button = event.target.closest('[data-mode]'), mode = button?.dataset.mode;if(!mode)return;
    return once(button,'Saving…',async here=>{
      const {revision} = await api('configuration');
      await api('setup',{mode,revision});
      if(!here())return;
      history.replaceState(null,'',routeHash(mode==='restore'?'backups':'activities'));
      placeholder(ctx,'Loading…');
      state.gate = '';state.config = null;   // chosen: if loading fails now, pollSession() loads again
      await boot();
    });
  };
}
// The pairing or first-run screen this browser needs, or '' for an established, set-up session.
const gateFor = (session, config) => session.role==='unpaired' ? 'pairing' : session.role==='pending'||session.buttonPending ? 'waiting'
  : session.role==='owner'&&config&&(session.setupMode||config.setupMode)==='unselected' ? 'first-setup' : '';
function openGate(gate) {
  if(gate!=='first-setup')state.config = null;
  state.gate = gate;show();
}
let sessionTimer, booting=0;
async function boot() {
  booting++;
  try {
    const session=await api('session');state.session=session;
    schedulePoll();   // at the pace this answer asks for
    if(gateFor(session))return openGate(gateFor(session));
    state.config=await api('configuration');
    if(gateFor(session,state.config))return openGate(gateFor(session,state.config));
    state.gate='';
    announceHub();
    await loadDevices();
    await syncHubActivity().catch(()=>{/* the list still shows the phone's own value */});
    // A reconnect must not redraw over changes that are not saved yet.
    if(unsaved?.()&&location.hash===shownHash){$('content').setAttribute('aria-busy','false');return;}
    if(!location.hash)history.replaceState(null,'',routeHash('activities'));
    show();
  } catch(error) {
    // Revoked between the two requests: this browser has to pair again.
    if(error.status===401){state.session={...state.session,role:'unpaired'};return openGate('pairing');}
    // A dead connection is already shown by the status icon, and pollSession() keeps retrying.
    if(state.online!==false)notice(error.message,true);
    $('content').setAttribute('aria-busy','false');
  }
  finally {booting--;}
}
// While the page is in front, look at what the hub says is running every few seconds; a hidden page stops.
let activityTimer;
function scheduleActivityPoll() {clearTimeout(activityTimer);if(!document.hidden)activityTimer=setTimeout(pollActivity,ACTIVITY_POLL_MS);}
async function pollActivity() {
  try {
    if(state.online!==false&&state.session&&await syncHubActivity()&&currentRoute().name==='activities')
      renderActivities({params:[],content:$('content'),actions:$('header-actions'),setTitle(){}});
  } catch {/* api() has already flagged the connection state; pollSession() keeps retrying */}
  finally {scheduleActivityPoll();}
}
// Check on the hub often while it is unreachable, so the icon recovers soon after it comes back, and while waiting for
// approval or the Pair button. A hidden page stops.
const pollDelay = () => state.online===false ? 3000 : state.session?.role==='pending'||state.session?.buttonPending ? 1500 : 15000;
function schedulePoll() {clearTimeout(sessionTimer);if(!document.hidden)sessionTimer=setTimeout(pollSession,pollDelay());}
async function pollSession() {
  try {
    const session=await api('session');
    // A boot() still loading will set these itself.
    // Nothing is drawn again without a change: someone may be typing a name on the pairing screen.
    if(!booting&&(!(state.config||state.gate)||session.role!==state.session?.role||!!session.buttonPending!==!!state.session.buttonPending||gateFor(session,state.config)!==state.gate))await boot();
    else if(!booting&&owner()&&currentRoute().name==='mqtt')showMqttStatus(mqttStatusText(await api('integrations/mqtt')));
  } catch {
    // api() has already flagged the connection state; keep retrying
    if(currentRoute().name==='mqtt')showMqttStatus('MQTT connection status unavailable');
  }
  finally {schedulePoll();}
}

if(typeof document!=='undefined'&&$('content')) {
  window.addEventListener('hashchange',routeChanged);
  $('back').addEventListener('click',()=>{if(leaveGuard&&!leaveGuard())return;{const href=$('back').dataset.href||routeHash('activities');if(href.startsWith('/'))location.assign(href);else location.hash=href;}});
  const recheck = () => {connection(null);boot();};
  $('connection').addEventListener('click',recheck);
  window.harmonyCheckConnection = recheck;  // the app's toolbar icon calls this
  $('notice').addEventListener('click',dismissFloatingNotice);
  schedulePoll();scheduleActivityPoll();
  document.addEventListener('visibilitychange',()=>{clearTimeout(activityTimer);if(!document.hidden)pollActivity();});
  document.addEventListener('visibilitychange',()=>{clearTimeout(sessionTimer);if(!document.hidden)pollSession();});
  // The phone's network returning is also a moment to look again.
  window.addEventListener('online',()=>{if(state.online!==true&&!document.hidden){clearTimeout(sessionTimer);pollSession();}});
  loadSprite();
  applyTheme();
  boot();
}

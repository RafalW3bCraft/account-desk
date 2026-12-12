import {clients,sources,brief} from './agent.js';
import {transition,empty,available} from './workspace.js';

const $=id=>document.getElementById(id);
const esc=value=>String(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
const key='account-desk:demo:v1';
const date=t=>new Date(t).toLocaleString('en-GB',{timeZone:'UTC',weekday:'short',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})+' UTC';
const btn=(id,label,alt=false)=>'<button type="button" id="'+id+'" class="'+(alt?'light':'primary')+'">'+label+'</button>';
const action=(id,fn)=>{if($(id))$(id).onclick=fn};
const prompts=['Onboard CLIENT, draft an update and plan a follow-up.','Prepare a call briefing for CLIENT.','Book a calendar slot for CLIENT.'];
let db=empty(),persistent=true;
try{db=JSON.parse(sessionStorage.getItem(key))||empty()}catch{persistent=false}
function save(){
  try{sessionStorage.setItem(key,JSON.stringify(db))}catch{persistent=false}
}
function run(...steps){
  try{db=transition(db,steps);save();render()}
  catch(err){$('status').textContent=err.message}
}
function selectClient(){
  db.client=$('client').value;save();render();
}
$('client').onchange=selectClient;
$('reset').onclick=()=>{
  if(confirm('Clear both fictional accounts and all demo receipts in this tab?')){
    db=empty();save();render();
  }
};
function card(eyebrow,title,description,content){
  $('task').innerHTML='<small>'+eyebrow+'</small><h2>'+title+'</h2><p>'+description+'</p>'+content;
}
function render(){
  const id=db.client,c=clients[id],s=db.accounts[id],draft=s.draft;
  $('status').textContent=persistent?'':'Temporary mode. Refreshing will clear this run.';
  $('client').value=id;$('name').textContent=c.name;
  $('facts').innerHTML='<h3>Client evidence</h3>'+sources(c).map(x=>'<div class="fact"><small>'+x.tool+' · Sample</small><b>'+esc(x.title)+'</b><p>'+esc(x.text)+'</p></div>').join('');
  $('proof').innerHTML='<div class="row"><h3>Demo receipts</h3><b>'+s.receipts.length+'</b></div>'+
    (s.receipts.length?s.receipts.slice().reverse().map(r=>'<div class="receipt"><b>✓ '+r.tool+'</b><p>'+esc(r.tool==='Calendar'?date(s.booking):r.detail)+'</p></div>').join(''):'<div class="fact">Completed actions will appear here.</div>');
  $('history').innerHTML=(s.intent?'<nav>'+btn('change','Change request',true)+(s.session?btn('logout','Sign out of portal',true):'')+'</nav>':'')+
    (s.activity.length?'<details><summary>Activity log · '+s.activity.length+'</summary>'+s.activity.map(x=>'<div class="fact">'+esc(x.time.slice(11,19))+' UTC · '+esc(x.event)+'</div>').join('')+'</details>':'')+
    (draft?.sent?'<details><summary>Recipient inbox · 1 delivery</summary><div class="box">To '+esc(draft.to)+'\n'+esc(draft.subject)+'\n\n'+esc(s.mail.find(m=>m.kind==='delivery').body)+'</div></details>':'');
  action('change',()=>planner(c,s));
  action('logout',()=>run(['signout']));
  const synced=s.receipts.some(r=>r.tool==='Slack');
  const stage=!s.intent?0:s.intent!=='onboard'?4:!s.session||!draft?1:!draft.sent?2:!synced?3:4;
  $('progress').innerHTML=s.intent==='brief'||s.intent==='followup'?'':'<div class="steps">'+['Plan','Portal','Email','Team','Calendar'].map((x,i)=>'<div class="step '+(stage===i?'current':stage>i?'done':'')+'">'+(stage>i?'✓ ':i+1+' ')+x+'</div>').join('')+'</div>';
  if(!s.intent)return planner(c,s);
  if(s.intent==='brief'){
    card('Call preparation','Your client brief',esc(brief(c,s)),'<div class="box">Next question for '+c.contact+'\nCan we confirm the remaining work on '+c.issue+' before handover?</div>'+btn('schedule','Plan a follow-up'));
    action('schedule',()=>run(['plan',{prompt:prompts[2]}]));return;
  }
  if(stage===1){
    const returning=s.portal?.confirmed&&!s.session;
    const kind=returning?'login':'verification';
    const pending=s.mail.find(m=>m.kind===kind&&(m.expires??s.portal?.expires)>Date.now());
    if(pending){
      card('Demo inbox · 1 new message',esc(pending.subject),'This link is valid for 15 minutes and works once for this client.',
        '<div class="box">From  '+pending.from+'\nTo       '+pending.to+'\nClient  '+c.name+'</div>'+btn('verify',returning?'Confirm sign-in':'Verify portal account'));
      action('verify',()=>run([returning?'confirm-login':'verify',{token:pending.token}]));
      return;
    }
    const profile=s.session;
    const operation=profile?'profile':returning?'login':'register';
    card('Partner portal · Demo form',profile?'Save the verified profile':returning?'Welcome back':'Register a partner account',
      profile?'Account '+s.reference+' is verified. Save the project and prepare a draft for '+c.contact+'.':returning?'Request a fresh sign-in link for your existing account.':'The agent will register your manager address, check the demo inbox and pause for verification.',
      '<form class="box" id="partner"><label>Manager email<input readonly name="email" value="manager@desk.example"></label><label>Project<input readonly name="project" value="'+esc(c.project)+'"></label></form>'+
      btn('approve',profile?'Save profile and draft email':returning?'Send sign-in link':'Approve registration'));
    $('partner').onsubmit=e=>{
      e.preventDefault();
      if(db.client!==id||db.accounts[id]!==s)return;
      run([operation],...(profile?[['draft']]:[]));
    };
    action('approve',()=>$('partner').requestSubmit());return;
  }
  if(stage===2){
    card('Review before sending · Version '+draft.v,esc(draft.subject),'From manager@desk.example → '+draft.to,
      '<label>Message<textarea id="body" rows="7" maxlength="4000">'+esc(draft.body)+'</textarea></label><div class="actions">'+btn('deliver','Approve demo send')+btn('save','Save revision',true)+'</div>');
    const dirty=()=>{$('deliver').disabled=$('body').value!==draft.body;$('save').disabled=!$('deliver').disabled||!$('body').value.trim()};
    $('body').oninput=dirty;dirty();
    action('save',()=>run(['edit',{v:draft.v,body:$('body').value}]));
    action('deliver',()=>run(['send',{v:draft.v}]));return;
  }
  if(stage===3){
    const retry=s.slackFailed;
    card('Internal handoff',retry?'Slack update interrupted':'Email delivered once',retry?'Demo outage. The email, Notion note and GitHub update already have receipts.':'Check the recipient inbox below. Approve these simulated team updates together.',
      (retry?'<div class="box warn">Pending · Slack '+c.channel+'</div>':'<div class="box">Notion   ·   Add '+s.reference+' to '+c.project+'\nGitHub  ·   Add a handoff note to '+c.issue+'\nSlack     ·   Post to '+c.channel+'</div>')+btn('sync',retry?'Retry Slack only':'Approve team updates'));
    action('sync',()=>run(['sync']));return;
  }
  if(!s.booking){
    const times=available(db);
    card('Demo calendar','Choose a 30-minute follow-up','These weekday times are free across both clients. No invitations will be sent.',
      '<div class="actions">'+times.map((t,i)=>btn('time'+i,date(t))).join('')+'</div>');
    times.forEach((slot,i)=>action('time'+i,()=>run(['book',{slot}])));return;
  }
  card('Follow-up reserved',s.intent==='onboard'?'Onboarding complete':'Calendar updated',date(s.booking)+' · '+c.name,
    '<div class="box">'+esc(brief(c,s))+'</div>'+btn('brief','Prepare call brief'));
  action('brief',()=>run(['plan',{prompt:prompts[1]}]));
}
function planner(c,s){
  $('progress').innerHTML='';
  card('New request','What should I handle for '+c.name+'?','Try the full onboarding run, prepare a call brief or find a meeting time.',
    '<nav>'+['Onboarding','Call brief','Follow-up'].map((x,i)=>btn('preset'+i,x,true)).join('')+'</nav><label><textarea aria-label="Request" rows="3" maxlength="600" id="prompt">'+esc(s.request||prompts[0].replace('CLIENT',c.name))+'</textarea></label>'+btn('plan','Build plan →'));
  prompts.forEach((p,i)=>action('preset'+i,()=>{$('prompt').value=p.replace('CLIENT',c.name)}));
  action('plan',()=>run(['plan',{prompt:$('prompt').value}]));
}
render();

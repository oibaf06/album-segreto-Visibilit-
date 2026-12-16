import {createClient} from '@supabase/supabase-js';
import {config} from './album-config.js';
const db=createClient(config.url,config.key,{auth:{storageKey:'secret-album-link-v1',persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}});
const $=id=>document.getElementById(id);
const profiles={fabio:{name:'Fabio'},lei:{name:'Principessa 🥰'}};
const INVITE_KEY='secret-album.invite.v1',PROFILE_KEY='secret-album.profile.v1';
let memoryInvite='',memoryProfile='',member=null,session=null,photos=[],notices=[],filter='all',currentPhoto=null,loadingGallery=false,previewUrls=[],pendingFiles=[],switching=false,viewVersion=0;
function stored(key){try{return localStorage.getItem(key)||''}catch{return ''}}
function remember(key,value){try{if(value)localStorage.setItem(key,value);else localStorage.removeItem(key)}catch{}}
function readInvite(){return memoryInvite||stored(INVITE_KEY)}
function readProfile(){return memoryProfile||stored(PROFILE_KEY)}
function receiveInvite(){
 const token=new URLSearchParams(location.hash.slice(1)).get('album');
 if(token&&/^[A-Za-z0-9_-]{43}$/.test(token)){memoryInvite=token;remember(INVITE_KEY,token);history.replaceState(null,'',location.pathname+location.search);return true}
 return false;
}
const receivedInvite=receiveInvite();
const buckets=db.storage.from('secret-album');
const date=v=>new Intl.DateTimeFormat('it-IT',{day:'numeric',month:'short',year:'numeric'}).format(new Date(v));
function status(id,message='',type=''){const el=$(id);el.textContent=message;el.className='status'+(type?' '+type:'');}
function screen(id){for(const x of ['loading','locked','login','album'])$(x).hidden=x!==id;}
function busy(btn,on){btn.disabled=on;btn.setAttribute('aria-busy',String(on));}
function plain(tag,text,cls=''){const e=document.createElement(tag);e.className=cls;e.textContent=text;return e;}
function errorMessage(e,fallback='Qualcosa è andato storto. Riprova tra poco.'){return e?.publicMessage||fallback;}
function visibleError(message){const e=new Error(message);e.publicMessage=message;return e;}
async function api(action,body={},auth=true){
 const headers={'Content-Type':'application/json','apikey':config.key};
 if(auth){const current=(await db.auth.getSession()).data.session;if(!current)throw visibleError('Accedi di nuovo.');headers.Authorization='Bearer '+current.access_token}
 const r=await fetch(config.url+'/functions/v1/secret-album',{method:'POST',headers,body:JSON.stringify({action,...body}),cache:'no-store'});
 const payload=await r.json().catch(()=>({}));if(!r.ok||payload.error){const error=visibleError(payload.error||'Servizio temporaneamente non disponibile.');error.httpStatus=r.status;throw error}return payload;
}
async function loadIdentity(expected){
 const result=await db.auth.getSession();session=result.data.session;
 if(!session)return false;
 const {data,error}=await db.from('secret_album_members').select('*').eq('user_id',session.user.id).maybeSingle();
 if(error||!data?.active_since||data.profile!==expected)return false;
 member=data;
 $('greeting').textContent='Ciao, '+member.display_name+' ♡';
 $('switchProfile').textContent='Passa a '+profiles[member.profile==='fabio'?'lei':'fabio'].name;
 screen('album');await refreshGallery();return true;
}
function resetView(){
 viewVersion++;loadingGallery=false;member=null;session=null;photos=[];notices=[];currentPhoto=null;filter='all';
 if($('photoDialog').open)$('photoDialog').close();
 $('gallery').replaceChildren();$('notificationsList').replaceChildren();$('notificationCount').hidden=true;
 $('settingsPanel').hidden=true;$('notificationsPanel').hidden=true;$('uploadPanel').hidden=true;
 clearSelection();$('uploadForm').reset();status('uploadStatus');status('albumStatus');
 document.querySelectorAll('[data-filter]').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.filter==='all')));
}
function missingInvite(message){
 memoryInvite='';remember(INVITE_KEY,'');$('lockedMessage').textContent=message||'Per entrare nell’album, apri il link segreto che hai ricevuto.';screen('locked');
}
async function enterProfile(profile,{reuse=false}={}){
 if(switching||!Object.hasOwn(profiles,profile))return;
 const invite=readInvite();if(!invite){missingInvite();return}
 if($('uploadBtn').disabled||$('enablePush').getAttribute('aria-busy')==='true'){status('albumStatus','Aspetta che finisca l’operazione in corso.');return}
 switching=true;resetView();screen('loading');status('loginStatus');
 try{
  if(reuse&&await loadIdentity(profile))return;
  const result=await api('select_profile',{profile,invite},false);
  const auth=await db.auth.setSession({access_token:result.access_token,refresh_token:result.refresh_token});
  if(auth.error)throw auth.error;
  memoryProfile=profile;remember(PROFILE_KEY,profile);
  if(!await loadIdentity(profile))throw visibleError('Non è stato possibile aprire questo profilo.');
 }catch(e){
  if(e?.httpStatus===403){missingInvite('Il link segreto non è valido. Apri nuovamente quello che hai ricevuto.')}
  else{screen('login');status('loginStatus',errorMessage(e,'Non riesco ad aprire l’album. Riprova.'),'error')}
 }finally{switching=false}
}
document.querySelectorAll('[data-profile]').forEach(btn=>btn.onclick=()=>enterProfile(btn.dataset.profile));
$('switchProfile').onclick=()=>{if(member)enterProfile(member.profile==='fabio'?'lei':'fabio')};
$('openSettings').onclick=()=>{const p=$('settingsPanel');p.hidden=!p.hidden;$('notificationsPanel').hidden=true;if(!p.hidden){checkPush();p.scrollIntoView({behavior:'smooth',block:'start'})}};
$('openNotifications').onclick=()=>{const p=$('notificationsPanel');p.hidden=!p.hidden;$('settingsPanel').hidden=true;if(!p.hidden){renderNotices();p.scrollIntoView({behavior:'smooth',block:'start'})}};
function pushSupported(){return 'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window}
function vapidKey(){const b=config.vapid.replace(/-/g,'+').replace(/_/g,'/');return Uint8Array.from(atob(b+'='.repeat((4-b.length%4)%4)),c=>c.charCodeAt(0))}
async function getRegistration(create=false){if(!pushSupported())return null;const base=new URL('./',location.href);const existing=await navigator.serviceWorker.getRegistration(base.href);return existing||(create?await navigator.serviceWorker.register(new URL('sw.js',base).href,{scope:base.href}):null)}
function pushControls(active){$('enablePush').hidden=active;$('disablePush').hidden=!active;$('testPush').hidden=!active;}
async function checkPush(){
 const ios=/iphone|ipad|ipod/i.test(navigator.userAgent);$('iosHint').hidden=!ios||matchMedia('(display-mode: standalone)').matches;
 if(!pushSupported()){$('enablePush').disabled=true;status('pushStatus','Le notifiche push non sono supportate da questo browser. Le notifiche nell’album restano attive.');return}
 $('enablePush').disabled=false;
 try{const reg=await getRegistration();const sub=await reg?.pushManager.getSubscription();let own=false;if(sub&&member){const r=await db.from('secret_album_subscriptions').select('endpoint').eq('endpoint',sub.endpoint).maybeSingle();own=!!r.data}pushControls(own);status('pushStatus',own?'Notifiche attive su questo dispositivo.':Notification.permission==='denied'?'Le notifiche sono bloccate nelle impostazioni del browser.':'Non ancora attive su questo dispositivo.',own?'ok':'')}
 catch(e){status('pushStatus','Impossibile controllare le notifiche su questo dispositivo.','error')}
}
$('enablePush').onclick=async()=>{
 busy($('enablePush'),true);status('pushStatus','Autorizza le notifiche sul dispositivo…');
 try{
  if(!pushSupported())throw visibleError('Questo browser non supporta le notifiche push.');
  const permission=await Notification.requestPermission();if(permission!=='granted')throw visibleError('Permesso non concesso. Puoi riattivarlo dalle impostazioni del browser.');
  await getRegistration(true);const reg=await navigator.serviceWorker.ready;
  const sub=await reg.pushManager.getSubscription()||await reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:vapidKey()});
  const data=sub.toJSON();const existing=await db.from('secret_album_subscriptions').select('endpoint').eq('endpoint',sub.endpoint).maybeSingle();if(existing.error)throw existing.error;
  if(!existing.data){const inserted=await db.from('secret_album_subscriptions').insert({endpoint:sub.endpoint,user_id:member.user_id,p256dh:data.keys.p256dh,auth:data.keys.auth});if(inserted.error)throw visibleError('Impossibile associare questo dispositivo. Se è collegato a un altro profilo, disattiva prima le sue notifiche.')}
  pushControls(true);status('pushStatus','Notifiche attive! I promemoria arrivano dopo sette giorni di inattività.','ok');
 }catch(e){status('pushStatus',errorMessage(e,'Non siamo riusciti ad attivare le notifiche.'),'error')}finally{busy($('enablePush'),false)}
};
async function disablePush(show=true){
 const reg=await getRegistration();const sub=await reg?.pushManager.getSubscription();
 if(sub&&member){const del=await db.from('secret_album_subscriptions').delete().eq('endpoint',sub.endpoint).eq('user_id',member.user_id);if(del.error)throw del.error;await sub.unsubscribe()}
 if(show){pushControls(false);status('pushStatus','Notifiche disattivate su questo dispositivo.')}
}
$('disablePush').onclick=async()=>{try{await disablePush()}catch(e){status('pushStatus','Impossibile disattivare le notifiche.','error')}};
$('testPush').onclick=async()=>{busy($('testPush'),true);try{const reg=await getRegistration();const sub=await reg?.pushManager.getSubscription();if(!sub)throw visibleError('Attiva prima le notifiche.');await api('push_test',{endpoint:sub.endpoint});status('pushStatus','Notifica di prova inviata.','ok')}catch(e){status('pushStatus',errorMessage(e),'error')}finally{busy($('testPush'),false)}};
const isNew=p=>p.uploader_id!==member?.user_id&&notices.some(n=>n.photo_id===p.id&&!n.read_at);
const otherName=()=>member?.profile==='fabio'?'Principessa 🥰':'Fabio';
function renderNotices(){
 const unread=notices.filter(n=>!n.read_at).length;$('notificationCount').hidden=!unread;$('notificationCount').textContent=String(unread);const list=$('notificationsList');list.replaceChildren();if(!notices.length){list.append(plain('p','Non ci sono ancora notifiche.','muted'));return}
 for(const n of notices){
  const row=plain('div','', 'notification'+(!n.read_at?' unread':''));const text=plain('div','');text.append(plain('strong',n.kind==='photo'?'Una nuova fotina per te ♡':'È il momento di un piccolo ricordo!'),plain('p',n.kind==='photo'?'C’è una sorpresa nell’album.':'Sono passati sette giorni senza caricare foto.','muted'),plain('small',date(n.created_at)));
  row.append(text);if(!n.read_at){const b=plain('button','Letta','text-btn');b.onclick=()=>markNotice(n.id);row.append(b)}list.append(row);
 }
}
async function markNotice(id){const r=await db.from('secret_album_notifications').update({read_at:new Date().toISOString()}).eq('id',id).is('read_at',null);if(!r.error){const n=notices.find(x=>x.id===id);if(n)n.read_at=new Date().toISOString();renderNotices();renderGallery()}}
$('markAll').onclick=async()=>{if(!member)return;const now=new Date().toISOString();const r=await db.from('secret_album_notifications').update({read_at:now}).eq('recipient_id',member.user_id).is('read_at',null);if(!r.error){notices.forEach(n=>{if(!n.read_at)n.read_at=now});renderNotices();renderGallery()}else status('albumStatus','Non è stato possibile aggiornare le notifiche.','error')};
async function refreshGallery(){
 if(!member?.active_since||loadingGallery)return;const version=viewVersion;loadingGallery=true;status('albumStatus','Carico i ricordi…');
 try{
   const [p,n]=await Promise.all([
    db.from('secret_album_photos').select('id,uploader_id,object_key,caption,created_at').order('created_at',{ascending:false}).limit(150),
    db.from('secret_album_notifications').select('id,kind,photo_id,created_at,read_at').order('created_at',{ascending:false}).limit(200)
   ]);if(version!==viewVersion)return;if(p.error||n.error)throw p.error||n.error;notices=n.data||[];photos=p.data||[];
   if(photos.length){const urls=await buckets.createSignedUrls(photos.map(x=>x.object_key),1800);if(version!==viewVersion)return;if(urls.error)throw urls.error;const byPath=new Map(urls.data.map(x=>[x.path,x.signedUrl]));photos=photos.map(p=>({...p,url:byPath.get(p.object_key)}))}
   renderNotices();renderGallery();status('albumStatus');
 }catch(e){if(version===viewVersion)status('albumStatus','Non riesco a caricare l’album. Riprova tra poco.','error')}finally{if(version===viewVersion)loadingGallery=false}
}
function renderGallery(){
 if(!member)return;
 const gallery=$('gallery');gallery.replaceChildren();let filtered=photos.filter(p=>filter==='all'||filter==='new'&&isNew(p)||filter==='mine'&&p.uploader_id===member.user_id||filter==='other'&&p.uploader_id!==member.user_id);$('empty').hidden=!!filtered.length;
 if(!filtered.length){$('emptyTitle').textContent=filter==='new'?'Nessuna nuova fotina':'Ancora nessuna fotina';$('emptyText').textContent=filter==='new'?'Torna ogni tanto a vedere se c’è una sorpresa.':'Un piccolo ricordo può rendere speciale la giornata.'}
 for(const p of filtered){
  const card=plain('button','','photo');card.type='button';card.setAttribute('aria-label','Apri foto '+(p.caption||date(p.created_at)));
  if(p.url){const img=document.createElement('img');img.src=p.url;img.alt=p.caption||'Una fotina del nostro album';img.loading='lazy';img.decoding='async';card.append(img)}
  if(isNew(p))card.append(plain('span','Nuova','new'));const info=plain('div','','info');info.append(plain('span',(p.uploader_id===member.user_id?'Da me':'Da '+otherName())+' · '+date(p.created_at),'from'));if(p.caption)info.append(plain('span',p.caption,'cap'));card.append(info);card.onclick=()=>openPhoto(p);gallery.append(card);
 }
}
document.querySelectorAll('[data-filter]').forEach(b=>b.onclick=()=>{filter=b.dataset.filter;document.querySelectorAll('[data-filter]').forEach(x=>x.setAttribute('aria-pressed',String(x===b)));renderGallery()});
$('refresh').onclick=refreshGallery;
function openPhoto(p){
 if(!p.url)return;currentPhoto=p;$('dialogImage').src=p.url;$('dialogCaption').textContent=p.caption;$('dialogMeta').textContent=(p.uploader_id===member.user_id?'Da me':'Da '+otherName())+' · '+date(p.created_at);$('deletePhoto').hidden=p.uploader_id!==member.user_id;$('photoDialog').showModal();notices.filter(n=>n.photo_id===p.id&&!n.read_at).forEach(n=>markNotice(n.id));
}
$('closePhoto').onclick=()=>$('photoDialog').close();
$('photoDialog').addEventListener('click',e=>{if(e.target===$('photoDialog'))$('photoDialog').close()});
$('photoDialog').addEventListener('close',()=>{$('dialogImage').removeAttribute('src');currentPhoto=null});
$('deletePhoto').onclick=async()=>{const p=currentPhoto;if(!p||p.uploader_id!==member.user_id||!confirm('Eliminare questa fotina dall’album di entrambi?'))return;
 const deleted=await db.from('secret_album_photos').delete().eq('id',p.id);if(deleted.error){alert('Impossibile eliminare questa fotina.');return}
 const fileDel=await buckets.remove([p.object_key]);$('photoDialog').close();await refreshGallery();if(fileDel.error)status('albumStatus','Foto rimossa dalla galleria; il file non è ancora stato eliminato dal deposito.','error');
};
function showUploadPanel(){$('uploadPanel').hidden=false;$('uploadPanel').scrollIntoView({behavior:'smooth',block:'start'})}
$('openUpload').onclick=showUploadPanel;
// Keep the native camera launch synchronous with the tap for mobile browsers.
$('openCamera').onclick=()=>{
 if(!member||$('uploadBtn').disabled)return;
 if(pendingFiles.length>=12){showUploadPanel();status('uploadStatus','Puoi caricare al massimo 12 foto alla volta.','error');return}
 $('cameraInput').value='';
 $('cameraInput').click();
};
function cleanupPreviews(){previewUrls.forEach(URL.revokeObjectURL);previewUrls=[];$('uploadPreview').replaceChildren()}
function clearSelection(){pendingFiles=[];cleanupPreviews();$('cameraInput').value='';$('photosInput').value='';$('selectedPhotos').hidden=true;$('selectedPhotos').textContent=''}
function renderSelection(){
 cleanupPreviews();
 for(const f of pendingFiles.slice(0,12)){const url=URL.createObjectURL(f);previewUrls.push(url);const img=document.createElement('img');img.src=url;img.alt='Anteprima';$('uploadPreview').append(img)}
 $('selectedPhotos').hidden=!pendingFiles.length;
 $('selectedPhotos').textContent=pendingFiles.length===1?'1 foto pronta da caricare':pendingFiles.length+' foto pronte da caricare';
}
function addSelection(files){
 if(!member||$('uploadBtn').disabled||!files.length)return;
 const total=pendingFiles.length+files.length;
 pendingFiles.push(...files.slice(0,Math.max(0,12-pendingFiles.length)));
 renderSelection();
 status('uploadStatus',total>12?'Puoi caricare al massimo 12 foto alla volta.':'',total>12?'error':'');
 showUploadPanel();
}
$('cancelUpload').onclick=()=>{if($('uploadBtn').disabled)return;clearSelection();$('uploadForm').reset();$('uploadPanel').hidden=true;status('uploadStatus')};
$('photosInput').onchange=()=>{const files=[...$('photosInput').files];$('photosInput').value='';addSelection(files)};
$('cameraInput').onchange=()=>{const files=[...$('cameraInput').files];$('cameraInput').value='';addSelection(files)};
async function imageAsJpeg(file){
 if(!file.type.startsWith('image/')||file.size>30*1024*1024)throw visibleError('Scegli una foto valida fino a 30 MB.');
 const url=URL.createObjectURL(file);let image;
 try{image=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(visibleError('Formato non supportato. Usa una foto JPEG, PNG o WebP.'));img.src=url});
 const scale=Math.min(1,1800/Math.max(image.naturalWidth,image.naturalHeight));const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
 const blob=await new Promise(r=>canvas.toBlob(r,'image/jpeg',.85));if(!blob||blob.size>8*1024*1024)throw visibleError('La foto è troppo grande.');return blob;
 }finally{URL.revokeObjectURL(url)}
}
$('uploadForm').addEventListener('submit',async e=>{
 e.preventDefault();if(!member)return;const files=[...pendingFiles];if(!files.length||files.length>12){status('uploadStatus','Scegli da 1 a 12 foto alla volta.','error');return}
 busy($('uploadBtn'),true);let count=0;try{
 const caption=$('caption').value.trim().slice(0,200);
 for(const file of files){status('uploadStatus','Caricamento '+(count+1)+' di '+files.length+'…');const blob=await imageAsJpeg(file);const id=crypto.randomUUID();const path=member.user_id+'/'+id+'.jpg';
 const upload=await buckets.upload(path,blob,{contentType:'image/jpeg',cacheControl:'300',upsert:false});if(upload.error)throw visibleError('Caricamento non riuscito.');
 const insert=await db.from('secret_album_photos').insert({id,uploader_id:member.user_id,object_key:path,caption});if(insert.error){await buckets.remove([path]);throw visibleError('Non è stato possibile salvare la fotina.')}count++;
 }
 clearSelection();e.target.reset();$('uploadPanel').hidden=true;filter='all';document.querySelectorAll('[data-filter]').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.filter==='all')));await refreshGallery();status('albumStatus',count===1?'Fotina caricata! Sarà una sorpresa.':count+' fotine caricate!','ok')
 }catch(e){status('uploadStatus',(count?count+' foto salvate. ':'')+errorMessage(e),'error');if(count){pendingFiles=files.slice(count);renderSelection();await refreshGallery()}}finally{busy($('uploadBtn'),false)}
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&member?.active_since)refreshGallery()});
setInterval(()=>{if(!document.hidden&&member?.active_since)refreshGallery()},60000);
db.auth.onAuthStateChange(event=>{if(event==='SIGNED_OUT'&&!switching){resetView();screen(readInvite()?'login':'locked')}});
function openSavedProfile(reuse){const selected=readProfile();if(!readInvite())missingInvite();else if(Object.hasOwn(profiles,selected))enterProfile(selected,{reuse});else screen('login')}
window.addEventListener('hashchange',()=>{if(receiveInvite())openSavedProfile(false)});
openSavedProfile(!receivedInvite);

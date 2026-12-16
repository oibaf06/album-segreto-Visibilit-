import {createClient} from '@supabase/supabase-js';
import {startRegistration,startAuthentication,browserSupportsWebAuthn} from '@simplewebauthn/browser';
import {config} from './album-config.js';
const db=createClient(config.url,config.key,{auth:{storageKey:'secret-album-v1',persistSession:true,autoRefreshToken:true,detectSessionInUrl:false}});
const $=id=>document.getElementById(id);
const profiles={fabio:{email:'fabio.secret-album.17@example.com',name:'Fabio'},lei:{email:'lei.secret-album.17@example.com',name:'Principessa 🥰'}};
let member=null,session=null,photos=[],notices=[],filter='all',currentPhoto=null,loadingGallery=false,previewUrls=[];
const buckets=db.storage.from('secret-album');
const date=v=>new Intl.DateTimeFormat('it-IT',{day:'numeric',month:'short',year:'numeric'}).format(new Date(v));
function status(id,message='',type=''){const el=$(id);el.textContent=message;el.className='status'+(type?' '+type:'');}
function screen(id){for(const x of ['loading','login','activate','album'])$(x).hidden=x!==id;}
function busy(btn,on){btn.disabled=on;btn.setAttribute('aria-busy',String(on));}
function plain(tag,text,cls=''){const e=document.createElement(tag);e.className=cls;e.textContent=text;return e;}
function errorMessage(e,fallback='Qualcosa è andato storto. Riprova tra poco.'){return e?.publicMessage||fallback;}
function visibleError(message){const e=new Error(message);e.publicMessage=message;return e;}
async function api(action,body={},auth=true){
 const headers={'Content-Type':'application/json','apikey':config.key};
 if(auth){const current=(await db.auth.getSession()).data.session;if(!current)throw visibleError('Accedi di nuovo.');headers.Authorization='Bearer '+current.access_token}
 const r=await fetch(config.url+'/functions/v1/secret-album',{method:'POST',headers,body:JSON.stringify({action,...body}),cache:'no-store'});
 const payload=await r.json().catch(()=>({}));if(!r.ok||payload.error)throw visibleError(payload.error||'Servizio temporaneamente non disponibile.');return payload;
}
async function loadIdentity(){
 const result=await db.auth.getSession();session=result.data.session;
 if(!session){member=null;screen('login');return}
 const {data,error}=await db.from('secret_album_members').select('*').eq('user_id',session.user.id).maybeSingle();
 if(error||!data){await db.auth.signOut({scope:'local'});member=null;screen('login');status('loginStatus','Questo account non ha accesso all’album.','error');return}
 member=data;
 if(!member.active_since){$('activateName').textContent=member.display_name;screen('activate');return}
 $('greeting').textContent='Ciao, '+member.display_name+' ♡';screen('album');await refreshGallery();
}
$('loginForm').addEventListener('submit',async e=>{
 e.preventDefault();busy($('loginBtn'),true);status('loginStatus','Accesso in corso…');
 try{
  const profile=profiles[new FormData(e.target).get('profile')];const password=$('password').value;
  const r=await db.auth.signInWithPassword({email:profile.email,password});
  if(r.error)throw visibleError('Password non corretta o profilo non disponibile.');
  $('password').value='';status('loginStatus');await loadIdentity();
 }catch(e){status('loginStatus',errorMessage(e),'error')}finally{busy($('loginBtn'),false)}
});
$('biometricLogin').hidden=!browserSupportsWebAuthn();
$('biometricLogin').addEventListener('click',async()=>{
 busy($('biometricLogin'),true);status('loginStatus','Sblocca il telefono per accedere…');
 try{
   const start=await api('passkey_auth_options',{},false);
   const credential=await startAuthentication({optionsJSON:start.options});
   const result=await api('passkey_auth_verify',{challengeId:start.challengeId,credential},false);
   const auth=await db.auth.setSession({access_token:result.access_token,refresh_token:result.refresh_token});
   if(auth.error)throw auth.error;status('loginStatus');await loadIdentity();
 }catch(e){status('loginStatus',errorMessage(e,'Non è stato possibile usare la passkey. Accedi con la password oppure associa prima il telefono.'),'error')}
 finally{busy($('biometricLogin'),false)}
});
$('activateForm').addEventListener('submit',async e=>{
 e.preventDefault();const password=$('newPassword').value;if(password!==$('newPasswordAgain').value){status('activateStatus','Le due password non coincidono.','error');return}
 busy($('activateBtn'),true);status('activateStatus','Salvataggio…');
 try{await api('set_password',{password});e.target.reset();await loadIdentity();if(member?.active_since){$('settingsPanel').hidden=false;status('passkeyStatus','Se vuoi, associa adesso l’impronta o il PIN a questo profilo.');checkPush();}}
 catch(e){status('activateStatus',errorMessage(e),'error')}finally{busy($('activateBtn'),false)}
});
async function signOut(keepPush=false){
 try{if(!keepPush&&member?.active_since)await disablePush(false)}catch{}
 await db.auth.signOut({scope:'local'});member=null;session=null;photos=[];notices=[];currentPhoto=null;$('gallery').replaceChildren();$('settingsPanel').hidden=true;$('notificationsPanel').hidden=true;$('uploadPanel').hidden=true;screen('login');
}
$('activateLogout').onclick=()=>signOut();
$('logout').onclick=()=>signOut();
$('changePasswordForm').addEventListener('submit',async e=>{
 e.preventDefault();const btn=e.target.querySelector('button');busy(btn,true);status('passwordStatus','Salvataggio…');
 try{await api('set_password',{password:$('changePassword').value});e.target.reset();status('passwordStatus','Password aggiornata.','ok')}catch(e){status('passwordStatus',errorMessage(e),'error')}finally{busy(btn,false)}
});
$('openSettings').onclick=()=>{const p=$('settingsPanel');p.hidden=!p.hidden;$('notificationsPanel').hidden=true;if(!p.hidden){checkPasskeys();checkPush();p.scrollIntoView({behavior:'smooth',block:'start'})}};
$('openNotifications').onclick=()=>{const p=$('notificationsPanel');p.hidden=!p.hidden;$('settingsPanel').hidden=true;if(!p.hidden){renderNotices();p.scrollIntoView({behavior:'smooth',block:'start'})}};
async function checkPasskeys(){if(!browserSupportsWebAuthn()){ $('registerPasskey').disabled=true;status('passkeyStatus','Questo browser non supporta l’impronta o il PIN tramite passkey.');return}try{const p=await api('passkey_list');status('passkeyStatus',p.count?p.count+' passkey associate a questo profilo.':'Non hai ancora associato una passkey.');$('revokePasskeys').hidden=!p.count}catch(e){status('passkeyStatus',errorMessage(e),'error')}}
$('registerPasskey').onclick=async()=>{
 busy($('registerPasskey'),true);status('passkeyStatus','Conferma con l’impronta o il PIN del tuo telefono…');
 try{const start=await api('passkey_reg_options');const credential=await startRegistration({optionsJSON:start.options});await api('passkey_reg_verify',{challengeId:start.challengeId,credential});status('passkeyStatus','Passkey associata a '+member.display_name+'! La prossima volta potrai usarla per accedere.','ok');$('revokePasskeys').hidden=false}
 catch(e){status('passkeyStatus',errorMessage(e,'Registrazione annullata o non supportata dal telefono.'),'error')}finally{busy($('registerPasskey'),false)}
};
$('revokePasskeys').onclick=async()=>{if(!confirm('Rimuovere tutte le passkey di questo profilo? Potrai sempre entrare con la password.'))return;try{await api('passkey_revoke_all');status('passkeyStatus','Passkey rimosse.','ok');$('revokePasskeys').hidden=true}catch(e){status('passkeyStatus',errorMessage(e),'error')}};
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
 if(!member?.active_since||loadingGallery)return;loadingGallery=true;status('albumStatus','Carico i ricordi…');
 try{
   const [p,n]=await Promise.all([
    db.from('secret_album_photos').select('id,uploader_id,object_key,caption,created_at').order('created_at',{ascending:false}).limit(150),
    db.from('secret_album_notifications').select('id,kind,photo_id,created_at,read_at').order('created_at',{ascending:false}).limit(200)
   ]);if(p.error||n.error)throw p.error||n.error;notices=n.data||[];photos=p.data||[];
   if(photos.length){const urls=await buckets.createSignedUrls(photos.map(x=>x.object_key),1800);if(urls.error)throw urls.error;const byPath=new Map(urls.data.map(x=>[x.path,x.signedUrl]));photos=photos.map(p=>({...p,url:byPath.get(p.object_key)}))}
   renderNotices();renderGallery();status('albumStatus');
 }catch(e){status('albumStatus','Non riesco a caricare l’album. Riprova tra poco.','error')}finally{loadingGallery=false}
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
$('openUpload').onclick=()=>{$('uploadPanel').hidden=false;$('uploadPanel').scrollIntoView({behavior:'smooth',block:'start'})};
function cleanupPreviews(){previewUrls.forEach(URL.revokeObjectURL);previewUrls=[];$('uploadPreview').replaceChildren()}
$('cancelUpload').onclick=()=>{cleanupPreviews();$('uploadForm').reset();$('uploadPanel').hidden=true;status('uploadStatus')};
$('photosInput').onchange=()=>{cleanupPreviews();for(const f of [...$('photosInput').files].slice(0,8)){const url=URL.createObjectURL(f);previewUrls.push(url);const img=document.createElement('img');img.src=url;img.alt='Anteprima';$('uploadPreview').append(img)}};
async function imageAsJpeg(file){
 if(!file.type.startsWith('image/')||file.size>30*1024*1024)throw visibleError('Scegli una foto valida fino a 30 MB.');
 const url=URL.createObjectURL(file);let image;
 try{image=await new Promise((resolve,reject)=>{const img=new Image();img.onload=()=>resolve(img);img.onerror=()=>reject(visibleError('Formato non supportato. Usa una foto JPEG, PNG o WebP.'));img.src=url});
 const scale=Math.min(1,1800/Math.max(image.naturalWidth,image.naturalHeight));const canvas=document.createElement('canvas');canvas.width=Math.max(1,Math.round(image.naturalWidth*scale));canvas.height=Math.max(1,Math.round(image.naturalHeight*scale));const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
 const blob=await new Promise(r=>canvas.toBlob(r,'image/jpeg',.85));if(!blob||blob.size>8*1024*1024)throw visibleError('La foto è troppo grande.');return blob;
 }finally{URL.revokeObjectURL(url)}
}
$('uploadForm').addEventListener('submit',async e=>{
 e.preventDefault();if(!member)return;const files=[...$('photosInput').files];if(!files.length||files.length>12){status('uploadStatus','Scegli da 1 a 12 foto alla volta.','error');return}
 busy($('uploadBtn'),true);let count=0;try{
 const caption=$('caption').value.trim().slice(0,200);
 for(const file of files){status('uploadStatus','Caricamento '+(count+1)+' di '+files.length+'…');const blob=await imageAsJpeg(file);const id=crypto.randomUUID();const path=member.user_id+'/'+id+'.jpg';
 const upload=await buckets.upload(path,blob,{contentType:'image/jpeg',cacheControl:'300',upsert:false});if(upload.error)throw visibleError('Caricamento non riuscito.');
 const insert=await db.from('secret_album_photos').insert({id,uploader_id:member.user_id,object_key:path,caption});if(insert.error){await buckets.remove([path]);throw visibleError('Non è stato possibile salvare la fotina.')}count++;
 }
 cleanupPreviews();e.target.reset();$('uploadPanel').hidden=true;filter='all';document.querySelectorAll('[data-filter]').forEach(x=>x.setAttribute('aria-pressed',String(x.dataset.filter==='all')));await refreshGallery();status('albumStatus',count===1?'Fotina caricata! Sarà una sorpresa.':count+' fotine caricate!','ok')
 }catch(e){status('uploadStatus',(count?count+' foto salvate. ':'')+errorMessage(e),'error');if(count){cleanupPreviews();$('photosInput').value='';await refreshGallery()}}finally{busy($('uploadBtn'),false)}
});
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&member?.active_since)refreshGallery()});
setInterval(()=>{if(!document.hidden&&member?.active_since)refreshGallery()},60000);
db.auth.onAuthStateChange(event=>{if(event==='SIGNED_OUT'){member=null;session=null;photos=[];notices=[];screen('login')}});
loadIdentity().catch(()=>{screen('login');status('loginStatus','Connessione non disponibile. Riprova.','error')});

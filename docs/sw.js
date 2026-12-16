self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('push',event=>{
 let p={}; try{p=event.data?.json()||{}}catch{}
 event.waitUntil(self.registration.showNotification(p.title||'Il nostro album segreto ♡',{
 body:p.body||'Apri l’album per scoprire le novità.',tag:p.tag||'album',icon:new URL('assets/album-icon-192.png',self.registration.scope).href,
 badge:new URL('assets/album-icon-192.png',self.registration.scope).href,data:{url:new URL('album.html',self.registration.scope).href}
 }));
});
self.addEventListener('notificationclick',event=>{
 event.notification.close();
 event.waitUntil((async()=>{
 const url=new URL('album.html',self.registration.scope).href;
 const clients=await self.clients.matchAll({type:'window',includeUncontrolled:true});
 for(const client of clients){if(client.url===url){await client.focus();return}}
 await self.clients.openWindow(url);
 })());
});

import { createClient } from "npm:@supabase/supabase-js@2.105.0";
import webpush from "npm:web-push@3.6.7";
import { timingSafeEqual } from "node:crypto";

const origin = "https://per-te-con-amore-ow1i8l.keenoctet17.chatgpt.site";
const allowedOrigins = new Set([origin, "https://oibaf06.github.io"]);
const supabaseUrl = Deno.env.get("SUPABASE_URL")!;
const roleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const admin = createClient(supabaseUrl, roleKey, { auth: { persistSession: false, autoRefreshToken: false } });
const profiles = [
  { profile: "fabio", display_name: "Fabio", email: "fabio.secret-album.17@example.com" },
  { profile: "lei", display_name: "Principessa 🥰", email: "lei.secret-album.17@example.com" },
];
function cors(req: Request) {
  const requestOrigin = req.headers.get("origin");
  return {
    "Access-Control-Allow-Origin": requestOrigin && allowedOrigins.has(requestOrigin) ? requestOrigin : origin,
    "Access-Control-Allow-Headers": "authorization, apikey, x-client-info, content-type",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  };
}
function json(req: Request, data: unknown, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: cors(req) });
}
function eq(a: string, b: string) {
  const aBytes = new TextEncoder().encode(a), bBytes = new TextEncoder().encode(b);
  return aBytes.length === bBytes.length && timingSafeEqual(aBytes, bBytes);
}
function okEndpoint(endpoint: string) {
  try {
    const url = new URL(endpoint);
    const host = url.hostname;
    return url.protocol === "https:" && !url.username && !url.password && !url.port &&
      (host === "fcm.googleapis.com" || host === "updates.push.services.mozilla.com" ||
       host.endsWith(".push.services.mozilla.com") || host === "web.push.apple.com" ||
       host.endsWith(".push.apple.com") || host.endsWith(".notify.windows.com"));
  } catch { return false; }
}
async function config() {
  const { data, error } = await admin.rpc("secret_album_server_config");
  if (error || !data?.secret_album_job_token) throw new Error("Missing server configuration");
  return data;
}
async function memberFor(req: Request) {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return null;
  const result = await admin.from("secret_album_members").select("*").eq("user_id", data.user.id).maybeSingle();
  if (result.error || !result.data) return null;
  return { user: data.user, member: result.data };
}
// A secret link grants access to the shared album only; the two profiles
// retain separate Supabase identities, RLS permissions and notification ownership.
async function sha256(value: string) {
  const digest = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
}
async function selectProfile(req: Request,input: any) {
  const profile = profiles.find(p=>p.profile===input.profile);
  const invite = input.invite;
  const settings = await config();
  const expected = settings.secret_album_invite_sha256;
  if (!profile || typeof invite!=="string" || !/^[A-Za-z0-9_-]{43}$/.test(invite) ||
      typeof expected!=="string" || !eq(await sha256(invite),expected)) {
    return json(req,{error:"Link segreto non valido."},403);
  }
  const member = await admin.from("secret_album_members").select("user_id,active_since").eq("profile",profile.profile).maybeSingle();
  if (member.error || !member.data) return json(req,{error:"Profilo non disponibile."},403);
  const user = await admin.auth.admin.getUserById(member.data.user_id);
  if (user.error || user.data.user.email !== profile.email) throw new Error("Profile mismatch");
  // No email is sent. The token is consumed server-side immediately.
  const link = await admin.auth.admin.generateLink({type:"magiclink",email:profile.email});
  if (link.error || !link.data.properties?.hashed_token) throw new Error("Session link failed");
  const authClient = createClient(supabaseUrl,Deno.env.get("SUPABASE_ANON_KEY")!,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  const signed = await authClient.auth.verifyOtp({token_hash:link.data.properties.hashed_token,type:"email"});
  if (signed.error || !signed.data.session || signed.data.user?.id!==member.data.user_id) throw new Error("Session verify failed");
  if (!member.data.active_since) {
    const update = await admin.from("secret_album_members").update({active_since:new Date().toISOString()}).eq("user_id",member.data.user_id).is("active_since",null);
    if (update.error) throw update.error;
  }
  return json(req,{access_token:signed.data.session.access_token,refresh_token:signed.data.session.refresh_token});
}
async function retirePasswords() {
  const members=await admin.from("secret_album_members").select("user_id,profile");
  if(members.error || members.data.length !== 2) throw new Error("Unexpected album members");
  let updated=0;
  for(const member of members.data) {
    if(!profiles.some(p=>p.profile===member.profile)) throw new Error("Unknown profile");
    // Discard a fresh high-entropy password so the former shared/default password
    // and previously chosen passwords can no longer be used to enter this album.
    const password=Array.from(crypto.getRandomValues(new Uint8Array(32)),b=>b.toString(16).padStart(2,"0")).join("")+"aA!9";
    const result=await admin.auth.admin.updateUserById(member.user_id,{password});
    if(result.error)throw result.error;
    updated++;
  }
  return {ok:true,updated};
}
async function sendPending(settings: Record<string,string>) {
  webpush.setVapidDetails(origin, settings.secret_album_vapid_public, settings.secret_album_vapid_private);
  const {data: pending, error} = await admin.from("secret_album_notifications")
    .select("id,recipient_id,kind,created_at").is("push_sent_at",null)
    .order("created_at",{ascending:true}).limit(100);
  if (error) throw error;
  let sent = 0, processed = 0, failed = 0;
  for (const item of pending || []) {
    const subs = await admin.from("secret_album_subscriptions").select("endpoint,p256dh,auth,created_at").eq("user_id",item.recipient_id);
    if (subs.error) throw subs.error;
    let retry = false;
    const payload = JSON.stringify({
      title: item.kind === "photo" ? "Una nuova fotina per te ♡" : "Un piccolo promemoria ♡",
      body: item.kind === "photo" ? "Apri il nostro album segreto per scoprirla." : "È da una settimana che non lasci un nuovo ricordo.",
      url: "/album.html", tag: "album-"+item.id
    });
    for (const sub of subs.data) {
      if (!okEndpoint(sub.endpoint)) {
        await admin.from("secret_album_subscriptions").delete().eq("endpoint",sub.endpoint);
        continue;
      }
      // Do not deliver old notifications to a device which subscribed after they were created.
      if (new Date(sub.created_at) > new Date(item.created_at)) continue;
      try {
        await webpush.sendNotification({endpoint:sub.endpoint,keys:{p256dh:sub.p256dh,auth:sub.auth}},
          payload,{TTL:86400, timeout:8000, urgency:"normal"});
        sent++;
      } catch (e) {
        const status = (e as {statusCode?:number}).statusCode;
        if (status === 404 || status === 410) {
          await admin.from("secret_album_subscriptions").delete().eq("endpoint", sub.endpoint);
        } else retry = true;
      }
    }
    if (!retry) {
      const done = await admin.from("secret_album_notifications").update({push_sent_at:new Date().toISOString()}).eq("id",item.id);
      if (done.error) throw done.error;
      processed++;
    } else failed++;
  }
  return {ok:true,processed,sent,failed};
}
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null,{status:204,headers:cors(req)});
  if (req.method !== "POST") return json(req,{error:"Metodo non consentito."},405);
  try {
    const input = await req.json();
    if (input.action === "retire_passwords" || input.action === "dispatch") {
      const settings = await config();
      if (!eq(req.headers.get("x-album-job-token") || "",settings.secret_album_job_token)) return json(req,{error:"Non autorizzato."},401);
      if (input.action === "retire_passwords") return json(req,await retirePasswords());
      return json(req,await sendPending(settings));
    }
    if (!allowedOrigins.has(req.headers.get("origin") || "")) return json(req,{error:"Origine non consentita."},403);
    if (input.action === "select_profile") return await selectProfile(req,input);
    const identity = await memberFor(req);
    if (!identity || !identity.member.active_since) return json(req,{error:"Accesso non autorizzato."},401);
    if (input.action === "push_test") {
      const settings = await config();
      webpush.setVapidDetails(origin,settings.secret_album_vapid_public,settings.secret_album_vapid_private);
      const endpoint = input.endpoint;
      if (typeof endpoint !== "string" || !okEndpoint(endpoint)) return json(req,{error:"Dispositivo non supportato."},400);
      const sub = await admin.from("secret_album_subscriptions").select("endpoint,p256dh,auth").eq("user_id",identity.user.id).eq("endpoint",endpoint).maybeSingle();
      if (sub.error || !sub.data) return json(req,{error:"Notifiche non attivate."},400);
      await webpush.sendNotification({endpoint,keys:{p256dh:sub.data.p256dh,auth:sub.data.auth}},
        JSON.stringify({title:"Il nostro album segreto ♡",body:"Le notifiche funzionano!",url:"/album.html",tag:"album-test"}),{TTL:60,timeout:8000});
      return json(req,{ok:true});
    }
    return json(req,{error:"Azione non valida."},400);
  } catch (error) {
    // Don't log request data, tokens, passwords or push endpoints.
    console.error("Secret album operation failed",error instanceof Error?error.name:"Unknown");
    return json(req,{error:"Qualcosa è andato storto. Riprova tra poco."},500);
  }
});

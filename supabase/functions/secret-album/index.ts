import { createClient } from "npm:@supabase/supabase-js@2.105.0";
import webpush from "npm:web-push@3.6.7";
import { generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse } from "npm:@simplewebauthn/server@13.3.0";
import { isoBase64URL } from "npm:@simplewebauthn/server@13.3.0/helpers";
import { timingSafeEqual } from "node:crypto";

const origin = "https://per-te-con-amore-ow1i8l.keenoctet17.chatgpt.site";
const allowedOrigins = new Set([origin, "https://oibaf06.github.io"]);
function requestOrigin(req: Request) {
  const value = req.headers.get("origin") || "";
  if (!allowedOrigins.has(value)) throw new Error("Untrusted origin");
  return value;
}
function rpFor(req: Request) { return new URL(requestOrigin(req)).hostname; }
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
async function provision(password: string) {
  if (typeof password !== "string" || password.length < 8 || password.length > 128) throw new Error("Invalid initial password");
  const existing = await admin.from("secret_album_members").select("profile");
  if (existing.error) throw existing.error;
  let created = 0;
  for (const profile of profiles) {
    if (existing.data.some(row => row.profile === profile.profile)) continue;
    const users = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
    if (users.error) throw users.error;
    let user = users.data.users.find(u => u.email === profile.email);
    if (!user) {
      const result = await admin.auth.admin.createUser({ email: profile.email, password, email_confirm: true });
      if (result.error) throw result.error;
      user = result.data.user;
    }
    const result = await admin.from("secret_album_members").insert({
      user_id: user.id, profile: profile.profile, display_name: profile.display_name
    });
    if (result.error) throw result.error;
    created++;
  }
  return { ok: true, created };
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
const challengeTable = "secret_album_passkey_challenges";
const passkeyTable = "secret_album_passkeys";
async function storeChallenge(req: Request, kind: string, challenge: string, user_id: string | null) {
  await admin.from(challengeTable).delete().lt("expires_at",new Date().toISOString());
  const r = await admin.from(challengeTable).insert({kind,challenge,user_id,rp_id:rpFor(req)}).select("id").single();
  if (r.error) throw r.error;
  return r.data.id;
}
async function consumeChallenge(req: Request, id: string, kind: string, userID: string | null) {
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/i.test(id)) throw new Error("Invalid challenge");
  let q = admin.from(challengeTable).delete().eq("id",id).eq("kind",kind).eq("rp_id",rpFor(req)).gt("expires_at",new Date().toISOString());
  q = userID ? q.eq("user_id",userID) : q.is("user_id", null);
  const r = await q.select("challenge").maybeSingle();
  if (r.error || !r.data) throw new Error("Challenge expired");
  return r.data.challenge;
}
async function authOptions(req: Request) {
  const options = await generateAuthenticationOptions({rpID:rpFor(req),userVerification:"required",timeout:60000});
  const challengeId = await storeChallenge(req,"authenticate",options.challenge,null);
  return json(req,{options,challengeId});
}
async function authVerify(req: Request,input: any) {
  const challenge = await consumeChallenge(req,input.challengeId,"authenticate",null);
  const assertion = input.credential;
  if (!assertion || typeof assertion.id !== "string") return json(req,{error:"Passkey non valida."},400);
  const record = await admin.from(passkeyTable).select("*").eq("credential_id",assertion.id).eq("rp_id",rpFor(req)).maybeSingle();
  if (record.error || !record.data) return json(req,{error:"Passkey non riconosciuta."},401);
  const k = record.data;
  if (assertion.response?.userHandle !== isoBase64URL.fromString(k.user_id)) return json(req,{error:"Account non corrispondente."},401);
  const verification = await verifyAuthenticationResponse({
    response: assertion,
    expectedChallenge: challenge,
    expectedOrigin: requestOrigin(req),
    expectedRPID: rpFor(req),
    credential:{id:k.credential_id,publicKey:isoBase64URL.toBuffer(k.public_key),counter:k.counter,transports:k.transports},
    requireUserVerification:true
  });
  if (!verification.verified) return json(req,{error:"Verifica del telefono non riuscita."},401);
  const updated = await admin.from(passkeyTable).update({counter:verification.authenticationInfo.newCounter}).eq("credential_id",k.credential_id).eq("counter",k.counter).select("credential_id").maybeSingle();
  if (updated.error || !updated.data) return json(req,{error:"Riprova l’accesso."},409);
  const m = await admin.from("secret_album_members").select("user_id,active_since").eq("user_id",k.user_id).maybeSingle();
  if (m.error || !m.data?.active_since) return json(req,{error:"Profilo non attivo."},403);
  const user = await admin.auth.admin.getUserById(k.user_id);
  if (user.error || !user.data.user.email) return json(req,{error:"Account non disponibile."},403);
  // Only after verified WebAuthn, issue a normal Supabase Auth session. No email is sent.
  const link = await admin.auth.admin.generateLink({type:"magiclink",email:user.data.user.email});
  if (link.error || !link.data.properties?.hashed_token) throw new Error("Session link failed");
  const authClient = createClient(supabaseUrl,Deno.env.get("SUPABASE_ANON_KEY")!,{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}});
  const signed = await authClient.auth.verifyOtp({token_hash:link.data.properties.hashed_token,type:"email"});
  if (signed.error || !signed.data.session || signed.data.user?.id!==k.user_id) throw new Error("Session verify failed");
  return json(req,{access_token:signed.data.session.access_token,refresh_token:signed.data.session.refresh_token});
}
async function regOptions(req: Request,identity: any) {
  const r = await admin.from(passkeyTable).select("credential_id,transports").eq("user_id",identity.user.id).eq("rp_id",rpFor(req));
  if(r.error) throw r.error;
  if (r.data.length >= 5) return json(req,{error:"Hai raggiunto il limite di passkey. Disattiva quelle che non usi."},400);
  const options = await generateRegistrationOptions({
    rpName:"Il nostro album segreto",rpID:rpFor(req),userName:identity.member.profile,userDisplayName:identity.member.display_name,
    userID:new TextEncoder().encode(identity.user.id),
    attestationType:"none",timeout:60000,
    authenticatorSelection:{residentKey:"required",userVerification:"required",authenticatorAttachment:"platform"},
    excludeCredentials:r.data.map(k=>({id:k.credential_id,transports:k.transports}))
  });
  const challengeId = await storeChallenge(req,"register",options.challenge,identity.user.id);
  return json(req,{options,challengeId});
}
async function regVerify(req: Request,input: any,identity: any) {
  const challenge = await consumeChallenge(req,input.challengeId,"register",identity.user.id);
  const verified = await verifyRegistrationResponse({
    response:input.credential,expectedChallenge:challenge,expectedOrigin:requestOrigin(req),expectedRPID:rpFor(req),requireUserVerification:true
  });
  if(!verified.verified||!verified.registrationInfo) return json(req,{error:"Registrazione non riuscita."},400);
  const k=verified.registrationInfo.credential;
  const r=await admin.from(passkeyTable).insert({credential_id:k.id,user_id:identity.user.id,public_key:isoBase64URL.fromBuffer(k.publicKey),counter:k.counter,transports:k.transports||[],rp_id:rpFor(req)});
  if(r.error) return json(req,{error:"Passkey già associata o non registrabile."},400);
  return json(req,{ok:true});
}
Deno.serve(async req => {
  if (req.method === "OPTIONS") return new Response(null,{status:204,headers:cors(req)});
  if (req.method !== "POST") return json(req,{error:"Metodo non consentito."},405);
  try {
    const input = await req.json();
    if (input.action === "setup" || input.action === "dispatch") {
      const settings = await config();
      if (!eq(req.headers.get("x-album-job-token") || "",settings.secret_album_job_token)) return json(req,{error:"Non autorizzato."},401);
      if (input.action === "setup") return json(req,await provision(input.password));
      return json(req,await sendPending(settings));
    }
    if (!allowedOrigins.has(req.headers.get("origin") || "")) return json(req,{error:"Origine non consentita."},403);
    if (input.action === "passkey_auth_options") return await authOptions(req);
    if (input.action === "passkey_auth_verify") return await authVerify(req,input);
    const identity = await memberFor(req);
    if (!identity) return json(req,{error:"Accesso non autorizzato."},401);
    if (input.action === "set_password") {
      const password = input.password;
      if (typeof password !== "string" || password.length < 12 || password.length > 128) return json(req,{error:"Scegli una password di almeno 12 caratteri."},400);
      const result = await admin.auth.admin.updateUserById(identity.user.id,{password});
      if (result.error) return json(req,{error:"Impossibile salvare la password."},400);
      if (!identity.member.active_since) {
        const update = await admin.from("secret_album_members").update({active_since:new Date().toISOString()}).eq("user_id",identity.user.id).is("active_since",null);
        if (update.error) throw update.error;
      }
      return json(req,{ok:true});
    }
    if (!identity.member.active_since) return json(req,{error:"Completa prima l'attivazione del profilo."},403);
    if (input.action === "passkey_reg_options") return await regOptions(req,identity);
    if (input.action === "passkey_reg_verify") return await regVerify(req,input,identity);
    if (input.action === "passkey_list") {
      const r=await admin.from(passkeyTable).select("credential_id,created_at").eq("user_id",identity.user.id).eq("rp_id",rpFor(req));
      if(r.error) throw r.error;
      return json(req,{count:r.data.length});
    }
    if (input.action === "passkey_revoke_all") {
      const r=await admin.from(passkeyTable).delete().eq("user_id",identity.user.id).eq("rp_id",rpFor(req));
      if(r.error) throw r.error;
      return json(req,{ok:true});
    }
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

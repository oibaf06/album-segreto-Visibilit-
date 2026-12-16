create table public.secret_album_passkeys (
 credential_id text primary key,
 user_id uuid not null references public.secret_album_members(user_id) on delete cascade,
 public_key text not null,
 counter bigint not null default 0,
 transports text[] not null default '{}',
 created_at timestamptz not null default now()
);
create index secret_album_passkeys_user_idx on public.secret_album_passkeys(user_id);
create table public.secret_album_passkey_challenges (
 id uuid primary key default gen_random_uuid(),
 user_id uuid references public.secret_album_members(user_id) on delete cascade,
 kind text not null check(kind in ('register','authenticate')),
 challenge text not null,
 expires_at timestamptz not null default now()+interval '5 minutes'
);
create index secret_album_challenges_expiry_idx on public.secret_album_passkey_challenges(expires_at);
alter table public.secret_album_passkeys enable row level security;
alter table public.secret_album_passkey_challenges enable row level security;
revoke all on public.secret_album_passkeys,public.secret_album_passkey_challenges from public,anon,authenticated;
grant all on public.secret_album_passkeys,public.secret_album_passkey_challenges to service_role;

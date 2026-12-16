-- Existing WebAuthn registrations belong to the original hosting domain.
alter table public.secret_album_passkeys add column if not exists rp_id text not null default 'per-te-con-amore-ow1i8l.keenoctet17.chatgpt.site';
alter table public.secret_album_passkey_challenges add column if not exists rp_id text not null default 'per-te-con-amore-ow1i8l.keenoctet17.chatgpt.site';
create index if not exists secret_album_passkeys_rp_user_idx on public.secret_album_passkeys(rp_id,user_id);

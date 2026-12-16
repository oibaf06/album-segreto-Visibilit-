-- Only the hash of the invitation secret is stored in Vault.
-- Provision secret_album_invite_sha256 out of band (a SHA-256 hex digest).
create or replace function public.secret_album_server_config() returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_object_agg(name,decrypted_secret),'{}'::jsonb)
  from vault.decrypted_secrets
  where name in ('secret_album_job_token','secret_album_vapid_private','secret_album_vapid_public','secret_album_invite_sha256');
$$;
revoke all on function public.secret_album_server_config() from public,anon,authenticated;
grant execute on function public.secret_album_server_config() to service_role;

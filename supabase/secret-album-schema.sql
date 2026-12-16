-- Isolated two-person album: no changes to any other app's tables.
create schema if not exists secret_album_private;
revoke all on schema secret_album_private from public, anon, authenticated;

create table public.secret_album_members (
  user_id uuid primary key references auth.users(id) on delete cascade,
  profile text not null unique check(profile in ('fabio','lei')),
  display_name text not null check(length(display_name) between 1 and 40),
  active_since timestamptz,
  last_upload_at timestamptz,
  last_seen_at timestamptz,
  last_reminder_at timestamptz,
  created_at timestamptz not null default now()
);
create table public.secret_album_photos (
  id uuid primary key,
  uploader_id uuid not null references public.secret_album_members(user_id) on delete cascade,
  object_key text not null unique,
  caption text not null default '' check(length(caption) <= 200),
  created_at timestamptz not null default now(),
  check(object_key = uploader_id::text || '/' || id::text || '.jpg')
);
create index secret_album_photos_created_idx on public.secret_album_photos(created_at desc);
create index secret_album_photos_uploader_idx on public.secret_album_photos(uploader_id,created_at desc);
create table public.secret_album_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_id uuid not null references public.secret_album_members(user_id) on delete cascade,
  kind text not null check(kind in ('photo','reminder')),
  photo_id uuid references public.secret_album_photos(id) on delete cascade,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  push_sent_at timestamptz
);
create index secret_album_notifications_recipient_idx on public.secret_album_notifications(recipient_id,created_at desc);
create index secret_album_notifications_pending_idx on public.secret_album_notifications(created_at) where push_sent_at is null;
create table public.secret_album_subscriptions (
  endpoint text primary key check(length(endpoint) <= 2048),
  user_id uuid not null references public.secret_album_members(user_id) on delete cascade,
  p256dh text not null check(length(p256dh) between 20 and 200),
  auth text not null check(length(auth) between 10 and 200),
  created_at timestamptz not null default now()
);
create index secret_album_subscriptions_user_idx on public.secret_album_subscriptions(user_id);

alter table public.secret_album_members enable row level security;
alter table public.secret_album_photos enable row level security;
alter table public.secret_album_notifications enable row level security;
alter table public.secret_album_subscriptions enable row level security;
revoke all on public.secret_album_members,public.secret_album_photos,public.secret_album_notifications,public.secret_album_subscriptions from public,anon,authenticated;
grant select on public.secret_album_members to authenticated;
grant update(last_seen_at) on public.secret_album_members to authenticated;
grant select,insert,delete on public.secret_album_photos to authenticated;
grant select on public.secret_album_notifications to authenticated;
grant update(read_at) on public.secret_album_notifications to authenticated;
grant select,insert,delete on public.secret_album_subscriptions to authenticated;
grant all on public.secret_album_members,public.secret_album_photos,public.secret_album_notifications,public.secret_album_subscriptions to service_role;
create policy secret_album_member_self_read on public.secret_album_members for select to authenticated using(user_id=(select auth.uid()));
create policy secret_album_member_seen on public.secret_album_members for update to authenticated using(user_id=(select auth.uid()) and active_since is not null) with check(user_id=(select auth.uid()) and active_since is not null);
create policy secret_album_photo_read on public.secret_album_photos for select to authenticated using(exists(select 1 from public.secret_album_members m where m.user_id=(select auth.uid()) and m.active_since is not null));
create policy secret_album_photo_insert on public.secret_album_photos for insert to authenticated with check(uploader_id=(select auth.uid()) and exists(select 1 from public.secret_album_members m where m.user_id=(select auth.uid()) and m.active_since is not null) and created_at between now()-interval '1 minute' and now()+interval '1 minute');
create policy secret_album_photo_delete on public.secret_album_photos for delete to authenticated using(uploader_id=(select auth.uid()) and exists(select 1 from public.secret_album_members m where m.user_id=(select auth.uid()) and m.active_since is not null));
create policy secret_album_notification_read on public.secret_album_notifications for select to authenticated using(recipient_id=(select auth.uid()) and exists(select 1 from public.secret_album_members m where m.user_id=(select auth.uid()) and m.active_since is not null));
create policy secret_album_notification_update on public.secret_album_notifications for update to authenticated using(recipient_id=(select auth.uid()) and exists(select 1 from public.secret_album_members m where m.user_id=(select auth.uid()) and m.active_since is not null)) with check(recipient_id=(select auth.uid()));
create policy secret_album_subscription_read on public.secret_album_subscriptions for select to authenticated using(user_id=(select auth.uid()) and exists(select 1 from public.secret_album_members m where m.user_id=(select auth.uid()) and m.active_since is not null));
create policy secret_album_subscription_insert on public.secret_album_subscriptions for insert to authenticated with check(user_id=(select auth.uid()) and exists(select 1 from public.secret_album_members m where m.user_id=(select auth.uid()) and m.active_since is not null));
create policy secret_album_subscription_delete on public.secret_album_subscriptions for delete to authenticated using(user_id=(select auth.uid()));

insert into storage.buckets(id,name,public,file_size_limit,allowed_mime_types)
values('secret-album','secret-album',false,8388608,array['image/jpeg']);
create policy secret_album_storage_read on storage.objects for select to authenticated using(bucket_id='secret-album' and exists(select 1 from public.secret_album_members m where m.user_id=(select auth.uid()) and m.active_since is not null));
create policy secret_album_storage_insert on storage.objects for insert to authenticated with check(bucket_id='secret-album' and split_part(name,'/',1)=(select auth.uid())::text and name ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$' and exists(select 1 from public.secret_album_members m where m.user_id=(select auth.uid()) and m.active_since is not null));
create policy secret_album_storage_delete on storage.objects for delete to authenticated using(bucket_id='secret-album' and split_part(name,'/',1)=(select auth.uid())::text and exists(select 1 from public.secret_album_members m where m.user_id=(select auth.uid()) and m.active_since is not null));

create function secret_album_private.on_photo_added() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  update public.secret_album_members set last_upload_at=now() where user_id=new.uploader_id;
  insert into public.secret_album_notifications(recipient_id,kind,photo_id)
  select user_id,'photo',new.id from public.secret_album_members
  where user_id<>new.uploader_id and active_since is not null;
  return new;
end; $$;
revoke all on function secret_album_private.on_photo_added() from public,anon,authenticated;
create trigger secret_album_added after insert on public.secret_album_photos for each row execute function secret_album_private.on_photo_added();

create function secret_album_private.enqueue_reminders() returns integer
language plpgsql security definer set search_path='' as $$
declare n integer;
begin
  with due as (
    update public.secret_album_members
    set last_reminder_at=now()
    where active_since is not null
      and coalesce(last_upload_at,active_since)<=now()-interval '7 days'
      and (last_reminder_at is null or last_reminder_at<=now()-interval '7 days')
    returning user_id
  )
  insert into public.secret_album_notifications(recipient_id,kind)
  select user_id,'reminder' from due;
  get diagnostics n = row_count;
  return n;
end; $$;
revoke all on function secret_album_private.enqueue_reminders() from public,anon,authenticated;

-- Service-role-only access to the named Vault secrets used by the Edge function.
create function public.secret_album_server_config() returns jsonb
language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_object_agg(name,decrypted_secret),'{}'::jsonb)
  from vault.decrypted_secrets
  where name in ('secret_album_job_token','secret_album_vapid_private','secret_album_vapid_public');
$$;
revoke all on function public.secret_album_server_config() from public,anon,authenticated;
grant execute on function public.secret_album_server_config() to service_role;

create extension if not exists pg_cron;
create extension if not exists pg_net;

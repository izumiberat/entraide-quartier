-- Entraide quartier : schéma de base de données (Supabase / PostgreSQL)
-- À exécuter une fois dans Supabase › SQL Editor.
-- Principe : rien n'est lisible sans être un membre vérifié ; l'adresse complète
-- n'est lisible que par la personne elle-même et par les admins.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- Profil visible par les autres membres vérifiés.
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  first_name text not null check (char_length(first_name) between 1 and 40),
  street text not null check (char_length(street) between 1 and 80),
  created_at timestamptz not null default now()
);

-- Statut du membre : modifiable uniquement via les fonctions ci-dessous.
create table public.memberships (
  user_id uuid primary key references auth.users (id) on delete cascade,
  verified boolean not null default false,
  is_admin boolean not null default false,
  verified_at timestamptz
);

-- Données privées : visibles par la personne et les admins uniquement.
create table public.private_details (
  user_id uuid primary key references auth.users (id) on delete cascade,
  full_address text not null check (char_length(full_address) between 5 and 200),
  phone text check (phone is null or char_length(phone) <= 30)
);

-- Code déposé dans la boîte aux lettres (stocké haché).
create table public.verification_codes (
  user_id uuid primary key references auth.users (id) on delete cascade,
  code_hash text not null,
  attempts int not null default 0,
  created_at timestamptz not null default now()
);

create table public.posts (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('need', 'offer')),
  category text not null check (category in (
    'pret', 'coup-de-main', 'plantes-animaux', 'accompagnement',
    'enfants', 'numerique', 'rencontres', 'divers')),
  title text not null check (char_length(title) between 3 and 120),
  body text not null default '' check (char_length(body) <= 500),
  when_text text not null default '' check (char_length(when_text) <= 80),
  status text not null default 'open' check (status in ('open', 'resolved', 'hidden')),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days'
);
create index posts_open_idx on public.posts (status, created_at desc);

-- Une conversation privée = une annonce + la personne qui répond.
create table public.conversations (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  responder_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  unique (post_id, responder_id)
);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  conversation_id uuid not null references public.conversations (id) on delete cascade,
  sender_id uuid not null references public.profiles (id) on delete cascade,
  body text not null check (char_length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index messages_conv_idx on public.messages (conversation_id, created_at);

create table public.reports (
  id uuid primary key default gen_random_uuid(),
  reporter_id uuid not null references auth.users (id) on delete cascade,
  post_id uuid references public.posts (id) on delete cascade,
  reason text not null check (char_length(reason) between 1 and 500),
  created_at timestamptz not null default now()
);

-- ---------------------------------------------------------------------------
-- Fonctions d'aide (security definer : contournent la RLS de façon contrôlée)
-- ---------------------------------------------------------------------------

create or replace function public.is_verified() returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select coalesce((select verified from memberships where user_id = auth.uid()), false);
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select coalesce((select is_admin from memberships where user_id = auth.uid()), false);
$$;

-- Inscription : la personne connectée enregistre son profil et son adresse.
create or replace function public.register(p_first_name text, p_street text, p_full_address text, p_phone text default null)
returns void language plpgsql security definer set search_path = public, extensions as $$
begin
  if auth.uid() is null then raise exception 'not authenticated'; end if;
  insert into profiles (id, first_name, street) values (auth.uid(), p_first_name, p_street)
    on conflict (id) do update set first_name = excluded.first_name, street = excluded.street;
  insert into private_details (user_id, full_address, phone) values (auth.uid(), p_full_address, nullif(p_phone, ''))
    on conflict (user_id) do update set full_address = excluded.full_address, phone = excluded.phone;
  insert into memberships (user_id) values (auth.uid()) on conflict (user_id) do nothing;
end $$;

-- Admin : génère un code à 6 caractères pour une personne en attente.
-- Le code en clair n'est renvoyé qu'une fois, pour l'écrire sur la carte.
create or replace function public.issue_code(p_user_id uuid) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare
  alphabet text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  code text := '';
  i int;
begin
  if not is_admin() then raise exception 'admin only'; end if;
  for i in 1..6 loop
    code := code || substr(alphabet, 1 + (get_byte(gen_random_bytes(1), 0) % length(alphabet)), 1);
  end loop;
  insert into verification_codes (user_id, code_hash) values (p_user_id, crypt(code, gen_salt('bf')))
    on conflict (user_id) do update set code_hash = excluded.code_hash, attempts = 0, created_at = now();
  return code;
end $$;

-- Membre : saisit le code reçu. 5 essais maximum par code.
create or replace function public.verify_code(p_code text) returns boolean
language plpgsql security definer set search_path = public, extensions as $$
declare
  rec verification_codes%rowtype;
begin
  select * into rec from verification_codes where user_id = auth.uid();
  if not found or rec.attempts >= 5 then return false; end if;
  if rec.code_hash = crypt(upper(trim(p_code)), rec.code_hash) then
    update memberships set verified = true, verified_at = now() where user_id = auth.uid();
    delete from verification_codes where user_id = auth.uid();
    return true;
  end if;
  update verification_codes set attempts = attempts + 1 where user_id = auth.uid();
  return false;
end $$;

-- Admin : liste des personnes en attente, avec adresse.
create or replace function public.pending_members()
returns table (user_id uuid, first_name text, street text, full_address text, created_at timestamptz, code_issued boolean)
language plpgsql stable security definer set search_path = public, extensions as $$
begin
  if not is_admin() then raise exception 'admin only'; end if;
  return query
    select p.id, p.first_name, p.street, d.full_address, p.created_at,
           exists (select 1 from verification_codes v where v.user_id = p.id)
    from profiles p
    join memberships m on m.user_id = p.id
    left join private_details d on d.user_id = p.id
    where not m.verified
    order by p.created_at;
end $$;

-- Ouvrir (ou retrouver) la conversation sur une annonce.
create or replace function public.start_conversation(p_post_id uuid) returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  conv_id uuid;
begin
  if not is_verified() then raise exception 'not verified'; end if;
  if exists (select 1 from posts where id = p_post_id and author_id = auth.uid()) then
    raise exception 'own post';
  end if;
  insert into conversations (post_id, responder_id) values (p_post_id, auth.uid())
    on conflict (post_id, responder_id) do nothing;
  select id into conv_id from conversations where post_id = p_post_id and responder_id = auth.uid();
  return conv_id;
end $$;

create or replace function public.is_participant(p_conv uuid) returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select exists (
    select 1 from conversations c join posts p on p.id = c.post_id
    where c.id = p_conv and (c.responder_id = auth.uid() or p.author_id = auth.uid())
  );
$$;

-- ---------------------------------------------------------------------------
-- Sécurité au niveau des lignes (RLS)
-- ---------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.memberships enable row level security;
alter table public.private_details enable row level security;
alter table public.verification_codes enable row level security;
alter table public.posts enable row level security;
alter table public.conversations enable row level security;
alter table public.messages enable row level security;
alter table public.reports enable row level security;

-- profiles : soi-même toujours ; les autres seulement si on est vérifié.
create policy profiles_select on public.profiles for select
  using (id = auth.uid() or is_verified());
create policy profiles_update on public.profiles for update
  using (id = auth.uid()) with check (id = auth.uid());

-- memberships : lecture de son propre statut ; écriture seulement via fonctions.
create policy memberships_select on public.memberships for select
  using (user_id = auth.uid() or is_admin());

-- private_details : soi-même et admins.
create policy private_select on public.private_details for select
  using (user_id = auth.uid() or is_admin());
create policy private_update on public.private_details for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- verification_codes : aucun accès direct (fonctions uniquement).

-- posts : membres vérifiés ; les annonces masquées ne sont vues que par l'auteur et les admins.
create policy posts_select on public.posts for select
  using (is_verified() and (status <> 'hidden' or author_id = auth.uid() or is_admin()));
create policy posts_insert on public.posts for insert
  with check (is_verified() and author_id = auth.uid() and status = 'open');
create policy posts_update_own on public.posts for update
  using (author_id = auth.uid()) with check (author_id = auth.uid() and status in ('open', 'resolved'));
create policy posts_update_admin on public.posts for update
  using (is_admin());
create policy posts_delete_own on public.posts for delete
  using (author_id = auth.uid() or is_admin());

-- conversations / messages : uniquement les deux personnes concernées.
create policy conv_select on public.conversations for select
  using (is_participant(id));
create policy msg_select on public.messages for select
  using (is_participant(conversation_id));
create policy msg_insert on public.messages for insert
  with check (sender_id = auth.uid() and is_verified() and is_participant(conversation_id));

-- reports : tout membre vérifié peut signaler ; seuls les admins lisent.
create policy reports_insert on public.reports for insert
  with check (reporter_id = auth.uid() and is_verified());
create policy reports_select on public.reports for select
  using (is_admin());

-- Accès aux tables : jamais pour les visiteurs non connectés (anon) ;
-- pour les personnes connectées, la RLS ci-dessus décide ligne par ligne.
-- (Nécessaire quand l'option « Grant API access to new tables automatically » est décochée.)
revoke all on all tables in schema public from anon;
grant select, insert, update, delete on all tables in schema public to authenticated;

-- Les fonctions sont appelables par les personnes connectées uniquement.
revoke execute on all functions in schema public from anon, public;
grant execute on all functions in schema public to authenticated;

-- ---------------------------------------------------------------------------
-- Nettoyage (à planifier avec pg_cron, ou à lancer à la main)
-- ---------------------------------------------------------------------------
-- Annonces expirées → résolues ; annonces closes depuis 6 mois → supprimées.
create or replace function public.cleanup_old_posts() returns void
language sql security definer set search_path = public, extensions as $$
  update posts set status = 'resolved' where status = 'open' and expires_at < now();
  delete from posts where status <> 'open' and created_at < now() - interval '6 months';
$$;
revoke execute on function public.cleanup_old_posts() from authenticated;

-- ---------------------------------------------------------------------------
-- Premier admin : après votre première connexion, remplacez l'e-mail et exécutez :
--   insert into public.memberships (user_id, verified, is_admin, verified_at)
--   select id, true, true, now() from auth.users where email = 'VOTRE-EMAIL'
--   on conflict (user_id) do update set verified = true, is_admin = true;
-- ---------------------------------------------------------------------------

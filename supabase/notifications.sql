-- Entraide quartier : alertes par e-mail
-- À exécuter après schema.sql, dans Supabase › SQL Editor. Peut être relancé sans risque.
--
-- Trois e-mails, en texte simple :
--   1. « Un voisin vous a écrit »  : au plus un par conversation toutes les 15 minutes ;
--   2. résumé quotidien à 18 h     : seulement s'il y a de nouvelles annonces, désactivable ;
--   3. « Nouvelle inscription »    : aux admins, pour déposer le code dans la boîte aux lettres.
-- Ni le texte des messages privés, ni les adresses postales ne figurent dans ces e-mails.
--
-- Envoi : la base prépare les e-mails dans email_outbox, puis les remet à l'API de Brevo.
-- La clé API se range dans Supabase › Vault sous le nom « brevo_api_key », jamais dans ce dépôt.
-- Tant qu'elle n'y est pas, rien n'est préparé ni envoyé.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- ---------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------

-- Réglages (une seule ligne). Pour les changer : update public.email_config set ...
create table if not exists public.email_config (
  id boolean primary key default true check (id),
  site_url text not null,
  sender_name text not null,
  sender_email text not null
);
insert into public.email_config (site_url, sender_name, sender_email)
  values ('https://entraide.izutech.fr/', 'Entraide entre voisins', 'contact@izutech.fr')
  on conflict (id) do nothing;

-- Choix de chaque membre. Pas de ligne = résumé activé.
create table if not exists public.email_prefs (
  user_id uuid primary key references auth.users (id) on delete cascade,
  daily_digest boolean not null default true
);

-- File d'envoi. « upto » = date jusqu'à laquelle les nouveautés sont couvertes.
create table if not exists public.email_outbox (
  id bigint generated always as identity primary key,
  recipient_id uuid not null references auth.users (id) on delete cascade,
  kind text not null check (kind in ('message', 'digest', 'signup')),
  conversation_id uuid references public.conversations (id) on delete cascade,
  upto timestamptz not null,
  subject text not null,
  body text not null,
  created_at timestamptz not null default now(),
  attempts int not null default 0,
  request_id bigint,
  sent_at timestamptz
);
create index if not exists email_outbox_lookup_idx
  on public.email_outbox (recipient_id, kind, conversation_id, upto desc);

alter table public.email_config enable row level security;
alter table public.email_prefs enable row level security;
alter table public.email_outbox enable row level security;

-- email_config et email_outbox : aucun accès depuis le site.
revoke all on public.email_config, public.email_outbox, public.email_prefs from anon, authenticated;
grant select, insert, update on public.email_prefs to authenticated;

drop policy if exists email_prefs_select on public.email_prefs;
create policy email_prefs_select on public.email_prefs for select
  using (user_id = auth.uid());
drop policy if exists email_prefs_insert on public.email_prefs;
create policy email_prefs_insert on public.email_prefs for insert
  with check (user_id = auth.uid());
drop policy if exists email_prefs_update on public.email_prefs;
create policy email_prefs_update on public.email_prefs for update
  using (user_id = auth.uid()) with check (user_id = auth.uid());

-- ---------------------------------------------------------------------------
-- Préparation des e-mails
-- ---------------------------------------------------------------------------

create or replace function public.email_ready() returns boolean
language sql stable security definer set search_path = public, extensions as $$
  select exists (select 1 from vault.decrypted_secrets
                 where name = 'brevo_api_key' and coalesce(decrypted_secret, '') <> '');
$$;

-- Réponses et inscriptions (toutes les 5 minutes).
-- Les 30 dernières secondes attendent le passage suivant, pour ne rien manquer.
create or replace function public.queue_alerts() returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  cfg email_config%rowtype;
begin
  if not email_ready() then return; end if;
  select * into cfg from email_config;

  -- 1. Messages privés que le destinataire n'a pas encore reçus par e-mail,
  --    sauf s'il a répondu depuis (il les a donc vus).
  insert into email_outbox (recipient_id, kind, conversation_id, upto, subject, body)
  select t.recipient_id, 'message', t.conversation_id, max(m.created_at),
         regexp_replace(s.first_name, '\s+', ' ', 'g') || ' vous a écrit',
         'Bonjour ' || r.first_name || ',' || E'\n\n' ||
         s.first_name || ' vous a écrit à propos de « ' || t.title || ' ».' || E'\n\n' ||
         'Lire et répondre : ' || cfg.site_url || '#/conversation/' || t.conversation_id || E'\n\n' ||
         'Répondez sur le site : cette adresse ne transmet pas les réponses.' || E'\n\n' ||
         cfg.sender_name
  from (
    select c.id as conversation_id, p.title, x.recipient_id, x.sender_id
    from conversations c
    join posts p on p.id = c.post_id
    cross join lateral (values (p.author_id, c.responder_id), (c.responder_id, p.author_id))
      as x (recipient_id, sender_id)
  ) t
  join messages m on m.conversation_id = t.conversation_id and m.sender_id = t.sender_id
  join profiles s on s.id = t.sender_id
  join profiles r on r.id = t.recipient_id
  where m.created_at > now() - interval '2 days'
    and m.created_at <= now() - interval '30 seconds'
    and not exists (select 1 from messages a
                    where a.conversation_id = t.conversation_id
                      and a.sender_id = t.recipient_id and a.created_at > m.created_at)
    and not exists (select 1 from email_outbox o
                    where o.recipient_id = t.recipient_id and o.kind = 'message'
                      and o.conversation_id = t.conversation_id
                      and (o.upto >= m.created_at or o.created_at > now() - interval '15 minutes'))
  group by t.recipient_id, t.conversation_id, t.title, s.first_name, r.first_name;

  -- 2. Inscriptions en attente, pour chaque admin (un seul e-mail pour plusieurs personnes).
  insert into email_outbox (recipient_id, kind, upto, subject, body)
  select a.user_id, 'signup', max(p.created_at),
         case when count(*) = 1 then 'Nouvelle inscription à vérifier'
              else count(*) || ' nouvelles inscriptions à vérifier' end,
         'Bonjour,' || E'\n\n' ||
         'En attente de vérification : ' || string_agg(p.first_name, ', ' order by p.created_at) || '.' || E'\n\n' ||
         'Voir l''adresse et générer le code : ' || cfg.site_url || '#/admin' || E'\n\n' ||
         cfg.sender_name
  from memberships a
  join memberships w on not w.verified
  join profiles p on p.id = w.user_id
  where a.is_admin
    and p.created_at > now() - interval '2 days'
    and p.created_at <= now() - interval '30 seconds'
    and not exists (select 1 from email_outbox o
                    where o.recipient_id = a.user_id and o.kind = 'signup'
                      and (o.upto >= p.created_at or o.created_at > now() - interval '15 minutes'))
  group by a.user_id;
end $$;

-- Résumé des annonces publiées depuis le résumé précédent (7 jours au plus).
create or replace function public.queue_digest() returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  cfg email_config%rowtype;
begin
  if not email_ready() then return; end if;
  select * into cfg from email_config;

  insert into email_outbox (recipient_id, kind, upto, subject, body)
  select r.id, 'digest', now(),
         case when count(*) = 1 then 'Une nouvelle annonce dans le quartier'
              else count(*) || ' nouvelles annonces dans le quartier' end,
         'Bonjour ' || r.first_name || ',' || E'\n\n' ||
         string_agg(
           case p.kind when 'need' then 'Besoin' else 'Proposition' end || ' : ' || p.title ||
           ' (' || w.first_name || ')' || E'\n' || cfg.site_url || '#/annonce/' || p.id,
           E'\n\n' order by (p.kind = 'need') desc, p.created_at) || E'\n\n' ||
         'Ne plus recevoir ce résumé : ' || cfg.site_url || '#/profil' || E'\n\n' ||
         cfg.sender_name
  from profiles r
  join memberships m on m.user_id = r.id and m.verified
  left join email_prefs e on e.user_id = r.id
  left join lateral (select max(o.upto) as upto from email_outbox o
                     where o.recipient_id = r.id and o.kind = 'digest') l on true
  join posts p on p.author_id <> r.id and p.status = 'open' and p.expires_at > now()
              and p.created_at <= now()
              and p.created_at > greatest(coalesce(l.upto, now() - interval '1 day'), now() - interval '7 days')
  join profiles w on w.id = p.author_id
  where coalesce(e.daily_digest, true)
  group by r.id, r.first_name;
end $$;

-- ---------------------------------------------------------------------------
-- Envoi par l'API de Brevo
-- ---------------------------------------------------------------------------

create or replace function public.send_outbox() returns void
language plpgsql security definer set search_path = public, extensions as $$
declare
  cfg email_config%rowtype;
  api_key text;
  mail record;
  req bigint;
begin
  if not email_ready() then return; end if;
  select * into cfg from email_config;
  select decrypted_secret into api_key from vault.decrypted_secrets where name = 'brevo_api_key';

  -- Résultat des envois précédents : confirmé, ou à refaire (5 essais au plus).
  update email_outbox o set sent_at = now()
    from net._http_response h
    where h.id = o.request_id and o.sent_at is null and h.status_code between 200 and 299;
  update email_outbox o set request_id = null
    from net._http_response h
    where h.id = o.request_id and o.sent_at is null and o.attempts < 5
      and (h.status_code is null or h.status_code >= 300);

  for mail in
    select o.id, o.subject, o.body, u.email
    from email_outbox o join auth.users u on u.id = o.recipient_id
    where o.request_id is null and o.sent_at is null and o.attempts < 5 and u.email is not null
    order by o.id limit 50
    for update of o skip locked
  loop
    -- Texte simple : pas de pixel de suivi possible. Le consentement au suivi est refusé d'office.
    select net.http_post(
      url := 'https://api.brevo.com/v3/smtp/email',
      headers := jsonb_build_object('api-key', api_key, 'Content-Type', 'application/json', 'Accept', 'application/json'),
      body := jsonb_build_object(
        'sender', jsonb_build_object('name', cfg.sender_name, 'email', cfg.sender_email),
        'to', jsonb_build_array(jsonb_build_object('email', mail.email, 'contactPixelTrackingConsent', false)),
        'subject', mail.subject,
        'textContent', mail.body),
      timeout_milliseconds := 10000
    ) into req;
    update email_outbox set request_id = req, attempts = attempts + 1 where id = mail.id;
  end loop;

  delete from email_outbox where created_at < now() - interval '30 days';
end $$;

-- Fonctions internes : jamais appelables depuis le site.
revoke execute on function public.email_ready(), public.queue_alerts(), public.queue_digest(), public.send_outbox()
  from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Planification (pg_cron compte en UTC)
-- ---------------------------------------------------------------------------
select cron.schedule('entraide-alertes', '*/5 * * * *',
  $$select public.queue_alerts(); select public.send_outbox();$$);

-- 18 h à Paris, été comme hiver : deux passages, un seul tombe à 18 h.
select cron.schedule('entraide-resume', '0 16,17 * * *',
  $$select public.queue_digest() where extract(hour from now() at time zone 'Europe/Paris') = 18;$$);

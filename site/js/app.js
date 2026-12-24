// Entraide entre voisins — application (sans framework, sans traceur).
(function () {
  'use strict';

  var cfg = window.ENTRAIDE_CONFIG;
  var db = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
    auth: { persistSession: true, detectSessionInUrl: true },
  });

  var CATEGORIES = [
    ['pret', "Prêt d'objets"],
    ['coup-de-main', 'Coup de main'],
    ['plantes-animaux', 'Plantes et animaux'],
    ['accompagnement', 'Accompagnement'],
    ['enfants', 'Enfants et devoirs'],
    ['numerique', 'Numérique'],
    ['rencontres', 'Rencontres'],
    ['divers', 'Divers'],
  ];
  var CAT_LABEL = {};
  CATEGORIES.forEach(function (c) { CAT_LABEL[c[0]] = c[1]; });

  var app = document.getElementById('app');
  var tabbar = document.getElementById('tabbar');
  var me = null; // { id, email, profile, membership }
  var boardFilter = { kind: 'all', category: 'all' };

  // ---------- utilitaires ----------
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function render(html) { app.innerHTML = html; window.scrollTo(0, 0); }
  function $(sel) { return app.querySelector(sel); }
  function on(sel, evt, fn) { var el = $(sel); if (el) el.addEventListener(evt, fn); }
  function initial(name) { return esc((name || '?').charAt(0).toUpperCase()); }
  function ago(iso) {
    var mins = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
    if (mins < 60) return 'il y a ' + Math.max(mins, 1) + ' min';
    var h = Math.round(mins / 60);
    if (h < 24) return 'il y a ' + h + ' h';
    var d = Math.round(h / 24);
    return d === 1 ? 'hier' : 'il y a ' + d + ' jours';
  }
  function showError(msg) {
    var box = $('.error');
    if (box) { box.textContent = msg; box.hidden = false; }
  }
  function setTab(name) {
    tabbar.hidden = !name;
    Array.prototype.forEach.call(tabbar.querySelectorAll('a'), function (a) {
      if (a.dataset.tab === name) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    });
  }
  function kindBadge(kind) {
    return kind === 'need'
      ? '<span class="badge badge-need">Besoin</span>'
      : '<span class="badge badge-offer">Proposition</span>';
  }

  // ---------- état de la personne connectée ----------
  async function loadMe() {
    var res = await db.auth.getSession();
    var session = res.data.session;
    if (!session) { me = null; return; }
    var uid = session.user.id;
    var p = await db.from('profiles').select('first_name, street').eq('id', uid).maybeSingle();
    var m = await db.from('memberships').select('verified, is_admin').eq('user_id', uid).maybeSingle();
    me = { id: uid, email: session.user.email, profile: p.data, membership: m.data };
  }

  // ---------- écrans d'accès ----------
  function viewWelcome() {
    setTab(null);
    render(
      '<section class="screen welcome">' +
      '<div class="brand"><img src="icon.svg" alt="" width="48" height="48"><span>Entraide ' + esc(cfg.neighborhoodName) + '</span></div>' +
      '<h1>Entre voisins, on s\'entraide.</h1>' +
      '<p class="lead">Demander un coup de main, prêter un outil, proposer une visite. Sans publicité, sans revente de données.</p>' +
      '<form id="email-form" class="stack">' +
      '<label for="email">Votre adresse e-mail</label>' +
      '<input id="email" type="email" autocomplete="email" required>' +
      '<button class="btn btn-primary" type="submit">Recevoir mon lien de connexion</button>' +
      '</form>' +
      '<p class="hint">Pas de mot de passe : nous vous envoyons un lien par e-mail. Réservé aux habitants vérifiés du quartier.</p>' +
      '<p class="error" role="alert" hidden></p>' +
      '<p class="small"><a href="confidentialite.html">Confidentialité</a></p>' +
      '</section>'
    );
    on('#email-form', 'submit', async function (e) {
      e.preventDefault();
      var email = $('#email').value.trim();
      var r = await db.auth.signInWithOtp({ email: email, options: { emailRedirectTo: location.origin + location.pathname } });
      if (r.error) return showError("L'envoi a échoué. Vérifiez l'adresse et réessayez.");
      viewOtp(email);
    });
  }

  function viewOtp(email) {
    setTab(null);
    render(
      '<section class="screen stack">' +
      '<h1>Vérifiez vos e-mails</h1>' +
      '<p class="lead">Un e-mail a été envoyé à <strong>' + esc(email) + '</strong>. Ouvrez-le sur ce téléphone et touchez le lien pour vous connecter.</p>' +
      '<p class="hint">Si l\'e-mail contient un code à la place, saisissez-le ci-dessous.</p>' +
      '<form id="otp-form" class="stack">' +
      '<label for="otp">Code reçu par e-mail</label>' +
      '<input id="otp" inputmode="numeric" autocomplete="one-time-code" required>' +
      '<button class="btn btn-primary" type="submit">Se connecter</button>' +
      '</form>' +
      '<p class="error" role="alert" hidden></p>' +
      '<button class="btn btn-link" id="back" type="button">Changer d\'adresse</button>' +
      '</section>'
    );
    on('#back', 'click', viewWelcome);
    on('#otp-form', 'submit', async function (e) {
      e.preventDefault();
      var r = await db.auth.verifyOtp({ email: email, token: $('#otp').value.trim(), type: 'email' });
      if (r.error) return showError('Code incorrect ou expiré.');
      await route();
    });
  }

  function viewRegister() {
    setTab(null);
    render(
      '<section class="screen stack">' +
      '<h1>Rejoindre le quartier</h1>' +
      '<p class="lead">Les voisins verront votre prénom et votre rue. Votre adresse complète n\'est vue que par l\'équipe qui vérifie les inscriptions.</p>' +
      '<form id="reg-form" class="stack">' +
      '<label for="fn">Prénom</label><input id="fn" maxlength="40" autocomplete="given-name" required>' +
      '<label for="street">Rue (sans le numéro)</label><input id="street" maxlength="80" required>' +
      '<label for="addr">Adresse complète (privée)</label><input id="addr" maxlength="200" autocomplete="street-address" required>' +
      '<label for="phone">Téléphone (facultatif, privé)</label><input id="phone" type="tel" maxlength="30" autocomplete="tel">' +
      '<button class="btn btn-primary" type="submit">Envoyer ma demande</button>' +
      '</form>' +
      '<p class="error" role="alert" hidden></p>' +
      '</section>'
    );
    on('#reg-form', 'submit', async function (e) {
      e.preventDefault();
      var r = await db.rpc('register', {
        p_first_name: $('#fn').value.trim(), p_street: $('#street').value.trim(),
        p_full_address: $('#addr').value.trim(), p_phone: $('#phone').value.trim(),
      });
      if (r.error) return showError("L'inscription n'a pas pu être enregistrée. Vérifiez les champs.");
      await route();
    });
  }

  function viewPending() {
    setTab(null);
    render(
      '<section class="screen stack">' +
      '<h1>Bienvenue ' + esc(me.profile.first_name) + ' !</h1>' +
      '<p class="lead">Pour vérifier que vous habitez bien le quartier, nous allons déposer une carte avec un code dans votre boîte aux lettres.</p>' +
      '<form id="code-form" class="stack">' +
      '<label for="code">Code reçu dans la boîte aux lettres</label>' +
      '<input id="code" maxlength="6" autocapitalize="characters" autocomplete="off" required>' +
      '<button class="btn btn-primary" type="submit">Valider</button>' +
      '</form>' +
      '<p class="error" role="alert" hidden></p>' +
      '<button class="btn btn-link" id="logout" type="button">Se déconnecter</button>' +
      '</section>'
    );
    on('#logout', 'click', logout);
    on('#code-form', 'submit', async function (e) {
      e.preventDefault();
      var r = await db.rpc('verify_code', { p_code: $('#code').value });
      if (r.error || !r.data) return showError('Ce code ne correspond pas. Vérifiez la carte, ou demandez un nouveau code.');
      location.hash = '#/';
      await route();
    });
  }

  // ---------- annonces ----------
  async function viewBoard() {
    setTab('annonces');
    var q = db.from('posts')
      .select('id, kind, category, title, when_text, created_at, author:profiles(first_name, street)')
      .eq('status', 'open').gt('expires_at', new Date().toISOString())
      .order('created_at', { ascending: false }).limit(100);
    if (boardFilter.kind !== 'all') q = q.eq('kind', boardFilter.kind);
    if (boardFilter.category !== 'all') q = q.eq('category', boardFilter.category);
    var r = await q;
    var posts = r.data || [];
    var kinds = [['all', 'Tout'], ['need', 'Besoins'], ['offer', 'Propositions']];
    var cats = [['all', 'Toutes']].concat(CATEGORIES);
    render(
      '<section class="screen">' +
      '<p class="hello">Bonjour ' + esc(me.profile.first_name) + '</p>' +
      '<h1>Annonces</h1>' +
      '<div class="segmented" role="group" aria-label="Type d\'annonce">' +
      kinds.map(function (k) {
        return '<button type="button" data-kind="' + k[0] + '" aria-pressed="' + (boardFilter.kind === k[0]) + '">' + k[1] + '</button>';
      }).join('') + '</div>' +
      '<div class="chips" role="group" aria-label="Catégorie">' +
      cats.map(function (c) {
        return '<button type="button" class="chip" data-cat="' + c[0] + '" aria-pressed="' + (boardFilter.category === c[0]) + '">' + esc(c[1]) + '</button>';
      }).join('') + '</div>' +
      (r.error ? '<p class="error" role="alert">Impossible de charger les annonces.</p>' : '') +
      '<ul class="cards">' +
      posts.map(function (p) {
        var a = p.author || {};
        return '<li><a class="card" href="#/annonce/' + esc(p.id) + '">' +
          '<span class="card-top">' + kindBadge(p.kind) + '<span class="muted">' + esc(CAT_LABEL[p.category]) + '</span></span>' +
          '<span class="card-title">' + esc(p.title) + '</span>' +
          '<span class="card-meta"><span class="avatar" aria-hidden="true">' + initial(a.first_name) + '</span>' +
          esc(a.first_name) + ', ' + esc(a.street) + ' · ' + ago(p.created_at) + '</span>' +
          '</a></li>';
      }).join('') + '</ul>' +
      (posts.length === 0 && !r.error ? '<p class="empty">Aucune annonce pour le moment. <a href="#/publier">Publier la première ?</a></p>' : '') +
      '</section>'
    );
    Array.prototype.forEach.call(app.querySelectorAll('[data-kind]'), function (b) {
      b.addEventListener('click', function () { boardFilter.kind = b.dataset.kind; viewBoard(); });
    });
    Array.prototype.forEach.call(app.querySelectorAll('[data-cat]'), function (b) {
      b.addEventListener('click', function () { boardFilter.category = b.dataset.cat; viewBoard(); });
    });
  }

  async function viewPost(id) {
    setTab('annonces');
    var r = await db.from('posts')
      .select('id, author_id, kind, category, title, body, when_text, status, created_at, author:profiles(first_name, street)')
      .eq('id', id).maybeSingle();
    var p = r.data;
    if (!p) return render('<section class="screen"><a class="back" href="#/">Retour aux annonces</a><p>Cette annonce n\'existe plus.</p></section>');
    var a = p.author || {};
    var mine = p.author_id === me.id;
    var shareText = (p.kind === 'need' ? 'Un voisin a besoin d\'aide : ' : 'Un voisin propose : ') + p.title + ' — ' + location.href;
    render(
      '<section class="screen stack">' +
      '<a class="back" href="#/">Retour aux annonces</a>' +
      '<div class="card-top">' + kindBadge(p.kind) + '<span class="muted">' + esc(CAT_LABEL[p.category]) + '</span></div>' +
      '<h1>' + esc(p.title) + '</h1>' +
      '<div class="person"><span class="avatar avatar-lg" aria-hidden="true">' + initial(a.first_name) + '</span>' +
      '<span><strong>' + esc(a.first_name) + '</strong><br><span class="muted">' + esc(a.street) + ' · ' + ago(p.created_at) + '</span></span></div>' +
      (p.body ? '<p class="body">' + esc(p.body) + '</p>' : '') +
      (p.when_text ? '<p class="when">Quand : ' + esc(p.when_text) + '</p>' : '') +
      '<p class="hint">Votre adresse et votre numéro ne sont jamais affichés. Vous choisissez ce que vous partagez dans la conversation.</p>' +
      '<p class="error" role="alert" hidden></p>' +
      '<div class="actions stack">' +
      (mine
        ? (p.status === 'open' ? '<button class="btn btn-primary" id="resolve" type="button">Marquer comme résolu</button>' : '<p class="muted">Annonce résolue.</p>') +
          '<button class="btn btn-secondary" id="delete" type="button">Supprimer l\'annonce</button>'
        : '<button class="btn btn-primary" id="help" type="button">' + (p.kind === 'need' ? 'Je peux aider' : 'Ça m\'intéresse') + '</button>') +
      '<a class="btn btn-secondary" target="_blank" rel="noopener" href="https://wa.me/?text=' + encodeURIComponent(shareText) + '">Partager sur WhatsApp</a>' +
      (mine ? '' : '<button class="btn btn-link" id="report" type="button">Signaler cette annonce</button>') +
      '</div></section>'
    );
    on('#help', 'click', async function () {
      var c = await db.rpc('start_conversation', { p_post_id: p.id });
      if (c.error) return showError('Impossible d\'ouvrir la conversation.');
      location.hash = '#/conversation/' + c.data;
    });
    on('#resolve', 'click', async function () {
      var u = await db.from('posts').update({ status: 'resolved' }).eq('id', p.id);
      if (u.error) return showError('Impossible de modifier l\'annonce.');
      viewPost(p.id);
    });
    on('#delete', 'click', async function () {
      var btn = $('#delete');
      if (btn.dataset.confirm !== '1') { btn.dataset.confirm = '1'; btn.textContent = 'Confirmer la suppression'; return; }
      var d = await db.from('posts').delete().eq('id', p.id);
      if (d.error) return showError('Impossible de supprimer l\'annonce.');
      location.hash = '#/';
    });
    on('#report', 'click', async function () {
      var btn = $('#report');
      var s = await db.from('reports').insert({ reporter_id: me.id, post_id: p.id, reason: 'Signalé depuis l\'annonce' });
      btn.textContent = s.error ? 'Le signalement a échoué' : 'Merci, l\'équipe va regarder.';
      btn.disabled = true;
    });
  }

  function viewPublish() {
    setTab('publier');
    render(
      '<section class="screen">' +
      '<h1>Publier une annonce</h1>' +
      '<form id="post-form" class="stack">' +
      '<fieldset><legend>1. Vous…</legend><div class="choice-2">' +
      '<label class="choice"><input type="radio" name="kind" value="need" checked><span>J\'ai besoin</span></label>' +
      '<label class="choice"><input type="radio" name="kind" value="offer"><span>Je propose</span></label>' +
      '</div></fieldset>' +
      '<fieldset><legend>2. Catégorie</legend><div class="choice-2">' +
      CATEGORIES.map(function (c, i) {
        return '<label class="choice small"><input type="radio" name="category" value="' + c[0] + '"' + (i === 1 ? ' checked' : '') + '><span>' + esc(c[1]) + '</span></label>';
      }).join('') + '</div></fieldset>' +
      '<label for="title">3. En quelques mots</label>' +
      '<input id="title" maxlength="120" minlength="3" required placeholder="Ex. : Besoin d\'une échelle samedi">' +
      '<label for="body">Détails (facultatif)</label>' +
      '<textarea id="body" rows="4" maxlength="500" placeholder="Quand, combien de temps, ce qu\'il faut savoir…"></textarea>' +
      '<label for="when">4. Quand ? (facultatif)</label>' +
      '<input id="when" maxlength="80" placeholder="Ex. : du 20 au 27 décembre, flexible, chaque mardi">' +
      '<p class="error" role="alert" hidden></p>' +
      '<button class="btn btn-primary" type="submit">Publier</button>' +
      '<p class="hint center">Visible uniquement par les voisins vérifiés. L\'annonce se ferme d\'elle-même après 30 jours.</p>' +
      '</form></section>'
    );
    on('#post-form', 'submit', async function (e) {
      e.preventDefault();
      var f = e.target;
      var r = await db.from('posts').insert({
        author_id: me.id,
        kind: f.querySelector('[name=kind]:checked').value,
        category: f.querySelector('[name=category]:checked').value,
        title: $('#title').value.trim(),
        body: $('#body').value.trim(),
        when_text: $('#when').value.trim(),
      }).select('id').single();
      if (r.error) return showError('La publication a échoué. Vérifiez le texte et réessayez.');
      location.hash = '#/annonce/' + r.data.id;
    });
  }

  // ---------- messages ----------
  async function viewMessages() {
    setTab('messages');
    var r = await db.from('conversations')
      .select('id, created_at, responder:profiles(first_name), post:posts(title, author_id, author:profiles(first_name))')
      .order('created_at', { ascending: false });
    var convs = r.data || [];
    render(
      '<section class="screen"><h1>Messages</h1>' +
      (convs.length === 0 ? '<p class="empty">Aucune conversation. Répondez à une annonce pour en commencer une.</p>' : '') +
      '<ul class="cards">' +
      convs.map(function (c) {
        var post = c.post || {};
        var other = post.author_id === me.id ? (c.responder || {}).first_name : (post.author || {}).first_name;
        return '<li><a class="card" href="#/conversation/' + esc(c.id) + '">' +
          '<span class="card-title">' + esc(other) + '</span>' +
          '<span class="muted">À propos de : ' + esc(post.title) + '</span></a></li>';
      }).join('') + '</ul></section>'
    );
  }

  async function viewConversation(id) {
    setTab('messages');
    var c = await db.from('conversations')
      .select('id, post_id, responder_id, responder:profiles(first_name), post:posts(title, author_id, author:profiles(first_name))')
      .eq('id', id).maybeSingle();
    if (!c.data) return render('<section class="screen"><a class="back" href="#/messages">Retour</a><p>Conversation introuvable.</p></section>');
    var post = c.data.post || {};
    var other = post.author_id === me.id ? (c.data.responder || {}).first_name : (post.author || {}).first_name;
    var m = await db.from('messages').select('id, sender_id, body, created_at')
      .eq('conversation_id', id).order('created_at', { ascending: true });
    var msgs = m.data || [];
    render(
      '<section class="screen conversation">' +
      '<a class="back" href="#/messages">Retour aux messages</a>' +
      '<h1>' + esc(other) + '</h1>' +
      '<p class="muted"><a href="#/annonce/' + esc(c.data.post_id) + '">' + esc(post.title) + '</a></p>' +
      '<ol class="bubbles">' +
      msgs.map(function (x) {
        return '<li class="bubble ' + (x.sender_id === me.id ? 'mine' : 'theirs') + '">' + esc(x.body) +
          '<span class="time">' + ago(x.created_at) + '</span></li>';
      }).join('') + '</ol>' +
      (msgs.length === 0 ? '<p class="hint">Présentez-vous et proposez un moment pour vous retrouver.</p>' : '') +
      '<form id="msg-form" class="composer">' +
      '<label for="msg" class="sr-only">Votre message</label>' +
      '<textarea id="msg" rows="2" maxlength="1000" required></textarea>' +
      '<button class="btn btn-primary" type="submit">Envoyer</button>' +
      '</form><p class="error" role="alert" hidden></p></section>'
    );
    on('#msg-form', 'submit', async function (e) {
      e.preventDefault();
      var body = $('#msg').value.trim();
      if (!body) return;
      var s = await db.from('messages').insert({ conversation_id: id, sender_id: me.id, body: body });
      if (s.error) return showError('Le message n\'est pas parti. Réessayez.');
      viewConversation(id);
    });
  }

  // ---------- profil et admin ----------
  function viewProfile() {
    setTab('profil');
    render(
      '<section class="screen stack">' +
      '<h1>Mon profil</h1>' +
      '<div class="person"><span class="avatar avatar-lg" aria-hidden="true">' + initial(me.profile.first_name) + '</span>' +
      '<span><strong>' + esc(me.profile.first_name) + '</strong><br><span class="muted">' + esc(me.profile.street) + '</span></span></div>' +
      '<p class="muted">' + esc(me.email) + '</p>' +
      (me.membership && me.membership.is_admin ? '<a class="btn btn-secondary" href="#/admin">Espace admin</a>' : '') +
      '<div id="digest-box" class="stack" hidden>' +
      '<label class="check"><input type="checkbox" id="digest"> <span>Recevoir chaque soir un e-mail avec les nouvelles annonces</span></label>' +
      '<p class="hint" id="digest-status" role="status">Un e-mail vous prévient toujours quand un voisin vous écrit.</p>' +
      '</div>' +
      '<a class="btn btn-secondary" href="confidentialite.html">Confidentialité et suppression du compte</a>' +
      '<button class="btn btn-link" id="logout" type="button">Se déconnecter</button>' +
      '</section>'
    );
    on('#logout', 'click', logout);
    loadDigestPref();
  }

  // Résumé quotidien : activé tant que la personne ne l'a pas coupé.
  async function loadDigestPref() {
    var r = await db.from('email_prefs').select('daily_digest').eq('user_id', me.id).maybeSingle();
    var input = $('#digest');
    if (r.error || !input) return; // alertes pas encore installées, ou page quittée
    input.checked = r.data ? r.data.daily_digest : true;
    $('#digest-box').hidden = false;
    input.addEventListener('change', async function () {
      var wanted = input.checked;
      var status = $('#digest-status');
      input.disabled = true;
      var u = await db.from('email_prefs').upsert({ user_id: me.id, daily_digest: wanted });
      input.disabled = false;
      if (u.error) input.checked = !wanted;
      status.textContent = u.error ? "Le réglage n'a pas été enregistré. Réessayez."
        : wanted ? 'Résumé du soir activé.' : 'Résumé du soir désactivé. Un e-mail vous prévient toujours quand un voisin vous écrit.';
    });
  }

  async function viewAdmin() {
    setTab('profil');
    if (!me.membership || !me.membership.is_admin) { location.hash = '#/'; return; }
    var pend = await db.rpc('pending_members');
    var reps = await db.from('reports').select('id, reason, created_at, post_id, post:posts(title, status)').order('created_at', { ascending: false }).limit(50);
    var people = pend.data || [];
    var reports = reps.data || [];
    render(
      '<section class="screen stack">' +
      '<a class="back" href="#/profil">Retour</a>' +
      '<h1>Espace admin</h1>' +
      '<h2>Inscriptions en attente (' + people.length + ')</h2>' +
      (people.length === 0 ? '<p class="muted">Personne en attente.</p>' : '') +
      '<ul class="cards">' +
      people.map(function (u) {
        return '<li class="card"><span class="card-title">' + esc(u.first_name) + '</span>' +
          '<span>' + esc(u.full_address) + '</span>' +
          '<span class="muted">Inscrit ' + ago(u.created_at) + (u.code_issued ? ' · code déjà généré' : '') + '</span>' +
          '<button class="btn btn-secondary" type="button" data-issue="' + esc(u.user_id) + '">' + (u.code_issued ? 'Générer un nouveau code' : 'Générer le code') + '</button>' +
          '<output class="code" data-code-for="' + esc(u.user_id) + '"></output></li>';
      }).join('') + '</ul>' +
      '<h2>Signalements (' + reports.length + ')</h2>' +
      '<ul class="cards">' +
      reports.map(function (x) {
        var post = x.post || {};
        return '<li class="card"><a href="#/annonce/' + esc(x.post_id) + '">' + esc(post.title || 'Annonce supprimée') + '</a>' +
          '<span class="muted">' + esc(x.reason) + ' · ' + ago(x.created_at) + '</span>' +
          (post.status && post.status !== 'hidden' ? '<button class="btn btn-secondary" type="button" data-hide="' + esc(x.post_id) + '">Masquer l\'annonce</button>' : '') +
          '</li>';
      }).join('') + '</ul></section>'
    );
    Array.prototype.forEach.call(app.querySelectorAll('[data-issue]'), function (b) {
      b.addEventListener('click', async function () {
        var r = await db.rpc('issue_code', { p_user_id: b.dataset.issue });
        var out = app.querySelector('[data-code-for="' + b.dataset.issue + '"]');
        out.textContent = r.error ? 'Erreur' : 'Code à écrire sur la carte : ' + r.data;
      });
    });
    Array.prototype.forEach.call(app.querySelectorAll('[data-hide]'), function (b) {
      b.addEventListener('click', async function () {
        await db.from('posts').update({ status: 'hidden' }).eq('id', b.dataset.hide);
        viewAdmin();
      });
    });
  }

  async function logout() {
    await db.auth.signOut();
    me = null;
    location.hash = '#/';
    viewWelcome();
  }

  // ---------- routeur ----------
  async function route() {
    await loadMe();
    if (!me) return viewWelcome();
    if (!me.profile) return viewRegister();
    if (!me.membership || !me.membership.verified) return viewPending();
    var h = location.hash.replace(/^#/, '') || '/';
    var parts = h.split('/').filter(Boolean);
    if (parts[0] === 'annonce' && parts[1]) return viewPost(parts[1]);
    if (parts[0] === 'publier') return viewPublish();
    if (parts[0] === 'messages') return viewMessages();
    if (parts[0] === 'conversation' && parts[1]) return viewConversation(parts[1]);
    if (parts[0] === 'profil') return viewProfile();
    if (parts[0] === 'admin') return viewAdmin();
    return viewBoard();
  }

  window.addEventListener('hashchange', route);
  db.auth.onAuthStateChange(function (evt) {
    if (evt === 'SIGNED_IN' || evt === 'SIGNED_OUT') route();
  });
  route();
})();

// Configuration publique du site.
// La clé "anon public" de Supabase est faite pour être publique : la sécurité
// repose sur les règles d'accès (RLS) définies dans supabase/schema.sql.
// Ne mettez JAMAIS la clé "service_role" ici.
window.ENTRAIDE_CONFIG = {
  supabaseUrl: 'https://VOTRE-PROJET.supabase.co',
  supabaseAnonKey: 'VOTRE-CLE-ANON-PUBLIQUE',
  neighborhoodName: '[NOM DU QUARTIER]',
};

// Configuration publique du site.
// La clé publique (publishable) de Supabase est faite pour être publique : la sécurité
// repose sur les règles d'accès (RLS) définies dans supabase/schema.sql.
// Ne mettez JAMAIS la clé "service_role" ici.
window.ENTRAIDE_CONFIG = {
  supabaseUrl: 'https://hoabzomqsusrwlcigfao.supabase.co',
  supabaseAnonKey: 'sb_publishable_4IBdmhVf2iqmbchJT0fFoQ_nPI5Pa3G',
  // Nom affiché (« Entraide … »). Si le projet s'étend aux rues voisines,
  // il suffit de changer ce nom : rien d'autre ne dépend de la rue.
  neighborhoodName: 'Monseigneur Daguzan',
};

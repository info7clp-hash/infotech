// Configuração do Supabase.
//
// SUPABASE_ANON_KEY: chave PÚBLICA do projeto (Supabase > Project Settings > API Keys,
// a "anon public" ou a "publishable", que começa com sb_publishable_).
// Ela pode ficar visível no GitHub: quem protege os dados é o login
// e as regras de segurança criadas pelo arquivo supabase/schema.sql.
//
// NUNCA coloque aqui a chave "service_role" ou "secret" (sb_secret_...).
window.APP_CONFIG = {
  SUPABASE_URL: 'https://xnrcoihvsfcgxuqzytfw.supabase.co',
  SUPABASE_ANON_KEY: 'sb_publishable_Cle0pENlqw4fRHiD86LKxQ_jcCzXPmd'
};

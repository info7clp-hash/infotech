-- =====================================================================
--  Controle Financeiro Info7 — estrutura do banco no Supabase
--  Cole este arquivo inteiro no Supabase: SQL Editor > New query > Run.
--  Pode ser executado mais de uma vez sem perder dados.
-- =====================================================================

-- Tabela de lançamentos (entradas e saídas)
create table if not exists public.lancamentos (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null default auth.uid() references auth.users(id) on delete cascade,
  tipo          text not null check (tipo in ('in', 'out')),       -- in = entrada, out = saída
  data          date not null,
  descricao     text not null check (char_length(descricao) between 1 and 90),
  valor         numeric(12,2) not null check (valor > 0),
  pago          boolean not null default false,                    -- pago / recebido
  criado_em     timestamptz not null default now(),
  atualizado_em timestamptz not null default now()
);

create index if not exists lancamentos_user_data_idx on public.lancamentos (user_id, data);

-- Atualiza "atualizado_em" automaticamente
create or replace function public.lancamentos_set_atualizado_em()
returns trigger language plpgsql set search_path = public as $$
begin
  new.atualizado_em := now();
  return new;
end $$;

drop trigger if exists lancamentos_atualizado_em on public.lancamentos;
create trigger lancamentos_atualizado_em
  before update on public.lancamentos
  for each row execute function public.lancamentos_set_atualizado_em();

-- ---------------------------------------------------------------------
-- Segurança: cada usuário só enxerga e altera os PRÓPRIOS lançamentos.
-- Sem isto, qualquer pessoa com a chave pública poderia ler os dados.
-- ---------------------------------------------------------------------
alter table public.lancamentos enable row level security;

revoke all on public.lancamentos from anon;
grant select, insert, update, delete on public.lancamentos to authenticated;

drop policy if exists "lancamentos: ver os próprios"      on public.lancamentos;
drop policy if exists "lancamentos: criar os próprios"    on public.lancamentos;
drop policy if exists "lancamentos: alterar os próprios"  on public.lancamentos;
drop policy if exists "lancamentos: excluir os próprios"  on public.lancamentos;

create policy "lancamentos: ver os próprios" on public.lancamentos
  for select to authenticated using ((select auth.uid()) = user_id);

create policy "lancamentos: criar os próprios" on public.lancamentos
  for insert to authenticated with check ((select auth.uid()) = user_id);

create policy "lancamentos: alterar os próprios" on public.lancamentos
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create policy "lancamentos: excluir os próprios" on public.lancamentos
  for delete to authenticated using ((select auth.uid()) = user_id);

-- ---------------------------------------------------------------------
-- Importar backup: substitui todos os lançamentos do usuário de uma vez
-- (tudo ou nada — se algo falhar, nada é apagado).
-- Recebe a lista no formato do backup do app antigo:
--   [{ "type": "in", "date": "2026-08-01", "description": "...", "amount": 100, "paid": true }, ...]
-- ---------------------------------------------------------------------
create or replace function public.substituir_lancamentos(itens jsonb)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  total integer;
begin
  if auth.uid() is null then
    raise exception 'É preciso estar conectado.';
  end if;
  if jsonb_typeof(itens) <> 'array' then
    raise exception 'O backup precisa ser uma lista de lançamentos.';
  end if;

  delete from public.lancamentos where user_id = auth.uid();

  insert into public.lancamentos (tipo, data, descricao, valor, pago)
  select x->>'type',
         (x->>'date')::date,
         left(trim(x->>'description'), 90),
         round((x->>'amount')::numeric, 2),
         coalesce((x->>'paid')::boolean, false)
    from jsonb_array_elements(itens) as x;

  get diagnostics total = row_count;
  return total;
end $$;

revoke all on function public.substituir_lancamentos(jsonb) from public, anon;
grant execute on function public.substituir_lancamentos(jsonb) to authenticated;

-- ---------------------------------------------------------------------
-- Tempo real: celular e computador se atualizam sozinhos.
-- ---------------------------------------------------------------------
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
     where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'lancamentos'
  ) then
    alter publication supabase_realtime add table public.lancamentos;
  end if;
end $$;

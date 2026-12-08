# Controle Financeiro — Info7

Controle de entradas, saídas e saldo mensal, com os dados salvos no **Supabase**.
Tudo roda no navegador, sem instalação e sem build: HTML, CSS e JavaScript puro.
O mesmo visual da versão local (v21), agora com login e sincronização entre computador e celular.

## Arquivos

| Arquivo | O que é |
|---|---|
| `index.html` | A tela do app |
| `styles.css` | O visual (mesmo da versão local v21, mais a tela de login) |
| `app.js` | A lógica: login, lançamentos, relatórios, backup |
| `config.js` | Endereço e chave **pública** do Supabase |
| `supabase/schema.sql` | Cria a tabela e as regras de segurança no Supabase |
| `assets/` | Logos e ícones |

## Configuração (uma vez só)

### 1. Preparar o banco
No painel do Supabase: **SQL Editor → New query**, cole todo o conteúdo de `supabase/schema.sql` e clique em **Run**.

Isso cria a tabela `lancamentos` com *Row Level Security*: cada usuário só vê e altera os próprios lançamentos.

### 2. Colar a chave pública
No Supabase: **Project Settings → API Keys**, copie a chave **anon public** (ou a **publishable**, `sb_publishable_...`)
e cole em `config.js`, no campo `SUPABASE_ANON_KEY`.

> Essa chave é pública por natureza e pode ficar no GitHub: quem protege os dados é o login e as regras do `schema.sql`.
> **Nunca** coloque a chave `service_role` / `secret` neste projeto.

### 3. Endereços de retorno do login
No Supabase: **Authentication → URL Configuration**:
- **Site URL**: `https://info7clp-hash.github.io/infotech/`
- **Redirect URLs**: adicione `https://info7clp-hash.github.io/infotech/**` (e `http://localhost:8080/**` se for testar no computador)

Isso faz os links de confirmação de e-mail e de "esqueci minha senha" voltarem para o app.

### 4. Contas: cada pessoa com as próprias finanças
Qualquer pessoa pode abrir o app e clicar em **Criar minha conta**. Cada conta tem suas finanças **totalmente separadas**:
todos os lançamentos ficam na mesma tabela, mas cada linha guarda o dono (`user_id`) e as regras de segurança
(Row Level Security) do `schema.sql` só deixam cada usuário ver, criar, alterar, excluir e importar os **próprios** lançamentos.
Nem quem tem a chave pública consegue ler os dados de outra pessoa.

- A conta é confirmada por e-mail antes do primeiro acesso.
- O envio de e-mails padrão do Supabase tem limite baixo (poucos por hora). Se muita gente for se cadastrar,
  configure um SMTP próprio em **Authentication → Emails → SMTP Settings**.
- Para impedir novos cadastros no futuro: **Authentication → Sign In / Providers → Allow new users to sign up** (desligado).
- Excluir um usuário em **Authentication → Users** apaga também todos os lançamentos dele.

### 5. Publicar no GitHub Pages
No GitHub: **Settings → Pages → Build and deployment → Source: Deploy from a branch → Branch: `main` / `(root)`**.
Em 1–2 minutos o app fica em `https://info7clp-hash.github.io/infotech/`.

No celular, abra esse endereço e use **Adicionar à tela inicial** para ter um ícone de app.

## Trazer os dados da versão local
1. Abra o arquivo antigo (`controle_financeiro_local_v21...html`) no mesmo navegador de sempre e clique em **Exportar backup**.
2. No app novo, entre com sua conta e clique em **Importar backup**, escolhendo o arquivo `.json` exportado.

A importação **substitui** todos os lançamentos da conta pelos do arquivo (tudo ou nada: se der erro, nada é apagado).

## Rodar no computador (opcional)
```powershell
python -m http.server 8080
```
e abra `http://localhost:8080`.

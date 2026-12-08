'use strict';
/* Controle Financeiro — versão online (Supabase)
   Mesma tela e mesmas regras da versão local v21; os dados ficam na tabela
   public.lancamentos e cada usuário só acessa os próprios lançamentos. */

const names = ['JANEIRO','FEVEREIRO','MARÇO','ABRIL','MAIO','JUNHO','JULHO','AGOSTO','SETEMBRO','OUTUBRO','NOVEMBRO','DEZEMBRO'];
const $ = id => document.getElementById(id);
const money = n => new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(n || 0);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const dialog = $('dialog');

const COLS = 'id,tipo,data,descricao,valor,pago';
const fromRow = r => ({ id: r.id, type: r.tipo, date: r.data, description: r.descricao, amount: Number(r.valor), paid: !!r.pago });
const toRow = t => ({ tipo: t.type, data: t.date, descricao: t.description, valor: t.amount, pago: !!t.paid });

let sb = null;              // cliente Supabase
let session = null;         // sessão do usuário conectado
let transactions = [];      // lançamentos do ano carregado
let loadedYear = null;
let selectedMonth = null;
let channel = null;         // canal de tempo real
let loadSeq = 0;
let lastLoadAt = 0;
let recovering = false;     // fluxo "esqueci minha senha"

const currentYear = () => Number($('year').value) || new Date().getFullYear();
const inLoadedYear = t => Number(String(t.date).slice(0, 4)) === loadedYear;
const today = () => new Date().toISOString().slice(0, 10);
const appUrl = () => location.origin + location.pathname;

/* ---------------- Mensagens ---------------- */
function setStatus(kind, text) {
  $('connectionStatus').className = 'status' + (kind ? ' ' + kind : '');
  $('statusText').textContent = text;
}
const setOk = () => setStatus('', 'Conectado · dados salvos na nuvem');

let toastTimer;
function toast(msg, isError) {
  const t = $('toast');
  t.textContent = msg;
  t.className = 'show' + (isError ? ' error' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.className = ''; }, isError ? 5000 : 2200);
}

/* Carregamento com o logo girando. Aceita chamadas aninhadas; ao terminar espera
   um instante antes de sumir, para não piscar quando uma ação emenda na outra. */
let loadingCount = 0, loaderHideTimer;
function startLoading(text) {
  loadingCount++;
  clearTimeout(loaderHideTimer);
  $('loaderText').textContent = text || 'Carregando…';
  const l = $('loader');
  if (!l.open) l.showModal();
}
function stopLoading() {
  loadingCount = Math.max(0, loadingCount - 1);
  if (loadingCount) return;
  clearTimeout(loaderHideTimer);
  loaderHideTimer = setTimeout(() => { if (!loadingCount && $('loader').open) $('loader').close(); }, 150);
}
async function withLoading(text, fn) {
  startLoading(text);
  try { return await fn(); } finally { stopLoading(); }
}
$('loader').addEventListener('cancel', e => e.preventDefault()); // Esc não fecha

function friendlyError(err) {
  const m = String((err && err.message) || err || 'erro desconhecido');
  if (/Failed to fetch|NetworkError|Load failed|fetch failed/i.test(m)) return 'sem conexão com a internet';
  if (/lancamentos|substituir_lancamentos/i.test(m) && /does not exist|Could not find|schema cache/i.test(m)) return 'o banco ainda não foi preparado (rode o arquivo supabase/schema.sql)';
  if (/JWT expired|invalid JWT/i.test(m)) return 'sessão expirada, entre novamente';
  if (/row-level security|permission denied/i.test(m)) return 'permissão negada';
  return m;
}

function friendlyAuthError(err) {
  const m = String((err && err.message) || '');
  const code = (err && err.code) || '';
  if (code === 'invalid_credentials' || /Invalid login credentials/i.test(m)) return 'E-mail ou senha incorretos.';
  if (code === 'email_not_confirmed' || /Email not confirmed/i.test(m)) return 'Seu e-mail ainda não foi confirmado. Abra o link que enviamos para você.';
  if (code === 'signup_disabled' || /Signups not allowed/i.test(m)) return 'Novos cadastros estão desativados neste app.';
  if (code === 'user_already_exists' || code === 'email_exists' || /already registered/i.test(m)) return 'E-mail já usado. Já existe uma conta com este e-mail: entre com sua senha ou use "Esqueci minha senha".';
  if (code === 'weak_password' || /Password should/i.test(m)) return 'Senha fraca: use pelo menos 6 caracteres.';
  if (code === 'same_password') return 'A nova senha precisa ser diferente da anterior.';
  if (code === 'over_email_send_rate_limit' || /rate limit/i.test(m)) return 'Muitas tentativas. Aguarde alguns minutos e tente de novo.';
  return 'Não foi possível concluir: ' + friendlyError(err);
}

/* ---------------- Tema (igual à versão local) ---------------- */
function applyTheme(theme) {
  const dark = theme === 'dark';
  document.body.classList.toggle('dark-theme', dark);
  const btn = $('themeToggle');
  if (btn) btn.textContent = dark ? '☀️ Tema claro' : '🌙 Tema escuro';
}
function toggleTheme() {
  const next = document.body.classList.contains('dark-theme') ? 'light' : 'dark';
  try { localStorage.setItem('controleFinanceiroTema', next); } catch (e) { /* sem armazenamento */ }
  applyTheme(next);
}

/* ---------------- Configuração ---------------- */
function jwtRole(key) {
  try {
    const part = key.split('.')[1];
    if (!part) return null;
    return JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))).role || null;
  } catch (e) { return null; }
}
function configProblem() {
  const c = window.APP_CONFIG || {};
  if (!window.supabase || !window.supabase.createClient) return 'Não foi possível carregar a biblioteca do Supabase. Verifique sua conexão com a internet e recarregue a página.';
  if (!c.SUPABASE_URL) return 'SUPABASE_URL está vazio em config.js.';
  const key = String(c.SUPABASE_ANON_KEY || '');
  if (!key || key.startsWith('COLE_AQUI')) return 'A chave pública ainda não foi colada em config.js.';
  if (key.startsWith('sb_secret_') || jwtRole(key) === 'service_role') {
    return 'ATENÇÃO: a chave em config.js é a chave SECRETA. Troque pela chave pública (anon/publishable) e, no Supabase, gere uma nova chave secreta, porque esta ficou exposta.';
  }
  return null;
}

/* ---------------- Tela de acesso ---------------- */
let authMode = 'login';
const AUTH_MODES = {
  login:   { title: 'Entrar', hint: 'Use seu e-mail e senha para ver suas finanças.', submit: 'Entrar', email: true, pass: true, passLabel: 'Senha', ac: 'current-password', sw: 'Criar minha conta', forgot: true },
  signup:  { title: 'Criar conta', hint: 'Cadastre o e-mail e a senha que você vai usar para entrar.', submit: 'Criar conta', email: true, pass: true, passLabel: 'Senha (mínimo 6 caracteres)', ac: 'new-password', sw: 'Já tenho conta', forgot: false },
  forgot:  { title: 'Recuperar senha', hint: 'Enviaremos um link para você criar uma nova senha.', submit: 'Enviar link', email: true, pass: false, sw: 'Voltar para o login', forgot: false },
  newpass: { title: 'Nova senha', hint: 'Digite a nova senha da sua conta.', submit: 'Salvar nova senha', email: false, pass: true, passLabel: 'Nova senha (mínimo 6 caracteres)', ac: 'new-password', sw: null, forgot: false }
};

function authMsg(text, kind) {
  const el = $('authMsg');
  el.textContent = text || '';
  el.className = 'auth-msg' + (text ? ' show ' + (kind || 'error') : '');
}

function setAuthMode(mode) {
  authMode = mode;
  const m = AUTH_MODES[mode];
  $('authLoading').hidden = true;
  $('authConfig').hidden = true;
  $('authForm').hidden = false;
  $('authTitle').textContent = m.title;
  $('authHint').textContent = m.hint;
  $('authSubmit').textContent = m.submit;
  const email = $('authEmail'), pass = $('authPassword');
  email.closest('.field').hidden = !m.email;
  email.required = m.email;
  $('authPassField').hidden = !m.pass;
  pass.required = m.pass;
  pass.value = '';
  setPasswordVisible(false);
  if (m.pass) { $('authPassLabel').textContent = m.passLabel; pass.autocomplete = m.ac; }
  $('authSwitch').hidden = !m.sw;
  if (m.sw) $('authSwitch').textContent = m.sw;
  $('authForgot').hidden = !m.forgot;
  authMsg('');
}

function showConfigProblem(text) {
  document.body.classList.add('logged-out');
  $('authLoading').hidden = true;
  $('authForm').hidden = true;
  $('authConfig').hidden = false;
  $('authConfigDetail').textContent = text;
}

function setPasswordVisible(show) {
  const eye = $('authPassEye');
  $('authPassword').type = show ? 'text' : 'password';
  eye.setAttribute('aria-pressed', String(show));
  eye.title = show ? 'Esconder senha' : 'Mostrar senha';
  eye.setAttribute('aria-label', eye.title);
}
$('authPassEye').addEventListener('click', () => {
  const input = $('authPassword');
  setPasswordVisible(input.type === 'password');
  input.focus();
});

$('authSwitch').addEventListener('click',() => setAuthMode(authMode === 'login' ? 'signup' : 'login'));
$('authForgot').addEventListener('click', () => setAuthMode('forgot'));

$('authForm').addEventListener('submit', async e => {
  e.preventDefault();
  authMsg('');
  const email = $('authEmail').value.trim();
  const password = $('authPassword').value;
  const btn = $('authSubmit');
  btn.disabled = true;
  startLoading({ login: 'Entrando…', signup: 'Criando conta…', forgot: 'Enviando link…', newpass: 'Salvando senha…' }[authMode]);
  try {
    if (authMode === 'login') {
      const { error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error;
    } else if (authMode === 'signup') {
      const { data, error } = await sb.auth.signUp({ email, password, options: { emailRedirectTo: appUrl() } });
      if (error) throw error;
      // E-mail já cadastrado: por segurança o Supabase não devolve erro, mas a
      // resposta vem sem nenhuma identidade e nenhuma conta nova é criada.
      if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
        setAuthMode('login');
        $('authEmail').value = email;
        authMsg('E-mail já usado. Já existe uma conta com este e-mail: entre com sua senha ou use "Esqueci minha senha".', 'error');
        return;
      }
      if (!data.session) {
        setAuthMode('login');
        $('authEmail').value = email;
        authMsg('Conta criada! Abra o link de confirmação que enviamos para ' + email + ' e depois entre aqui.', 'ok');
      }
    } else if (authMode === 'forgot') {
      const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: appUrl() });
      if (error) throw error;
      authMsg('Se este e-mail estiver cadastrado, você vai receber um link para criar uma nova senha.', 'ok');
    } else if (authMode === 'newpass') {
      const { error } = await sb.auth.updateUser({ password });
      if (error) throw error;
      recovering = false;
      toast('Senha alterada!');
      enterApp();
    }
  } catch (err) {
    authMsg(friendlyAuthError(err), 'error');
  } finally {
    btn.disabled = false;
    stopLoading();
  }
});

/* ---------------- Sessão ---------------- */
function enterApp() {
  document.body.classList.remove('logged-out');
  $('statusWho').textContent = (session && session.user && session.user.email) || '';
  $('menuUser').textContent = $('statusWho').textContent;
  subscribeRealtime();
  loadYear();
}

function leaveApp() {
  unsubscribeRealtime();
  transactions = [];
  loadedYear = null;
  selectedMonth = null;
  document.body.classList.remove('month-view');
  setMenu(false);
  if (dialog.open) dialog.close();
  render();
  document.body.classList.add('logged-out');
  setAuthMode('login');
}

async function logout() {
  await withLoading('Saindo…', async () => {
    const { error } = await sb.auth.signOut();
    if (error) await sb.auth.signOut({ scope: 'local' });
  });
}

/* ---------------- Banco de dados ---------------- */
async function fetchAll(buildQuery) {
  const size = 1000;
  let from = 0, all = [];
  for (;;) {
    const { data, error } = await buildQuery().range(from, from + size - 1);
    if (error) throw error;
    all = all.concat(data || []);
    if (!data || data.length < size) return all;
    from += size;
  }
}

async function loadYear(silent) {
  if (!session) return;
  const year = currentYear();
  const seq = ++loadSeq;
  if (!silent) {
    setStatus('loading', 'Carregando lançamentos de ' + year + '…');
    startLoading('Carregando ' + year + '…');
  }
  try {
    const rows = await fetchAll(() => sb.from('lancamentos').select(COLS)
      .gte('data', year + '-01-01').lte('data', year + '-12-31')
      .order('data').order('id'));
    if (seq !== loadSeq) return; // o ano mudou no meio do carregamento
    transactions = rows.map(fromRow);
    loadedYear = year;
    lastLoadAt = Date.now();
    render();
    setOk();
  } catch (err) {
    if (seq !== loadSeq) return;
    setStatus('error', 'Erro ao carregar: ' + friendlyError(err));
  } finally {
    if (!silent) stopLoading();
  }
}

function upsertLocal(t) {
  const i = transactions.findIndex(x => x.id === t.id);
  if (!inLoadedYear(t)) { if (i >= 0) transactions.splice(i, 1); return; }
  if (i >= 0) transactions[i] = t; else transactions.push(t);
}
function removeLocal(id) { transactions = transactions.filter(x => x.id !== id); }

let renderTimer;
function scheduleRender() { clearTimeout(renderTimer); renderTimer = setTimeout(render, 60); }

function subscribeRealtime() {
  unsubscribeRealtime();
  if (!session) return;
  channel = sb.channel('lancamentos-' + session.user.id)
    .on('postgres_changes',
      { event: '*', schema: 'public', table: 'lancamentos', filter: 'user_id=eq.' + session.user.id },
      p => {
        if (loadedYear === null) return;
        if (p.eventType === 'DELETE') removeLocal(p.old && p.old.id);
        else if (p.new) upsertLocal(fromRow(p.new));
        scheduleRender();
      })
    .subscribe();
}
function unsubscribeRealtime() {
  if (channel) { sb.removeChannel(channel); channel = null; }
}

// Ao voltar para a aba/app, confere se há novidades (caso o tempo real tenha caído).
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && session && Date.now() - lastLoadAt > 30000) loadYear(true);
});

/* ---------------- Lançamentos ---------------- */
function lastDayOf(year, month0) { return new Date(year, month0 + 1, 0).getDate(); }
function defaultDate(month) {
  const now = new Date();
  const y = currentYear();
  const m = month ?? now.getMonth();
  const d = Math.min(now.getDate(), lastDayOf(y, m));
  return y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}
function nextMonthDate(dateString) {
  const [year, month, day] = dateString.split('-').map(Number);
  const nextMonth = month === 12 ? 1 : month + 1;
  const nextYear = month === 12 ? year + 1 : year;
  const lastDay = new Date(nextYear, nextMonth, 0).getDate();
  return nextYear + '-' + String(nextMonth).padStart(2, '0') + '-' + String(Math.min(day, lastDay)).padStart(2, '0');
}

function openDialog(id, month, type) {
  const t = transactions.find(x => x.id === id);
  $('txId').value = (t && t.id) || '';
  $('type').value = (t && t.type) || type || 'in';
  $('date').value = (t && t.date) || defaultDate(month);
  $('description').value = (t && t.description) || '';
  $('amount').value = t ? t.amount : '';
  $('modalTitle').textContent = t ? 'Editar lançamento' : 'Novo lançamento';
  $('repeatNextMonth').checked = false;
  $('repeatOption').style.display = t ? 'none' : 'flex';
  dialog.showModal();
}

async function saveTx(e) {
  e.preventDefault();
  const id = $('txId').value;
  const amount = Math.round(Number($('amount').value) * 100) / 100;
  const item = { type: $('type').value, date: $('date').value, description: $('description').value.trim(), amount };
  if (!item.description) { toast('Preencha a descrição.', true); return; }
  if (!(amount > 0)) { toast('Informe um valor maior que zero.', true); return; }
  const btn = $('saveBtn');
  btn.disabled = true;
  startLoading('Salvando…');
  try {
    if (id) {
      const { data, error } = await sb.from('lancamentos')
        .update({ tipo: item.type, data: item.date, descricao: item.description, valor: item.amount })
        .eq('id', id).select(COLS).single();
      if (error) throw error;
      upsertLocal(fromRow(data));
    } else {
      const rows = [toRow(item)];
      if ($('repeatNextMonth').checked) rows.push(toRow({ ...item, date: nextMonthDate(item.date) }));
      const { data, error } = await sb.from('lancamentos').insert(rows).select(COLS);
      if (error) throw error;
      data.map(fromRow).forEach(upsertLocal);
    }
    dialog.close();
    render();
    toast(id ? 'Lançamento atualizado' : 'Lançamento salvo');
  } catch (err) {
    toast('Não foi possível salvar: ' + friendlyError(err), true);
  } finally {
    btn.disabled = false;
    stopLoading();
  }
}

async function togglePaid(id) {
  const t = transactions.find(x => x.id === id);
  if (!t) return;
  t.paid = !t.paid;
  render();
  const { error } = await sb.from('lancamentos').update({ pago: t.paid }).eq('id', id);
  if (error) {
    t.paid = !t.paid;
    render();
    toast('Não foi possível atualizar: ' + friendlyError(error), true);
  }
}

async function removeTx(id) {
  if (!confirm('Excluir este lançamento?')) return;
  const { error } = await withLoading('Excluindo…', () => sb.from('lancamentos').delete().eq('id', id));
  if (error) { toast('Não foi possível excluir: ' + friendlyError(error), true); return; }
  removeLocal(id);
  render();
  toast('Lançamento excluído');
}

/* ---------------- Navegação ---------------- */
// Menu do topo no celular (☰)
function setMenu(open) {
  document.body.classList.toggle('menu-open', open);
  $('menuToggle').setAttribute('aria-expanded', String(open));
  $('menuToggle').setAttribute('aria-label', open ? 'Fechar menu' : 'Abrir menu');
}
function toggleMenu() { setMenu(!document.body.classList.contains('menu-open')); }
document.addEventListener('click', e => {
  if (!document.body.classList.contains('menu-open')) return;
  if (e.target.closest('#menuToggle')) return;
  if (!e.target.closest('#headerActions') || e.target.closest('button')) setMenu(false);
});
document.addEventListener('keydown', e => { if (e.key === 'Escape') setMenu(false); });

function stepYear(delta) {
  $('year').value = currentYear() + delta;
  loadYear();
}

function openMonthView(month) { selectedMonth = month; document.body.classList.add('month-view'); render(); window.scrollTo(0, 0); }
function closeMonthView() { selectedMonth = null; document.body.classList.remove('month-view'); render(); window.scrollTo(0, 0); }
function showView(view) {
  if (document.body.classList.contains('month-view')) closeMonthView();
  ['months', 'dashboard', 'reports'].forEach(v => {
    const cap = v[0].toUpperCase() + v.slice(1);
    $('view' + cap).hidden = v !== view;
    $('tab' + cap).classList.toggle('active', v === view);
  });
  render();
}

/* ---------------- Tela (mesma montagem da versão local v21) ---------------- */
function render() {
  const year = currentYear();
  const yearItems = transactions.filter(t => Number(t.date.slice(0, 4)) === year);
  const sum = (arr, type) => arr.filter(t => t.type === type).reduce((s, t) => s + Number(t.amount || 0), 0);
  const yi = sum(yearItems, 'in'), yo = sum(yearItems, 'out'), yearBalance = yi - yo;
  $('yearIn').textContent = money(yi);
  $('yearOut').textContent = money(yo);
  const bal = $('yearBalance'); bal.textContent = money(yearBalance); bal.className = yearBalance < 0 ? 'negative' : 'positive';
  $('dashIn').textContent = money(yi);
  $('dashOut').textContent = money(yo);
  const db = $('dashBalance'); db.textContent = money(yearBalance); db.className = yearBalance < 0 ? 'negative' : 'positive';

  const monthly = names.map((name, m) => {
    const list = yearItems.filter(t => Number(t.date.slice(5, 7)) === m + 1);
    return { name, ins: sum(list, 'in'), outs: sum(list, 'out'), list };
  });
  const maxVal = Math.max(1, ...monthly.flatMap(x => [x.ins, x.outs]));
  $('monthlyChart').innerHTML = monthly.map(x => `<div class="chart-month"><div class="bars"><div class="bar in" title="Entradas: ${money(x.ins)}" style="height:${Math.max(x.ins ? 2 : 0, x.ins / maxVal * 100)}%"></div><div class="bar out" title="Saídas: ${money(x.outs)}" style="height:${Math.max(x.outs ? 2 : 0, x.outs / maxVal * 100)}%"></div></div><small>${x.name.slice(0, 3)}</small></div>`).join('');
  $('reportBody').innerHTML = monthly.map(x => `<tr><td title="${x.name}">${x.name.slice(0, 3)}</td><td class="green">${money(x.ins)}</td><td class="red">${money(x.outs)}</td><td class="${x.ins - x.outs < 0 ? 'red' : 'green'}">${money(x.ins - x.outs)}</td></tr>`).join('');
  $('reportFoot').innerHTML = `<tr><td>TOTAL ${year}</td><td>${money(yi)}</td><td>${money(yo)}</td><td>${money(yearBalance)}</td></tr>`;

  const recent = [...yearItems].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30);
  $('recentBody').innerHTML = recent.length ? recent.map(t => `<tr class="${t.paid ? 'recent-paid' : 'recent-pending'}"><td>${t.date.slice(8, 10)}/${t.date.slice(5, 7)}/${t.date.slice(0, 4)}</td><td>${esc(t.description)}</td><td>${t.type === 'in' ? 'Entrada' : 'Saída'}</td><td><span class="recent-status ${t.paid ? 'is-paid' : 'is-pending'}">${t.paid ? (t.type === 'in' ? 'RECEBIDO' : 'PAGA') : 'PENDENTE'}</span></td><td class="${t.type === 'in' ? 'green' : 'red'}">${money(t.amount)}</td></tr>`).join('') : '<tr><td colspan="5">Nenhum lançamento neste ano.</td></tr>';

  $('months').innerHTML = monthly.map((x, m) => {
    if (selectedMonth !== null && m !== selectedMonth) return '';
    const list = x.list.sort((a, b) => a.date.localeCompare(b.date));
    const ins = list.filter(t => t.type === 'in'), outs = list.filter(t => t.type === 'out');
    const ti = x.ins, to = x.outs, b = ti - to;
    if (selectedMonth === null) {
      return `<section class="month month-compact" role="button" tabindex="0" onclick="openMonthView(${m})" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openMonthView(${m})}" title="Clique para ver os lançamentos de ${x.name}"><h2>${x.name}</h2><div class="compact-totals"><div class="compact-total income"><span>TOTAL ENTRADA</span><strong>${money(ti)}</strong></div><div class="compact-total expense"><span>TOTAL SAÍDA</span><strong>${money(to)}</strong></div></div><div class="compact-hint">Clique para ver lançamentos</div></section>`;
    }
    const rows = arr => arr.length ? arr.map(t => `<div class="tx ${t.paid ? 'paid' : ''}" role="button" tabindex="0" title="${t.paid ? (t.type === 'in' ? 'Recebimento confirmado — clique para reabrir' : 'Conta paga — clique para reabrir') : (t.type === 'in' ? 'Clique para marcar como recebido' : 'Clique para marcar como paga')}" onclick="togglePaid('${t.id}')" onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();togglePaid('${t.id}')}"><span class="date">${t.date.slice(8, 10)}/${t.date.slice(5, 7)}</span><span class="desc" title="${esc(t.description)}">${esc(t.description)}${t.paid ? `<small class="paid-label">${t.type === 'in' ? 'RECEBIDO' : 'PAGA'}</small>` : ''}</span><span class="amount">${money(t.amount)}</span><button title="Editar" onclick="event.stopPropagation();openDialog('${t.id}')">✎</button><button title="Excluir" onclick="event.stopPropagation();removeTx('${t.id}')">×</button></div>`).join('') : '<div class="empty">Nenhum lançamento</div>';
    return `<section class="month"><h2 onclick="openMonthView(${m})" title="Abrir ${x.name} em tela cheia">${x.name}</h2><div class="month-columns"><div class="month-col income-col"><div class="section"><p class="section-title">ENTRADAS</p><div class="rows">${rows(ins)}</div></div><div class="total"><span>TOTAL ENTRADA</span><strong>${money(ti)}</strong></div></div><div class="month-col expense-col"><div class="section"><p class="section-title">SAÍDAS</p><div class="rows">${rows(outs)}</div></div><div class="total"><span>TOTAL SAÍDA</span><strong>${money(to)}</strong></div></div></div><div class="balance"><span>SALDO FINAL</span><strong class="${b < 0 ? 'negative' : ''}">${money(b)}</strong></div><div class="month-add"><button onclick="openDialog(null,${m},'in')">＋ Entrada</button><button onclick="openDialog(null,${m},'out')">－ Saída</button></div></section>`;
  }).join('');
}

/* ---------------- Exportar / importar ---------------- */
function download(content, type, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type }));
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportReport() {
  const year = currentYear();
  const status = t => t.paid ? (t.type === 'in' ? 'Recebido' : 'Paga') : 'Pendente';
  const rows = [['Data', 'Descrição', 'Tipo', 'Situação', 'Valor'],
    ...transactions.filter(t => Number(t.date.slice(0, 4)) === year)
      .sort((a, b) => a.date.localeCompare(b.date))
      .map(t => [t.date, t.description, t.type === 'in' ? 'Entrada' : 'Saída', status(t), Number(t.amount).toFixed(2).replace('.', ',')])];
  const csv = '﻿' + rows.map(r => r.map(v => '"' + String(v).replace(/"/g, '""') + '"').join(';')).join('\n');
  download(csv, 'text/csv;charset=utf-8', `relatorio-financeiro-${year}.csv`);
}

// Backup no mesmo formato da versão local: { version: 1, transactions: [...] }
async function exportData() {
  const btn = $('btnExport');
  btn.disabled = true;
  startLoading('Gerando backup…');
  try {
    const rows = await fetchAll(() => sb.from('lancamentos').select(COLS).order('data').order('id'));
    const items = rows.map(fromRow);
    download(JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), transactions: items }, null, 2),
      'application/json', `backup-controle-financeiro-${today()}.json`);
    toast(items.length + ' lançamentos exportados');
  } catch (err) {
    toast('Erro ao exportar: ' + friendlyError(err), true);
  } finally {
    btn.disabled = false;
    stopLoading();
  }
}

function cleanItem(t) {
  if (!t || typeof t !== 'object') return null;
  const type = t.type === 'in' || t.type === 'out' ? t.type : null;
  const date = String(t.date || '').slice(0, 10);
  const validDate = /^\d{4}-\d{2}-\d{2}$/.test(date) && !isNaN(Date.parse(date + 'T00:00:00Z')) &&
    new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) === date;
  const description = String(t.description ?? '').trim().slice(0, 90);
  const amount = Math.round(Number(t.amount) * 100) / 100;
  if (!type || !validDate || !description || !(amount > 0)) return null;
  return { type, date, description, amount, paid: !!t.paid };
}

function importData(e) {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onload = async () => {
    let arr;
    try {
      const data = JSON.parse(reader.result);
      arr = Array.isArray(data) ? data : data.transactions;
      if (!Array.isArray(arr)) throw new Error();
    } catch (err) { alert('Arquivo de backup inválido.'); return; }
    const items = [];
    let bad = 0;
    arr.forEach(t => { const c = cleanItem(t); if (c) items.push(c); else bad++; });
    if (!items.length) { alert('Nenhum lançamento válido encontrado no arquivo.'); return; }
    let msg = `Importar ${items.length} lançamentos do backup?\n\nTODOS os lançamentos atuais da sua conta (de todos os anos) serão substituídos pelos do arquivo.`;
    if (bad) msg += `\n\n${bad} linha(s) inválida(s) serão ignoradas.`;
    if (!confirm(msg)) return;
    setStatus('loading', 'Importando backup…');
    startLoading('Importando backup…');
    try {
      const { data, error } = await sb.rpc('substituir_lancamentos', { itens: items });
      if (error) { setStatus('error', 'Erro ao importar: ' + friendlyError(error)); return; }
      await loadYear();
      toast((data ?? items.length) + ' lançamentos importados');
    } finally {
      stopLoading();
    }
  };
  reader.readAsText(file);
}

/* ---------------- Início ---------------- */
$('year').value = new Date().getFullYear();
try { applyTheme(localStorage.getItem('controleFinanceiroTema') || 'light'); } catch (e) { applyTheme('light'); }
render();

// Erros vindos de links de e-mail (ex.: link vencido)
const hashParams = new URLSearchParams(location.hash.slice(1));
const linkError = hashParams.get('error_description');

const problem = configProblem();
if (problem) {
  showConfigProblem(problem);
} else {
  const cfg = window.APP_CONFIG;
  sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
  });
  startLoading('Carregando…'); // até saber se já existe sessão
  let booting = true;
  sb.auth.onAuthStateChange((event, s) => {
    if (booting) { booting = false; stopLoading(); }
    if (event === 'PASSWORD_RECOVERY') {
      recovering = true;
      session = s;
      document.body.classList.add('logged-out');
      setAuthMode('newpass');
      return;
    }
    if (recovering && s) { session = s; return; }
    const previousUser = session && session.user && session.user.id;
    session = s;
    // setTimeout: não chamar o Supabase dentro deste callback (recomendação da biblioteca)
    if (s && s.user.id !== previousUser) setTimeout(enterApp, 0);
    else if (!s) {
      recovering = false;
      setTimeout(() => {
        leaveApp();
        if (linkError) authMsg('O link do e-mail não funcionou: ' + linkError.replace(/\+/g, ' ') + '. Peça um novo.', 'error');
      }, 0);
    }
  });
}

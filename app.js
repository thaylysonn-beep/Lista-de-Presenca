
(function () {
  "use strict";

  // =========================================================
  // CONFIGURAÇÃO
  // Cole aqui a URL NOVA do fluxo HTTP do Power Automate.
  // O fluxo deve aceitar POST: { acao: "ler" } ou
  // { acao: "salvar", dados: { ...banco completo... } }.
  // =========================================================
  const BANCO_JSON_URL = "./banco.json";
  const BANCO_API_URL = "https://bf8c86d96bd4e3d995a78be4d4419d.09.environment.api.powerplatform.com:443/powerautomate/automations/direct/cu/23/workflows/f34db2a17b4c4c25b147edbcc83e1cd7/triggers/manual/paths/invoke?api-version=1&sp=%2Ftriggers%2Fmanual%2Frun&sv=1.0&sig=69mkHacSSXpy9cy-KApxyE19Tt7s5Z5BiiYjs1AAUdo"; // Cole aqui a URL renovada do Power Automate.

  const CACHE_KEY = "controlePresencaTreinamentos_v2";
  const root = document.getElementById("app");

  let dbReady = false;
  let dbError = "";
  let usuarios = [];
  let turmas = [];
  let colaboradores = [];
  let confirmacoesPorTurma = {};
  let pesquisaReacao = null;
  let respostasReacao = [];
  let respostasEficacia = [];
  let view = "home";
  let selectedRole = "";
  let activeSession = null;
  let adminPage = "dashboard";
  let instrutorPage = "turmas";
  let colaboradorPage = "treinamentos";
  let turmaSelecionadaId = null;
  let turmaEficaciaId = null;
  let cameraStream = null;
  let cameraFoto = null;
  let participanteSelecionado = null;
  let turmaConfirmacao = null;
  let salvando = false;
  let colaboradorEditandoIndex = null;

  const $ = (sel, ctx = root) => ctx.querySelector(sel);
  const $$ = (sel, ctx = root) => Array.from(ctx.querySelectorAll(sel));
  const uid = (p = "id") => p + "_" + Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
  const digits = v => String(v || "").replace(/\D/g, "");
  const esc = v => String(v ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
  const fmtDate = v => {
    if (!v) return "—";
    const d = /^\d{4}-\d{2}-\d{2}$/.test(String(v)) ? new Date(v + "T12:00:00") : new Date(v);
    return isNaN(d) ? String(v) : d.toLocaleDateString("pt-BR");
  };
  const fmtDateTime = v => {
    if (!v) return "—";
    const d = new Date(v);
    return isNaN(d) ? "—" : d.toLocaleString("pt-BR");
  };
  const isAdmin = () => activeSession?.role === "admin";
  const cpfSession = () => digits(activeSession?.cpf);
  const isInstructor = () => activeSession?.role === "instrutor";
  const isCollaborator = () => activeSession?.role === "colaborador";

  function userProfiles(c) {
    if (Array.isArray(c?.perfis)) return c.perfis;
    const p = String(c?.perfil || "colaborador").toLowerCase();
    return p === "ambos" ? ["instrutor", "colaborador"] : [p];
  }

  function canUseProfile(c, role) {
    return userProfiles(c).includes(role);
  }

  function sameInstructor(t) {
    return (activeSession?.colaboradorId && t.criadoPorColaboradorId === activeSession.colaboradorId) ||
      (activeSession?.matricula && digits(t.criadoPorMatricula) === digits(activeSession.matricula)) ||
      (cpfSession() && digits(t.criadoPorCpf) === cpfSession());
  }

  function normalizeDb(data) {
    data = data && typeof data === "object" ? data : {};
    return {
      usuarios: Array.isArray(data.usuarios) ? data.usuarios : [],
      turmas: Array.isArray(data.turmas) ? data.turmas : [],
      colaboradores: Array.isArray(data.colaboradores) ? data.colaboradores : [],
      confirmacoesPorTurma: data.confirmacoesPorTurma && typeof data.confirmacoesPorTurma === "object" ? data.confirmacoesPorTurma : {},
      pesquisaReacao: data.pesquisaReacao && typeof data.pesquisaReacao === "object" ? data.pesquisaReacao : null,
      respostasReacao: Array.isArray(data.respostasReacao) ? data.respostasReacao : [],
      respostasEficacia: Array.isArray(data.respostasEficacia) ? data.respostasEficacia : [],
      atualizadoEm: data.atualizadoEm || null
    };
  }

  function currentDb() {
    return {
      usuarios,
      turmas,
      colaboradores,
      confirmacoesPorTurma,
      pesquisaReacao,
      respostasReacao,
      respostasEficacia,
      atualizadoEm: new Date().toISOString()
    };
  }

  async function readResponse(response, allowEmpty = false) {
    const raw = await response.text();

    if (!raw.trim()) {
      if (allowEmpty) return null;
      throw new Error("O fluxo retornou uma resposta vazia ao ler o banco. A leitura foi interrompida para evitar sobrescrever os dados.");
    }

    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (_) {
      throw new Error("O Power Automate retornou conteúdo que não é JSON válido.");
    }

    // Alguns fluxos devolvem o conteúdo dentro de uma propriedade body.
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && parsed.body !== undefined) {
      if (typeof parsed.body === "string") {
        try {
          parsed = JSON.parse(parsed.body);
        } catch (_) {
          throw new Error("O conteúdo recebido em body não é um JSON válido.");
        }
      } else {
        parsed = parsed.body;
      }
    }

    return parsed;
  }

  function validateDbPayload(data) {
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error("O banco recebido não tem o formato esperado. Nenhum dado foi carregado ou alterado.");
    }

    const keys = [
      "usuarios",
      "turmas",
      "colaboradores",
      "confirmacoesPorTurma",
      "pesquisaReacao",
      "respostasReacao",
      "respostasEficacia"
    ];

    const missing = keys.filter(k => !Object.prototype.hasOwnProperty.call(data, k));

    if (missing.length) {
      throw new Error("O banco recebido está incompleto (campos ausentes: " + missing.join(", ") + "). A gravação foi bloqueada para proteger os dados existentes.");
    }

    for (const key of ["usuarios", "turmas", "colaboradores", "respostasReacao", "respostasEficacia"]) {
      if (!Array.isArray(data[key])) {
        throw new Error("Estrutura inválida no banco: " + key + ".");
      }
    }

    if (!data.confirmacoesPorTurma || typeof data.confirmacoesPorTurma !== "object" || Array.isArray(data.confirmacoesPorTurma)) {
      throw new Error("Estrutura inválida no banco: confirmacoesPorTurma.");
    }

    if (data.pesquisaReacao !== null && (typeof data.pesquisaReacao !== "object" || Array.isArray(data.pesquisaReacao))) {
      throw new Error("Estrutura inválida no banco: pesquisaReacao.");
    }

    return data;
  }

  async function loadDb() {
    let data;

    if (BANCO_API_URL) {
      const response = await fetch(BANCO_API_URL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Accept": "application/json"
        },
        body: JSON.stringify({ acao: "ler" })
      });

      if (!response.ok) {
        throw new Error("Falha ao ler SharePoint (HTTP " + response.status + ").");
      }

      data = validateDbPayload(await readResponse(response));

    } else if (location.protocol === "file:") {
      const cache =
        localStorage.getItem(CACHE_KEY) ||
        localStorage.getItem("controlePresencaTreinamentos_v1");

      if (!cache) {
        throw new Error("Banco local não encontrado. Configure o Power Automate ou disponibilize banco.json.");
      }

      data = validateDbPayload(JSON.parse(cache));

    } else {
      const response = await fetch(BANCO_JSON_URL + "?_=" + Date.now(), {
        cache: "no-store"
      });

      if (!response.ok) {
        throw new Error("Não foi possível carregar banco.json (HTTP " + response.status + ").");
      }

      data = validateDbPayload(await response.json());
    }

    const db = normalizeDb(data);

    usuarios = db.usuarios;
    turmas = db.turmas.sort((a, b) =>
      Number(b.criadoEm || 0) - Number(a.criadoEm || 0)
    );
    colaboradores = db.colaboradores;
    confirmacoesPorTurma = db.confirmacoesPorTurma;
    pesquisaReacao = db.pesquisaReacao;
    respostasReacao = db.respostasReacao;
    respostasEficacia = db.respostasEficacia;

    // Mantém compatibilidade com a conta demonstrativa.
    if (!usuarios.some(u =>
      u?.perfil === "admin" && u.usuario === "administrador"
    )) {
      usuarios.push({
        usuario: "administrador",
        senha: "admin123",
        perfil: "admin",
        ativo: true
      });
    }
  }

  async function saveDb() {
    const data = currentDb();

    if (!BANCO_API_URL) {
      if (location.protocol === "file:") {
        localStorage.setItem(CACHE_KEY, JSON.stringify(data));
        return true;
      }

      throw new Error(
        "Configure a URL renovada do Power Automate em BANCO_API_URL."
      );
    }

    const response = await fetch(BANCO_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept": "application/json"
      },
      body: JSON.stringify({
        acao: "salvar",
        dados: data
      })
    });

    if (!response.ok) {
      throw new Error("Falha ao gravar no SharePoint (HTTP " + response.status + ").");
    }

    const result = await readResponse(response, true);

    if (result?.sucesso === false) {
      throw new Error(result.mensagem || "O fluxo recusou a gravação.");
    }

    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify(data));
    } catch (_) {}

    return true;
  }

  async function persistOrAlert() {
    try {
      await saveDb();
      return true;
    } catch (e) {
      alert("Não foi possível salvar: " + e.message);
      return false;
    }
  }

  function turmaById(id) {
    return turmas.find(t => String(t.id) === String(id));
  }

  function presenceList(id) {
    if (!Array.isArray(confirmacoesPorTurma[id])) {
      confirmacoesPorTurma[id] = [];
    }
    return confirmacoesPorTurma[id];
  }

  function hasPresence(turmaId, participantId) {
    return presenceList(turmaId).some(c =>
      String(c.participanteId) === String(participantId)
    );
  }

  function reactionAnswer(turmaId, participantId) {
    return respostasReacao.find(r =>
      String(r.turmaId) === String(turmaId) &&
      String(r.participanteId) === String(participantId)
    );
  }

  function efficacySurvey(turma) {
    return turma?.pesquisaEficacia &&
      Array.isArray(turma.pesquisaEficacia.perguntas)
      ? turma.pesquisaEficacia
      : null;
  }

  function efficacyAvailable(turma) {
    if (!turma?.data) return false;

    const date = new Date(turma.data + "T12:00:00");
    date.setDate(date.getDate() + 90);

    return Date.now() >= date.getTime();
  }

  function myTurmas() {
    if (isInstructor()) {
      return turmas.filter(t =>
        t.arquivada !== true && sameInstructor(t)
      );
    }

    if (isCollaborator()) {
      const loginId = digits(
        activeSession?.matricula || activeSession?.cpf
      );

      return turmas.filter(t =>
        t.arquivada !== true &&
        (t.participantes || []).some(p =>
          (p.cpf && digits(p.cpf) === cpfSession()) ||
          (p.matricula && digits(p.matricula) === loginId) ||
          (activeSession.colaboradorId &&
            p.colaboradorId === activeSession.colaboradorId)
        )
      );
    }

    return turmas;
  }

  function findMyParticipant(turma) {
    const loginId = digits(
      activeSession?.matricula || activeSession?.cpf
    );

    return (turma?.participantes || []).find(p =>
      (p.cpf && digits(p.cpf) === cpfSession()) ||
      (p.matricula && digits(p.matricula) === loginId) ||
      (activeSession?.colaboradorId &&
        p.colaboradorId === activeSession.colaboradorId)
    );
  }

  function statusBadge(text, type = "neutral") {
    return `<span class="badge ${type}">${esc(text)}</span>`;
  }

  function button(text, action, cls = "btn") {
    return `<button type="button" class="${cls}" data-action="${esc(action)}">${text}</button>`;
  }

  function card(title, body, extra = "") {
    return `<section class="panel ${extra}">
      <div class="panel-title">${title}</div>
      ${body}
    </section>`;
  }

  function metric(label, value, hint = "") {
    return `<div class="metric">
      <span>${esc(label)}</span>
      <strong>${esc(value)}</strong>
      <small>${esc(hint)}</small>
    </div>`;
  }

  function showError(message) {
    return `<div class="notice error">${esc(message)}</div>`;
  }

  // -------------------- Navegação / autenticação --------------------
  function goHome() {
    stopCamera();
    view = "home";
    selectedRole = "";
    activeSession = null;
    turmaSelecionadaId = null;
    turmaConfirmacao = null;
    participanteSelecionado = null;
    render();
  }

  function loginScreen() {
    const admin = selectedRole === "admin";
    const roleName = admin ? "Administrador" :
      selectedRole === "instrutor" ? "Instrutor" : "Colaborador";

    return `<main class="login-area"><section class="login-card">
      <div class="login-mark">C</div>
      <p class="eyebrow">CORTEVA · CONTROLE DE PRESENÇA</p>
      <h1>Acesso ${roleName}</h1>
      <p class="muted">Informe suas credenciais para continuar.</p>
      <form id="login-form">
        <label>${admin ? "Usuário" : "CPF ou matrícula"}</label>
        <input name="login" required autocomplete="username"
          placeholder="${admin ? "Usuário" : "CPF ou matrícula"}">
        <label>Senha</label>
        <input name="senha" type="password" required autocomplete="current-password">
        <p class="form-error" id="login-error"></p>
        <button class="btn primary full" type="submit">Entrar</button>
        <button class="btn outline full" type="button" data-action="home">Voltar</button>
      </form>
      ${admin
        ? '<p class="warning">Acesso demonstrativo inicial: administrador / admin123. Altere antes de disponibilizar.</p>'
        : '<p class="hint">No acesso demonstrativo legado, a senha corresponde aos três primeiros números do CPF.</p>'}
    </section></main>`;
  }

  function renderHome() {
    return `<main class="home">
      <div class="home-brand">
        <div class="brand-symbol">C</div>
        <div>
          <div class="brand-name">CORTEVA</div>
          <div class="brand-sub">CONTROLE DE PRESENÇA EM TREINAMENTOS</div>
        </div>
      </div>
      <h1>Bem-vindo</h1>
      <p class="muted center">Selecione seu perfil para acessar o sistema.</p>
      <div class="role-grid">
        <button class="role-card" data-role="instrutor">
          <span class="role-icon">▤</span>
          <b>Área do Instrutor</b>
          <small>Criar turmas e acompanhar participantes</small>
        </button>
        <button class="role-card" data-role="colaborador">
          <span class="role-icon">✓</span>
          <b>Área do Colaborador</b>
          <small>Confirmar presença e responder pesquisas</small>
        </button>
        <button class="role-card wide" data-role="admin">
          <span class="role-icon">⚙</span>
          <b>Área Administrativa</b>
          <small>Gerenciar cadastros, pesquisas e relatórios</small>
        </button>
      </div>
      ${dbError ? `<div class="notice error">Falha ao carregar o banco: ${esc(dbError)}. O sistema bloqueou a inicialização para proteger os dados.</div>` : ""}
      <p class="home-foot">Acesso interno · Corteva</p>
    </main>`;
  }

  function loginSubmit(form) {
    if (!dbReady) {
      alert("O banco de dados ainda não foi carregado. Aguarde ou solicite suporte ao administrador.");
      return;
    }

    const data = new FormData(form);
    const login = String(data.get("login") || "").trim();
    const senha = String(data.get("senha") || "").trim();
    const error = $("#login-error");

    if (selectedRole === "admin") {
      const user = usuarios.find(u =>
        u?.perfil === "admin" &&
        u.ativo !== false &&
        String(u.usuario).toLowerCase() === login.toLowerCase() &&
        String(u.senha) === senha
      );

      if (!user) {
        error.textContent = "Usuário ou senha inválidos.";
        return;
      }

      activeSession = { role: "admin", usuario: user.usuario };

    } else {
      const id = digits(login);

      const colaborador = colaboradores.find(c =>
        c.ativo !== false &&
        (
          (c.cpf && digits(c.cpf) === id) ||
          (c.matricula && digits(c.matricula) === id)
        )
      );

      if (!colaborador) {
        error.textContent = "Colaborador não encontrado. Solicite seu cadastro ao administrador.";
        return;
      }

      if (!canUseProfile(colaborador, selectedRole)) {
        error.textContent = selectedRole === "instrutor"
          ? "Este cadastro não possui perfil de instrutor."
          : "Este cadastro não possui perfil de colaborador.";
        return;
      }

      const defaultPassword = digits(colaborador.cpf || id).slice(0, 3);

      if (String(colaborador.senha || defaultPassword) !== senha) {
        error.textContent = "Senha inválida.";
        return;
      }

      activeSession = {
        role: selectedRole,
        cpf: colaborador.cpf || (id.length === 11 ? id : ""),
        matricula: colaborador.matricula || (id.length !== 11 ? id : ""),
        colaboradorId: colaborador.id || null,
        nome: colaborador.nome || ""
      };
    }

    view = activeSession.role;
    render();
  }

  // -------------------- Layout administrativo --------------------
  const adminNav = [
    ["dashboard", "▦", "Dashboard"],
    ["colaboradores", "♙", "Colaboradores"],
    ["treinamentos", "▤", "Treinamentos"],
    ["presencas", "✓", "Presenças"],
    ["reacao", "☆", "Pesquisa de reação"],
    ["eficacia", "◎", "Pesquisa de eficácia"],
    ["resultados", "▥", "Resultados"],
    ["relatorios", "⇩", "Relatórios"],
    ["configuracoes", "⚙", "Configurações"]
  ];

  function adminLayout(content) {
    return `<div class="admin-layout">
      <aside class="sidebar">
        <div class="sidebar-brand">
          <div class="brand-symbol small">C</div>
          <div><b>CORTEVA</b><small>PEOPLE & TRAINING</small></div>
        </div>
        <div class="side-caption">MENU PRINCIPAL</div>
        <nav>
          ${adminNav.map(([id, icon, label]) =>
            `<button class="nav-item ${adminPage === id ? "active" : ""}"
              data-admin-page="${id}">
              <span>${icon}</span>${label}
            </button>`
          ).join("")}
        </nav>
        <div class="sidebar-bottom">
          <div class="user-mini">
            <span class="avatar">A</span>
            <div><b>Administrador</b><small>Gestão do sistema</small></div>
          </div>
          <button class="nav-item logout" data-action="home">
            <span>↪</span>Sair
          </button>
        </div>
      </aside>
      <main class="admin-main">
        <header class="main-top">
          <div>
            <span class="eyebrow">CORTEVA / GESTÃO</span>
            <h1>${esc((adminNav.find(x => x[0] === adminPage) || [0,0,"Dashboard"])[2])}</h1>
          </div>
          <div class="top-user">Administrador <span class="avatar">A</span></div>
        </header>
        ${content}
      </main>
    </div>`;
  }

  function adminDashboard() {
    const active = colaboradores.filter(c => c.ativo !== false).length;

    const totalPresence = Object.values(confirmacoesPorTurma)
      .reduce((n, a) => n + (Array.isArray(a) ? a.length : 0), 0);

    const pendingReaction = Math.max(
      0,
      turmas.reduce((n, t) => n + (t.participantes || []).length, 0) -
      respostasReacao.length
    );

    const reactionScores = respostasReacao
      .map(r => Number(r.nota))
      .filter(n => n > 0);

    const avg = reactionScores.length
      ? (reactionScores.reduce((a, b) => a + b, 0) / reactionScores.length).toFixed(1)
      : "—";

    const recent = turmas.slice(0, 6);

    return `<div class="metrics-grid">
      ${metric("Colaboradores ativos", active)}
      ${metric("Treinamentos cadastrados", turmas.length)}
      ${metric("Presenças confirmadas", totalPresence)}
      ${metric("Pesquisas de reação pendentes", pendingReaction)}
      ${metric("Média de reação", avg, "Escala de 1 a 5")}
      ${metric("Respostas de eficácia", respostasEficacia.length)}
    </div>
    ${card("Treinamentos recentes", recent.length
      ? `<div class="table-wrap"><table>
          <thead><tr><th>Treinamento</th><th>Instrutor</th><th>Data</th><th>Status</th></tr></thead>
          <tbody>${recent.map(t => `<tr>
            <td>${esc(t.nome)}</td>
            <td>${esc(t.instrutor)}</td>
            <td>${fmtDate(t.data)}</td>
            <td>${statusBadge(
              t.status === "encerrada" ? "Encerrada" : "Aberta",
              t.status === "encerrada" ? "gray" : "blue"
            )}</td>
          </tr>`).join("")}</tbody>
        </table></div>`
      : '<p class="empty">Nenhum treinamento cadastrado.</p>')}
    ${card("Acompanhamento das pesquisas", `
      <div class="progress-row">
        <span>Respostas de reação</span><b>${respostasReacao.length}</b>
      </div>
      <div class="progress">
        <i style="width:${Math.min(
          100,
          pendingReaction + respostasReacao.length
            ? respostasReacao.length / (pendingReaction + respostasReacao.length) * 100
            : 0
        )}%"></i>
      </div>
      <div class="progress-row">
        <span>Respostas de eficácia</span><b>${respostasEficacia.length}</b>
      </div>
    `)}`;
  }

  function adminColaboradores() {
      const editando = colaboradorEditandoIndex !== null;
  const c = editando ? colaboradores[colaboradorEditandoIndex] : {};
    return `${card("Cadastrar colaborador", `<form id="form-colab" class="form-grid">
      <label>Nome completo<input name="nome" required maxlength="120" value="${esc(c.nome || "")}"></label>
      <label>Matrícula<input name="matricula" required maxlength="40" value="${esc(c.matricula || "")}"></label>
     <label>Área<input name="area" maxlength="100" value="${esc(c.area || "")}"></label>
      <label>Cargo<input name="cargo" maxlength="100"></label>
      <label>CPF (opcional)<input name="cpf" inputmode="numeric" maxlength="11"></label>
      <label>Perfil<select name="perfil">
        <option value="colaborador">Colaborador</option>
        <option value="instrutor">Instrutor</option>
        <option value="ambos">Colaborador e instrutor</option>
      </select></label>
      <label>Senha inicial<input name="senha" type="password" placeholder="Opcional"></label>
      <div class="form-actions">
  <button class="btn primary">Cadastrar colaborador</button>
  <button type="button" class="btn outline" data-action="cancel-edit-colab">Cancelar edição</button>
</div>
    </form>`)}
    ${card("Importação em lote por Excel (.xlsx)", `
      <p class="muted">Importe uma planilha com as colunas: Nome, Matrícula, CPF, Área, Cargo, Perfil e Senha. Perfil aceito: colaborador, instrutor ou ambos. Registros já existentes por matrícula ou CPF serão ignorados.</p>
      <form id="form-import-xlsx" class="form-grid">
        <label class="full-field">Arquivo Excel (.xlsx)
          <input type="file" name="arquivo" accept=".xlsx,.xls" required>
        </label>
        <div class="form-actions"><button class="btn primary">Importar colaboradores</button></div>
      </form>
    `)}
    ${card("Colaboradores cadastrados", `
      <div class="table-wrap"><table>
        <thead><tr><th>Nome</th><th>Matrícula</th><th>Área</th><th>Cargo</th><th>Perfil</th><th>Status</th><th>Ação</th></tr></thead>
        <tbody>${colaboradores.length
          ? colaboradores.map((c, i) => `<tr>
              <td>${esc(c.nome)}</td>
              <td>${esc(c.matricula)}</td>
              <td>${esc(c.area)}</td>
              <td>${esc(c.cargo)}</td>
              <td>${esc(c.perfil)}</td>
              <td>${c.ativo === false ? "Inativo" : "Ativo"}</td>
              <td>
 <div class="colab-actions">
  <button class="btn tiny outline" data-edit-colab="${i}">Editar</button>
  <button class="btn tiny outline" data-toggle-colab="${i}">
    ${c.ativo === false ? "Reativar" : "Inativar"}
  </button>
</div>
</td>
            </tr>`).join("")
          : '<tr><td colspan="7" class="empty">Nenhum colaborador cadastrado.</td></tr>'}
        </tbody>
      </table></div>
    `)}`;
  }

  // -------------------- Administração de treinamentos --------------------
  function adminTreinamentos() {
    return `${card("Cadastrar treinamento", `
      <form id="form-turma" class="form-grid">
        <label>Nome do treinamento
          <input name="nome" required maxlength="150">
        </label>
        <label>Instrutor
          <input name="instrutor" required maxlength="120">
        </label>
        <label>Data
          <input name="data" type="date" required>
        </label>
        <label>Horário
          <input name="horario" type="time">
        </label>
        <label>Local
          <input name="local" maxlength="150">
        </label>
        <label>Carga horária (horas)
          <input name="cargaHoraria" type="number" min="0.5" step="0.5">
        </label>
        <label class="full-field">Descrição
          <textarea name="descricao" rows="3"></textarea>
        </label>
        <div class="form-actions">
          <button class="btn primary">Cadastrar treinamento</button>
        </div>
      </form>
    `)}
    ${card("Treinamentos cadastrados", `
      <div class="table-wrap"><table>
        <thead><tr><th>Treinamento</th><th>Instrutor</th><th>Data</th><th>Participantes</th><th>Status</th><th>Ação</th></tr></thead>
        <tbody>${turmas.length ? turmas.map(t => `<tr>
          <td>${esc(t.nome)}</td>
          <td>${esc(t.instrutor)}</td>
          <td>${fmtDate(t.data)}</td>
          <td>${(t.participantes || []).length}</td>
          <td>${t.arquivada ? statusBadge("Arquivada", "gray") : statusBadge("Ativa", "blue")}</td>
          <td>
         <td>
  <div class="colab-actions">
    <button class="btn tiny outline" data-archive-turma="${esc(t.id)}">
      ${t.arquivada ? "Reativar" : "Arquivar"}
    </button>
    <button class="btn tiny outline" data-delete-turma="${esc(t.id)}">
      Excluir
    </button>
  </div>
</td>
        </tr>`).join("") : '<tr><td colspan="6" class="empty">Nenhum treinamento cadastrado.</td></tr>'}
        </tbody>
      </table></div>
      <p class="hint">Arquivar não apaga o treinamento nem suas presenças e respostas. É possível reativá-lo.</p>
    `)}`;
  }

  function adminPresencas() {
    const rows = [];

    turmas.forEach(t => {
      (t.participantes || []).forEach(p => {
        const confirmada = hasPresence(t.id, p.id);
        rows.push(`<tr>
          <td>${esc(t.nome)}</td>
          <td>${esc(p.nome)}</td>
          <td>${esc(p.matricula || "—")}</td>
          <td>${fmtDate(t.data)}</td>
          <td>${confirmada ? statusBadge("Confirmada", "green") : statusBadge("Pendente", "gray")}</td>
        </tr>`);
      });
    });

    return card("Controle de presença", `
      <div class="table-wrap"><table>
        <thead><tr><th>Treinamento</th><th>Participante</th><th>Matrícula</th><th>Data</th><th>Presença</th></tr></thead>
        <tbody>${rows.length ? rows.join("") : '<tr><td colspan="5" class="empty">Ainda não há participantes cadastrados nas turmas.</td></tr>'}</tbody>
      </table></div>
    `);
  }

  // -------------------- Pesquisas --------------------
  function adminReacao() {
    const perguntas = Array.isArray(pesquisaReacao?.perguntas)
      ? pesquisaReacao.perguntas : [];

    return `${card("Configuração da pesquisa de reação", `
      <p class="muted">Cadastre perguntas para avaliar a experiência dos participantes após o treinamento.</p>
      <form id="form-reacao" class="form-grid">
        <label class="full-field">Perguntas (uma por linha)
          <textarea name="perguntas" rows="6" required>${esc(perguntas.join("\n"))}</textarea>
        </label>
        <div class="form-actions">
          <button class="btn primary">Salvar perguntas</button>
        </div>
      </form>
    `)}
    ${card("Respostas recebidas", `
      <div class="table-wrap"><table>
        <thead><tr><th>Treinamento</th><th>Participante</th><th>Nota</th><th>Comentário</th><th>Data</th></tr></thead>
        <tbody>${respostasReacao.length ? respostasReacao.map(r => {
          const t = turmaById(r.turmaId);
          return `<tr>
            <td>${esc(t?.nome || "Treinamento não encontrado")}</td>
            <td>${esc(r.participanteNome || "—")}</td>
            <td>${esc(r.nota ?? "—")}</td>
            <td>${esc(r.comentario || "—")}</td>
            <td>${fmtDateTime(r.respondidoEm)}</td>
          </tr>`;
        }).join("") : '<tr><td colspan="5" class="empty">Nenhuma resposta recebida.</td></tr>'}
        </tbody>
      </table></div>
    `)}`;
  }

  function adminEficacia() {
    return `${card("Pesquisas de eficácia por treinamento", `
      <div class="table-wrap"><table>
        <thead><tr><th>Treinamento</th><th>Data</th><th>Perguntas</th><th>Respostas</th></tr></thead>
        <tbody>${turmas.length ? turmas.map(t => {
          const survey = efficacySurvey(t);
          const count = respostasEficacia.filter(r =>
            String(r.turmaId) === String(t.id)
          ).length;

          return `<tr>
            <td>${esc(t.nome)}</td>
            <td>${fmtDate(t.data)}</td>
            <td>${survey ? survey.perguntas.length : 0}</td>
            <td>${count}</td>
          </tr>`;
        }).join("") : '<tr><td colspan="4" class="empty">Nenhum treinamento cadastrado.</td></tr>'}
        </tbody>
      </table></div>
    `)}
    ${card("Configurar pesquisa de eficácia", `
      <form id="form-eficacia" class="form-grid">
        <label class="full-field">Treinamento
          <select name="turmaId" required>
            <option value="">Selecione</option>
            ${turmas.filter(t => !t.arquivada).map(t =>
              `<option value="${esc(t.id)}">${esc(t.nome)} — ${fmtDate(t.data)}</option>`
            ).join("")}
          </select>
        </label>
        <label class="full-field">Perguntas (uma por linha)
          <textarea name="perguntas" rows="5" required
            placeholder="Ex.: Você aplicou o conhecimento no trabalho?"></textarea>
        </label>
        <div class="form-actions">
          <button class="btn primary">Salvar pesquisa de eficácia</button>
        </div>
      </form>
      <p class="hint">A pesquisa ficará disponível ao participante após 90 dias da data do treinamento.</p>
    `)}`;
  }

  function adminResultados() {
    const media = respostasReacao.length
      ? (respostasReacao.reduce((s, r) => s + Number(r.nota || 0), 0) /
        respostasReacao.length).toFixed(2)
      : "—";

    return `${card("Indicadores gerais", `
      <div class="metrics-grid">
        ${metric("Respostas de reação", respostasReacao.length)}
        ${metric("Média das avaliações", media)}
        ${metric("Respostas de eficácia", respostasEficacia.length)}
        ${metric("Treinamentos", turmas.length)}
      </div>
    `)}
    ${card("Respostas de eficácia", `
      <div class="table-wrap"><table>
        <thead><tr><th>Treinamento</th><th>Participante</th><th>Data da resposta</th><th>Respostas</th></tr></thead>
        <tbody>${respostasEficacia.length ? respostasEficacia.map(r => {
          const t = turmaById(r.turmaId);
          const answers = r.respostas && typeof r.respostas === "object"
            ? Object.entries(r.respostas).map(([q, a]) =>
                `<div><b>${esc(q)}:</b> ${esc(a)}</div>`
              ).join("")
            : esc(r.resposta || "—");

          return `<tr>
            <td>${esc(t?.nome || "—")}</td>
            <td>${esc(r.participanteNome || "—")}</td>
            <td>${fmtDateTime(r.respondidoEm)}</td>
            <td>${answers}</td>
          </tr>`;
        }).join("") : '<tr><td colspan="4" class="empty">Nenhuma resposta de eficácia recebida.</td></tr>'}
        </tbody>
      </table></div>
    `)}`;
  }

  function adminRelatorios() {
    return card("Relatórios", `
      <p class="muted">Exporte os dados atuais do sistema em formato CSV para análise.</p>
      <div class="actions-row">
        <button class="btn primary" data-action="export-colaboradores">Exportar colaboradores</button>
        <button class="btn outline" data-action="export-turmas">Exportar treinamentos</button>
        <button class="btn outline" data-action="export-presencas">Exportar presenças</button>
        <button class="btn outline" data-action="export-pesquisas">Exportar pesquisas</button>
      </div>
    `);
  }

  function adminConfiguracoes() {
    return card("Configurações do sistema", `
      <p>Banco de dados: ${BANCO_API_URL ? statusBadge("Power Automate configurado", "green") : statusBadge("URL do Power Automate não configurada", "gray")}</p>
      <p>Colaboradores cadastrados: <b>${colaboradores.length}</b></p>
      <p>Treinamentos cadastrados: <b>${turmas.length}</b></p>
      <p class="hint">A URL do fluxo deve ser configurada no código app.js. Não compartilhe essa URL publicamente.</p>
      <p class="warning">Antes de usar em ambiente corporativo, substitua o acesso demonstrativo e proteja o fluxo e a base de dados com as permissões aprovadas pela TI.</p>
    `);
  }

  function renderAdmin() {
    let content = "";

    switch (adminPage) {
      case "colaboradores": content = adminColaboradores(); break;
      case "treinamentos": content = adminTreinamentos(); break;
      case "presencas": content = adminPresencas(); break;
      case "reacao": content = adminReacao(); break;
      case "eficacia": content = adminEficacia(); break;
      case "resultados": content = adminResultados(); break;
      case "relatorios": content = adminRelatorios(); break;
      case "configuracoes": content = adminConfiguracoes(); break;
      default: content = adminDashboard();
    }

    root.innerHTML = adminLayout(content);
  }

  // =========================================================
  // ÁREA DO INSTRUTOR
  // =========================================================

  function instructorLayout(content) {
    return `<div class="workspace">
      <header class="workspace-header">
        <div class="sidebar-brand">
          <div class="brand-symbol small">C</div>
          <div><b>CORTEVA</b><small>ÁREA DO INSTRUTOR</small></div>
        </div>
        <div class="header-right">
          ${esc(activeSession?.nome || "Instrutor")}
          ${button("Sair", "home", "btn outline tiny")}
        </div>
      </header>
      <nav class="workspace-nav">
        <button data-inst-page="turmas" class="${instrutorPage === "turmas" ? "active" : ""}">Minhas turmas</button>
        <button data-inst-page="nova" class="${instrutorPage === "nova" ? "active" : ""}">Criar treinamento</button>
        <button data-inst-page="pesquisas" class="${instrutorPage === "pesquisas" ? "active" : ""}">Pesquisas de eficácia</button>
      </nav>
      <main class="workspace-content">${content}</main>
    </div>`;
  }

  function instructorTurmas() {
    const mine = myTurmas().filter(t => t.arquivada !== true);

    return card("Minhas turmas", mine.length
      ? `<div class="training-grid">
          ${mine.map(t => `
            <button class="training-card" data-open-turma="${esc(t.id)}">
              <b>${esc(t.nome)}</b>
              <span>${fmtDate(t.data)} · ${esc(t.carga || "")}</span>
              <small>${presenceList(t.id).length} / ${(t.participantes || []).length} presenças</small>
              ${statusBadge(t.status === "encerrada" ? "Encerrada" : "Aberta",
                t.status === "encerrada" ? "gray" : "blue")}
            </button>
          `).join("")}
        </div>`
      : '<p class="empty">Você ainda não criou treinamentos.</p>');
  }

  let extraParticipants = [];

  function instructorNewTraining() {
    const active = colaboradores.filter(c =>
      c.ativo !== false && userProfiles(c).includes("colaborador")
    );

    return card("Criar treinamento / turma", `
      <form id="form-turma" class="form-grid">
        <label>Nome do treinamento
          <input name="nome" required placeholder="Ex.: NR-35 Trabalho em altura">
        </label>
        <label>Instrutor
          <input name="instrutor" required value="${esc(activeSession?.nome || "")}">
        </label>
        <label>Data
          <input name="data" type="date" required>
        </label>
        <label>Carga horária
          <input name="carga" placeholder="Ex.: 8 horas">
        </label>
        <label class="full-field">Conteúdo programático
          <textarea name="conteudo"></textarea>
        </label>
        <div class="full-field">
          <b>Participantes esperados</b>
          <p class="muted">Selecione os colaboradores cadastrados ou adicione nomes manualmente.</p>
          <div class="participant-picker">
            ${active.map(c => `
              <label class="check-row">
                <input type="checkbox" name="participantes" value="${esc(c.id)}">
                <span>${esc(c.nome)} <small>${esc(c.matricula || "")}</small></span>
              </label>
            `).join("")}
          </div>
          <div class="inline-add">
            <input name="extra-nome" id="extra-nome" placeholder="Nome de participante não cadastrado">
            <button type="button" class="btn outline" data-action="add-extra">Adicionar nome</button>
          </div>
          <div id="extras-list"></div>
        </div>
        <div class="form-actions">
          <button class="btn primary">Criar turma</button>
        </div>
      </form>
    `);
  }

  function instructorEfficacy() {
    const mine = myTurmas();

    return card("Pesquisa de eficácia", `
      <p class="muted">Crie uma pesquisa específica para cada turma. O colaborador poderá respondê-la 90 dias após o treinamento.</p>
      <div class="training-grid">
        ${mine.map(t => `
          <div class="training-card">
            <b>${esc(t.nome)}</b>
            <span>${fmtDate(t.data)}</span>
            ${efficacySurvey(t)
              ? statusBadge("Pesquisa criada", "blue")
              : statusBadge("Sem pesquisa", "yellow")}
            <button class="btn tiny primary" data-efficacy-turma="${esc(t.id)}">
              ${efficacySurvey(t) ? "Visualizar pesquisa" : "Criar pesquisa"}
            </button>
          </div>
        `).join("")}
      </div>
    `);
  }

  function instructorTurmaDetail(t) {
    if (!t) return '<p class="empty">Turma não encontrada.</p>';

    const participants = (t.participantes || []).map(p => `
      <tr>
        <td>${esc(p.nome)}</td>
        <td>${hasPresence(t.id, p.id)
          ? statusBadge("Presente", "green")
          : statusBadge("Pendente", "yellow")}</td>
        <td>${fmtDateTime(
          presenceList(t.id).find(c => String(c.participanteId) === String(p.id))?.confirmadoEm
        )}</td>
      </tr>
    `).join("");

    return `
      ${button("← Voltar", "back-turmas", "btn outline")}
      ${card(esc(t.nome), `
        <p class="muted">${esc(t.instrutor)} · ${fmtDate(t.data)} · ${esc(t.carga || "")}</p>
        <div class="table-wrap">
          <table>
            <thead><tr><th>Participante</th><th>Status</th><th>Data da confirmação</th></tr></thead>
            <tbody>${participants}</tbody>
          </table>
        </div>
        <div class="action-row">
          ${button(
            t.status === "encerrada" ? "Reabrir turma" : "Encerrar turma",
            "toggle-turma",
            "btn primary"
          )}
        </div>
      `)}
    `;
  }

  function renderInstructor() {
    let content = instrutorPage === "nova"
      ? instructorNewTraining()
      : instrutorPage === "pesquisas"
        ? instructorEfficacy()
        : instructorTurmas();

    if (turmaSelecionadaId) {
      content = instructorTurmaDetail(turmaById(turmaSelecionadaId));
    }

    if (turmaEficaciaId) {
      content = efficacyEditor(turmaById(turmaEficaciaId), false);
    }

    return instructorLayout(content);
  }

  // =========================================================
  // PESQUISA DE EFICÁCIA
  // =========================================================

  function efficacyEditor(t, adminMode) {
    if (!t) return '<p class="empty">Turma não encontrada.</p>';

    const survey = efficacySurvey(t);

    if (survey && !adminMode) {
      return `
        ${button("← Voltar", "back-efficacy", "btn outline")}
        ${card("Pesquisa já criada", `
          <p>Esta pesquisa já foi criada. O instrutor não pode alterá-la.</p>
          <ol>
            ${survey.perguntas.map(q =>
              `<li>${esc(q.texto)} (${esc(q.tipo)})</li>`
            ).join("")}
          </ol>
        `)}
      `;
    }

    const questions = survey?.perguntas || [];

    return `
      ${button("← Voltar", "back-efficacy", "btn outline")}
      ${card("Pesquisa de eficácia — " + esc(t.nome), `
        <form id="form-efficacy" data-turma="${esc(t.id)}">
          <label>Título
            <input name="titulo" required value="${esc(survey?.titulo || "Avaliação de eficácia do treinamento")}">
          </label>
          <div id="eff-questions">
            ${questions.map((q, i) => effQuestionHtml(q, i)).join("")}
          </div>
          <button type="button" class="btn outline tiny" data-action="add-eff-question">
            + Adicionar pergunta
          </button>
          <div class="form-actions">
            <button class="btn primary">Salvar pesquisa</button>
          </div>
        </form>
      `)}
    `;
  }

  function effQuestionHtml(q = {}, i = 0) {
    return `
      <div class="question-edit">
        <input name="qtext" required placeholder="Digite a pergunta" value="${esc(q.texto || "")}">
        <select name="qtype">
          <option value="nota" ${q.tipo === "nota" ? "selected" : ""}>Escala de 1 a 5</option>
          <option value="multipla" ${q.tipo === "multipla" ? "selected" : ""}>Múltipla escolha</option>
          <option value="aberta" ${q.tipo === "aberta" ? "selected" : ""}>Resposta aberta</option>
        </select>
        <input name="qoptions" placeholder="Opções separadas por ponto e vírgula" value="${esc((q.opcoes || []).join("; "))}">
        <label class="check-row">
          <input name="qrequired" value="${i}" type="checkbox" ${q.obrigatoria === false ? "" : "checked"}>
          Obrigatória
        </label>
        <button type="button" class="btn tiny danger" data-remove-eq="${i}">Remover</button>
      </div>
    `;
  }

  // =========================================================
  // ÁREA DO COLABORADOR
  // =========================================================

  function collaboratorLayout(content) {
    return `<div class="workspace">
      <header class="workspace-header">
        <div class="sidebar-brand">
          <div class="brand-symbol small">C</div>
          <div><b>CORTEVA</b><small>ÁREA DO COLABORADOR</small></div>
        </div>
        <div class="header-right">
          ${esc(activeSession?.nome || "Colaborador")}
          ${button("Sair", "home", "btn outline tiny")}
        </div>
      </header>
      <nav class="workspace-nav">
        <button data-col-page="treinamentos" class="${colaboradorPage === "treinamentos" ? "active" : ""}">Meus treinamentos</button>
        <button data-col-page="pesquisas" class="${colaboradorPage === "pesquisas" ? "active" : ""}">Pesquisas</button>
        <button data-col-page="historico" class="${colaboradorPage === "historico" ? "active" : ""}">Histórico</button>
      </nav>
      <main class="workspace-content">${content}</main>
    </div>`;
  }

  function collaboratorTrainings() {
    const mine = myTurmas();

    return card("Meus treinamentos", mine.length
      ? `<div class="training-grid">
          ${mine.map(t => {
            const p = findMyParticipant(t);
            const confirmed = p && hasPresence(t.id, p.id);
            const reacted = p && reactionAnswer(t.id, p.id);

            return `<div class="training-card">
              <b>${esc(t.nome)}</b>
              <span>${fmtDate(t.data)} · ${esc(t.carga || "")}</span>
              ${statusBadge(
                confirmed ? "Presença confirmada" : "Presença pendente",
                confirmed ? "green" : "yellow"
              )}
              ${!confirmed && p
                ? `<button class="btn primary tiny" data-confirm-turma="${esc(t.id)}">Continuar confirmação</button>`
                : ""}
              ${efficacySurvey(t) && efficacyAvailable(t) && p &&
                !respostasEficacia.some(r =>
                  String(r.turmaId) === String(t.id) &&
                  String(r.participanteId) === String(p.id)
                )
                ? `<button class="btn outline tiny" data-answer-efficacy="${esc(t.id)}">Responder eficácia</button>`
                : ""}
              ${reacted ? "<small>Pesquisa de reação respondida</small>" : ""}
            </div>`;
          }).join("")}
        </div>`
      : '<p class="empty">Não há treinamentos vinculados ao seu cadastro.</p>'
    );
  }

  function collaboratorSurveys() {
    const mine = myTurmas();

    const rows = mine.map(t => {
      const p = findMyParticipant(t);
      if (!p) return "";

      const reactionDone = !!reactionAnswer(t.id, p.id);
      const efficacy = efficacySurvey(t);
      const efficacyDone = respostasEficacia.some(r =>
        String(r.turmaId) === String(t.id) &&
        String(r.participanteId) === String(p.id)
      );

      return `<div class="survey-row">
        <div><b>${esc(t.nome)}</b><small>${fmtDate(t.data)}</small></div>
        <div>${reactionDone
          ? statusBadge("Reação respondida", "green")
          : statusBadge("Reação pendente", "yellow")}</div>
        <div>${efficacy
          ? (efficacyDone
            ? statusBadge("Eficácia respondida", "green")
            : efficacyAvailable(t)
              ? statusBadge("Eficácia disponível", "blue")
              : statusBadge("Eficácia após 90 dias", "gray"))
          : statusBadge("Sem pesquisa de eficácia", "gray")}</div>
        ${!reactionDone
          ? `<button class="btn tiny primary" data-confirm-turma="${esc(t.id)}">Responder reação</button>`
          : ""}
        ${efficacy && efficacyAvailable(t) && !efficacyDone
          ? `<button class="btn tiny outline" data-answer-efficacy="${esc(t.id)}">Responder eficácia</button>`
          : ""}
      </div>`;
    }).join("");

    return card("Pesquisas pendentes", rows || '<p class="empty">Nenhuma pesquisa vinculada ao seu cadastro.</p>');
  }

  function collaboratorHistory() {
    const mine = myTurmas();

    return card("Meu histórico", `
      <div class="table-wrap">
        <table>
          <thead>
            <tr><th>Treinamento</th><th>Data</th><th>Presença</th><th>Reação</th><th>Eficácia</th></tr>
          </thead>
          <tbody>
            ${mine.map(t => {
              const p = findMyParticipant(t);
              return `<tr>
                <td>${esc(t.nome)}</td>
                <td>${fmtDate(t.data)}</td>
                <td>${p && hasPresence(t.id, p.id) ? "Confirmada" : "Pendente"}</td>
                <td>${p && reactionAnswer(t.id, p.id) ? "Respondida" : "Pendente"}</td>
                <td>${p && respostasEficacia.some(r =>
                  String(r.turmaId) === String(t.id) &&
                  String(r.participanteId) === String(p.id)
                ) ? "Respondida" : efficacySurvey(t) ? "Pendente" : "—"}</td>
              </tr>`;
            }).join("")}
          </tbody>
        </table>
      </div>
    `);
  }

  let activeSurveyMode = "";

  function reactionForm(t, p) {
    if (reactionAnswer(t.id, p.id)) {
      return `${button("← Voltar", "back-col", "btn outline")}
        ${card("Pesquisa já respondida", "Sua avaliação deste treinamento já foi registrada.")}`;
    }

    if (!pesquisaReacao || !(pesquisaReacao.perguntas || []).length) {
      return `${button("← Voltar", "back-col", "btn outline")}
        ${card("Pesquisa indisponível", "O administrador ainda não configurou as perguntas da pesquisa de reação.")}`;
    }

    const survey = pesquisaReacao;

    return `${button("← Voltar", "back-col", "btn outline")}
      ${card(esc(survey.titulo || "Pesquisa de reação"), `
        <p class="muted">${esc(t.nome)} · ${esc(survey.descricao || "")}</p>
        <p class="muted">Escala de avaliação: 1 = Muito ruim | 5 = Muito bom.</p>
        <form id="form-reaction" data-turma="${esc(t.id)}" data-part="${esc(p.id)}">
          <label>De modo geral, como você avalia este treinamento?
            <select name="nota" required>
              <option value="">Selecione de 1 a 5</option>
              <option value="1">1</option>
<option value="2">2</option>
<option value="3">3</option>
<option value="4">4</option>
<option value="5">5</option>
            </select>
          </label>
        ${(survey.perguntas || []).map((q, i) => `
  <label>${esc(q.texto)}
    <select name="extra${i}" ${q.obrigatoria === false ? "" : "required"}>
      <option value="">Selecione uma opção</option>
      <option value="1">1</option>
<option value="2">2</option>
<option value="3">3</option>
<option value="4">4</option>
<option value="5">5</option>
    </select>
  </label>
`).join("")}
          <label>Comentários adicionais
            <textarea name="comentario" placeholder="Compartilhe sua opinião (opcional)"></textarea>
          </label>
          <div class="form-actions">
            <button class="btn primary">Enviar avaliação e continuar</button>
          </div>
        </form>
      `)}`;
  }

  function efficacyResponseForm(t, p) {
    const survey = efficacySurvey(t);

    if (!survey || !efficacyAvailable(t)) {
      return '<p class="empty">Pesquisa ainda não disponível.</p>';
    }

    return `${button("← Voltar", "back-col", "btn outline")}
      ${card(esc(survey.titulo), `
        <p class="muted">${esc(t.nome)}</p>
        <form id="form-efficacy-response" data-turma="${esc(t.id)}" data-part="${esc(p.id)}">
          ${survey.perguntas.map((q, i) => `
            <label>${esc(q.texto)} ${q.obrigatoria === false ? "(opcional)" : "*"}
              ${q.tipo === "nota"
                ? `<select name="a${i}" ${q.obrigatoria === false ? "" : "required"}>
                    <option value="">Selecione</option>
                    ${[1, 2, 3, 4, 5].map(n => `<option value="${n}">${n}</option>`).join("")}
                  </select>`
                : q.tipo === "multipla"
                  ? `<select name="a${i}" ${q.obrigatoria === false ? "" : "required"}>
                      <option value="">Selecione</option>
                      ${(q.opcoes || []).map(o => `<option>${esc(o)}</option>`).join("")}
                    </select>`
                  : `<textarea name="a${i}" ${q.obrigatoria === false ? "" : "required"}></textarea>`
              }
            </label>
          `).join("")}
          <div class="form-actions">
            <button class="btn primary">Enviar respostas</button>
          </div>
        </form>
      `)}`;
  }

  function collaboratorConfirm(t, p) {
    const reaction = !!reactionAnswer(t.id, p.id);

    return `${button("← Voltar", "back-col", "btn outline")}
      ${card("Confirmação de presença", `
        <p class="muted"><b>${esc(p.nome)}</b> · ${esc(t.nome)} · ${fmtDate(t.data)}</p>
        ${!reaction
          ? `<div class="notice warning">Antes de confirmar sua presença, responda à pesquisa de reação. Esta etapa é obrigatória.</div>
             ${button("Responder pesquisa de reação", "open-reaction", "btn primary")}`
          : `<p class="notice success">Pesquisa de reação concluída. Agora registre sua presença.</p>
             <form id="form-presence">
               <label>CPF cadastrado
                 <input name="cpf" inputmode="numeric" required value="${esc(activeSession.cpf || p.cpf || "")}" placeholder="CPF">
               </label>
               <label>Foto de confirmação</label>
               <div class="camera-box">
                 ${cameraFoto
                   ? `<img src="${cameraFoto}" alt="Foto capturada">`
                   : '<video id="camera-video" autoplay playsinline muted></video>'}
               </div>
               <div class="action-row">
                 ${cameraFoto
                   ? button("Tirar novamente", "retake-photo", "btn outline")
                   : button("Capturar foto", "capture-photo", "btn outline")}
               </div>
               <p class="hint">A confirmação será registrada com data, hora e foto.</p>
               <button class="btn primary full" ${salvando ? "disabled" : ""}>
                 ${salvando ? "Salvando…" : "Confirmar presença"}
               </button>
             </form>`
        }
      `)}`;
  }

  function renderCollaborator() {
    let content = colaboradorPage === "pesquisas"
      ? collaboratorSurveys()
      : colaboradorPage === "historico"
        ? collaboratorHistory()
        : collaboratorTrainings();

    if (turmaConfirmacao) {
      const t = turmaById(turmaConfirmacao);
      const p = findMyParticipant(t);

      if (activeSurveyMode === "reaction" && t && p) {
        content = reactionForm(t, p);
      } else if (activeSurveyMode === "efficacy" && t && p) {
        content = efficacyResponseForm(t, p);
      } else if (t && p) {
        content = collaboratorConfirm(t, p);
      }
    }

    return collaboratorLayout(content);
  }

  // =========================================================
  // CÂMERA
  // =========================================================

  function stopCamera() {
    if (cameraStream) {
      cameraStream.getTracks().forEach(track => track.stop());
      cameraStream = null;
    }
  }

  async function startCamera() {
    try {
      stopCamera();

      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Câmera indisponível. Acesse o sistema por HTTPS.");
      }

      cameraStream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user" },
        audio: false
      });

      const video = $("#camera-video");

      if (video) {
        video.srcObject = cameraStream;
        await video.play();
      }
    } catch (e) {
      alert("Não foi possível acessar a câmera: " + e.message);
    }
  }

  function capturePhoto() {
    const video = $("#camera-video");

    if (!video || !video.videoWidth) {
      alert("Aguarde a câmera iniciar.");
      return;
    }

    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;

    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0);

    cameraFoto = canvas.toDataURL("image/jpeg", 0.75);
    stopCamera();
    render();
  }

  // =========================================================
  // IMPORTAÇÃO EXCEL
  // Requer SheetJS carregado no index.html.
  // =========================================================

  async function importExcel(form) {
    const file = form.querySelector('[name="arquivo"]')?.files?.[0];

    if (!file) {
      alert("Selecione uma planilha Excel.");
      return;
    }

    if (!window.XLSX) {
      alert("O leitor Excel não foi carregado. Verifique a conexão com a internet e o index.html.");
      return;
    }

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: "array" });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json(sheet, { defval: "" });

      if (!rows.length) {
        alert("A planilha está vazia.");
        return;
      }

      const normalizeKey = value =>
        String(value || "")
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase()
          .trim();

      const get = (row, name) => {
        const key = Object.keys(row).find(k =>
          normalizeKey(k) === normalizeKey(name)
        );
        return key ? String(row[key] ?? "").trim() : "";
      };

      let added = 0;
      let skipped = 0;
      const errors = [];

      rows.forEach((row, index) => {
        const nome = get(row, "Nome");
        const matricula = get(row, "Matrícula") || get(row, "Matricula");
        const cpf = digits(get(row, "CPF"));
        const area = get(row, "Área") || get(row, "Area");
        const cargo = get(row, "Cargo");
        const perfilRaw = normalizeKey(get(row, "Perfil") || "colaborador");
        const senha = get(row, "Senha");

        if (!nome || !matricula) {
          skipped++;
          errors.push(`Linha ${index + 2}: nome ou matrícula não informado.`);
          return;
        }

        if (cpf && cpf.length !== 11) {
          skipped++;
          errors.push(`Linha ${index + 2}: CPF deve conter 11 números.`);
          return;
        }

        const exists = colaboradores.some(c =>
          digits(c.matricula) === digits(matricula) ||
          (cpf && digits(c.cpf) === cpf)
        );

        if (exists) {
          skipped++;
          return;
        }

        let perfis = ["colaborador"];

        if (perfilRaw === "instrutor") {
          perfis = ["instrutor"];
        } else if (perfilRaw === "ambos") {
          perfis = ["instrutor", "colaborador"];
        } else if (perfilRaw !== "colaborador") {
          skipped++;
          errors.push(`Linha ${index + 2}: perfil inválido.`);
          return;
        }

        colaboradores.push({
          id: uid("col"),
          nome,
          matricula,
          cpf: cpf || "",
          area,
          cargo,
          perfil: perfis.length > 1 ? "ambos" : perfis[0],
          perfis,
          senha: senha || "",
          ativo: true,
          criadoEm: new Date().toISOString()
        });

        added++;
      });

      if (!added) {
        alert("Nenhum colaborador novo foi importado.\nIgnorados: " + skipped +
          (errors.length ? "\n\n" + errors.slice(0, 8).join("\n") : ""));
        return;
      }

      if (await persistOrAlert()) {
        alert(
          `Importação concluída!\n\n` +
          `Incluídos: ${added}\n` +
          `Ignorados: ${skipped}` +
          (errors.length ? "\n\n" + errors.slice(0, 8).join("\n") : "")
        );
        render();
      }
    } catch (e) {
      alert("Erro ao importar Excel: " + e.message);
    }
  }

  // =========================================================
  // EXPORTAÇÃO CSV
  // =========================================================

  function exportCsv(filename, rows) {
    if (!rows.length) {
      alert("Não há dados para exportar.");
      return;
    }

    const columns = [...new Set(rows.flatMap(r => Object.keys(r)))];

    const csvCell = value => {
      let text = value == null ? "" :
        typeof value === "object" ? JSON.stringify(value) : String(value);

      return '"' + text.replace(/"/g, '""') + '"';
    };

    const csv = [
      columns.map(csvCell).join(";"),
      ...rows.map(row => columns.map(c => csvCell(row[c])).join(";"))
    ].join("\r\n");

    const blob = new Blob(["\uFEFF" + csv], {
      type: "text/csv;charset=utf-8"
    });

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");

    a.href = url;
    a.download = filename;
    a.click();

    URL.revokeObjectURL(url);
  }

  // =========================================================
  // FORMULÁRIOS
  // =========================================================

  async function handleSubmit(form) {
    const fd = new FormData(form);
    const data = Object.fromEntries(fd.entries());

    if (form.id === "login-form") {
      loginSubmit(form);
      return;
    }

    if (form.id === "form-import-xlsx") {
      await importExcel(form);
      return;
    }

    if (form.id === "form-colab") {
  const cpf = digits(data.cpf);
  const matricula = digits(data.matricula);
  const editando = colaboradorEditandoIndex !== null;
  const index = colaboradorEditandoIndex;

  if (!data.nome.trim() || !matricula) {
    alert("Informe nome e matrícula.");
    return;
  }

  if (cpf && cpf.length !== 11) {
    alert("O CPF deve conter 11 números.");
    return;
  }

  if (colaboradores.some((c, i) =>
    i !== index &&
    (
      digits(c.matricula) === matricula ||
      (cpf && digits(c.cpf) === cpf)
    )
  )) {
    alert("Já existe um colaborador com esta matrícula ou CPF.");
    return;
  }

  const perfis = data.perfil === "ambos"
    ? ["instrutor", "colaborador"]
    : [data.perfil];

  if (editando) {
    const anterior = { ...colaboradores[index] };

    colaboradores[index] = {
      ...anterior,
      nome: data.nome.trim(),
      matricula: data.matricula.trim(),
      cpf,
      area: data.area.trim(),
      cargo: data.cargo.trim(),
      perfil: data.perfil,
      perfis,
      senha: data.senha || anterior.senha || ""
    };

    if (await persistOrAlert()) {
      colaboradorEditandoIndex = null;
      render();
    } else {
      colaboradores[index] = anterior;
    }

    return;
  }

  colaboradores.push({
    id: uid("col"),
    nome: data.nome.trim(),
    matricula: data.matricula.trim(),
    cpf,
    area: data.area.trim(),
    cargo: data.cargo.trim(),
    perfil: data.perfil,
    perfis,
    senha: data.senha || "",
    ativo: true,
    criadoEm: new Date().toISOString()
  });

  if (await persistOrAlert()) render();
  return;
}

    if (form.id === "form-turma") {
      const selected = $$('input[name="participantes"]:checked', form)
        .map(input => colaboradores.find(c => c.id === input.value))
        .filter(Boolean);

      const manual = extraParticipants.map(p => ({ ...p }));

      const participants = [
        ...selected.map(c => ({
          id: uid("part"),
          colaboradorId: c.id,
          nome: c.nome,
          matricula: c.matricula,
          cpf: c.cpf || ""
        })),
        ...manual
      ];

      if (turmas.some(t =>
        !t.arquivada &&
        t.nome.toLowerCase() === String(data.nome).trim().toLowerCase() &&
        t.data === data.data &&
        t.criadoPorColaboradorId === activeSession?.colaboradorId
      )) {
        alert("Você já cadastrou um treinamento com esse nome e data.");
        return;
      }

      const turma = {
        id: uid("turma"),
        nome: String(data.nome || "").trim(),
        instrutor: String(data.instrutor || "").trim(),
        data: data.data,
        horario: data.horario || "",
        local: data.local || "",
        carga: data.carga || data.cargaHoraria || "",
        cargaHoraria: data.cargaHoraria || "",
        conteudo: data.conteudo || data.descricao || "",
        participantes: participants,
        status: "aberta",
        arquivada: false,
        criadoEm: Date.now(),
        criadoPorColaboradorId: activeSession?.colaboradorId || null,
        criadoPorMatricula: activeSession?.matricula || "",
        criadoPorCpf: activeSession?.cpf || ""
      };

      turmas.unshift(turma);
      extraParticipants = [];

      if (await persistOrAlert()) {
        alert("Treinamento cadastrado com sucesso!");
        instrutorPage = "turmas";
        render();
      }
      return;
    }

    if (form.id === "form-reacao") {
      const perguntas = String(data.perguntas || "")
        .split("\n").map(x => x.trim()).filter(Boolean);

      if (!perguntas.length) {
        alert("Cadastre pelo menos uma pergunta.");
        return;
      }

      pesquisaReacao = {
        titulo: "Pesquisa de reação",
        perguntas: perguntas.map(texto => ({ texto, obrigatoria: true })),
        atualizadoEm: new Date().toISOString()
      };

      if (await persistOrAlert()) {
        alert("Pesquisa de reação atualizada.");
        render();
      }
      return;
    }

    if (form.id === "form-eficacia") {
      const turma = turmaById(data.turmaId);
      const perguntas = String(data.perguntas || "")
        .split("\n").map(x => x.trim()).filter(Boolean);

      if (!turma || !perguntas.length) {
        alert("Selecione um treinamento e cadastre pelo menos uma pergunta.");
        return;
      }

      turma.pesquisaEficacia = {
        titulo: "Pesquisa de eficácia",
        perguntas: perguntas.map(texto => ({
          texto,
          tipo: "aberta",
          obrigatoria: true
        })),
        criadoEm: new Date().toISOString()
      };

      if (await persistOrAlert()) {
        alert("Pesquisa de eficácia cadastrada.");
        render();
      }
      return;
    }

    if (form.id === "form-efficacy") {
      const turma = turmaById(form.dataset.turma);

      if (!turma) return;

      const texts = $$('input[name="qtext"]', form);
      const types = $$('select[name="qtype"]', form);
      const options = $$('input[name="qoptions"]', form);
      const required = $$('input[name="qrequired"]', form);

      const perguntas = texts.map((input, i) => ({
        texto: input.value.trim(),
        tipo: types[i]?.value || "aberta",
        opcoes: (options[i]?.value || "")
          .split(";").map(x => x.trim()).filter(Boolean),
        obrigatoria: !!required[i]?.checked
      })).filter(q => q.texto);

      if (!perguntas.length) {
        alert("Adicione pelo menos uma pergunta.");
        return;
      }

      turma.pesquisaEficacia = {
        titulo: data.titulo || "Pesquisa de eficácia",
        perguntas,
        criadoEm: new Date().toISOString()
      };

      if (await persistOrAlert()) {
        alert("Pesquisa de eficácia salva.");
        turmaEficaciaId = null;
        render();
      }
      return;
    }

    if (form.id === "form-reaction") {
      const turma = turmaById(form.dataset.turma);
      const participantId = form.dataset.part;
      const participant = turma?.participantes?.find(p =>
        String(p.id) === String(participantId)
      );

      if (!turma || !participant) return;

      if (reactionAnswer(turma.id, participant.id)) {
        alert("Esta pesquisa já foi respondida.");
        return;
      }

      const extras = {};
      (pesquisaReacao?.perguntas || []).forEach((q, i) => {
        extras[q.texto] = data["extra" + i] || "";
      });

      respostasReacao.push({
        id: uid("reacao"),
        turmaId: turma.id,
        participanteId: participant.id,
        participanteNome: participant.nome,
        nota: Number(data.nota),
        respostas: extras,
        comentario: data.comentario || "",
        respondidoEm: new Date().toISOString()
      });

      if (await persistOrAlert()) {
        activeSurveyMode = "";
        render();
        alert("Avaliação registrada. Agora você pode confirmar sua presença.");
      }
      return;
    }

    if (form.id === "form-presence") {
      const turma = turmaById(turmaConfirmacao);
      const participant = findMyParticipant(turma);
      const cpf = digits(data.cpf);

      if (!turma || !participant) return;

      if (!reactionAnswer(turma.id, participant.id)) {
        alert("Responda à pesquisa de reação antes de confirmar a presença.");
        return;
      }

      if (cpf.length !== 11) {
        alert("Informe um CPF válido com 11 números.");
        return;
      }

      if (!cameraFoto) {
        alert("Capture uma foto antes de confirmar.");
        return;
      }

      if (hasPresence(turma.id, participant.id)) {
        alert("Sua presença já foi confirmada.");
        return;
      }

      presenceList(turma.id).push({
        id: uid("presenca"),
        participanteId: participant.id,
        participanteNome: participant.nome,
        cpf,
        foto: cameraFoto,
        confirmadoEm: new Date().toISOString()
      });

      salvando = true;
      const ok = await persistOrAlert();
      salvando = false;

      if (ok) {
        cameraFoto = null;
        turmaConfirmacao = null;
        activeSurveyMode = "";
        stopCamera();
        alert("Presença confirmada com sucesso!");
        render();
      }
      return;
    }

    if (form.id === "form-efficacy-response") {
      const turma = turmaById(form.dataset.turma);
      const participantId = form.dataset.part;
      const participant = turma?.participantes?.find(p =>
        String(p.id) === String(participantId)
      );

      if (!turma || !participant || !efficacyAvailable(turma)) return;

      const already = respostasEficacia.some(r =>
        String(r.turmaId) === String(turma.id) &&
        String(r.participanteId) === String(participant.id)
      );

      if (already) {
        alert("Você já respondeu esta pesquisa.");
        return;
      }

      const survey = efficacySurvey(turma);
      const answers = {};

      survey.perguntas.forEach((q, i) => {
        answers[q.texto] = data["a" + i] || "";
      });

      respostasEficacia.push({
        id: uid("eficacia"),
        turmaId: turma.id,
        participanteId: participant.id,
        participanteNome: participant.nome,
        respostas: answers,
        respondidoEm: new Date().toISOString()
      });

      if (await persistOrAlert()) {
        turmaConfirmacao = null;
        activeSurveyMode = "";
        alert("Pesquisa de eficácia enviada.");
        render();
      }
    }
  }

  // =========================================================
  // AÇÕES DOS BOTÕES
  // =========================================================

  async function handleAction(action, element) {
    switch (action) {
      case "cancel-edit-colab": {
  colaboradorEditandoIndex = null;
  render();
  return;
}
      case "home":
        goHome();
        break;

      case "add-extra": {
        const input = $("#extra-nome");
        const nome = input?.value.trim();

        if (!nome) {
          alert("Informe o nome do participante.");
          return;
        }

        extraParticipants.push({
          id: uid("part"),
          nome,
          matricula: "",
          cpf: ""
        });

        const list = $("#extras-list");
        if (list) {
          list.innerHTML = extraParticipants.map(p =>
            `<div class="extra-person">${esc(p.nome)}</div>`
          ).join("");
        }

        input.value = "";
        break;
      }

      case "capture-photo":
        await startCamera();
        break;

      case "retake-photo":
        cameraFoto = null;
        render();
        await startCamera();
        break;

      case "back-turmas":
        turmaSelecionadaId = null;
        render();
        break;

      case "toggle-turma": {
        const t = turmaById(turmaSelecionadaId);
        if (!t) return;

        t.status = t.status === "encerrada" ? "aberta" : "encerrada";

        if (await persistOrAlert()) render();
        break;
      }

      case "back-efficacy":
        turmaEficaciaId = null;
        render();
        break;

      case "back-col":
        turmaConfirmacao = null;
        activeSurveyMode = "";
        cameraFoto = null;
        stopCamera();
        render();
        break;

      case "open-reaction":
        activeSurveyMode = "reaction";
        render();
        break;

      case "export-colaboradores":
        exportCsv("colaboradores.csv", colaboradores);
        break;

      case "export-turmas":
        exportCsv("treinamentos.csv", turmas.map(t => ({
          nome: t.nome,
          instrutor: t.instrutor,
          data: t.data,
          carga: t.carga,
          status: t.status,
          participantes: (t.participantes || []).length,
          arquivada: !!t.arquivada
        })));
        break;

      case "export-presencas": {
        const rows = [];

        Object.entries(confirmacoesPorTurma).forEach(([turmaId, entries]) => {
          const t = turmaById(turmaId);

          (entries || []).forEach(p => rows.push({
            treinamento: t?.nome || "",
            participante: p.participanteNome || "",
            cpf: p.cpf || "",
            confirmadoEm: p.confirmadoEm || ""
          }));
        });

        exportCsv("presencas.csv", rows);
        break;
      }

      case "export-pesquisas":
        exportCsv("pesquisas.csv", [
          ...respostasReacao.map(r => ({
            tipo: "Reação",
            treinamento: turmaById(r.turmaId)?.nome || "",
            participante: r.participanteNome,
            nota: r.nota,
            respostas: r.respostas,
            comentario: r.comentario
          })),
          ...respostasEficacia.map(r => ({
            tipo: "Eficácia",
            treinamento: turmaById(r.turmaId)?.nome || "",
            participante: r.participanteNome,
            respostas: r.respostas
          }))
        ]);
        break;
    }
  }

  // =========================================================
  // EVENTOS E RENDERIZAÇÃO
  // =========================================================

  function render() {
    if (!root) {
      console.error("Elemento #app não encontrado no index.html.");
      return;
    }

    if (view === "home") {
      root.innerHTML = renderHome();
    } else if (view === "admin") {
      renderAdmin();
    } else if (view === "instrutor") {
      root.innerHTML = renderInstructor();
    } else if (view === "colaborador") {
      root.innerHTML = renderCollaborator();
    } else {
      root.innerHTML = loginScreen();
    }

    if (view === "colaborador" && turmaConfirmacao &&
        !cameraFoto && !activeSurveyMode) {
      startCamera();
    }
  }

  root?.addEventListener("click", async event => {
    const roleButton = event.target.closest("[data-role]");
    if (roleButton) {
      selectedRole = roleButton.dataset.role;
      view = "login";
      render();
      return;
    }

    const adminButton = event.target.closest("[data-admin-page]");
    if (adminButton) {
      adminPage = adminButton.dataset.adminPage;
      render();
      return;
    }

    const instButton = event.target.closest("[data-inst-page]");
    if (instButton) {
      instrutorPage = instButton.dataset.instPage;
      turmaSelecionadaId = null;
      turmaEficaciaId = null;
      render();
      return;
    }

    const colButton = event.target.closest("[data-col-page]");
    if (colButton) {
      colaboradorPage = colButton.dataset.colPage;
      turmaConfirmacao = null;
      activeSurveyMode = "";
      render();
      return;
    }
const deleteButton = event.target.closest("[data-delete-turma]");
if (deleteButton) {
  const id = deleteButton.dataset.deleteTurma;
  const turma = turmaById(id);

  if (!turma) return;

  const confirmar = confirm(
    `Tem certeza que deseja excluir o treinamento "${turma.nome}"?\n\n` +
    "Esta ação apagará também participantes, presenças e avaliações vinculadas. Não será possível recuperar esses dados."
  );

  if (!confirmar) return;

  const turmasAntes = turmas;
  const presencasAntes = confirmacoesPorTurma;
  const reacoesAntes = respostasReacao;
  const eficaciasAntes = respostasEficacia;

  turmas = turmas.filter(t => String(t.id) !== String(id));
  delete confirmacoesPorTurma[id];

  respostasReacao = respostasReacao.filter(
    r => String(r.turmaId) !== String(id)
  );

  respostasEficacia = respostasEficacia.filter(
    r => String(r.turmaId) !== String(id)
  );

  if (await persistOrAlert()) {
    if (String(turmaSelecionadaId) === String(id)) {
      turmaSelecionadaId = null;
    }

    if (String(turmaEficaciaId) === String(id)) {
      turmaEficaciaId = null;
    }

    if (String(turmaConfirmacao) === String(id)) {
      turmaConfirmacao = null;
    }

    alert("Treinamento e registros vinculados excluídos com sucesso.");
    render();
  } else {
    turmas = turmasAntes;
    confirmacoesPorTurma = presencasAntes;
    respostasReacao = reacoesAntes;
    respostasEficacia = eficaciasAntes;
  }

  return;
}
    const archiveButton = event.target.closest("[data-archive-turma]");
    if (archiveButton) {
      const t = turmaById(archiveButton.dataset.archiveTurma);
      if (!t) return;

      t.arquivada = !t.arquivada;

      if (await persistOrAlert()) {
        alert(t.arquivada
          ? "Treinamento arquivado. Os registros foram preservados."
          : "Treinamento reativado.");
        render();
      }
      return;
    }
const editColab = event.target.closest("[data-edit-colab]");
if (editColab) {
  const index = Number(editColab.dataset.editColab);
  const c = colaboradores[index];
  const form = root.querySelector("#form-colab");

  if (!c || !form) return;

  colaboradorEditandoIndex = index;

  form.elements.namedItem("nome").value = c.nome || "";
  form.elements.namedItem("matricula").value = c.matricula || "";
  form.elements.namedItem("area").value = c.area || "";
  form.elements.namedItem("cargo").value = c.cargo || "";
  form.elements.namedItem("cpf").value = c.cpf || "";
  form.elements.namedItem("perfil").value = c.perfil || "colaborador";
  form.elements.namedItem("senha").value = "";

  form.scrollIntoView({ behavior: "smooth", block: "center" });
  return;
}
    const toggleColab = event.target.closest("[data-toggle-colab]");
    if (toggleColab) {
      const c = colaboradores[Number(toggleColab.dataset.toggleColab)];
      if (!c) return;

      c.ativo = c.ativo === false;

      if (await persistOrAlert()) render();
      return;
    }

    const openTurma = event.target.closest("[data-open-turma]");
    if (openTurma) {
      turmaSelecionadaId = openTurma.dataset.openTurma;
      render();
      return;
    }

    const confirmButton = event.target.closest("[data-confirm-turma]");
    if (confirmButton) {
      turmaConfirmacao = confirmButton.dataset.confirmTurma;
      activeSurveyMode = "";
      cameraFoto = null;
      render();
      return;
    }

    const efficacyButton = event.target.closest("[data-efficacy-turma]");
    if (efficacyButton) {
      turmaEficaciaId = efficacyButton.dataset.efficacyTurma;
      render();
      return;
    }

    const answerEfficacy = event.target.closest("[data-answer-efficacy]");
    if (answerEfficacy) {
      turmaConfirmacao = answerEfficacy.dataset.answerEfficacy;
      activeSurveyMode = "efficacy";
      render();
      return;
    }

    const removeQuestion = event.target.closest("[data-remove-eq]");
    if (removeQuestion) {
      const form = $("#form-efficacy");
      const question = removeQuestion.closest(".question-edit");
      question?.remove();

      $$(".question-edit", form).forEach((item, index) => {
        const check = $('input[name="qrequired"]', item);
        if (check) check.value = index;
      });
      return;
    }

    const actionButton = event.target.closest("[data-action]");
    if (actionButton) {
      await handleAction(actionButton.dataset.action, actionButton);
    }
  });

  root?.addEventListener("submit", async event => {
    const form = event.target.closest("form");

    if (!form) return;

    event.preventDefault();

    if (form.id === "login-form") {
      loginSubmit(form);
      return;
    }

    if (salvando) return;

    await handleSubmit(form);
  });

  root?.addEventListener("click", event => {
    if (event.target.closest('[data-action="add-eff-question"]')) {
      const container = $("#eff-questions");
      if (!container) return;

      const index = $$(".question-edit", container).length;
      container.insertAdjacentHTML(
        "beforeend",
        effQuestionHtml({}, index)
      );
    }
  });

  // =========================================================
  // INICIALIZAÇÃO
  // =========================================================

  async function init() {
    if (!root) {
      console.error("O index.html precisa conter <div id='app'></div>.");
      return;
    }

    root.innerHTML = `
      <main class="loading-screen">
        <div class="loader"></div>
        <p>Carregando Controle de Presença...</p>
      </main>
    `;

    try {
      await loadDb();
      dbReady = true;
      dbError = "";
      render();
    } catch (error) {
      console.error("Falha ao carregar banco:", error);
      dbReady = false;
      dbError = error.message;
      view = "home";
      render();
    }
  }

  init();

})();

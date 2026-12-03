// Estado, navegação entre telas e ligação dos eventos da interface.
(() => {
  let currentSession = null;
  let currentLabelData = null; // { produto, codigo, ean, lote, fabricacao, validade, quantidade, fotoDataUrl, matchedItemId }
  const screenStack = [];

  // Uma entrega pode trazer várias NFs misturadas no mesmo caminhão — nesse
  // modo, a tela de importar NF não cria uma sessão nova, ela junta os itens
  // da NF importada na conferência que já está em andamento.
  let mergeMode = false;
  let stagingItens = null;

  function itensEmEdicao() {
    return mergeMode ? stagingItens : currentSession.itens;
  }

  let filtroConferencia = "";

  function limparFiltroConferencia() {
    filtroConferencia = "";
    const campo = $("#busca-item-conferencia");
    if (campo) campo.value = "";
  }

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function showLoading(text) {
    $("#loading-text").textContent = text || "Processando…";
    $("#loading-overlay").hidden = false;
  }
  function hideLoading() {
    $("#loading-overlay").hidden = true;
  }
  function setLoadingText(text) {
    $("#loading-text").textContent = text;
  }

  $("#btn-cancelar-loading").addEventListener("click", () => {
    hideLoading();
    OcrParser.terminate();
  });

  function showScreen(id, title, push = true) {
    const current = $(".screen.active");
    if (push && current) screenStack.push({ id: current.id, title: $("#topbar-title").textContent });
    $$(".screen").forEach((s) => s.classList.remove("active"));
    $(`#${id}`).classList.add("active");
    $("#topbar-title").textContent = title;
    $("#btn-back").hidden = screenStack.length === 0;
    window.scrollTo(0, 0);
    armarGuardaVoltar();
  }

  // O botão/gesto "voltar" do Android saía do app (e a tela atual se perdia).
  // Mantém uma entrada no histórico do navegador pra ele voltar só uma tela.
  let guardaVoltar = false;
  function armarGuardaVoltar() {
    if (!guardaVoltar && screenStack.length) {
      history.pushState({ app: true }, "");
      guardaVoltar = true;
    }
  }
  window.addEventListener("popstate", () => {
    guardaVoltar = false;
    if ($("#loading-overlay").hidden) goBack();
    armarGuardaVoltar();
  });
  document.addEventListener("click", armarGuardaVoltar);

  // A NF é gravada assim que é importada (e a cada ajuste na revisão), pra não
  // se perder se ela voltar de tela ou o navegador recarregar o app.
  let timerRascunho = null;
  function salvarRascunho() {
    clearTimeout(timerRascunho);
    if (!currentSession) return;
    const numeroNF = $("#input-numero-nf").value.trim();
    const fornecedor = $("#input-fornecedor").value.trim();
    if (mergeMode) {
      if (!stagingItens) return;
      currentSession.nfPendente = { itens: stagingItens, numeroNF, fornecedor };
    } else if (currentSession.emRevisao) {
      currentSession.numeroNF = numeroNF;
      currentSession.fornecedor = fornecedor;
      if (!currentSession.itens.length && !numeroNF) return; // em branco: nada a guardar ainda
    } else {
      return;
    }
    Db.saveSession(currentSession).catch((err) => alert("Não consegui salvar a NF no celular: " + (err && err.message)));
  }
  function agendarRascunho() {
    clearTimeout(timerRascunho);
    timerRascunho = setTimeout(salvarRascunho, 400);
  }
  $("#screen-review-nf").addEventListener("input", agendarRascunho);
  $("#screen-review-nf").addEventListener("click", agendarRascunho);

  // Se o celular reiniciar o app no meio da importação, avisa em qual etapa foi.
  const CHAVE_IMPORT = "importEmAndamento";
  function marcarImportacao(etapa) {
    localStorage.setItem(CHAVE_IMPORT, JSON.stringify({ etapa, em: Date.now() }));
  }
  function fimImportacao() {
    localStorage.removeItem(CHAVE_IMPORT);
  }
  function avisarImportacaoInterrompida() {
    const dados = JSON.parse(localStorage.getItem(CHAVE_IMPORT) || "null");
    fimImportacao();
    if (!dados || Date.now() - dados.em > 10 * 60 * 1000) return;
    const el = $("#erro-global");
    el.textContent = `A importação anterior foi interrompida: o celular reiniciou o app enquanto estava ${dados.etapa}. Tente importar de novo e, se repetir, tire um print deste aviso. (toque pra fechar)`;
    el.hidden = false;
  }
  ["input-xml", "input-pdf", "input-foto-nf"].forEach((id) => {
    const campo = $(`#${id}`);
    campo.addEventListener("click", () => marcarImportacao("escolhendo o arquivo"));
    campo.addEventListener("cancel", fimImportacao);
    campo.addEventListener("change", () => marcarImportacao("lendo o arquivo"), true);
  });

  function goBack() {
    const prev = screenStack.pop();
    if (!prev) return;
    const saindoDe = $(".screen.active").id;
    if (saindoDe === "screen-scan") BarcodeScanner.parar();
    if (saindoDe === "screen-review-nf") salvarRascunho();
    if (mergeMode && (saindoDe === "screen-review-nf" || saindoDe === "screen-import")) {
      mergeMode = false;
      stagingItens = null;
    }
    $$(".screen").forEach((s) => s.classList.remove("active"));
    $(`#${prev.id}`).classList.add("active");
    $("#topbar-title").textContent = prev.title;
    $("#btn-back").hidden = screenStack.length === 0;
    if (prev.id === "screen-conference") renderConference();
    if (prev.id === "screen-home") renderHome();
  }

  // IDs de item precisam ser únicos na conferência inteira — com várias NFs
  // juntas, ids como "ocr_1" repetiam entre notas e a quantidade digitada num
  // item acabava sendo gravada em outro (e o item "zerava" na tela).
  let uidSeq = 0;
  function novoItemId() {
    uidSeq += 1;
    return `item_${Date.now().toString(36)}_${uidSeq}_${Math.random().toString(36).slice(2, 6)}`;
  }

  // Conferências salvas antes dessa correção podem ter ids repetidos: renomeia
  // só os repetidos (o primeiro de cada id é mantido).
  function garantirIdsUnicos(session) {
    const vistos = new Set();
    let mudou = false;
    session.itens.forEach((it) => {
      if (!it.id || vistos.has(it.id)) { it.id = novoItemId(); mudou = true; }
      vistos.add(it.id);
    });
    return mudou;
  }

  function newSessionId() {
    return `s_${Date.now()}`;
  }

  function fileToText(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsText(file);
    });
  }
  function fileToArrayBuffer(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsArrayBuffer(file);
    });
  }
  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }
  function dataUrlToImage(dataUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = reject;
      img.src = dataUrl;
    });
  }

  // ---------- HOME ----------

  async function renderCatalogoStatus() {
    const count = await Db.contarCatalogo();
    const el = $("#catalogo-status");
    if (count === 0) {
      el.textContent = "Nenhum catálogo de código de barras importado ainda — sem ele, a leitura de código de barras não reconhece os produtos automaticamente.";
    } else {
      const origem = localStorage.getItem("catalogoOrigem");
      const dataStr = localStorage.getItem("catalogoImportadoEm");
      if (origem === "padrao" && !dataStr) {
        el.textContent = `${count} códigos de barras cadastrados (catálogo já vem pronto no app). Importe um PDF atualizado aqui se algum produto mudar.`;
      } else {
        const data = dataStr ? new Date(dataStr).toLocaleDateString("pt-BR") : "";
        el.textContent = `${count} códigos de barras cadastrados${data ? " · atualizado em " + data : ""}.`;
      }
    }
  }

  // Carrega o catálogo que já vem junto com o app (data/catalogo.json) na
  // primeira vez que abre — só se ainda não tiver nada salvo, pra não
  // sobrescrever um catálogo que ela já tenha importado/atualizado.
  async function carregarCatalogoPadraoSeVazio() {
    const count = await Db.contarCatalogo();
    if (count > 0) return;
    try {
      const resp = await fetch("./data/catalogo.json");
      if (!resp.ok) return;
      const entradas = await resp.json();
      if (!Array.isArray(entradas) || entradas.length === 0) return;
      await Db.saveCatalogo(entradas);
      localStorage.setItem("catalogoOrigem", "padrao");
      localStorage.removeItem("catalogoImportadoEm");
    } catch (e) {
      // sem conexão no primeiro carregamento, ou arquivo não encontrado —
      // sem problema, ela ainda pode importar manualmente na tela inicial.
    }
  }

  $("#input-catalogo").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      showLoading("Lendo catálogo de código de barras…");
      const buffer = await fileToArrayBuffer(file);
      const text = await OcrParser.extractPdfText(buffer);
      const entradas = CatalogParser.parseCatalogo(text);
      hideLoading();
      if (entradas.length === 0) {
        alert("Não consegui reconhecer nenhum código de barras nesse PDF. Confira se é o relatório de GTIN certo.");
        return;
      }
      await Db.saveCatalogo(entradas);
      localStorage.setItem("catalogoOrigem", "manual");
      localStorage.setItem("catalogoImportadoEm", new Date().toISOString());
      await carregarIndiceCatalogo();
      renderCatalogoStatus();
    } catch (err) {
      hideLoading();
      alert("Erro ao importar o catálogo: " + err.message);
    }
    e.target.value = "";
  });

  async function renderHome() {
    renderCatalogoStatus();
    const sessions = await Db.listSessions();
    sessions.sort((a, b) => (b.criadoEm || "").localeCompare(a.criadoEm || ""));
    const el = $("#lista-sessoes");
    if (sessions.length === 0) {
      el.innerHTML = '<p class="hint">Nenhuma conferência salva ainda.</p>';
      return;
    }
    el.innerHTML = sessions.map((s) => {
      const total = s.itens.length;
      const ok = s.itens.filter((i) => i.quantidadeRecebida === i.quantidadeEsperada).length;
      return `<div class="sessao-item" data-id="${s.id}">
        <div class="sessao-info">
          <div class="sessao-nf">${(s.numeroNF || "").includes(",") ? "NFs" : "NF"} ${s.numeroNF || "(sem número)"} — ${s.fornecedor || "sem fornecedor"}</div>
          <div class="sessao-meta">${s.emRevisao ? `NF importada (${total} itens) — toque pra revisar e começar` : `${ok}/${total} itens conferidos`}${s.nfPendente ? " · há uma NF a adicionar" : ""} · ${new Date(s.criadoEm).toLocaleDateString("pt-BR")}</div>
        </div>
        <button class="btn-excluir-sessao" data-id="${s.id}" aria-label="Excluir">🗑</button>
      </div>`;
    }).join("");
    el.querySelectorAll(".sessao-info").forEach((node) => {
      node.addEventListener("click", async () => {
        const id = node.closest(".sessao-item").dataset.id;
        currentSession = await Db.getSession(id);
        if (!catalogoIndex) await carregarIndiceCatalogo();
        if (garantirIdsUnicos(currentSession)) await Db.saveSession(currentSession);
        limparFiltroConferencia();
        if (currentSession.emRevisao) {
          abrirRevisao("Revisar itens da NF", currentSession.numeroNF, currentSession.fornecedor);
          return;
        }
        showScreen("screen-conference", `NF ${currentSession.numeroNF || ""}`, true);
        renderConference();
        const pendente = currentSession.nfPendente;
        if (pendente) {
          if (confirm(`A NF ${pendente.numeroNF || "(sem número)"} foi importada mas ainda não entrou nesta conferência. Revisar agora? (Cancelar descarta essa NF)`)) {
            mergeMode = true;
            stagingItens = pendente.itens;
            abrirRevisao("Revisar itens da nova NF", pendente.numeroNF, pendente.fornecedor);
          } else {
            delete currentSession.nfPendente;
            await Db.saveSession(currentSession);
          }
        }
      });
    });
    el.querySelectorAll(".btn-excluir-sessao").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const s = sessions.find((s) => s.id === btn.dataset.id);
        const nome = `NF ${s.numeroNF || "(sem número)"}`;
        if (confirm(`Excluir a conferência "${nome}"? Não dá pra desfazer.`)) {
          await Db.deleteSession(btn.dataset.id);
          renderHome();
        }
      });
    });
  }

  // ---------- IMPORTAR NF ----------

  function showImportStatus(msg, type) {
    fimImportacao();
    const box = $("#import-status");
    box.hidden = false;
    box.textContent = msg;
    box.className = "status-box" + (type ? ` ${type}` : "");
  }

  async function ocrTextFromCanvas(canvas, label, options = {}) {
    let prepared = OcrParser.resizeToCanvas(canvas, options.maxDim || 1800);
    if (options.preprocess) prepared = OcrParser.preprocessCanvas(prepared);
    return OcrParser.recognize(prepared, (statusLabel, pct) => {
      setLoadingText(pct > 0 ? `${label}: ${statusLabel} (${pct}%)` : `${label}: ${statusLabel}…`);
    });
  }

  function startReviewFromItens(itens, numeroNF, fornecedor) {
    fimImportacao();
    const itensTagged = itens.map((it, idx) => ({
      ...it,
      id: novoItemId(),
      numeroNF: numeroNF || "",
    }));

    if (mergeMode) {
      stagingItens = itensTagged;
      $("#input-numero-nf").value = numeroNF || "";
      $("#input-fornecedor").value = fornecedor || "";
      renderTabelaItensNF();
      showScreen("screen-review-nf", "Revisar itens da nova NF", true);
      salvarRascunho();
      return;
    }

    currentSession = {
      // reimportar sem ter começado a conferência substitui o rascunho anterior
      id: currentSession && currentSession.emRevisao ? currentSession.id : newSessionId(),
      emRevisao: true,
      numeroNF: numeroNF || "",
      fornecedor: fornecedor || "",
      criadoEm: new Date().toISOString(),
      itens: itensTagged,
      lotes: [],
    };
    $("#input-numero-nf").value = currentSession.numeroNF;
    $("#input-fornecedor").value = currentSession.fornecedor;
    renderTabelaItensNF();
    showScreen("screen-review-nf", "Revisar itens da NF", true);
    salvarRascunho();
  }

  // Reabre a tela de revisão de uma NF importada que ainda não foi confirmada.
  function abrirRevisao(titulo, numeroNF, fornecedor) {
    $("#input-numero-nf").value = numeroNF || "";
    $("#input-fornecedor").value = fornecedor || "";
    renderTabelaItensNF();
    showScreen("screen-review-nf", titulo, true);
  }

  $("#input-xml").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      showLoading("Lendo XML da NFe…");
      const xml = await fileToText(file);
      const parsed = NfeParser.parse(xml);
      hideLoading();
      startReviewFromItens(parsed.itens, parsed.numeroNF, parsed.fornecedor);
    } catch (err) {
      hideLoading();
      showImportStatus("Erro ao ler o XML: " + err.message, "error");
    }
    e.target.value = "";
  });

  $("#input-pdf").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      showLoading("Abrindo PDF…");
      const buffer = await fileToArrayBuffer(file);

      // A maioria dos PDFs de DANFE já tem o texto embutido (gerado pelo ERP do
      // fornecedor) — ler isso direto é instantâneo e muito mais preciso que OCR.
      // Só recorre a OCR se o PDF for uma foto/scan sem texto (raro pra DANFE).
      setLoadingText("Lendo texto do PDF…");
      let text = await OcrParser.extractPdfText(buffer);
      let usouOcr = false;

      if (text.replace(/\s/g, "").length < 200) {
        usouOcr = true;
        setLoadingText("PDF sem texto — lendo por OCR…");
        const { canvas, numPages } = await OcrParser.renderPdfPageToCanvas(buffer, 1);
        text = await ocrTextFromCanvas(canvas, "Lendo página 1");
        for (let p = 2; p <= Math.min(numPages, 5); p++) {
          const { canvas: c2 } = await OcrParser.renderPdfPageToCanvas(buffer, p);
          text += "\n" + (await ocrTextFromCanvas(c2, `Lendo página ${p}`));
        }
      }

      const itens = OcrParser.parseItensNF(text);
      const numeroNF = OcrParser.parseNumeroNF(text);
      hideLoading();
      if (itens.length === 0) {
        showImportStatus(
          (usouOcr ? "Não consegui identificar itens automaticamente no PDF (OCR). " : "Não consegui identificar a tabela de itens no PDF. ") +
          "Você pode adicionar os itens manualmente na próxima tela.",
          "error"
        );
      }
      startReviewFromItens(itens, numeroNF, "");
    } catch (err) {
      hideLoading();
      showImportStatus("Erro ao processar o PDF: " + err.message, "error");
    }
    e.target.value = "";
  });

  $("#input-foto-nf").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      showLoading("Lendo a foto da NF (OCR)…");
      const dataUrl = await fileToDataUrl(file);
      const img = await dataUrlToImage(dataUrl);
      const text = await ocrTextFromCanvas(img, "Lendo NF");
      const itens = OcrParser.parseItensNF(text);
      const numeroNF = OcrParser.parseNumeroNF(text);
      hideLoading();
      if (itens.length === 0) {
        showImportStatus("Não consegui identificar itens automaticamente na foto. Você pode adicionar os itens manualmente na próxima tela.", "error");
      }
      startReviewFromItens(itens, numeroNF, "");
    } catch (err) {
      hideLoading();
      showImportStatus("Erro ao processar a foto: " + err.message, "error");
    }
    e.target.value = "";
  });

  $("#btn-manual").addEventListener("click", () => {
    startReviewFromItens([], "", "");
  });

  // ---------- REVISÃO DOS ITENS DA NF ----------

  function setItensEmEdicao(arr) {
    if (mergeMode) stagingItens = arr;
    else currentSession.itens = arr;
  }

  function renderTabelaItensNF() {
    const el = $("#tabela-itens-nf");
    const itens = itensEmEdicao();
    itens.forEach(aplicarPorCaixa);
    if (itens.length === 0) {
      el.innerHTML = '<p class="hint">Nenhum item ainda. Use "Adicionar item".</p>';
      return;
    }
    el.innerHTML = itens.map((item) => `
      <div class="item-card" data-id="${item.id}">
        <input type="text" class="f-descricao" placeholder="Descrição" value="${escapeAttr(item.descricao)}" style="margin-bottom:6px;" />
        <div style="display:flex; gap:6px; margin-bottom:6px;">
          <input type="text" class="f-codigo" placeholder="Código" value="${escapeAttr(item.codigo)}" />
          <input type="text" class="f-ean" placeholder="EAN" value="${escapeAttr(item.ean)}" />
        </div>
        <div style="display:flex; gap:6px; align-items:center;">
          <input type="number" class="f-qtd" placeholder="Qtd. esperada" value="${item.quantidadeEsperada}" step="0.01" style="flex:1;" />
          <input type="text" class="f-unid" placeholder="Un." value="${escapeAttr(item.unidade)}" style="width:60px;" />
          <input type="number" class="f-porcaixa" placeholder="Un/cx" title="Unidades (ou kg) por caixa" value="${item.porCaixa > 0 ? item.porCaixa : ""}" step="0.01" style="width:78px;" />
        </div>
        <button class="btn-remove">Remover</button>
      </div>
    `).join("");

    el.querySelectorAll(".item-card").forEach((card) => {
      const id = card.dataset.id;
      const item = itensEmEdicao().find((i) => i.id === id);
      card.querySelector(".f-descricao").addEventListener("input", (e) => item.descricao = e.target.value);
      card.querySelector(".f-codigo").addEventListener("input", (e) => item.codigo = e.target.value);
      card.querySelector(".f-ean").addEventListener("input", (e) => item.ean = e.target.value);
      card.querySelector(".f-qtd").addEventListener("input", (e) => item.quantidadeEsperada = parseFloat(e.target.value) || 0);
      card.querySelector(".f-unid").addEventListener("input", (e) => item.unidade = e.target.value);
      card.querySelector(".f-porcaixa").addEventListener("input", (e) => item.porCaixa = parseFloat(e.target.value) || 0);
      card.querySelector(".btn-remove").addEventListener("click", () => {
        setItensEmEdicao(itensEmEdicao().filter((i) => i.id !== id));
        renderTabelaItensNF();
      });
    });
  }

  function escapeAttr(str) {
    return (str || "").toString().replace(/&/g, "&amp;").replace(/"/g, "&quot;");
  }

  $("#btn-add-item").addEventListener("click", () => {
    itensEmEdicao().push({
      id: novoItemId(),
      codigo: "", ean: "", descricao: "", unidade: "",
      quantidadeEsperada: 0, quantidadeRecebida: 0,
    });
    renderTabelaItensNF();
  });

  function juntarSemRepetir(atual, novo) {
    if (!novo) return atual;
    if (!atual) return novo;
    const partes = atual.split(",").map((s) => s.trim());
    return partes.includes(novo) ? atual : `${atual}, ${novo}`;
  }

  $("#btn-confirmar-nf").addEventListener("click", async () => {
    const numeroNF = $("#input-numero-nf").value.trim();
    const fornecedor = $("#input-fornecedor").value.trim();

    if (mergeMode) {
      stagingItens.forEach((it) => { if (!it.numeroNF) it.numeroNF = numeroNF; });
      currentSession.itens.push(...stagingItens);
      garantirIdsUnicos(currentSession);
      currentSession.numeroNF = juntarSemRepetir(currentSession.numeroNF, numeroNF);
      currentSession.fornecedor = juntarSemRepetir(currentSession.fornecedor, fornecedor);
      mergeMode = false;
      stagingItens = null;
      delete currentSession.nfPendente;
      clearTimeout(timerRascunho);
      await Db.saveSession(currentSession);
      limparFiltroConferencia();
      showScreen("screen-conference", `NF ${currentSession.numeroNF || ""}`, true);
      renderConference();
      return;
    }

    currentSession.numeroNF = numeroNF;
    currentSession.fornecedor = fornecedor;
    currentSession.itens.forEach((it) => { if (!it.numeroNF) it.numeroNF = numeroNF; });
    delete currentSession.emRevisao;
    clearTimeout(timerRascunho);
    await Db.saveSession(currentSession);
    limparFiltroConferencia();
    showScreen("screen-conference", `NF ${currentSession.numeroNF || ""}`, true);
    renderConference();
  });

  // ---------- CONFERÊNCIA ----------

  // ---------- CAIXAS x UNIDADES ----------
  //
  // A NF pode contar em CX, PCT, UN, KG... mas o caminhão chega em CAIXAS.
  // Pra não ter que fazer conta de cabeça (ex: 100 PCT = 10 caixas de 10),
  // descobre quantas unidades vêm em cada caixa — pelo catálogo de código de
  // barras (código DUN da caixa) ou, na falta dele, pela descrição da NF
  // ("CX C/10 UNID") — e mostra/confere em caixas.

  let catalogoIndex = null; // { porBarcode: Map, caixaPorCodigo: Map }

  async function carregarIndiceCatalogo() {
    const entradas = await Db.listarCatalogo();
    const porBarcode = new Map();
    const caixaPorCodigo = new Map();
    const gtinsPorCodigo = new Map();
    for (const e of entradas) {
      porBarcode.set(e.barcode, e);
      if (!e.ehCaixa) {
        const kg = normalizarCodigo(e.codigoProduto);
        if (!gtinsPorCodigo.has(kg)) gtinsPorCodigo.set(kg, new Set());
        gtinsPorCodigo.get(kg).add(e.barcode);
      }
      if (e.ehCaixa && e.unidadesPorCaixa > 1) {
        const k = normalizarCodigo(e.codigoProduto);
        if (!caixaPorCodigo.has(k)) caixaPorCodigo.set(k, e.unidadesPorCaixa);
      }
    }
    catalogoIndex = { porBarcode, caixaPorCodigo, gtinsPorCodigo };
  }

  function fmtN(n) {
    if (!isFinite(n)) return "0";
    return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(".", ",");
  }

  function descobrirPorCaixa(item) {
    const un = (item.unidade || "").trim().toUpperCase();
    if (un === "CX") return 0; // a NF já conta em caixas
    const desc = item.descricao || "";

    if (un === "KG") {
      // quilos por caixa/fardo, quando a descrição diz ("FD C/5KG")
      const m = desc.match(/C\/\s*(\d+(?:[.,]\d+)?)\s*KG/i);
      return m ? parseFloat(m[1].replace(",", ".")) : 0;
    }

    if (catalogoIndex) {
      const chaves = [];
      const porEan = item.ean && catalogoIndex.porBarcode.get(item.ean);
      if (porEan) chaves.push(normalizarCodigo(porEan.codigoProduto));
      chaves.push(normalizarCodigo(item.codigo));
      for (const k of chaves) {
        const v = catalogoIndex.caixaPorCodigo.get(k);
        if (v) return v;
      }
    }

    const m = desc.match(/(?:CX|FD|CAIXA|FARDO)\s*C\/\s*(\d{1,4})/i);
    return m && parseInt(m[1], 10) > 1 ? parseInt(m[1], 10) : 0;
  }

  function aplicarPorCaixa(item) {
    if (typeof item.porCaixa !== "number") {
      const v = descobrirPorCaixa(item);
      if (!catalogoIndex && v === 0) return 0; // catálogo ainda carregando: não grava o "0"
      item.porCaixa = v;
    }
    return item.porCaixa;
  }

  // Texto principal da quantidade: em caixas quando dá, senão na unidade da NF.
  function textoQuantidade(item) {
    const pc = aplicarPorCaixa(item) > 0 ? item.porCaixa : 0;
    const un = item.unidade || "";
    const rec = item.quantidadeRecebida || 0;
    const esp = item.quantidadeEsperada || 0;
    if (!pc) return { principal: `${fmtN(rec)} / ${fmtN(esp)} ${un}`, secundario: "" };
    return {
      principal: `${fmtN(rec / pc)} / ${fmtN(esp / pc)} cx`,
      secundario: `${fmtN(rec)} / ${fmtN(esp)} ${un} · ${fmtN(pc)} ${un}/cx`,
    };
  }

  function statusOf(item) {
    return ExportModule.statusDoItem(item);
  }

  function renderConference() {
    const itens = currentSession.itens;
    const counts = { OK: 0, FALTA: 0, SOBRA: 0, PENDENTE: 0 };
    itens.forEach((i) => counts[statusOf(i)]++);

    const nfsUnicas = new Set(itens.map((i) => i.numeroNF).filter(Boolean));
    const multiNF = nfsUnicas.size > 1;

    $("#resumo-topo").innerHTML = `
      <div class="resumo-pill"><span class="n">${counts.OK}</span><span class="l">OK</span></div>
      <div class="resumo-pill"><span class="n">${counts.PENDENTE}</span><span class="l">Pendente</span></div>
      <div class="resumo-pill"><span class="n">${counts.FALTA}</span><span class="l">Falta</span></div>
      <div class="resumo-pill"><span class="n">${counts.SOBRA}</span><span class="l">Sobra</span></div>
    `;

    const termo = filtroConferencia.trim().toLowerCase();
    const itensExibidos = termo
      ? itens.filter((item) =>
          (item.codigo || "").toLowerCase().includes(termo) ||
          (item.descricao || "").toLowerCase().includes(termo)
        )
      : itens;

    const el = $("#lista-itens-conferencia");
    if (termo && itensExibidos.length === 0) {
      el.innerHTML = '<p class="hint">Nenhum item encontrado pra essa busca.</p>';
    } else {
    el.innerHTML = itensExibidos.map((item) => {
      const st = statusOf(item);
      return `
      <div class="item-card status-${st.toLowerCase()}" data-id="${item.id}">
        <div class="item-desc">${escapeAttr(item.descricao) || "(sem descrição)"}</div>
        <div class="item-codigos">Cód: ${item.codigo || "-"} · EAN: ${item.ean || "-"}${multiNF ? " · NF " + escapeAttr(item.numeroNF || "-") : ""}</div>
        <div class="item-qtd">
          <span class="qtd-principal">${textoQuantidade(item).principal}</span>
          <span class="badge">${st}</span>
        </div>
        ${textoQuantidade(item).secundario ? `<div class="item-sub">${textoQuantidade(item).secundario}</div>` : ""}
        <div class="item-editable-qtd">
          <button class="qtd-menos">${item.porCaixa > 0 ? "− cx" : "−"}</button>
          <input type="number" class="qtd-input" value="${item.quantidadeRecebida}" step="0.01" />
          <button class="qtd-mais">${item.porCaixa > 0 ? "+ cx" : "+"}</button>
        </div>
      </div>`;
    }).join("");
    }

    el.querySelectorAll(".item-card").forEach((card) => {
      const id = card.dataset.id;
      const item = currentSession.itens.find((i) => i.id === id);
      const input = card.querySelector(".qtd-input");
      const commit = async () => {
        item.quantidadeRecebida = parseFloat(input.value) || 0;
        await Db.saveSession(currentSession);
        renderConference();
      };
      card.querySelector(".qtd-menos").addEventListener("click", () => {
        const passo = item.porCaixa > 0 ? item.porCaixa : 1;
        input.value = Math.max(0, +((parseFloat(input.value) || 0) - passo).toFixed(3));
        commit();
      });
      card.querySelector(".qtd-mais").addEventListener("click", () => {
        const passo = item.porCaixa > 0 ? item.porCaixa : 1;
        input.value = +((parseFloat(input.value) || 0) + passo).toFixed(3);
        commit();
      });
      input.addEventListener("change", commit);
    });
  }

  $("#busca-item-conferencia").addEventListener("input", (e) => {
    filtroConferencia = e.target.value;
    renderConference();
    // renderConference recria a lista, mas não mexe no campo de busca —
    // só reposiciona o foco pra garantir que ele não se perca em nenhum navegador.
    $("#busca-item-conferencia").focus();
  });

  // ---------- LEITURA DE CÓDIGO DE BARRAS AO VIVO ----------

  function normalizarCodigo(c) {
    return (c || "").toString().trim().replace(/^0+/, "") || "0";
  }

  // Com várias NFs juntadas na mesma conferência, o mesmo código de produto
  // pode aparecer em mais de uma nota. Entre os candidatos, prioriza um que
  // ainda esteja pendente/faltando — assim não fica sempre creditando na
  // primeira NF da lista enquanto a outra nunca recebe nada.
  function melhorCandidato(candidatos) {
    if (candidatos.length <= 1) return candidatos[0] || null;
    const pendente = candidatos.find((i) => (i.quantidadeRecebida || 0) < (i.quantidadeEsperada || 0));
    return pendente || candidatos[0];
  }

  function beep() {
    try {
      const ctx = new (window.AudioContext || window.webkitAudioContext)();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      osc.connect(gain);
      gain.connect(ctx.destination);
      gain.gain.setValueAtTime(0.2, ctx.currentTime);
      osc.start();
      osc.stop(ctx.currentTime + 0.12);
      osc.onended = () => ctx.close();
    } catch (e) {
      // sem áudio disponível — sem problema, o feedback visual já mostra o resultado
    }
  }

  let scanLog = []; // [{ itemId }] — lidos na sessão atual de escaneamento

  function showScanFeedback(msg, tipo) {
    const el = $("#scan-feedback");
    el.textContent = msg;
    el.className = "scan-feedback show " + tipo;
    clearTimeout(showScanFeedback._t);
    showScanFeedback._t = setTimeout(() => el.classList.remove("show"), 2200);
  }

  function renderScanLista() {
    const el = $("#scan-lista");
    el.innerHTML = scanLog.map((entrada) => {
      const item = currentSession.itens.find((i) => i.id === entrada.itemId);
      if (!item) return "";
      const st = statusOf(item);
      return `<div class="item-card status-${st.toLowerCase()}">
        <div class="item-desc">${escapeAttr(item.descricao) || "(sem descrição)"}</div>
        <div class="item-codigos">Cód: ${item.codigo || "-"}</div>
        <div class="item-qtd">
          <span>${textoQuantidade(item).principal}</span>
          <span class="badge">${st}</span>
        </div>
      </div>`;
    }).join("");
  }

  async function onBarcodeDetected(barcode) {
    const entrada = await Db.getCatalogoPorBarcode(barcode);
    if (!entrada) {
      showScanFeedback(`⚠ Código não reconhecido: ${barcode}`, "erro");
      return;
    }

    if (!catalogoIndex) await carregarIndiceCatalogo();

    const codigoNorm = normalizarCodigo(entrada.codigoProduto);
    let candidatos = currentSession.itens.filter((i) => normalizarCodigo(i.codigo) === codigoNorm);
    if (!candidatos.length) {
      // o código do produto na NF nem sempre é o mesmo do catálogo — tenta
      // pelo código de barras da unidade (GTIN) que vem na descrição da NF.
      const gtins = catalogoIndex.gtinsPorCodigo.get(codigoNorm) || new Set();
      candidatos = currentSession.itens.filter((i) => i.ean && (gtins.has(i.ean) || i.ean === barcode));
    }
    let item = melhorCandidato(candidatos);
    const un = item ? (item.unidade || "").trim().toUpperCase() : "";

    let incremento;
    if (un === "CX") {
      incremento = 1; // a NF conta em caixas: cada leitura é 1 caixa
    } else if (item && un === "KG" && entrada.ehCaixa && aplicarPorCaixa(item) > 0) {
      incremento = item.porCaixa; // kg por caixa/fardo, vindo da descrição da NF
    } else {
      incremento = entrada.unidadesPorCaixa || 1;
    }

    if (item) {
      item.quantidadeRecebida = (item.quantidadeRecebida || 0) + incremento;
      if (!item.ean && entrada.ehCaixa === false) item.ean = barcode;
      if (entrada.ehCaixa && un !== "KG" && un !== "CX" && !(item.porCaixa > 0) && entrada.unidadesPorCaixa > 1) {
        item.porCaixa = entrada.unidadesPorCaixa;
      }
    } else {
      item = {
        id: novoItemId(),
        codigo: entrada.codigoProduto,
        ean: entrada.ehCaixa ? "" : barcode,
        descricao: entrada.descricao,
        unidade: "",
        quantidadeEsperada: 0,
        quantidadeRecebida: incremento,
      };
      currentSession.itens.push(item);
    }

    await Db.saveSession(currentSession);
    scanLog.unshift({ itemId: item.id });
    renderScanLista();
    const pc = aplicarPorCaixa(item) > 0 ? item.porCaixa : 0;
    const maisTxt = pc ? `+${fmtN(incremento / pc)} cx` : `+${fmtN(incremento)}`;
    const totalTxt = textoQuantidade(item).principal.replace(/ \/ /, "/");
    showScanFeedback(`✓ ${item.descricao} (${maisTxt}) — ${totalTxt}`, "ok");
    beep();
    if (navigator.vibrate) navigator.vibrate(70);
  }

  $("#btn-ler-codigo").addEventListener("click", async () => {
    scanLog = [];
    $("#scan-lista").innerHTML = "";
    $("#scan-erro").hidden = true;
    showScreen("screen-scan", "Ler código de barras", true);

    const count = await Db.contarCatalogo();
    if (count === 0) {
      $("#scan-erro").hidden = false;
      $("#scan-erro").textContent = "Nenhum catálogo importado ainda — os códigos não vão ser reconhecidos. Importe o catálogo na tela inicial primeiro.";
    }

    BarcodeScanner.iniciar($("#scan-video"), onBarcodeDetected, (err) => {
      $("#scan-erro").hidden = false;
      $("#scan-erro").textContent = "Não consegui abrir a câmera: " + err.message + " — use a foto da etiqueta ou digite manualmente.";
    });
  });

  $("#btn-fechar-scan").addEventListener("click", () => {
    BarcodeScanner.parar();
    goBack();
  });

  $("#btn-fotografar").addEventListener("click", () => {
    $("#input-foto-etiqueta").click();
  });

  $("#input-foto-etiqueta").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      showLoading("Lendo etiqueta (OCR)…");
      const dataUrl = await fileToDataUrl(file);
      const img = await dataUrlToImage(dataUrl);
      const text = await ocrTextFromCanvas(img, "Lendo etiqueta", { maxDim: 2200, preprocess: true });
      const parsed = OcrParser.parseEtiqueta(text);
      hideLoading();

      currentLabelData = { ...parsed, fotoDataUrl: dataUrl };
      openReviewLabel();
    } catch (err) {
      hideLoading();
      alert("Erro ao processar a foto da etiqueta: " + err.message);
    }
    e.target.value = "";
  });

  function findMatch(labelData) {
    if (labelData.ean) {
      const m = melhorCandidato(currentSession.itens.filter((i) => i.ean && i.ean === labelData.ean));
      if (m) return m;
    }
    if (labelData.codigo) {
      const m = melhorCandidato(currentSession.itens.filter((i) => i.codigo && i.codigo === labelData.codigo));
      if (m) return m;
    }
    return null;
  }

  // A própria descrição do item na NF costuma dizer quantas unidades vêm por
  // caixa (ex: "CX C/12 UNID", ou "PCT C/4 - CX C/12 PCTS"). Quando o OCR não
  // lê a quantidade da etiqueta, usa isso como sugestão em vez de deixar em
  // branco — pega o ÚLTIMO "C/nº" da descrição (o mais próximo da unidade que
  // a NF realmente conta).
  function sugerirQuantidadePorEmbalagem(descricao) {
    if (!descricao) return null;
    const achados = [...descricao.matchAll(/C\/\s*(\d{1,4})/gi)];
    if (!achados.length) return null;
    return parseFloat(achados[achados.length - 1][1]);
  }

  function preencherQuantidadeSeVazia(descricao) {
    const campo = $("#lbl-quantidade");
    if (campo.value.trim() !== "") return;
    const sugestao = sugerirQuantidadePorEmbalagem(descricao);
    if (sugestao != null) {
      campo.value = sugestao;
      campo.style.borderColor = "";
    }
  }

  function populateProdutoSelect(matchedItemId) {
    const sel = $("#lbl-produto-select");
    const opcoes = ['<option value="">➕ Não está na lista (digitar/corrigir manualmente)</option>'];
    currentSession.itens.forEach((item) => {
      const rotulo = `${item.codigo ? item.codigo + " — " : ""}${item.descricao || "(sem descrição)"}`;
      opcoes.push(`<option value="${item.id}">${escapeAttr(rotulo)}</option>`);
    });
    sel.innerHTML = opcoes.join("");
    sel.value = matchedItemId || "";
  }

  $("#lbl-produto-select").addEventListener("change", (e) => {
    const item = currentSession.itens.find((i) => i.id === e.target.value);
    if (item) {
      $("#lbl-produto").value = item.descricao || "";
      $("#lbl-codigo").value = item.codigo || "";
      $("#lbl-ean").value = item.ean || "";
      preencherQuantidadeSeVazia(item.descricao);
    }
    updateMatchInfo();
  });

  function openReviewLabel() {
    $("#label-foto-preview").src = currentLabelData.fotoDataUrl;
    $("#lbl-produto").value = currentLabelData.produto || "";
    $("#lbl-codigo").value = currentLabelData.codigo || "";
    $("#lbl-ean").value = currentLabelData.ean || "";
    const qtdInput = $("#lbl-quantidade");
    if (currentLabelData.quantidade != null) {
      qtdInput.value = currentLabelData.quantidade;
      qtdInput.style.borderColor = "";
    } else {
      qtdInput.value = "";
      qtdInput.style.borderColor = "var(--warn)";
    }
    $("#lbl-lote").value = currentLabelData.lote || "";
    $("#lbl-fabricacao").value = currentLabelData.fabricacao || "";
    $("#lbl-validade").value = currentLabelData.validade || "";

    const matched = findMatch(currentLabelData);
    populateProdutoSelect(matched ? matched.id : "");
    if (matched) {
      $("#lbl-produto").value = matched.descricao || "";
      $("#lbl-codigo").value = matched.codigo || "";
      $("#lbl-ean").value = matched.ean || "";
      preencherQuantidadeSeVazia(matched.descricao);
    }

    const status = $("#label-ocr-status");
    status.hidden = false;
    status.textContent = "Confira os campos — se o código não bateu, digite o código certo (o produto preenche sozinho) ou escolha na lista.";
    status.className = "status-box";

    $("#lbl-texto-ocr").textContent = currentLabelData.textoOriginal || "(sem texto)";

    updateMatchInfo();
    showScreen("screen-review-label", "Revisar etiqueta", true);
  }

  function updateMatchInfo() {
    const labelData = {
      ean: $("#lbl-ean").value.trim(),
      codigo: $("#lbl-codigo").value.trim(),
    };
    const match = findMatch(labelData);
    const box = $("#match-info");
    if (match) {
      box.className = "match-info matched";
      const contaPorCaixa = (match.unidade || "").trim().toUpperCase() === "CX";
      box.textContent = contaPorCaixa
        ? `✓ Encontrado na NF: ${match.descricao || match.codigo} — na NF esse item é contado por CAIXA: essa foto vai somar 1 caixa (não a quantidade impressa dentro dela).`
        : `✓ Encontrado na NF: ${match.descricao || match.codigo}`;
      $("#lbl-produto").value = match.descricao || $("#lbl-produto").value;
      $("#lbl-produto-select").value = match.id;
      preencherQuantidadeSeVazia(match.descricao);
    } else {
      box.className = "match-info unmatched";
      box.textContent = "⚠ Não encontrado na NF — será adicionado como item extra (sobra).";
      $("#lbl-produto-select").value = "";
    }
  }

  // Digitar o código (ou EAN) direto também busca e preenche o produto da NF
  // automaticamente — não precisa necessariamente escolher na lista.
  ["lbl-ean", "lbl-codigo"].forEach((id) => {
    $(`#${id}`).addEventListener("input", updateMatchInfo);
  });

  $("#lbl-quantidade").addEventListener("input", (e) => {
    e.target.style.borderColor = "";
  });

  $("#btn-confirmar-etiqueta").addEventListener("click", async () => {
    const qtdRaw = $("#lbl-quantidade").value.trim();
    if (qtdRaw === "" || isNaN(parseFloat(qtdRaw))) {
      $("#lbl-quantidade").style.borderColor = "var(--danger)";
      $("#lbl-quantidade").scrollIntoView({ behavior: "smooth", block: "center" });
      alert("Não consegui ler a quantidade na foto — preencha esse campo antes de confirmar.");
      return;
    }

    const produto = $("#lbl-produto").value.trim();
    const codigo = $("#lbl-codigo").value.trim();
    const ean = $("#lbl-ean").value.trim();
    const quantidade = parseFloat(qtdRaw);
    const lote = $("#lbl-lote").value.trim();
    const fabricacao = $("#lbl-fabricacao").value.trim();
    const validade = $("#lbl-validade").value.trim();

    let match = findMatch({ ean, codigo });
    if (match) {
      // A NF pode contar em CAIXA (unidade "CX") — nesse caso a quantidade
      // impressa na etiqueta é o que tem DENTRO da caixa, não quantas caixas
      // chegaram. Cada foto confirmada = 1 caixa recebida. Pra qualquer outra
      // unidade (PCT, UN, KG...) a NF já conta o conteúdo, então soma normal.
      const contaPorCaixa = (match.unidade || "").trim().toUpperCase() === "CX";
      const incremento = contaPorCaixa ? 1 : quantidade;
      match.quantidadeRecebida = (match.quantidadeRecebida || 0) + incremento;
      if (!match.ean && ean) match.ean = ean;
    } else {
      match = {
        id: novoItemId(),
        codigo, ean, descricao: produto, unidade: "",
        quantidadeEsperada: 0, quantidadeRecebida: quantidade,
      };
      currentSession.itens.push(match);
    }

    currentSession.lotes.push({
      id: `lote_${Date.now()}`,
      produto: produto || match.descricao,
      codigo, ean, lote, fabricacao, validade, quantidade,
    });

    await Db.saveSession(currentSession);
    goBack();
  });

  $("#btn-descartar-etiqueta").addEventListener("click", () => {
    currentLabelData = null;
    goBack();
  });

  $("#btn-finalizar").addEventListener("click", () => {
    renderResumoFinal();
    showScreen("screen-summary", "Resumo da conferência", true);
  });

  $("#btn-add-outra-nf").addEventListener("click", () => {
    mergeMode = true;
    showImportStatusReset();
    showScreen("screen-import", "Adicionar outra NF", true);
  });

  // ---------- RESUMO / EXPORTAR ----------

  function renderResumoFinal() {
    const itens = currentSession.itens;
    const counts = { OK: 0, FALTA: 0, SOBRA: 0, PENDENTE: 0 };
    itens.forEach((i) => counts[statusOf(i)]++);
    $("#resumo-final").innerHTML = `
      <div class="card"><span class="n">${counts.OK}</span><span class="l">Itens OK</span></div>
      <div class="card"><span class="n">${counts.PENDENTE}</span><span class="l">Pendentes</span></div>
      <div class="card"><span class="n">${counts.FALTA}</span><span class="l">Faltando</span></div>
      <div class="card"><span class="n">${counts.SOBRA}</span><span class="l">A mais</span></div>
      <div class="card"><span class="n">${currentSession.lotes.length}</span><span class="l">Etiquetas registradas</span></div>
    `;
  }

  $("#btn-export-conferencia").addEventListener("click", () => {
    ExportModule.exportRelatorioConferencia(currentSession);
  });
  $("#btn-export-lote").addEventListener("click", () => {
    ExportModule.exportControleLote(currentSession);
  });
  $("#btn-voltar-conferencia").addEventListener("click", () => {
    goBack();
  });
  $("#btn-nova-conferencia-2").addEventListener("click", () => {
    currentSession = null;
    screenStack.length = 0;
    $("#btn-back").hidden = true;
    showImportStatusReset();
    showScreen("screen-import", "Nova conferência", false);
  });

  function showImportStatusReset() {
    const box = $("#import-status");
    box.hidden = true;
    box.textContent = "";
  }

  $("#btn-nova-conferencia").addEventListener("click", () => {
    currentSession = null;
    showImportStatusReset();
    showScreen("screen-import", "Nova conferência", true);
  });

  $("#btn-back").addEventListener("click", goBack);

  // ---------- INIT ----------

  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {});
    });
  }

  showScreen("screen-home", "Conferência de Recebimento", false);
  avisarImportacaoInterrompida();
  carregarCatalogoPadraoSeVazio().then(carregarIndiceCatalogo).then(() => { renderHome(); if (currentSession && $(".screen.active").id === "screen-conference") renderConference(); });
  renderHome();
})();

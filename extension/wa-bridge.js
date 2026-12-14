// Ponte para a biblioteca WA-JS: roda no mundo da página (world MAIN) logo DEPOIS de
// vendor/wppconnect-wa.js. Atende o painel (content.js) por window.postMessage com protocolo
// próprio (diferente da ponte do microfone):
//   pedido:   { source: 'tsp-wajs-content', id, type, payload }
//   resposta: { source: 'tsp-wajs-bridge', id, type, ok, data } ou { ..., ok: false, error: { code, message, stage } }
// stage: 'before-send' = nada foi enviado; 'sending' = o envio já tinha começado.
// Nunca devolve mensagens de erro da biblioteca (podem conter o id da conversa).
(() => {
  if (window.__tspWaJsBridge) return;
  Object.defineProperty(window, '__tspWaJsBridge', { value: true });

  const FROM_PANEL = 'tsp-wajs-content';
  const TO_PANEL   = 'tsp-wajs-bridge';
  const MIN_RECORD_MS = 1500;
  const MAX_RECORD_MS = 60000;

  const before = window.__tspWaBefore || { wpp: null, config: null };
  try { delete window.__tspWaBefore; } catch { /* ok */ }

  // A nossa cópia: a biblioteca acabou de publicar self.WPP. Se ainda é o WPP de antes, a nossa não carregou.
  const loadedWpp = window.WPP;
  const wpp = loadedWpp && loadedWpp !== before.wpp ? loadedWpp : null;

  // Devolve ao global o WPP de outra extensão quando o nosso ficar pronto
  if (wpp && before.wpp) {
    const restore = () => {
      window.WPP = before.wpp;
      if (before.config) window.WPPConfig = before.config;
    };
    if (wpp.isReady) restore();
    else if (wpp.loader && typeof wpp.loader.onReady === 'function') wpp.loader.onReady(restore);
  }

  const jobs = new Map(); // id do pedido sendVoice/sendText/sendMedia -> { cancelled, stage, wake }

  class BridgeError extends Error {
    constructor(code, message, stage) {
      super(message);
      this.code = code;
      this.stage = stage;
    }
  }

  const isReady = () => !!(wpp && wpp.isReady);
  // 2.20.2: o passo da WA-JS que quebrou todo envio em 18/11 (WhatsApp Web 2.3000.1055167106 + WA-JS 4.7.2:
  // "UserPrefs.getMeLidUserOrThrow is not a function"), chamado sozinho: só lê, não envia. TypeError = incompatível
  function sendProbe() {
    if (!isReady() || !wpp.conn || typeof wpp.conn.getMyUserLid !== 'function') return null;
    try { wpp.conn.getMyUserLid(); return true; } catch (e) { return e instanceof TypeError ? false : null; }
  }
  // 2.20.2: WhatsApp Web terminou de carregar (tela principal pronta e carregada). Sem as funções: não bloqueia
  const isSynced = () => {
    if (!isReady()) return false;
    const conn = wpp.conn;
    if (!conn) return true;
    // só false bloqueia: na versão 2.3000.1055167106 do WhatsApp Web isMainLoaded() devolve undefined (18/11)
    const flag = (name) => { try { return typeof conn[name] === 'function' ? conn[name]() !== false : true; } catch { return true; } };
    return flag('isMainReady') && flag('isMainLoaded');
  };
  // 2.9.2: tipos novos de parte (rich-parts.js roda logo antes desta ponte, no mesmo mundo)
  const Rich = window.TspRich || null;

  function activeChat() {
    if (!isReady()) return { kind: 'nenhuma', chatId: null };
    let chat;
    try { chat = wpp.chat.getActiveChat(); } catch { chat = null; }
    if (!chat || !chat.id) return { kind: 'nenhuma', chatId: null };
    const chatId = chat.id._serialized || String(chat.id);
    if (chat.isGroup || /@g\.us$/.test(chatId)) return { kind: 'grupo', chatId: null };
    if (/@(c\.us|lid)$/.test(chatId)) return { kind: 'individual', chatId };
    return { kind: 'nenhuma', chatId: null }; // canais, transmissões etc.
  }

  async function labelsInfo() {
    if (!isReady() || !wpp.labels || typeof wpp.labels.getAllLabels !== 'function') return { available: false, count: null };
    try {
      // Só leitura; com limite de 1 s para o pedido "status" não demorar
      const labels = await Promise.race([
        wpp.labels.getAllLabels(),
        new Promise((resolve) => setTimeout(() => resolve(null), 1000)),
      ]);
      return Array.isArray(labels) ? { available: true, count: labels.length } : { available: false, count: null };
    } catch {
      return { available: false, count: null };
    }
  }

  // true/false quando a biblioteca sabe; undefined quando não dá para saber (só leitura)
  function businessAccount() {
    try {
      return wpp.profile && typeof wpp.profile.isBusiness === 'function' ? wpp.profile.isBusiness() : undefined;
    } catch {
      return undefined;
    }
  }

  // 2.13.4: criar etiqueta do WhatsApp Business (WA-JS 4.7.2: labels.addNewLabel + getLabelColorPalette)
  function labelCreateInfo() {
    if (!isReady()) return { available: false, reason: 'not_ready' };
    if (!wpp.labels || typeof wpp.labels.addNewLabel !== 'function') return { available: false, reason: 'no_function' };
    if (businessAccount() === false) return { available: false, reason: 'not_business' };
    return { available: true, reason: null };
  }
  async function labelColors() {
    const info = labelCreateInfo();
    if (!info.available) return { ...info, colors: [] };
    let pal = [];
    try { pal = typeof wpp.labels.getLabelColorPalette === 'function' ? await withTimeout(wpp.labels.getLabelColorPalette(), LABELS_TIMEOUT_MS) : []; } catch { pal = []; }
    return { available: true, reason: null, colors: (Array.isArray(pal) ? pal : []).map(String).filter((c) => /^#[0-9a-f]{6}$/i.test(c)).slice(0, 30) };
  }
  async function labelCreate(payload) {
    const info = labelCreateInfo();
    if (!info.available) throw new BridgeError(info.reason, info.reason === 'not_business' ? 'Criar etiqueta do WhatsApp só no WhatsApp Business' : 'Esta versão do WhatsApp Web não deixa criar etiqueta', 'before-send');
    const name = String((payload && payload.name) || '').replace(/\s+/g, ' ').trim();
    if (!name || name.length > 60) throw new BridgeError('bad_name', 'Nome da etiqueta: de 1 a 60 caracteres', 'before-send');
    const color = payload && /^#[0-9a-f]{6}$/i.test(String(payload.color || '')) ? String(payload.color) : undefined;
    let created = null;
    try {
      created = await withTimeout(wpp.labels.addNewLabel(name, color ? { labelColor: color } : {}), LABELS_TIMEOUT_MS * 2);
    } catch (err) {
      if (err instanceof BridgeError) throw err;
      throw new BridgeError('label_create_failed', `Não consegui criar a etiqueta no WhatsApp${err && err.message ? `: ${String(err.message).slice(0, 80)}` : ''}`, 'before-send');
    }
    let list = [];
    try { list = await labels(); } catch { list = []; }
    const id = created && created.id != null ? String(created.id) : null;
    const got = (id && list.find((l) => l.id === id)) || list.find((l) => l.name.toLowerCase() === name.toLowerCase());
    if (!got) throw new BridgeError('label_create_failed', 'Criei, mas a etiqueta não apareceu no WhatsApp: atualize a página', 'after-send');
    return { label: got, labels: list };
  }

  function labelWriteInfo() {
    if (!isReady() || !wpp.labels || typeof wpp.labels.addOrRemoveLabels !== 'function') return { available: false, reason: 'not_ready' };
    if (businessAccount() === false) return { available: false, reason: 'not_business' };
    return { available: true, reason: null };
  }

  async function status() {
    const config = (wpp && wpp.config) || {};
    const servers = config.linkPreviewApiServers;
    return {
      loaded: !!wpp,
      ready: isReady(),
      synced: isSynced(), // 2.20.2: terminou a sincronização inicial (depois do QR code)
      sendProbe: sendProbe(), // 2.20.2: false = a WA-JS quebra antes de enviar (nada é enviado no teste)
      telemetryOff: config.disableGoogleAnalytics === true,
      linkServersOff: Array.isArray(servers) && servers.length === 0,
      chat: activeChat().kind,
      labels: await labelsInfo(),
      labelWrite: labelWriteInfo(),
    };
  }

  async function sendVoice(requestId, payload) {
    const { chatId, audio, recordMs } = payload || {};
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    if (typeof chatId !== 'string' || !/^[^@\s]+@(c\.us|lid)$/.test(chatId)) {
      throw new BridgeError('invalid_chat', 'Conversa inválida (só conversas individuais)', 'before-send');
    }
    // Sequências (1.9.0) pedem a checagem de conversa carregada; o envio de sempre continua igual
    if (payload.requireLoaded === true) await individualLoadedChat(chatId);
    if (!(audio instanceof ArrayBuffer) || audio.byteLength === 0) throw new BridgeError('invalid_audio', 'Áudio inválido', 'before-send');
    // recordMs: inteiro >= 0 (0 = na hora, sem "gravando…"); qualquer outra coisa é erro (nunca vira 0)
    if (!Number.isInteger(recordMs) || recordMs < 0) throw new BridgeError('invalid_record_ms', 'Tempo de gravação inválido', 'before-send');
    if (jobs.has(requestId)) throw new BridgeError('duplicate', 'Pedido repetido', 'before-send');
    const instant = recordMs === 0;
    const waitMs = instant ? 0 : Math.min(MAX_RECORD_MS, Math.max(MIN_RECORD_MS, recordMs));

    const job = { cancelled: false, stage: 'before-send', wake: null };
    jobs.set(requestId, job);
    try {
      if (!instant) {
        try {
          // (a) "gravando áudio…" para o cliente
          await wpp.chat.markIsRecording(chatId);
          // (b) espera, podendo ser cancelada
          if (!job.cancelled) {
            await new Promise((resolve) => {
              const timer = setTimeout(resolve, waitMs);
              job.wake = () => { clearTimeout(timer); resolve(); };
            });
          }
        } catch {
          throw new BridgeError('recording_failed', 'Não consegui mostrar "gravando áudio"', 'before-send');
        } finally {
          // (c) sempre tira o "gravando…", inclusive em erro ou cancelamento
          try { await wpp.chat.markIsPaused(chatId); } catch { /* ok */ }
        }
      }
      if (job.cancelled) throw new BridgeError('cancelled', 'Envio cancelado', 'before-send');

      // (d) só Blob (nunca URL) e (e) envio como mensagem de voz
      const blob = new Blob([audio], { type: 'audio/ogg; codecs=opus' });
      job.stage = 'sending';
      try {
        await wpp.chat.sendFileMessage(chatId, blob, {
          type: 'audio',
          isPtt: true,
          waveform: true,
          createChat: false,
          markIsRead: false,
        });
      } catch {
        throw new BridgeError('send_failed', 'O WhatsApp não confirmou o envio', 'sending');
      }
      return { sent: true };
    } finally {
      jobs.delete(requestId);
    }
  }

  // ── Etiquetas nativas do WhatsApp Business (SÓ LEITURA) ───────────────────
  // Usa só getAllLabels, chat.list e openChatBottom. Nada aqui altera etiquetas ou envia mensagens.
  // Lê apenas o que já está na memória do WhatsApp Web (sem getMessages, sem downloads).

  const LABELS_TIMEOUT_MS = 3000;
  const LIST_TIMEOUT_MS = 5000;
  const CHAT_ID_RE = /^[^@\s]+@(c\.us|lid|g\.us)$/;
  const PREVIEW_KIND = {
    chat: 'texto', ptt: 'audio', audio: 'audio', image: 'foto', video: 'video', gif: 'video', ptv: 'video',
    document: 'documento', sticker: 'figurinha', location: 'localizacao', liveLocation: 'localizacao',
  };

  const safe = (fn, fallback) => {
    try {
      const v = fn();
      return v === undefined || v === null ? fallback : v;
    } catch {
      return fallback;
    }
  };

  function withTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise((_, reject) => setTimeout(() => reject(new BridgeError('timeout', 'A biblioteca demorou para responder', 'before-send')), ms)),
    ]);
  }

  const oneLine = (text, max) => {
    const t = String(text || '').replace(/\s+/g, ' ').trim();
    return t.length > max ? `${t.slice(0, max - 1)}…` : t;
  };

  const chatIdOf = (chat) => safe(() => chat.id._serialized || String(chat.id), '');

  async function labels() {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    let all;
    try {
      all = await withTimeout(wpp.labels.getAllLabels(), LABELS_TIMEOUT_MS);
    } catch (err) {
      if (err instanceof BridgeError) throw err;
      throw new BridgeError('labels_failed', 'Não consegui ler as etiquetas', 'before-send');
    }
    if (!Array.isArray(all)) throw new BridgeError('labels_failed', 'Não consegui ler as etiquetas', 'before-send');
    return all
      .filter((l) => l && typeof l.name === 'string' && l.name.trim() !== '' && l.id != null)
      .map((l) => ({
        id: String(l.id),
        name: l.name.trim().slice(0, 60),
        hexColor: /^#[0-9a-f]{3,8}$/i.test(l.hexColor || '') ? l.hexColor : '#9ca3af',
        count: Number.isFinite(Number(l.count)) && Number(l.count) > 0 ? Math.floor(Number(l.count)) : 0,
      }));
  }

  function lastLoadedMessage(chat) {
    const msgs = safe(() => chat.msgs.getModelsArray(), null);
    if (!Array.isArray(msgs) || !msgs.length) return null;
    let best = null;
    let bestT = -1;
    for (const m of msgs) {
      const t = Number(safe(() => m.t, 0)) || 0;
      if (t >= bestT) { best = m; bestT = t; }
    }
    return best;
  }

  // Prévia curta: texto (≤ 80, uma linha) ou só o tipo da mídia (legenda ≤ 60 para foto/vídeo/documento)
  function previewOf(msg) {
    if (!msg) return { kind: 'nenhum', text: '' };
    const kind = PREVIEW_KIND[safe(() => msg.type, '')] || 'outro';
    if (kind === 'texto') return { kind, text: oneLine(safe(() => msg.body, ''), 80) };
    if (kind === 'foto' || kind === 'video' || kind === 'documento') return { kind, text: oneLine(safe(() => msg.caption, ''), 60) };
    return { kind, text: '' };
  }

  function chatCard(chat, withPreview = true) {
    const id = chatIdOf(chat);
    const group = safe(() => !!chat.isGroup, false) || /@g\.us$/.test(id);
    const kind = group ? 'grupo' : /@(c\.us|lid)$/.test(id) ? 'individual' : 'outro';
    const contactName = safe(() => chat.contact.formattedName || chat.contact.displayName || chat.contact.pushname, '');
    const name = [safe(() => chat.formattedTitle, ''), safe(() => chat.name, ''), contactName, id.split('@')[0]]
      .map((v) => (typeof v === 'string' ? v.trim() : ''))
      .find(Boolean) || '';
    const last = withPreview ? lastLoadedMessage(chat) : null; // sem prévia: nem olha as mensagens
    return {
      id,
      name: name.slice(0, 100),
      kind,
      t: Number(safe(() => chat.t, 0)) || 0,
      unread: Math.max(0, Math.floor(Number(safe(() => chat.unreadCount, 0)) || 0)),
      fromMe: !!(last && safe(() => last.id.fromMe, false)),
      preview: previewOf(last),
    };
  }

  async function labelChats(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const p = payload || {};
    const labelId = p.labelId;
    const offset = p.offset === undefined ? 0 : p.offset;
    const limit = p.limit === undefined ? 50 : p.limit;
    if (typeof labelId !== 'string' || !labelId || labelId.length > 40) throw new BridgeError('invalid_label', 'Etiqueta inválida', 'before-send');
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1) {
      throw new BridgeError('invalid_request', 'Pedido inválido', 'before-send');
    }
    const pageSize = Math.min(100, limit);
    const known = await labels();
    if (!known.some((l) => l.id === labelId)) throw new BridgeError('invalid_label', 'Etiqueta inválida', 'before-send');

    let chats;
    try {
      chats = await withTimeout(wpp.chat.list({ withLabels: [labelId], ignoreGroupMetadata: true }), LIST_TIMEOUT_MS);
    } catch (err) {
      if (err instanceof BridgeError) throw err;
      throw new BridgeError('chats_failed', 'Não consegui ler as conversas', 'before-send');
    }
    if (!Array.isArray(chats)) throw new BridgeError('chats_failed', 'Não consegui ler as conversas', 'before-send');

    // Arquivadas ficam fora (o número da etiqueta também não as conta); ordena antes de paginar
    const filtered = chats
      .filter((c) => !safe(() => c.archive, false))
      .filter((c) => {
        const ids = safe(() => c.labels, null);
        return !Array.isArray(ids) || ids.map(String).includes(labelId);
      })
      .map((c) => ({ c, t: Number(safe(() => c.t, 0)) || 0 }))
      .sort((a, b) => b.t - a.t);
    return {
      total: filtered.length,
      chats: filtered.slice(offset, offset + pageSize).map(({ c }) => {
        const card = chatCard(c, p.noPreview !== true);
        if (card.kind !== 'individual') return card;
        // 2.16.11: nome da agenda, nome do perfil e telefone, só do que o WhatsApp Web tem na memória
        const who = memNames(card.id, c);
        return { ...card, contactName: who.contactName, pushname: who.pushname, phone: who.phone };
      }),
    };
  }

  // ── 2.5.0: etiquetas nativas para as automações (SÓ LEITURA) ──
  // labelChatIds: todas as conversas individuais que estão numa etiqueta (inclusive arquivadas), só id e nome,
  // sem olhar mensagens. labelEvents: trocas de etiqueta (evento chat.update_label) guardadas só na memória
  // desta aba até o painel pedir; o painel só grava no banco as das etiquetas usadas por automações ativas.
  const LABEL_EVENTS_MAX = 500;
  const labelEventQueue = [];

  // 2.12.5: o que esta aba já VIU de cada conversa (as etiquetas no momento em que viu). Um "add" só vale como
  // entrada nova (seenWithout) quando a conversa já tinha sido vista SEM aquela etiqueta. Conversa que aparece pela
  // 1ª vez já com a etiqueta (contato antigo que só carregou agora, sincronização) NÃO é entrada nova. Etiqueta
  // colocada pela própria extensão (setChatLabels) vale sempre (own). Só memória desta aba; nada de texto.
  const LABEL_SEEN_MAX = 20000;
  const labelSeen = new Map(); // chatId → Set(labelIds)
  let seenObservedAt = 0;
  const LABEL_CHAT_RE = /^[0-9]+@(c\.us|lid)$/;
  function rememberLabels(chatId, ids) {
    if (!labelSeen.has(chatId) && labelSeen.size >= LABEL_SEEN_MAX) return;
    labelSeen.set(chatId, new Set(ids.map(String)));
  }
  // conversas carregadas que ainda não tinham sido vistas: guarda as etiquetas de agora (no máx. 1 vez por minuto)
  async function observeLoadedChats(force = false) {
    if (!isReady() || (!force && Date.now() - seenObservedAt < 60000)) return;
    seenObservedAt = Date.now();
    let loaded = null;
    try { loaded = await withTimeout(wpp.chat.list({ ignoreGroupMetadata: true }), LIST_TIMEOUT_MS); } catch { loaded = null; }
    if (!Array.isArray(loaded)) return;
    for (const c of loaded) { const id = chatIdOf(c); if (LABEL_CHAT_RE.test(id) && !labelSeen.has(id)) rememberLabels(id, labelIdsOf(c)); }
  }
  // assim que o WhatsApp fica pronto (tenta por até 10 min; não segura o processo nos testes)
  (function firstObservation(tries) {
    if (isReady()) { observeLoadedChats(true).catch(() => {}); return; }
    if (tries <= 0 || typeof setTimeout !== 'function') return;
    const t = setTimeout(() => firstObservation(tries - 1), 3000);
    if (t && typeof t.unref === 'function') t.unref();
  })(200);
  function queueLabelEvent(ev) {
    labelEventQueue.push(ev);
    if (labelEventQueue.length > LABEL_EVENTS_MAX) labelEventQueue.splice(0, labelEventQueue.length - LABEL_EVENTS_MAX);
  }

  function onLabelUpdate(e) {
    try {
      const chat = e && e.chat;
      const id = chatIdOf(chat);
      if (!LABEL_CHAT_RE.test(id)) return; // só conversas individuais
      const type = e.type === 'add' || e.type === 'remove' ? e.type : null;
      const ids = (Array.isArray(e.ids) ? e.ids : []).map(String).filter((x) => x && x.length <= 40);
      if (!type || !ids.length) return;
      const prev = labelSeen.get(id);
      // add: entrada confirmada só para as etiquetas que a conversa (já vista) NÃO tinha
      const seenWithout = type === 'add' && prev ? ids.filter((l) => !prev.has(l)) : [];
      const next = new Set(prev || labelIdsOf(chat));
      ids.forEach((l) => (type === 'add' ? next.add(l) : next.delete(l)));
      rememberLabels(id, [...next]);
      queueLabelEvent({ chatId: id, name: chatCard(chat, false).name, type, labelIds: ids.slice(0, 20), seenWithout, t: Date.now() });
    } catch { /* evento estranho: ignora */ }
  }
  try { if (wpp && typeof wpp.on === 'function') wpp.on('chat.update_label', onLabelUpdate); } catch { /* sem eventos: a varredura cobre */ }

  async function labelEvents() {
    const events = labelEventQueue.splice(0, labelEventQueue.length);
    // 2.16.5: + o @lid de cada @c.us (só cache), para a troca de id não virar entrada nova
    if (isReady()) for (const e of events) await addPersonIds(e, e.chatId);
    await observeLoadedChats().catch(() => {}); // conversas que carregaram depois: guarda como estão (sem disparar)
    return { events };
  }

  // 2.12.5: TODAS as conversas com a etiqueta (as associações da etiqueta no WhatsApp, inclusive conversas que não
  // estão carregadas na lista e arquivadas) + as carregadas. Só id, nome (se carregada) e telefone do @lid.
  async function labelAllChats(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const labelId = payload && payload.labelId;
    if (typeof labelId !== 'string' || !labelId || labelId.length > 40) throw new BridgeError('invalid_label', 'Etiqueta inválida', 'before-send');
    const known = (await labels()).find((l) => l.id === labelId);
    if (!known) throw new BridgeError('invalid_label', 'Etiqueta inválida', 'before-send');
    const found = new Map();
    let source = 'carregadas';
    const store = safe(() => wpp.whatsapp.LabelStore, null);
    const model = store && typeof store.get === 'function' ? safe(() => store.get(labelId), null) : null;
    const items = safe(() => model.labelItemCollection._models, null) || safe(() => model.labelItemCollection.getModelsArray(), null);
    if (Array.isArray(items)) {
      source = 'associacoes';
      for (const it of items) {
        if (safe(() => it.parentType, '') !== 'Chat') continue;
        const pid = safe(() => it.parentId, null);
        const id = typeof pid === 'string' ? pid : String(safe(() => pid._serialized, '') || '');
        if (LABEL_CHAT_RE.test(id)) found.set(id, { id, name: null });
        if (found.size >= 5000) break;
      }
    }
    let chats = null;
    try { chats = await withTimeout(wpp.chat.list({ withLabels: [labelId], ignoreGroupMetadata: true }), LIST_TIMEOUT_MS); } catch { chats = null; }
    if (!Array.isArray(chats) && source !== 'associacoes') throw new BridgeError('chats_failed', 'Não consegui ler as conversas', 'before-send');
    for (const c of chats || []) {
      const ids = safe(() => c.labels, null);
      if (Array.isArray(ids) && !ids.map(String).includes(labelId)) continue;
      const card = chatCard(c, false);
      if (card.kind !== 'individual' || !LABEL_CHAT_RE.test(card.id)) continue;
      if (found.size >= 5000 && !found.has(card.id)) break;
      found.set(card.id, { id: card.id, name: card.name || null });
    }
    const out = [...found.values()];
    let pnLookups = 0;
    for (const c of out) {
      if (!c.name) { const ch = safe(() => wpp.chat.get(c.id), null); if (ch) c.name = chatCard(ch, false).name || null; }
      if (/@lid$/.test(c.id) && pnLookups < 500) { pnLookups++; const pn = await pnOfChat(c.id); if (pn) c.phone = pn; }
      if (/@c\.us$/.test(c.id)) await addPersonIds(c, c.id); // 2.16.5: o @lid da mesma pessoa (só cache)
    }
    return { count: known.count, chats: out, source };
  }

  async function labelChatIds(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const labelId = payload && payload.labelId;
    if (typeof labelId !== 'string' || !labelId || labelId.length > 40) throw new BridgeError('invalid_label', 'Etiqueta inválida', 'before-send');
    const known = (await labels()).find((l) => l.id === labelId);
    if (!known) throw new BridgeError('invalid_label', 'Etiqueta inválida', 'before-send');
    let chats;
    try {
      chats = await withTimeout(wpp.chat.list({ withLabels: [labelId], ignoreGroupMetadata: true }), LIST_TIMEOUT_MS);
    } catch (err) {
      if (err instanceof BridgeError) throw err;
      throw new BridgeError('chats_failed', 'Não consegui ler as conversas', 'before-send');
    }
    if (!Array.isArray(chats)) throw new BridgeError('chats_failed', 'Não consegui ler as conversas', 'before-send');
    const out = [];
    for (const c of chats) {
      const ids = safe(() => c.labels, null);
      if (Array.isArray(ids) && !ids.map(String).includes(labelId)) continue;
      const card = chatCard(c, false);
      if (card.kind !== 'individual' || !/^[0-9]+@(c\.us|lid)$/.test(card.id)) continue;
      out.push({ id: card.id, name: card.name });
      if (out.length >= 5000) break;
    }
    // 2.6.0: @lid → telefone verdadeiro (cache local), para o contato do CRM ganhar o número
    // 2.16.5: e @c.us → o @lid da mesma pessoa (só cache), para a troca de id não virar entrada nova
    for (const c of out) await addPersonIds(c, c.id);
    return { count: known.count, chats: out };
  }

  // Só conversas que já estão carregadas no WhatsApp Web (nunca cria conversa)
  async function loadedChat(chatId) {
    if (typeof chatId !== 'string' || !CHAT_ID_RE.test(chatId)) throw new BridgeError('invalid_chat', 'Conversa inválida', 'before-send');
    let loaded;
    try {
      loaded = await withTimeout(wpp.chat.list({ ignoreGroupMetadata: true }), LIST_TIMEOUT_MS);
    } catch {
      loaded = null;
    }
    const chat = Array.isArray(loaded) ? loaded.find((c) => chatIdOf(c) === chatId) : null;
    if (!chat) throw new BridgeError('invalid_chat', 'Conversa não encontrada', 'before-send');
    return chat;
  }

  // 2.14.4: abre QUALQUER conversa individual: carregada, arquivada, não carregada na lista e @lid.
  // 1) carregada (chat.list, inclui arquivadas) → chat.openChatBottom; 2) não carregada → chat.openChatBottom pelo id
  // (a WA-JS 4.7.2 acha a conversa com findOrCreateLatestChat) e, se não der, pelo telefone (o do pedido ou o do
  // @lid, contact.getPnLidEntry). Telefone @c.us só depois de contact.queryExists confirmar que tem WhatsApp, para
  // nunca abrir conversa vazia com número sem WhatsApp. Só conversa individual (nunca grupo).
  const OPEN_TIMEOUT_MS = 8000;
  async function openChat(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const p = payload || {};
    const chatId = typeof p.chatId === 'string' && /^[0-9]+@(c\.us|lid)$/.test(p.chatId) ? p.chatId : null;
    let phone = typeof p.phone === 'string' && /^\d{8,15}$/.test(p.phone) ? p.phone : null;
    if (!chatId && !phone) throw new BridgeError('invalid_chat', 'Conversa inválida', 'before-send');
    const open = async (id) => {
      try { await withTimeout(Promise.resolve().then(() => wpp.chat.openChatBottom(id)), OPEN_TIMEOUT_MS); return true; } catch { return false; }
    };
    let loaded = null;
    try { loaded = await withTimeout(wpp.chat.list({ ignoreGroupMetadata: true }), LIST_TIMEOUT_MS); } catch { loaded = null; }
    const loadedIds = new Set(Array.isArray(loaded) ? loaded.map((c) => chatIdOf(c)) : []);
    if (chatId && loadedIds.has(chatId) && await open(chatId)) return { opened: true, via: 'carregada' };
    if (!phone && chatId) phone = await pnOfChat(chatId);
    if (chatId && /@lid$/.test(chatId) && await open(chatId)) return { opened: true, via: 'id' };
    if (phone) {
      const pid = `${phone}@c.us`;
      if (loadedIds.has(pid) && await open(pid)) return { opened: true, via: 'carregada' };
      let ex = null;
      try { ex = await withTimeout(Promise.resolve().then(() => wpp.contact.queryExists(pid)), QUERY_TIMEOUT_MS); } catch { ex = null; }
      if (ex) {
        const lid = String(safe(() => ex.lid._serialized || ex.lid, '') || '');
        if (/^\d+@lid$/.test(lid) && loadedIds.has(lid) && await open(lid)) return { opened: true, via: 'carregada' };
        const wid = String(safe(() => ex.wid._serialized || ex.wid, '') || '');
        if (await open(/^\d{8,15}@c\.us$/.test(wid) ? wid : pid)) return { opened: true, via: 'telefone' };
      }
    }
    throw new BridgeError('open_failed', 'Não consegui abrir a conversa', 'before-send');
  }

  // ── Etiquetas nativas: trocar (a pedido do usuário ou de uma automação que ele criou; uma conversa por vez) ──
  // A escrita é labels.addOrRemoveLabels, chamada uma vez por pedido. Nunca apaga, renomeia ou muda a cor
  // de etiquetas. 2.13.4: cria uma etiqueta nova só quando você pede ("+ Nova etiqueta…" numa lista; labelCreate).

  const LABEL_CONFIRM_MS = 1500;

  const labelIdsOf = (chat) => {
    const ids = safe(() => chat.labels, null);
    return Array.isArray(ids) ? ids.map(String) : [];
  };

  async function chatLabels(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const chat = await loadedChat(payload && payload.chatId);
    return { labelIds: labelIdsOf(chat) };
  }

  async function setChatLabels(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const p = payload || {};
    const list = (v) => (v === undefined ? [] : Array.isArray(v) ? v : null);
    const add = list(p.add);
    const remove = list(p.remove);
    if (!add || !remove || add.length > 1 || remove.length > 1 || add.length + remove.length === 0) {
      throw new BridgeError('invalid_request', 'Pedido inválido', 'before-send');
    }
    const ids = [...add, ...remove];
    if (ids.some((id) => typeof id !== 'string' || !id || id.length > 40)) throw new BridgeError('invalid_label', 'Etiqueta inválida', 'before-send');
    if (add.length && remove.length && add[0] === remove[0]) throw new BridgeError('invalid_request', 'Pedido inválido', 'before-send');
    if (typeof p.chatId !== 'string' || !CHAT_ID_RE.test(p.chatId)) throw new BridgeError('invalid_chat', 'Conversa inválida', 'before-send');
    if (labelWriteInfo().reason === 'not_business') throw new BridgeError('not_business', 'A conta não é do WhatsApp Business', 'before-send');
    const known = await labels();
    if (!ids.every((id) => known.some((l) => l.id === id))) throw new BridgeError('invalid_label', 'Etiqueta inválida', 'before-send');
    const chat = await loadedChat(p.chatId);

    try {
      await wpp.labels.addOrRemoveLabels(p.chatId, [
        ...add.map((labelId) => ({ labelId, type: 'add' })),
        ...remove.map((labelId) => ({ labelId, type: 'remove' })),
      ]);
    } catch (err) {
      if (err && err.code === 'is_not_business') throw new BridgeError('not_business', 'A conta não é do WhatsApp Business', 'before-send');
      throw new BridgeError('label_failed', 'O WhatsApp não confirmou a troca de etiqueta', 'sending');
    }

    // Relê a conversa até a mudança aparecer (no máx. 1,5 s)
    const done = (now) => add.every((id) => now.includes(id)) && remove.every((id) => !now.includes(id));
    const read = () => labelIdsOf(safe(() => wpp.chat.get(p.chatId), null) || chat);
    let now = read();
    const until = Date.now() + LABEL_CONFIRM_MS;
    while (!done(now) && Date.now() < until) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      now = read();
    }
    // 2.12.5: troca feita pela extensão (painel, automação, venda): entrada/saída confirmada
    if (done(now)) {
      const name = chatCard(chat, false).name;
      if (add.length) queueLabelEvent({ chatId: p.chatId, name, type: 'add', labelIds: add.map(String), seenWithout: add.map(String), own: true, t: Date.now() });
      if (remove.length) queueLabelEvent({ chatId: p.chatId, name, type: 'remove', labelIds: remove.map(String), seenWithout: [], own: true, t: Date.now() });
      if (LABEL_CHAT_RE.test(p.chatId)) rememberLabels(p.chatId, now);
    }
    return { labelIds: now, confirmed: done(now) };
  }

  // ── Texto e arquivo (1.9.0): só a pedido do painel (clique ou agendamento do usuário) ──
  // Só conversas individuais já carregadas; nunca cria conversa (createChat: false).
  // "digitando…" (markIsComposing) pode ser cancelado; markIsPaused sempre no fim.

  const SEND_MAX_BYTES = 40 * 1024 * 1024;
  const TYPING_MAX_MS = 60000;
  const TEXT_MAX = 4096;
  const MEDIA_TYPE = { imagem: 'image', video: 'video', documento: 'document', 'audio-arquivo': 'audio' };

  async function individualLoadedChat(chatId) {
    if (typeof chatId !== 'string' || !/^[^@\s]+@(c\.us|lid)$/.test(chatId)) {
      throw new BridgeError('invalid_chat', 'Conversa inválida (só conversas individuais)', 'before-send');
    }
    const chat = await loadedChat(chatId);
    if (safe(() => !!chat.isGroup, false)) throw new BridgeError('invalid_chat', 'Conversa inválida (só conversas individuais)', 'before-send');
    return chat;
  }

  function typingMsOf(typingMs) {
    if (typingMs === undefined || typingMs === null) return 0;
    if (!Number.isInteger(typingMs) || typingMs < 0 || typingMs > TYPING_MAX_MS) {
      throw new BridgeError('invalid_typing', 'Tempo de "digitando" inválido', 'before-send');
    }
    return typingMs;
  }

  async function typingPhase(job, chatId, ms) {
    if (!ms) return;
    try {
      await wpp.chat.markIsComposing(chatId);
      if (!job.cancelled) {
        await new Promise((resolve) => {
          const timer = setTimeout(resolve, ms);
          job.wake = () => { clearTimeout(timer); resolve(); };
        });
      }
    } catch {
      throw new BridgeError('typing_failed', 'Não consegui mostrar "digitando…"', 'before-send');
    } finally {
      try { await wpp.chat.markIsPaused(chatId); } catch { /* ok */ }
    }
  }

  // Valida, mostra "digitando…" e chama send() uma vez; stage vira 'sending' só na hora de enviar
  async function sendJob(requestId, chatId, typingMs, send, onFail = null) {
    if (jobs.has(requestId)) throw new BridgeError('duplicate', 'Pedido repetido', 'before-send');
    const job = { cancelled: false, stage: 'before-send', wake: null };
    jobs.set(requestId, job);
    try {
      await individualLoadedChat(chatId);
      if (job.cancelled) throw new BridgeError('cancelled', 'Envio cancelado', 'before-send');
      await typingPhase(job, chatId, typingMs);
      if (job.cancelled) throw new BridgeError('cancelled', 'Envio cancelado', 'before-send');
      job.stage = 'sending';
      let r;
      try {
        r = await send();
      } catch {
        throw onFail ? onFail() : new BridgeError('send_failed', 'O WhatsApp não confirmou o envio', 'sending');
      }
      // 2.20.2: o WhatsApp marcou erro no envio (ack -1): não saiu
      if (r && Number.isFinite(Number(r.ack)) && Number(r.ack) < 0) throw new BridgeError('send_failed', 'O WhatsApp não aceitou o envio', 'sending');
      // 2.16.13: por qual caminho o produto saiu (nativo / link-grande / link)
      // 2.16.14: + o registro do envio do produto (trace) para o log da extensão
      // 2.18.9: + o id da parte especial enviada (o painel acompanha os tracinhos por 2 minutos)
      const msgId = r && typeof r.tspMsgId === 'string' ? { msgId: r.tspMsgId } : {};
      return r && typeof r.tspVia === 'string' ? { sent: true, via: r.tspVia, ...(r.tspTrace ? { trace: r.tspTrace } : {}), ...msgId } : { sent: true, ...msgId };
    } finally {
      jobs.delete(requestId);
    }
  }

  // ── 2.9.2: localização, produto, catálogo, contato e Pix ──
  // A validação e a montagem ficam em rich-parts.js; aqui só a checagem antes de enviar (erro = nada saiu).
  const RICH_FAIL = {
    pix: 'Chave Pix: o WhatsApp não aceitou o envio nesta conta (precisa ser WhatsApp Business com Pix liberado). Confira a conversa.',
    catalogo: 'Catálogo: o WhatsApp não aceitou o envio. Confira a conversa.',
    produto: 'Produto: o WhatsApp não aceitou o envio. Confira a conversa.',
    localizacao: 'Localização: o WhatsApp não aceitou o envio. Confira a conversa.',
    contato: 'Contato: o WhatsApp não aceitou o envio. Confira a conversa.',
  };
  async function richSendFn(chatId, p, opts) {
    if (!Rich) throw new BridgeError('rich_unavailable', 'Tipo de parte indisponível nesta versão', 'before-send');
    if (p.text != null && (typeof p.text !== 'string' || p.text.length > TEXT_MAX)) throw new BridgeError('invalid_text', 'Texto inválido', 'before-send');
    try {
      return await Rich.prepareSend(wpp, chatId, { kind: p.kind, data: p.data, text: p.text }, opts);
    } catch (e) {
      // só mensagens nossas (richCode); erro da biblioteca vira genérico
      if (e && e.richCode) throw new BridgeError(e.richCode, e.message, 'before-send');
      throw new BridgeError('rich_prepare', 'Não consegui preparar a mensagem', 'before-send');
    }
  }
  const richFail = (kind) => () => new BridgeError(kind === 'pix' ? 'pix_failed' : 'rich_failed', RICH_FAIL[kind] || 'O WhatsApp não confirmou o envio', 'sending');

  async function sendRich(requestId, payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const p = payload || {};
    if (!Rich || !Rich.isRich(p.kind)) throw new BridgeError('invalid_kind', 'Tipo de parte inválido', 'before-send');
    const ms = typingMsOf(p.typingMs);
    await individualLoadedChat(p.chatId);
    const send = await richSendFn(p.chatId, p, { createChat: false, markIsRead: false });
    return sendJob(requestId, p.chatId, ms, send, richFail(p.kind));
  }

  // 2.16.14: Diagnóstico do Produto (só leitura): o que a leitura trouxe e se o envio nativo existe
  async function productDiag(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    if (!Rich || typeof Rich.productDiag !== 'function') throw new BridgeError('rich_unavailable', 'Tipo de parte indisponível nesta versão', 'before-send');
    try {
      return await Rich.productDiag(wpp, payload && payload.productId);
    } catch (e) {
      if (e && e.richCode) throw new BridgeError(e.richCode, e.message, 'before-send');
      throw new BridgeError('rich_prepare', 'Não consegui ler o produto', 'before-send');
    }
  }

  function richInfo() {
    if (!isReady() || !Rich) return { ready: isReady(), types: null };
    // 2.18.9: + o meu número (a prévia do Catálogo mostra o link wa.me/c/<número>)
    const me = String(safe(() => wpp.conn.getMyUserId().user, '') || '');
    return { ready: true, types: Rich.availability(wpp), ...(/^\d{8,15}$/.test(me) ? { me } : {}) };
  }

  // 2.18.9: tracinhos de uma parte especial enviada (só leitura; nunca reenvia)
  function richAck(payload) {
    const p = payload || {};
    if (!isReady() || !Rich || typeof Rich.ackStatus !== 'function') return { found: false };
    if (typeof p.chatId !== 'string' || !/^[^@\s]+@(c\.us|lid)$/.test(p.chatId)) throw new BridgeError('invalid_chat', 'Conversa inválida', 'before-send');
    if (typeof p.msgId !== 'string' || !p.msgId || p.msgId.length > 200) throw new BridgeError('invalid_request', 'Pedido inválido', 'before-send');
    return Rich.ackStatus(wpp, p.chatId, p.msgId);
  }

  // Produtos do MEU catálogo (só leitura; foto, nome, preço). Sem catálogo / conta comum: lista vazia com motivo.
  const CATALOG_MAX = 500;
  async function catalogProducts() {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    if (!Rich || !wpp.catalog || typeof wpp.catalog.getProducts !== 'function') return { ok: false, reason: 'unavailable', products: [] };
    if (businessAccount() === false) return { ok: false, reason: 'not_business', products: [] };
    let me = null;
    try { me = wpp.conn.getMyUserId(); } catch { me = null; }
    if (!me) return { ok: false, reason: 'no_me', products: [] };
    const meId = String(me._serialized || me);
    let raw = null;
    try { raw = await withTimeout(Promise.resolve().then(() => wpp.catalog.getProducts(meId, CATALOG_MAX)), 15000); } catch { raw = null; }
    if (!Array.isArray(raw) || !raw.length) {
      // o que o WhatsApp já tem carregado do catálogo
      const cat = await Promise.resolve().then(() => (typeof wpp.catalog.getMyCatalog === 'function' ? wpp.catalog.getMyCatalog() : null)).catch(() => null);
      const models = safe(() => cat.productCollection.getModelsArray(), null) || safe(() => cat.productCollection._models, null);
      if (Array.isArray(models)) raw = models;
    }
    if (!Array.isArray(raw)) return { ok: false, reason: 'failed', products: [] };
    const seen = new Set();
    const products = [];
    for (const r of raw.slice(0, CATALOG_MAX)) {
      const n = safe(() => Rich.normalizeProduct(r), null);
      if (n && !seen.has(n.id)) { seen.add(n.id); products.push(n); }
    }
    return { ok: true, reason: null, products };
  }

  // ── 2.15.3: exportar o catálogo (só leitura: não muda o catálogo e não envia nada) ──
  // catalogExport: TODOS os produtos visíveis, com descrição completa, preços, moeda, link, coleções e todas as fotos.
  // catalogImage: os bytes de uma foto do catálogo (o painel sobe para o wa-media).
  const EXPORT_DESC_MAX = 5000;
  const EXPORT_IMAGES_MAX = 20;
  const pickOf = (o, keys) => {
    for (const k of keys) {
      const v = safe(() => (o[k] !== undefined ? o[k] : (o.attributes ? o.attributes[k] : undefined)), undefined);
      if (v !== undefined && v !== null && v !== '') return v;
    }
    return null;
  };
  const httpsOf = (v) => { const x = typeof v === 'string' ? v.trim() : ''; return /^https:\/\/[^\s"'<>]{1,2000}$/.test(x) ? x : null; };
  // milésimos (priceAmount1000 / "price" da resposta do catálogo) → valor na moeda (2 casas)
  const amountOf = (v) => { const n = Number(v); return v != null && v !== '' && Number.isFinite(n) && n >= 0 ? Math.round(n / 10) / 100 : null; };
  // Todas as fotos de um produto (principal + adicionais), sem repetir, na ordem do catálogo
  function productImages(o) {
    const out = [];
    const add = (v) => {
      // 2.16.1: [{key:'requested'} (miniatura do tamanho pedido), {key:'full'} (a original)] → a original
      if (Array.isArray(v)) { const req = v.find((x) => x && x.key === 'full') || v.find((x) => x && x.key === 'original') || v.find((x) => x && x.key === 'requested') || v[0]; if (req && typeof req === 'object' && !Array.isArray(req)) { add(req.value || req.url); return; } v.forEach(add); return; }
      if (v && typeof v === 'object') { add(v.value || v.url || v.imageCdnUrl || v.mediaUrl); return; }
      const u = httpsOf(v);
      if (u && !out.includes(u) && out.length < EXPORT_IMAGES_MAX) out.push(u);
    };
    add(pickOf(o, ['imageCdnUrl', 'image_cdn_url', 'image_url']));
    add(pickOf(o, ['image_cdn_urls', 'imageCdnUrls']));
    const extra = pickOf(o, ['additionalImageCdnUrl', 'additional_image_cdn_urls', 'additionalImageCdnUrls']);
    if (Array.isArray(extra)) extra.forEach((x) => add(x));
    const coll = safe(() => o.productImageCollection, null);
    const models = safe(() => coll.getModelsArray(), null) || safe(() => coll._models, null);
    if (Array.isArray(models)) models.forEach((m) => add(pickOf(m, ['imageCdnUrl', 'mediaUrl', 'url'])));
    return out;
  }
  // Produto da WA-JS → o retrato exportado (null = inválido ou oculto)
  function exportProduct(o, me, collections) {
    if (!o || typeof o !== 'object') return null;
    const rawId = pickOf(o, ['id']);
    const id = rawId && typeof rawId === 'object' ? String(rawId._serialized || '') : rawId != null ? String(rawId) : '';
    if (!/^\d{1,30}$/.test(id)) return null;
    if (pickOf(o, ['isHidden', 'is_hidden']) === true) return null;
    const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
    const curRaw = pickOf(o, ['currency']);
    const currency = typeof curRaw === 'string' && /^[A-Z]{3}$/.test(curRaw) ? curRaw : 'BRL';
    let price = amountOf(pickOf(o, ['priceAmount1000', 'price_amount1000']));
    const rawPrice = pickOf(o, ['price']);
    if (price == null && rawPrice != null && /^\d+$/.test(String(rawPrice))) price = amountOf(rawPrice);
    let salePrice = amountOf(pickOf(o, ['salePriceAmount1000', 'sale_price_amount1000']));
    if (salePrice == null) { const sp = pickOf(o, ['sale_price']); if (sp && typeof sp === 'object') salePrice = amountOf(sp.price || sp.amount1000); }
    if (salePrice != null && price != null && salePrice >= price) salePrice = null; // "promoção" igual ou maior não é promoção
    const url = httpsOf(pickOf(o, ['url']));
    return {
      id,
      name: text(pickOf(o, ['name']), 200) || 'Produto',
      description: text(pickOf(o, ['description']), EXPORT_DESC_MAX),
      price, salePrice, currency,
      link: `https://wa.me/p/${id}/${me}`,
      url, // link do site do produto, se cadastrado no catálogo
      retailerId: text(String(pickOf(o, ['retailerId', 'retailer_id']) || ''), 100) || null,
      collections: (collections.get(id) || []).slice(0, 20),
      images: productImages(o),
    };
  }
  // 2.16.1: a lista (getProducts) vem pedida em 100x100 e o modelo do CatalogStore só guarda a miniatura.
  // Cada produto é pedido de novo, só leitura, em tamanho grande (queryProduct com 1080 px); sem isso, getProductById.
  const EXPORT_IMG_PX = 1080;
  async function productFull(meId, id) {
    const q = safe(() => wpp.whatsapp.functions.queryProduct, null);
    const wid = safe(() => wpp.whatsapp.WidFactory.createWid(meId), null);
    if (typeof q === 'function' && wid) {
      try {
        const r = await withTimeout(Promise.resolve().then(() => q(wid, id, EXPORT_IMG_PX, EXPORT_IMG_PX)), 15000);
        const d = r && typeof r === 'object' && r.data !== undefined ? r.data : r;
        if (d && typeof d === 'object') return d;
      } catch { /* tenta pelo getProductById */ }
    }
    if (typeof wpp.catalog.getProductById !== 'function') return null;
    return withTimeout(Promise.resolve().then(() => wpp.catalog.getProductById(meId, id)), 10000);
  }
  async function catalogExport() {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    if (!wpp.catalog || typeof wpp.catalog.getProducts !== 'function') return { ok: false, reason: 'unavailable', products: [] };
    if (businessAccount() === false) return { ok: false, reason: 'not_business', products: [] };
    let wid = null;
    try { wid = wpp.conn.getMyUserId(); } catch { wid = null; }
    const meId = wid ? String(wid._serialized || wid) : '';
    const me = (wid && wid.user ? String(wid.user) : meId.split('@')[0]).replace(/\D/g, '');
    if (!/^\d{8,15}$/.test(me)) return { ok: false, reason: 'no_me', products: [] };
    let raw = null;
    try { raw = await withTimeout(Promise.resolve().then(() => wpp.catalog.getProducts(meId, CATALOG_MAX)), 30000); } catch { raw = null; }
    if (!Array.isArray(raw) || !raw.length) {
      const cat = await Promise.resolve().then(() => (typeof wpp.catalog.getMyCatalog === 'function' ? wpp.catalog.getMyCatalog() : null)).catch(() => null);
      const models = safe(() => cat.productCollection.getModelsArray(), null) || safe(() => cat.productCollection._models, null);
      if (Array.isArray(models)) raw = models;
    }
    if (!Array.isArray(raw)) return { ok: false, reason: 'failed', products: [] };
    // coleções (se a WA-JS der): id do produto → nomes das coleções
    const collections = new Map();
    if (typeof wpp.catalog.getCollections === 'function') {
      let list = null;
      try { list = await withTimeout(Promise.resolve().then(() => wpp.catalog.getCollections(meId, 50, CATALOG_MAX)), 20000); } catch { list = null; }
      (Array.isArray(list) ? list : []).forEach((c) => {
        const name = String(pickOf(c, ['name']) || '').trim().slice(0, 100);
        const prods = pickOf(c, ['products']);
        const arr = Array.isArray(prods) ? prods : safe(() => prods.getModelsArray(), null) || [];
        if (name) arr.forEach((pr) => { const pid = String(safe(() => (pr && typeof pr === 'object' ? (pr.id && pr.id._serialized) || pr.id : pr), '') || ''); if (pid) collections.set(pid, [...(collections.get(pid) || []), name]); });
      });
    }
    const seen = new Set();
    const products = [];
    const failed = [];
    for (const r of raw.slice(0, CATALOG_MAX)) {
      let n = null;
      try { n = exportProduct(r, me, collections); } catch { n = null; }
      if (!n || seen.has(n.id)) continue;
      // o produto inteiro (só leitura): descrição completa e as fotos em tamanho cheio (as da lista ficam de reserva)
      try {
        const full = await productFull(meId, n.id);
        const m = full ? exportProduct(full, me, collections) : null;
        if (m) n = { ...n, description: n.description || m.description, images: m.images.length ? m.images : n.images, salePrice: n.salePrice != null ? n.salePrice : m.salePrice };
      } catch { failed.push({ id: n.id, name: n.name, error: 'não consegui ler os detalhes (ficou o que a lista trouxe)' }); }
      seen.add(n.id);
      products.push(n);
    }
    return { ok: true, reason: null, me, products, warnings: failed };
  }
  const CATALOG_IMG_MAX = 10 * 1024 * 1024;
  const CATALOG_IMG_MIME = ['image/jpeg', 'image/png', 'image/webp'];
  // a foto pelo canvas (se o fetch não puder ler): vira JPEG
  function imageViaCanvas(url) {
    return new Promise((resolve, reject) => {
      if (typeof Image === 'undefined' || typeof document === 'undefined') { reject(new Error('sem canvas')); return; }
      const img = new Image();
      const timer = setTimeout(() => reject(new Error('tempo esgotado')), 20000);
      img.crossOrigin = 'anonymous';
      img.onerror = () => { clearTimeout(timer); reject(new Error('não carregou')); };
      img.onload = () => {
        try {
          const c = document.createElement('canvas');
          c.width = img.naturalWidth; c.height = img.naturalHeight;
          c.getContext('2d').drawImage(img, 0, 0);
          c.toBlob((b) => { clearTimeout(timer); if (b) b.arrayBuffer().then((data) => resolve({ data, mime: 'image/jpeg', width: img.naturalWidth, height: img.naturalHeight }), reject); else reject(new Error('canvas vazio')); }, 'image/jpeg', 0.92);
        } catch (e) { clearTimeout(timer); reject(e); }
      };
      img.src = url;
    });
  }
  // 2.16.1: largura x altura lidas do cabeçalho do arquivo (JPEG, PNG ou WebP); null = não deu para ler
  function imageSize(buf) {
    const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const u16 = (i) => (b[i] << 8) | b[i + 1];
    const u32 = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    const le16 = (i) => b[i] | (b[i + 1] << 8);
    const le24 = (i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
    const ok = (w, h) => (w > 0 && h > 0 ? { width: w, height: h } : null);
    const tag = (i) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
    if (b.length > 24 && b[0] === 0x89 && tag(1) === 'PNG\r' && tag(12) === 'IHDR') return ok(u32(16), u32(20));
    if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8) {
      let i = 2;
      while (i + 9 < b.length) {
        if (b[i] !== 0xff) { i++; continue; }
        const mk = b[i + 1];
        if (mk === 0xff) { i++; continue; }
        if (mk === 0xd8 || mk === 0x01 || (mk >= 0xd0 && mk <= 0xd7)) { i += 2; continue; }
        if (mk >= 0xc0 && mk <= 0xcf && mk !== 0xc4 && mk !== 0xc8 && mk !== 0xcc) return ok(u16(i + 7), u16(i + 5));
        i += 2 + u16(i + 2);
      }
      return null;
    }
    if (b.length > 30 && tag(0) === 'RIFF' && tag(8) === 'WEBP') {
      const kind = tag(12);
      if (kind === 'VP8X') return ok(le24(24) + 1, le24(27) + 1);
      if (kind === 'VP8L') { const v = u32(21); const x = ((v & 0xff) << 24 | (v >>> 8 & 0xff) << 16 | (v >>> 16 & 0xff) << 8 | v >>> 24) >>> 0; return ok((x & 0x3fff) + 1, ((x >>> 14) & 0x3fff) + 1); }
      if (kind === 'VP8 ') return ok(le16(26) & 0x3fff, le16(28) & 0x3fff);
    }
    return null;
  }
  async function catalogImage(payload) {
    const url = httpsOf(payload && payload.url);
    if (!url) throw new BridgeError('invalid_url', 'Endereço da foto inválido', 'before-send');
    let out = null;
    try {
      const res = await withTimeout(fetch(url, { credentials: 'omit', cache: 'no-store' }), 30000);
      if (!res.ok) throw new Error(String(res.status));
      const mime = String(res.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
      const data = await res.arrayBuffer();
      out = { data, mime: CATALOG_IMG_MIME.includes(mime) ? mime : 'image/jpeg' };
    } catch {
      try { out = await imageViaCanvas(url); } catch { out = null; }
    }
    if (!out || !(out.data instanceof ArrayBuffer) || !out.data.byteLength) throw new BridgeError('image_failed', 'Não consegui baixar a foto do catálogo', 'before-send');
    if (out.data.byteLength > CATALOG_IMG_MAX) throw new BridgeError('file_too_big', 'Foto acima de 10 MB', 'before-send');
    const dim = imageSize(out.data) || (out.width && out.height ? { width: out.width, height: out.height } : null);
    return { data: out.data, mime: out.mime, width: dim ? dim.width : null, height: dim ? dim.height : null };
  }

  // Contatos salvos (nome + número) para a parte "Contato"; só @c.us, até 20, filtrados aqui
  async function contactSearch(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const q = payload && typeof payload.q === 'string' ? payload.q.trim().toLowerCase().slice(0, 60) : '';
    const qd = q.replace(/\D/g, '');
    let list = null;
    try { list = await withTimeout(Promise.resolve().then(() => wpp.contact.list({ onlyMyContacts: true })), LIST_TIMEOUT_MS); } catch { list = null; }
    if (!Array.isArray(list)) list = safe(() => wpp.whatsapp.ContactStore.getModelsArray().filter((c) => c.isMyContact), []) || [];
    const out = [];
    for (const c of list) {
      const id = safe(() => c.id._serialized, '') || '';
      const m = /^(\d{8,15})@c\.us$/.exec(id);
      if (!m) continue;
      const name = String(safe(() => c.name, '') || safe(() => c.pushname, '') || '').trim().slice(0, 60);
      if (!name) continue;
      if (q && !name.toLowerCase().includes(q) && !(qd.length >= 3 && m[1].includes(qd))) continue;
      out.push({ name, phone: m[1] });
      if (out.length >= 20) break;
    }
    return out;
  }

  async function sendText(requestId, payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const { chatId, text, typingMs } = payload || {};
    if (typeof text !== 'string' || !text.trim() || text.length > TEXT_MAX) {
      throw new BridgeError('invalid_text', 'Texto inválido (1 a 4096 caracteres)', 'before-send');
    }
    const ms = typingMsOf(typingMs);
    return sendJob(requestId, chatId, ms, () => wpp.chat.sendTextMessage(chatId, text, { createChat: false, markIsRead: false }));
  }

  async function sendMedia(requestId, payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const { chatId, kind, data, mime, fileName, caption, typingMs } = payload || {};
    const type = Object.prototype.hasOwnProperty.call(MEDIA_TYPE, kind) ? MEDIA_TYPE[kind] : null;
    if (!type) throw new BridgeError('invalid_kind', 'Tipo de arquivo inválido', 'before-send');
    if (!(data instanceof ArrayBuffer) || data.byteLength === 0) throw new BridgeError('invalid_file', 'Arquivo inválido', 'before-send');
    if (data.byteLength > SEND_MAX_BYTES) throw new BridgeError('file_too_big', 'Arquivo acima de 40 MB', 'before-send');
    if (typeof mime !== 'string' || !/^[\w.+-]+\/[\w.+-]+$/.test(mime) || mime.length > 100) {
      throw new BridgeError('invalid_file', 'Tipo do arquivo inválido', 'before-send');
    }
    if (fileName != null && (typeof fileName !== 'string' || fileName.length > 200)) throw new BridgeError('invalid_file', 'Nome do arquivo inválido', 'before-send');
    if (caption != null && (typeof caption !== 'string' || caption.length > TEXT_MAX)) throw new BridgeError('invalid_text', 'Legenda inválida', 'before-send');
    const ms = typingMsOf(typingMs);
    const blob = new Blob([data], { type: mime }); // só Blob, nunca URL
    const options = { type, createChat: false, markIsRead: false };
    if (fileName) options.filename = fileName;
    if (type !== 'audio' && caption && caption.trim()) options.caption = caption;
    if (type === 'audio') options.isPtt = false;
    return sendJob(requestId, chatId, ms, () => wpp.chat.sendFileMessage(chatId, blob, options));
  }

  // ── Motor de envios (2.0.0): SÓ LEITURA do que já está carregado no WhatsApp Web ──
  // Para cada conversa pedida: se está carregada, quem mandou a última mensagem e quando
  // (só fromMe + horário, nunca o texto) e quais palavras de anúncio aparecem no ctwaContext
  // (o texto do anúncio é comparado aqui e nunca sai da ponte).

  const INFO_MAX_CHATS = 500;
  const INFO_MAX_KEYWORDS = 20;
  const INDIVIDUAL_RE = /^[^@\s]+@(c\.us|lid)$/;

  function adTextsOf(chat) {
    const msgs = safe(() => chat.msgs.getModelsArray(), null);
    if (!Array.isArray(msgs)) return '';
    const parts = [];
    for (const m of msgs) {
      const ctx = safe(() => m.ctwaContext, null);
      if (!ctx || typeof ctx !== 'object') continue;
      ['title', 'description', 'body'].forEach((k) => {
        const v = safe(() => ctx[k], '');
        if (typeof v === 'string' && v) parts.push(v);
      });
    }
    return parts.join('\n').toLowerCase();
  }

  async function chatsInfo(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const p = payload || {};
    const ids = Array.isArray(p.chatIds) ? p.chatIds : null;
    const keywords = p.keywords === undefined ? [] : Array.isArray(p.keywords) ? p.keywords : null;
    if (!ids || ids.length > INFO_MAX_CHATS || ids.some((id) => typeof id !== 'string' || !INDIVIDUAL_RE.test(id))) {
      throw new BridgeError('invalid_request', 'Pedido inválido', 'before-send');
    }
    if (!keywords || keywords.length > INFO_MAX_KEYWORDS || keywords.some((k) => typeof k !== 'string' || !k.trim() || k.length > 60)) {
      throw new BridgeError('invalid_request', 'Pedido inválido', 'before-send');
    }
    let loaded;
    try {
      loaded = await withTimeout(wpp.chat.list({ ignoreGroupMetadata: true }), LIST_TIMEOUT_MS);
    } catch (err) {
      if (err instanceof BridgeError) throw err;
      throw new BridgeError('chats_failed', 'Não consegui ler as conversas', 'before-send');
    }
    const byId = new Map();
    (Array.isArray(loaded) ? loaded : []).forEach((c) => byId.set(chatIdOf(c), c));
    const kws = keywords.map((k) => k.trim().toLowerCase());
    const chats = {};
    ids.forEach((id) => {
      const chat = byId.get(id);
      if (!chat || safe(() => !!chat.isGroup, false)) return;
      const last = lastLoadedMessage(chat);
      const ads = kws.length ? adTextsOf(chat) : '';
      // 2.2.0: horário da última mensagem carregada do CLIENTE (só o horário, nunca o texto)
      // 2.19.1: só mensagem de verdade (reação, notificação, chamada, apagada e aviso do sistema não contam)
      let lastIn = 0;
      (safe(() => chat.msgs.getModelsArray(), null) || []).forEach((m) => {
        if (safe(() => m.id.fromMe, true) || !realMsg(m)) return;
        const t = Number(safe(() => m.t, 0)) || 0;
        if (t > lastIn) lastIn = t;
      });
      chats[id] = {
        loaded: true,
        last: last ? { fromMe: !!safe(() => last.id.fromMe, false), t: Number(safe(() => last.t, 0)) || 0 } : null,
        lastIn: lastIn || null,
        ad: ads ? kws.filter((k) => ads.includes(k)) : [],
        labels: labelIdsOf(chat), // 2.13.0: "Nunca para quem tem a etiqueta" do WhatsApp (só os ids)
      };
    });
    return { chats };
  }

  // ── Venda pela conversa (2.3.0): SÓ LEITURA da conversa aberta ─────────────
  // Última localização mandada pelo cliente, um texto do cliente que pareça endereço (só sugestão,
  // o usuário confirma) e a origem do anúncio (ctwaContext). Nada disso é guardado aqui.

  const ADDRESS_RE = /\b(rua|r\.|av\.?|avenida|travessa|tv\.|estrada|rodovia|alameda|praça|praca|largo|condom[ií]nio|bloco|apto|apartamento|n[º°o]\.?\s*\d|cep)\b/i;

  function adOf(msgs) {
    for (let i = msgs.length - 1; i >= 0; i--) {
      const ctx = safe(() => msgs[i].ctwaContext, null);
      if (!ctx || typeof ctx !== 'object') continue;
      const str = (k, max) => { const v = safe(() => ctx[k], ''); return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null; };
      const url = str('sourceUrl', 500);
      const app = (str('sourceApp', 40) || str('conversionSource', 40) || '').toLowerCase();
      const platform = /insta/.test(app) || /instagram\.com/.test(url || '') ? 'Instagram' : /face|fb/.test(app) || /facebook\.com|fb\.(me|com)/.test(url || '') ? 'Facebook' : null;
      return { title: str('title', 300), body: str('description', 300) || str('body', 300), url: url && /^https?:\/\//.test(url) ? url : null, sourceType: str('sourceType', 40), platform };
    }
    return null;
  }

  async function chatSaleInfo(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const chat = await individualLoadedChat(payload && payload.chatId);
    const msgs = (safe(() => chat.msgs.getModelsArray(), null) || []).slice().sort((a, b) => (Number(safe(() => a.t, 0)) || 0) - (Number(safe(() => b.t, 0)) || 0));
    let location = null;
    let addressText = null;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if (safe(() => m.id.fromMe, true)) continue;
      const type = safe(() => m.type, '');
      if (!location && (type === 'location' || type === 'liveLocation')) {
        const lat = Number(safe(() => m.lat, NaN));
        const lng = Number(safe(() => m.lng, NaN));
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
          const loc = safe(() => m.loc, '') || safe(() => m.comment, '');
          location = { lat, lng, name: typeof loc === 'string' && loc.trim() ? loc.trim().replace(/\s+/g, ' ').slice(0, 200) : null };
        }
      }
      if (!addressText && type === 'chat') {
        const body = safe(() => m.body, '');
        if (typeof body === 'string' && body.length <= 300 && ADDRESS_RE.test(body) && /\d/.test(body)) addressText = body.trim().replace(/\s+/g, ' ');
      }
      if (location && addressText) break;
    }
    // 2.22.0: o pedido mais recente feito pelo site (link /p/<códigos>) nos últimos 7 dias, de quem for a mensagem
    let order = null;
    const since = Date.now() / 1000 - 7 * 86400;
    for (let i = msgs.length - 1; i >= 0; i--) {
      const m = msgs[i];
      if ((Number(safe(() => m.t, 0)) || 0) < since) break;
      const body = safe(() => m.body, '');
      if (typeof body === 'string' && /\/p\/[A-Z]{2}\d/.test(body)) { order = { text: body.slice(0, 2000), t: Number(safe(() => m.t, 0)) || 0 }; break; }
    }
    return { location, addressText, ad: adOf(msgs), order };
  }

  // ── Conversões (2.4.0): diagnóstico do anúncio da conversa (SÓ LEITURA) ──
  // Devolve os campos do ctwaContext e só um RESUMO do conversionData (tipo, tamanho, nomes das
  // chaves), nunca o conteúdo. O ctwa_clid só sai se estiver num campo com esse nome (texto).

  const CLID_KEYS = ['ctwa_clid', 'ctwaClid', 'clid'];

  function summarizeData(v) {
    if (v == null) return null;
    if (typeof v === 'string') return { type: 'texto', size: v.length, keys: null, looksLikeClid: false };
    if (v instanceof ArrayBuffer) return { type: 'bytes', size: v.byteLength, keys: null, looksLikeClid: true };
    if (ArrayBuffer.isView(v)) return { type: 'bytes', size: v.byteLength, keys: null, looksLikeClid: true };
    if (typeof v === 'object') {
      const keys = safe(() => Object.keys(v), []).slice(0, 30).map((k) => String(k).slice(0, 40));
      return { type: 'objeto', size: keys.length, keys, looksLikeClid: keys.some((k) => /clid/i.test(k)) };
    }
    return { type: typeof v, size: null, keys: null, looksLikeClid: false };
  }

  function clidOf(ctx) {
    for (const k of CLID_KEYS) {
      const v = safe(() => ctx[k], null);
      if (typeof v === 'string' && /^[\w.:=+/-]{8,500}$/.test(v)) return v;
    }
    const data = safe(() => ctx.conversionData, null);
    if (data && typeof data === 'object' && !ArrayBuffer.isView(data) && !(data instanceof ArrayBuffer)) {
      for (const k of CLID_KEYS) {
        const v = safe(() => data[k], null);
        if (typeof v === 'string' && /^[\w.:=+/-]{8,500}$/.test(v)) return v;
      }
    }
    return null;
  }

  // 2.6.0: o código de clique costuma vir DENTRO do conversionData (bytes em protobuf). Leitura genérica
  // de protobuf (varint e length-delimited, até 3 níveis, sem biblioteca), procurando textos que pareçam
  // um click id da Meta. Só o painel recebe o valor (para mandar à Edge Function); a tela mostra só um
  // resumo mascarado (campo, número do campo, tamanho, 6 primeiros + 4 últimos caracteres).
  const CLID_CHARS = /^[A-Za-z0-9_\-.=+/]+$/;
  const MAX_PROTO_BYTES = 16384;

  function b64Bytes(v) {
    if (typeof v !== 'string' || v.length < 16 || v.length > 20000 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(v)) return null;
    try {
      const bin = atob(v.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(v.length / 4) * 4, '='));
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    } catch { return null; }
  }

  function toBytes(v) {
    if (v == null) return null;
    if (v instanceof Uint8Array) return v;
    if (v instanceof ArrayBuffer) return new Uint8Array(v);
    if (ArrayBuffer.isView(v)) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    if (typeof v === 'string') return b64Bytes(v);
    const arr = Array.isArray(v) ? v : (v && typeof v === 'object' && Array.isArray(v.data) ? v.data : null);
    if (arr && arr.length <= MAX_PROTO_BYTES && arr.every((x) => Number.isInteger(x) && x >= 0 && x <= 255)) return Uint8Array.from(arr);
    return null;
  }

  function printable(bytes) {
    if (!bytes.length || bytes.length > 1000) return null;
    for (const c of bytes) if (c < 0x20 || c > 0x7e) return null;
    let t = '';
    for (const c of bytes) t += String.fromCharCode(c);
    return t;
  }

  function readVarint(b, pos) {
    let x = 0;
    let mul = 1;
    for (let i = 0; i < 10 && pos < b.length; i++) {
      const c = b[pos++];
      x += (c & 0x7f) * mul;
      if (!(c & 0x80)) return [x, pos];
      mul *= 128;
    }
    return null;
  }

  // Mensagem protobuf válida inteira → textos imprimíveis (com o caminho de números de campo, ex. "3.1")
  function protoTexts(b, depth, path, out) {
    if (!b || !b.length || b.length > MAX_PROTO_BYTES) return false;
    const subs = [];
    let pos = 0;
    while (pos < b.length) {
      const k = readVarint(b, pos);
      if (!k) return false;
      pos = k[1];
      const field = Math.floor(k[0] / 8);
      const wire = k[0] % 8;
      if (field < 1) return false;
      if (wire === 0) { const v = readVarint(b, pos); if (!v) return false; pos = v[1]; }
      else if (wire === 1) pos += 8;
      else if (wire === 5) pos += 4;
      else if (wire === 2) {
        const l = readVarint(b, pos);
        if (!l) return false;
        pos = l[1];
        if (pos + l[0] > b.length) return false;
        subs.push({ field, bytes: b.subarray(pos, pos + l[0]) });
        pos += l[0];
      } else return false;
      if (pos > b.length) return false;
    }
    for (const f of subs) {
      const p = path ? `${path}.${f.field}` : String(f.field);
      const text = printable(f.bytes);
      if (text) out.push({ path: p, text });
      else if (depth < 3) protoTexts(f.bytes, depth + 1, p, out);
    }
    return true;
  }

  // Nota do candidato: 3 = começa como click id da Meta (ARA/Af/Ab); 2 = base64url longo; 0 = não serve
  function clidScore(t, sourceId) {
    if (typeof t !== 'string' || t.length < 20 || t.length > 500 || !CLID_CHARS.test(t)) return 0;
    if (/^\d+$/.test(t) || t === sourceId || /^https?\//i.test(t) || /\.(jpe?g|png|webp|mp4)$/i.test(t)) return 0;
    if (/^(ARA|Af|Ab)/.test(t)) return 3;
    if (t.length >= 40 && /[A-Z]/.test(t) && /[a-z]/.test(t) && /\d/.test(t)) return 2;
    return 0;
  }

  // Todos os candidatos de um campo do ctwaContext (bytes, base64, texto ou objeto)
  function clidCandidates(fieldName, v, sourceId) {
    const found = [];
    const add = (path, text) => { const score = clidScore(text, sourceId); if (score) found.push({ field: fieldName, path, text, score }); };
    const scan = (val, prefix) => {
      if (typeof val === 'string' && /^(ARA|Af|Ab)/.test(val)) add(prefix || '-', val); // padrão Meta: vale como está
      const bytes = toBytes(val);
      const texts = [];
      // base64/bytes que são uma mensagem protobuf válida: valem os textos de DENTRO (não o base64 inteiro)
      if (bytes && protoTexts(bytes, 1, '', texts)) { texts.forEach((x) => add(prefix ? `${prefix}.${x.path}` : x.path, x.text)); return; }
      if (typeof val === 'string') { add(prefix || '-', val); return; }
      const t = bytes ? printable(bytes) : null;
      if (t) add(prefix || '-', t);
    };
    if (v && typeof v === 'object' && !ArrayBuffer.isView(v) && !(v instanceof ArrayBuffer) && !Array.isArray(v) && !Array.isArray(v.data)) {
      safe(() => Object.keys(v), []).slice(0, 30).forEach((k) => scan(safe(() => v[k], null), String(k).slice(0, 30)));
    } else scan(v, '');
    return found;
  }

  const maskClid = (t) => `${t.slice(0, 6)}…${t.slice(-4)}`;

  // Escolhe o mais provável: padrão Meta > base64url; conversionData > ctwaSignals; caminho mais raso; mais longo
  function extractClid(ctx) {
    const sourceId = (() => { const v = safe(() => ctx.sourceId, null); return v == null ? null : String(v); })();
    const all = [...clidCandidates('conversionData', safe(() => ctx.conversionData, null), sourceId), ...clidCandidates('ctwaSignals', safe(() => ctx.ctwaSignals, null), sourceId)];
    const seen = new Set();
    const list = all.filter((c) => (seen.has(c.text) ? false : seen.add(c.text)))
      .sort((a, b) => b.score - a.score || (a.field === 'conversionData' ? 0 : 1) - (b.field === 'conversionData' ? 0 : 1)
        || a.path.split('.').length - b.path.split('.').length || b.text.length - a.text.length);
    if (!list.length) return { clid: null, info: null, candidates: [] };
    const pick = list[0];
    const pub = (c) => ({ field: c.field, path: c.path, length: c.text.length, mask: maskClid(c.text), score: c.score });
    return { clid: pick.text, info: pub(pick), candidates: list.slice(0, 5).map(pub) };
  }

  // Campo com o nome (texto) vale primeiro; senão, o que a leitura do protobuf achar
  function clidFields(ctx) {
    const named = clidOf(ctx);
    if (named) return { ctwaClid: named, clidInfo: { field: 'campo ctwa_clid', path: '-', length: named.length, mask: maskClid(named), score: 3 }, clidCandidates: [] };
    const x = extractClid(ctx);
    return { ctwaClid: x.clid, clidInfo: x.info, clidCandidates: x.candidates };
  }

  const msgT = (m) => Number(safe(() => m.t, 0)) || 0;
  const ctxOf = (m) => { const c = safe(() => m.ctwaContext, null); return c && typeof c === 'object' ? c : null; };

  // 2.15.2: ctwaContext.mediaType pode vir como número (1 = imagem, 2 = vídeo) ou texto
  const mediaTypeOf = (v) => (v == null ? null : v === '1' ? 'IMAGE' : v === '2' ? 'VIDEO' : /^[A-Za-z_]{1,40}$/.test(v) ? v.toUpperCase() : null);
  function adSummary(ctx) {
      const s = (k, max) => { const v = safe(() => ctx[k], null); return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : (typeof v === 'number' ? String(v) : null); };
      const app = (s('sourceApp', 40) || s('conversionSource', 40) || '').toLowerCase();
      const url = s('sourceUrl', 500);
      // 2.15.2: miniatura do criativo (URL; o thumbnail em base64 não é guardado) e tipo de mídia
      const mediaType = mediaTypeOf(s('mediaType', 40));
      const thumb = s('thumbnailUrl', 1000) || (mediaType === 'IMAGE' ? s('mediaUrl', 1000) : null);
      return {
        found: true,
        title: s('title', 200),
        description: s('description', 120),
        sourceUrl: url && /^https?:\/\//.test(url) ? url : null,
        sourceId: s('sourceId', 100),
        sourceType: s('sourceType', 40),
        sourceApp: s('sourceApp', 40),
        conversionSource: s('conversionSource', 40),
        mediaType,
        thumbnailUrl: thumb && /^https:\/\//.test(thumb) ? thumb : null,
        platform: /insta/.test(app) || /instagram\.com/.test(url || '') ? 'Instagram' : /face|fb/.test(app) || /facebook\.com|fb\.(me|com)/.test(url || '') ? 'Facebook' : null,
        conversionData: summarizeData(safe(() => ctx.conversionData, null)),
        ...clidFields(ctx),
        keys: safe(() => Object.keys(ctx), []).slice(0, 40).map((k) => String(k).slice(0, 40)),
      };
  }

  // 2.6.2: conversa longa: a mensagem do anúncio pode não estar carregada. Busca mensagens ANTERIORES pela
  // WA-JS (chat.getMessages, direction 'before', 100 por vez, só leitura) até achar o ctwaContext, chegar ao
  // começo da conversa, passar de 30 dias ou de 1000 mensagens.
  const DEEP_BATCH = 100;
  const DEEP_MAX = 1000;
  const DEEP_DAYS = 30;
  async function earlierAdMessage(chatId, oldest) {
    if (!wpp.chat || typeof wpp.chat.getMessages !== 'function') return { msg: null, scanned: 0, stop: 'sem acesso às mensagens antigas' };
    let anchor = safe(() => oldest.id._serialized, '') || '';
    if (!anchor) return { msg: null, scanned: 0, stop: 'começo da conversa' };
    const limitT = Math.floor(Date.now() / 1000) - DEEP_DAYS * 86400;
    let scanned = 0;
    while (scanned < DEEP_MAX) {
      let batch;
      try {
        batch = await withTimeout(wpp.chat.getMessages(chatId, { count: DEEP_BATCH, direction: 'before', id: anchor }), 10000);
      } catch { return { msg: null, scanned, stop: 'o WhatsApp não entregou as mensagens antigas' }; }
      const list = (Array.isArray(batch) ? batch : []).filter((m) => safe(() => m.id._serialized, '') !== anchor).sort((a, b) => msgT(a) - msgT(b));
      if (!list.length) return { msg: null, scanned, stop: 'começo da conversa' };
      scanned += list.length;
      const hit = list.find((m) => ctxOf(m));
      if (hit) return { msg: hit, scanned, stop: null };
      const next = safe(() => list[0].id._serialized, '');
      if (!next || next === anchor) return { msg: null, scanned, stop: 'começo da conversa' };
      anchor = next;
      if (msgT(list[0]) && msgT(list[0]) < limitT) return { msg: null, scanned, stop: `passou de ${DEEP_DAYS} dias` };
    }
    return { msg: null, scanned, stop: `passou de ${DEEP_MAX} mensagens` };
  }

  // payload.deep: se não achar nas mensagens carregadas, procura nas antigas (pode demorar alguns segundos)
  async function adContext(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const chat = await individualLoadedChat(payload && payload.chatId);
    const msgs = (safe(() => chat.msgs.getModelsArray(), null) || []).slice().sort((a, b) => msgT(b) - msgT(a));
    const loadedHit = msgs.find((m) => ctxOf(m));
    if (loadedHit) return { ...adSummary(ctxOf(loadedHit)), origin: 'mensagens carregadas', firstMessageAt: msgT(loadedHit) || null };
    if (!(payload && payload.deep === true)) return { found: false };
    const r = await earlierAdMessage(payload.chatId, msgs[msgs.length - 1]);
    if (r.msg) return { ...adSummary(ctxOf(r.msg)), origin: 'mensagens antigas', firstMessageAt: msgT(r.msg) || null, deep: { scanned: r.scanned } };
    return { found: false, deep: { scanned: r.scanned, stop: r.stop } };
  }

  // ── 2.6.0: telefone verdadeiro de conversas @lid ──
  // contact.getPnLidEntry (WA-JS 4.7.2) para @lid só lê o cache lidPnCache do WhatsApp Web (não consulta
  // o servidor). Para @c.us o número já está no id (não chama nada).
  async function pnOfChat(chatId) {
    const m = /^(\d{8,15})@c\.us$/.exec(chatId || '');
    if (m) return m[1];
    if (!/^\d+@lid$/.test(chatId || '') || !wpp.contact || typeof wpp.contact.getPnLidEntry !== 'function') return null;
    try {
      const e = await withTimeout(wpp.contact.getPnLidEntry(chatId), 2000);
      const pn = String(safe(() => e.phoneNumber.id, '') || '');
      return /^\d{8,15}$/.test(pn) ? pn : null;
    } catch { return null; }
  }

  // 2.16.5: @c.us → o @lid da mesma pessoa, SÓ pelo cache lidPnCache do WhatsApp Web (sem consultar o servidor, o que
  // getPnLidEntry faria). Serve para a etiqueta nativa não contar a troca de id (c.us ↔ lid) como entrada nova.
  function lidOfChat(chatId) {
    if (!/^\d{8,15}@c\.us$/.test(chatId || '')) return null;
    const W = safe(() => wpp.whatsapp, null);
    const wid = safe(() => W.WidFactory.createWid(chatId), null);
    if (!wid) return null;
    const lid = safe(() => W.lidPnCache.getCurrentLid(wid), null) || safe(() => W.ApiContact.getCurrentLid(wid), null);
    const s = String(safe(() => lid._serialized || lid.toString(), '') || '');
    return /^\d+@lid$/.test(s) ? s : null;
  }
  // a mesma pessoa pelo outro lado: telefone (de um @lid) ou @lid (de um @c.us), gravados no próprio objeto
  async function addPersonIds(o, chatId) {
    if (/@lid$/.test(chatId || '')) { if (!o.phone) { const pn = await pnOfChat(chatId); if (pn) o.phone = pn; } return o; }
    const lid = lidOfChat(chatId);
    if (lid) o.lid = lid;
    return o;
  }

  const realName = (v) => (typeof v === 'string' && v.trim() && !/^[+\d\s().-]+$/.test(v) ? v.trim().replace(/\s+/g, ' ').slice(0, 100) : null);

  // 2.16.11: nomes do contato para o Quadro, SÓ do que o WhatsApp Web já tem na memória (ContactStore e lidPnCache),
  // sem consultar o servidor e sem mexer no WA-JS: o salvo na agenda (name) e o do perfil (pushname), olhando os dois
  // lados da mesma pessoa (@c.us e @lid). Sem nome na memória: null (o Quadro cai para o próximo da ordem).
  function memNames(chatId, chat = null) {
    const out = { phone: null, contactName: null, pushname: null };
    if (!/^\d{1,20}@(c\.us|lid)$/.test(chatId || '')) return out;
    const W = safe(() => wpp.whatsapp, null);
    const widOf = (id) => safe(() => W.WidFactory.createWid(id), null);
    let other = null;
    const cus = /^(\d{8,15})@c\.us$/.exec(chatId);
    if (cus) { out.phone = cus[1]; other = lidOfChat(chatId); } else {
      const w = widOf(chatId);
      const pn = w ? safe(() => W.lidPnCache.getPhoneNumber(w), null) : null;
      const m = /^(\d{8,15})@c\.us$/.exec(String(safe(() => pn._serialized || pn.toString(), '') || ''));
      if (m) { out.phone = m[1]; other = `${m[1]}@c.us`; }
    }
    const fromStore = (id) => safe(() => W.ContactStore.get(widOf(id) || id), null) || safe(() => W.ContactStore.get(id), null);
    const contacts = [safe(() => chat.contact, null), fromStore(chatId), other ? fromStore(other) : null];
    for (const c of contacts) {
      if (!c) continue;
      out.contactName = out.contactName || realName(safe(() => c.name, null));
      out.pushname = out.pushname || realName(safe(() => c.pushname, null));
    }
    return out;
  }

  // 2.17.0: Radar — conversas individuais com mensagem (de qualquer lado) nos últimos 7 dias. SÓ LEITURA, da memória
  // do WhatsApp Web (sem consultar o servidor): fora grupos, arquivadas e a minha própria conversa. Volta a hora e o
  // lado da última mensagem, um resumo dela (só para mostrar; nunca é gravado), nome/telefone e etiquetas do WhatsApp.
  const RADAR_MAX = 300;
  async function radarChats(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const p = payload || {};
    const nowS = Number.isFinite(p.now) ? p.now : Math.floor(Date.now() / 1000);
    const since = nowS - 7 * 86400;
    let loaded;
    try { loaded = await withTimeout(wpp.chat.list({ ignoreGroupMetadata: true }), LIST_TIMEOUT_MS); } catch (err) {
      if (err instanceof BridgeError) throw err;
      throw new BridgeError('chats_failed', 'Não consegui ler as conversas', 'before-send');
    }
    const meUser = String(safe(() => wpp.conn.getMyUserId().user, '') || '');
    const out = [];
    for (const chat of Array.isArray(loaded) ? loaded : []) {
      const id = chatIdOf(chat);
      if (!/^\d+@(c\.us|lid)$/.test(id) || safe(() => !!chat.isGroup, false) || safe(() => !!chat.archive, false)) continue;
      const last = lastLoadedMessage(chat);
      const t = Math.max(Number(safe(() => chat.t, 0)) || 0, last ? Number(safe(() => last.t, 0)) || 0 : 0);
      if (!t || t < since) continue;
      const n = memNames(id, chat);
      if (meUser && (id.split('@')[0] === meUser || n.phone === meUser)) continue; // a minha própria conversa
      const title = realName(safe(() => chat.formattedTitle, null)) || realName(safe(() => chat.name, null));
      out.push({
        id, t, fromMe: last ? !!safe(() => last.id.fromMe, false) : null, preview: previewOf(last),
        phone: n.phone, name: (n.contactName || title || n.pushname || '').slice(0, 100) || null, labels: labelIdsOf(chat),
      });
    }
    out.sort((a, b) => b.t - a.t);
    return { chats: out.slice(0, RADAR_MAX) };
  }

  // 2.16.11: nomes (agenda e perfil) de vários contatos pelo telefone ou id, para os cartões do CRM no Quadro
  function contactNames(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const ids = payload && Array.isArray(payload.ids) ? payload.ids.slice(0, 200) : null;
    if (!ids) throw new BridgeError('invalid_request', 'Pedido inválido', 'before-send');
    const names = {};
    for (const raw of ids) {
      const key = String(raw || '');
      const id = /^\d{8,15}$/.test(key) ? `${key}@c.us` : key;
      if (!/^\d{1,20}@(c\.us|lid)$/.test(id)) continue;
      const n = memNames(id, safe(() => wpp.chat.get(id), null));
      if (n.contactName || n.pushname) names[key] = { contactName: n.contactName, pushname: n.pushname };
    }
    return { names };
  }

  // 2.18.1: nome da agenda (e do perfil) das conversas, para gravar no banco e o ERP mostrar. SÓ da memória do
  // WhatsApp Web (memNames: ContactStore e lidPnCache), sem consultar o servidor. chatIds = só essas (conversa aberta);
  // sem chatIds = as conversas individuais carregadas na lista (até 3000).
  const AGENDA_MAX = 3000;
  async function agendaNames(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const p = payload || {};
    const pairs = [];
    if (Array.isArray(p.chatIds)) {
      p.chatIds.slice(0, 200).forEach((id) => { if (typeof id === 'string' && /^\d{1,20}@(c\.us|lid)$/.test(id)) pairs.push([id, safe(() => wpp.chat.get(id), null)]); });
    } else {
      let loaded;
      try { loaded = await withTimeout(wpp.chat.list({ ignoreGroupMetadata: true }), LIST_TIMEOUT_MS); } catch (err) {
        if (err instanceof BridgeError) throw err;
        throw new BridgeError('chats_failed', 'Não consegui ler as conversas', 'before-send');
      }
      for (const c of Array.isArray(loaded) ? loaded : []) {
        const id = chatIdOf(c);
        if (!/^\d{1,20}@(c\.us|lid)$/.test(id) || safe(() => !!c.isGroup, false)) continue;
        pairs.push([id, c]);
        if (pairs.length >= AGENDA_MAX) break;
      }
    }
    const items = [];
    for (const [id, chat] of pairs) {
      const n = memNames(id, chat);
      if (n.contactName || n.pushname) items.push({ chatId: id, phone: n.phone, contactName: n.contactName, pushname: n.pushname });
    }
    return { items };
  }

  async function chatPhone(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const chatId = payload && payload.chatId;
    if (typeof chatId !== 'string' || !/^[0-9]+@(c\.us|lid)$/.test(chatId)) throw new BridgeError('invalid_chat', 'Conversa inválida', 'before-send');
    const phone = await pnOfChat(chatId);
    let name = null;
    // 2.15.1: separados, para o nome completo do 💰: o salvo na agenda e o do perfil (pushname)
    let contactName = null;
    let pushname = null;
    const chat = safe(() => wpp.chat.get(chatId), null);
    // 2.6.3: nome DESTA conversa: título salvo; senão o nome/pushname do contato desta conversa
    if (chat) {
      contactName = realName(safe(() => chat.contact.name, null));
      pushname = realName(safe(() => chat.contact.pushname, null));
      name = realName(safe(() => chat.formattedTitle, null)) || realName(safe(() => chat.name, null)) || contactName
        || pushname || realName(safe(() => chat.contact.verifiedName, null));
    }
    if ((!name || (!contactName && !pushname)) && /@lid$/.test(chatId) && wpp.contact && typeof wpp.contact.getPnLidEntry === 'function') {
      try {
        const e = await withTimeout(wpp.contact.getPnLidEntry(chatId), 2000);
        contactName = contactName || realName(safe(() => e.contact.name, null));
        pushname = pushname || realName(safe(() => e.contact.pushname, null));
        name = name || contactName || pushname || realName(safe(() => e.contact.verifiedName, null));
      } catch { /* sem nome */ }
    }
    return { phone, name, contactName, pushname, via: /@c\.us$/.test(chatId) ? 'numero' : phone ? 'lid' : null };
  }

  // ── 2.6.3: trava do telefone (antes de enviar Compra/Contato e de lançar a venda) ──
  // O telefone tem que ser DESTA conversa: @c.us → os dígitos do próprio id; @lid → o que
  // contact.getPnLidEntry devolve agora para ESTE @lid. requireActive: a conversa ainda é a aberta.
  // Devolve só sim/não (nunca o número).
  const normPhone = (v) => { const d = String(v == null ? '' : v).replace(/\D/g, ''); return d.length === 10 || d.length === 11 ? `55${d}` : d; };
  async function verifyChatPhone(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const p = payload || {};
    const chatId = p.chatId;
    if (typeof chatId !== 'string' || !/^[0-9]+@(c\.us|lid)$/.test(chatId)) throw new BridgeError('invalid_chat', 'Conversa inválida', 'before-send');
    const act = activeChat();
    const expected = await pnOfChat(chatId);
    const given = normPhone(p.phone);
    return { active: act.chatId === chatId, known: !!expected, match: !!expected && !!given && given === normPhone(expected) };
  }

  // ── 2.6.0: leads novos de anúncio (evento chat.new_message), só na memória desta aba ──
  // Entra na fila só a mensagem do CLIENTE com ctwaContext que é a primeira dele na conversa (nada do
  // cliente antes, nas mensagens carregadas). O painel decide se manda o "Contato" (interruptor + data).
  const LEADS_MAX = 200;
  const leadQueue = [];
  // 2.8.3: começo das SUAS mensagens (para aprender o nome: "Olá, Fernanda!!"). Recebidas não entram.
  const MINE_MAX = 200;
  const mineQueue = [];
  function onMyMessage(m) {
    const chatId = safe(() => m.id.remote._serialized, '') || String(safe(() => m.id.remote, '') || '');
    if (!/^[0-9]+@(c\.us|lid)$/.test(chatId)) return;
    const type = safe(() => m.type, '');
    const body = type === 'chat' ? safe(() => m.body, '') : safe(() => m.caption, '');
    if (typeof body !== 'string' || !body.trim()) return;
    mineQueue.push({ chatId, head: body.slice(0, 80) });
    if (mineQueue.length > MINE_MAX) mineQueue.splice(0, mineQueue.length - MINE_MAX);
  }
  // ── 2.10.0: painel de resultados — eventos das conversas individuais (só memória desta aba) ──
  // Para cada mensagem nova: conversa, se é sua ou do cliente e a hora. Mensagem do cliente sem nenhuma
  // mensagem antes na conversa = lead novo (first), com o anúncio se vier de anúncio. Nunca o texto
  // (2.12.8: o "sinal de compra" saiu). O painel (aba com a trava) grava leads, respostas, o que você
  // digitou e a atividade da conversa (wa_chat_activity).
  const CONV_MAX = 2000;
  const convQueue = [];
  const SKIP_TYPES = new Set(['e2e_notification', 'notification', 'notification_template', 'gp2', 'protocol', 'reaction', 'call_log', 'revoked', 'ciphertext_failed']);
  const realMsg = (x) => !SKIP_TYPES.has(String(safe(() => x.type, '') || '')) && !safe(() => x.isNotification, false);
  const convChatId = (m) => safe(() => m.id.remote._serialized, '') || String(safe(() => m.id.remote, '') || '');
  const noEarlierOf = (chat) => safe(() => chat.msgs.msgLoadState.noEarlierMsgs, undefined);
  // 2.18.0: código de link rastreável do Instagram na 1ª mensagem do cliente ("Olá! Vim pelo Instagram 😊 [IG-BIO]").
  // Sai SÓ o código (nunca o texto); a mensagem não é alterada. 2.18.3: o código não é mais gerado, mas ainda vale. A mesma regra do ERP (src/lib/igLinks.ts codeInText).
  const IG_CODE_RE = /\[\s*(IG-[A-Z0-9][A-Z0-9-]{0,18}[A-Z0-9])\s*\]/i;
  function igCodeOf(m) {
    const type = safe(() => m.type, '');
    const text = type === 'chat' ? safe(() => m.body, '') : safe(() => m.caption, '');
    const hit = typeof text === 'string' ? IG_CODE_RE.exec(text) : null;
    return hit ? hit[1].toUpperCase() : null;
  }
  // 2.18.2: a FRASE de uma automação do Instagram ("Olá! Vi o comentário no Instagram 🔥") na 1ª mensagem: sai SÓ um
  // resumo (hash) da mensagem inteira, nunca o texto; o painel compara com os resumos das frases das automações
  // (ig_automations / ig_direct_phrase) e grava só o código da automação. A mesma regra do supabase-api.js (igPhraseHash).
  function igPhraseHash(text) {
    const t = String(text || '').normalize('NFC').replace(/[​-‍﻿]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
    if (t.length < 8 || t.length > 400) return null;
    let h1 = 0xdeadbeef; let h2 = 0x41c6ce57;
    for (let i = 0; i < t.length; i++) { const ch = t.charCodeAt(i); h1 = Math.imul(h1 ^ ch, 2654435761); h2 = Math.imul(h2 ^ ch, 1597334677); }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return (h2 >>> 0).toString(16).padStart(8, '0') + (h1 >>> 0).toString(16).padStart(8, '0');
  }
  // ── igMatch: início (2.18.3) — a MESMA regra do ERP (src/lib/igLinks.ts normPhrase/phraseDistance/matchPhrase;
  // scripts/tests/igPhrase.test.ts confere as duas). A 1ª mensagem liga à frase de um link/automação que aparece nela
  // sem acento, maiúscula, pontuação, emoji nem espaço a mais, com até ~15% de letras diferentes (mín. 2) e aceitando
  // texto a mais antes/depois. Empate entre duas frases → nenhuma.
  const IG_PHRASE_MIN = 10;
  const igNorm = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const igTolerance = (len) => Math.max(2, Math.floor(len * 0.15));
  function igDistance(p, t) {
    const m = p.length; const n = t.length;
    if (!m) return 0;
    let prev = new Array(n + 1).fill(0);
    for (let i = 1; i <= m; i++) {
      const cur = new Array(n + 1);
      cur[0] = i;
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (p.charCodeAt(i - 1) === t.charCodeAt(j - 1) ? 0 : 1));
      prev = cur;
    }
    let best = m;
    for (let j = 0; j <= n; j++) if (prev[j] < best) best = prev[j];
    return best;
  }
  function igMatchPhrase(text, phrases) {
    const t = igNorm(text).slice(0, 600);
    if (t.length < IG_PHRASE_MIN) return -1;
    let best = -1; let bestD = Infinity; let tie = false;
    phrases.forEach((raw, i) => {
      const p = igNorm(raw);
      if (p.length < IG_PHRASE_MIN) return;
      const d = t.includes(p) ? 0 : igDistance(p, t);
      if (d > igTolerance(p.length)) return;
      if (d < bestD) { best = i; bestD = d; tie = false; } else if (d === bestD && igNorm(phrases[best]) !== p) tie = true;
    });
    return tie ? -1 : best;
  }
  // ── igMatch: fim ──
  // as frases ativas (links rastreáveis, automações e Direct), mandadas pelo painel (content.js) a cada 5 min. São as
  // NOSSAS frases (não há texto de cliente nelas).
  const igPhraseList = [];
  function igPhrases(p) {
    const list = p && Array.isArray(p.list) ? p.list.filter((x) => typeof x === 'string' && x.length <= 500).slice(0, 300) : [];
    igPhraseList.splice(0, igPhraseList.length, ...list);
    return { count: igPhraseList.length };
  }
  // 2.18.3: o resumo (hash) da FRASE reconhecida (mesmo com pequenas edições/texto a mais); sem frase reconhecida, o
  // resumo da mensagem inteira (como na 2.18.2: só bate se for igual). O texto nunca sai.
  function igPhraseOf(m) {
    const type = safe(() => m.type, '');
    const text = type === 'chat' ? safe(() => m.body, '') : safe(() => m.caption, '');
    if (typeof text !== 'string' || !text) return null;
    const i = igPhraseList.length ? igMatchPhrase(text, igPhraseList) : -1;
    if (i >= 0) return igPhraseHash(igPhraseList[i]);
    return type === 'chat' ? igPhraseHash(text) : null;
  }
  function leadAd(m) {
    const ctx = ctxOf(m);
    if (!ctx) return null;
    const a = adSummary(ctx);
    return { id: a.sourceId || null, title: a.title || null };
  }
  function onConvMessage(m) {
    const chatId = convChatId(m);
    if (!/^[0-9]+@(c\.us|lid)$/.test(chatId) || !realMsg(m)) return;
    const fromMe = safe(() => m.id.fromMe, null);
    if (typeof fromMe !== 'boolean') return;
    // 2.12.5: conversa nova (ou que só agora apareceu): guarda as etiquetas que ela tem agora
    if (!labelSeen.has(chatId)) { const ch = safe(() => wpp.chat.get(chatId), null); if (ch) rememberLabels(chatId, labelIdsOf(ch)); }
    const t = msgT(m) || Math.floor(Date.now() / 1000);
    const ev = { chatId, fromMe, t };
    if (!fromMe) {
      const chat = safe(() => wpp.chat.get(chatId), null);
      const msgs = (chat && safe(() => chat.msgs.getModelsArray(), null)) || [];
      const earlier = msgs.some((x) => x !== m && realMsg(x) && msgT(x) <= t && safe(() => x.id.id, 1) !== safe(() => m.id.id, 2));
      if (!earlier && noEarlierOf(chat) !== false) { ev.first = true; ev.ad = leadAd(m); ev.ig = igCodeOf(m); if (!ev.ig) ev.igh = igPhraseOf(m); }
    }
    // 2.20.2: mensagem sua só vai para o painel (e para wa_send_log como "você digitou") depois que o WhatsApp a
    // aceitou (ack >= 1). No relógio: espera; erro (ack -1) ou 10 min sem sair: nunca vira "enviado"
    if (fromMe && !mineAccepted(m)) {
      mineAckWait.push({ ev, m, at: Date.now() });
      if (mineAckWait.length > CONV_MAX) mineAckWait.splice(0, mineAckWait.length - CONV_MAX);
      return;
    }
    convQueue.push(ev);
    if (convQueue.length > CONV_MAX) convQueue.splice(0, convQueue.length - CONV_MAX);
  }
  const MINE_ACK_WAIT_MS = 10 * 60 * 1000;
  const mineAckWait = []; // { ev, m, at }
  const mineAccepted = (m) => { const a = Number(safe(() => m.ack, NaN)); return Number.isFinite(a) && a >= 1; };
  function mineAckFlush() {
    const now = Date.now();
    for (let i = mineAckWait.length - 1; i >= 0; i--) {
      const w = mineAckWait[i];
      const a = Number(safe(() => w.m.ack, NaN));
      if (Number.isFinite(a) && a >= 1) { convQueue.push(w.ev); mineAckWait.splice(i, 1); } else if (a < 0 || now - w.at > MINE_ACK_WAIT_MS) mineAckWait.splice(i, 1);
    }
  }
  const pnCache = new Map();
  async function cachedPn(chatId) {
    if (pnCache.has(chatId)) return pnCache.get(chatId);
    const pn = await pnOfChat(chatId);
    if (pnCache.size > 5000) pnCache.clear();
    pnCache.set(chatId, pn);
    return pn;
  }
  // Mensagens novas desde a última vez (a varredura da abertura agora é a activityScan, 2.12.8)
  async function convEvents() {
    mineAckFlush(); // 2.20.2
    const events = convQueue.splice(0, convQueue.length);
    if (isReady()) for (const e of events) if (!e.fromMe) e.phone = await cachedPn(e.chatId);
    return { events, scanned: false };
  }

  // ── 2.12.8: varredura da abertura — TODAS as conversas individuais com mensagem nas últimas 72 h ──
  // WPP.chat.list traz as conversas da memória do WhatsApp Web, inclusive as que não estão na tela (e as que
  // chegaram com o PC desligado). Para cada uma: última mensagem (e de quem), última do cliente, os dias em
  // que o cliente/a loja falaram (horário de São Paulo) e se é lead novo (a conversa começou com o cliente).
  // Para saber se é lead novo precisa ver se há mensagens ANTES: usa as carregadas; se não der para saber,
  // carrega as antigas pela WA-JS (getMessages, só leitura), no máximo ACT_LOAD_MAX conversas por abertura.
  // Nunca o texto. leads = no formato dos eventos (scan: true) para gravar em wa_leads como antes.
  const ACT_SCAN_MS = 72 * 3600 * 1000;
  const ACT_LIST_MAX = 5000;
  const ACT_LOAD_MAX = 150;
  const ACT_LOAD_COUNT = 50;
  const ACT_LOAD_TIMEOUT_MS = 6000;
  const ACT_LOAD_BUDGET_MS = 90 * 1000; // depois disso, não carrega mais mensagens antigas nesta abertura
  const spDayOfSec = (t) => new Date((t - 3 * 3600) * 1000).toISOString().slice(0, 10);
  async function activityScan(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const p = payload || {};
    const nowS = Number.isFinite(p.now) ? p.now : Math.floor(Date.now() / 1000);
    const since = nowS - Math.floor(ACT_SCAN_MS / 1000);
    const startedAt = Date.now();
    let loaded = null;
    try { loaded = await withTimeout(wpp.chat.list({ ignoreGroupMetadata: true }), LIST_TIMEOUT_MS * 2); } catch { loaded = null; }
    if (!Array.isArray(loaded)) return { scanned: false, items: [], leads: [], loadedOld: 0 };
    const canLoad = !!(wpp.chat && typeof wpp.chat.getMessages === 'function');
    let loads = 0;
    const items = [];
    const leads = [];
    const candidates = loaded.slice(0, ACT_LIST_MAX)
      .map((chat) => ({ chat, id: chatIdOf(chat), t: Number(safe(() => chat.t, 0)) || 0 }))
      .filter((c) => /^[0-9]+@(c\.us|lid)$/.test(c.id));
    // a hora da conversa (chat.t) ou a da última mensagem carregada
    candidates.forEach((c) => { const ms = (safe(() => c.chat.msgs.getModelsArray(), null) || []).filter(realMsg); c.msgs = ms; c.t = Math.max(c.t, ...ms.map(msgT)); });
    const recent = candidates.filter((c) => c.t >= since).sort((a, b) => b.t - a.t);
    for (const c of recent) {
      let msgs = c.msgs.slice();
      let complete = noEarlierOf(c.chat) === true;
      let before = msgs.some((m) => msgT(m) && msgT(m) < since);
      // não dá para saber se há mensagens antes (ou não há nenhuma carregada): carrega as antigas, com limite
      if (!complete && !before && canLoad && loads < ACT_LOAD_MAX && Date.now() - startedAt < ACT_LOAD_BUDGET_MS) {
        loads++;
        try {
          const oldest = msgs.slice().sort((a, b) => msgT(a) - msgT(b))[0];
          const anchor = oldest ? safe(() => oldest.id._serialized, '') : '';
          const opts = anchor ? { count: ACT_LOAD_COUNT, direction: 'before', id: anchor } : { count: ACT_LOAD_COUNT };
          const got = await withTimeout(wpp.chat.getMessages(c.id, opts), ACT_LOAD_TIMEOUT_MS);
          const list = (Array.isArray(got) ? got : []).filter(realMsg);
          const seen = new Set(msgs.map((m) => safe(() => m.id._serialized, '')));
          list.forEach((m) => { const k = safe(() => m.id._serialized, ''); if (!k || !seen.has(k)) { msgs.push(m); seen.add(k); } });
          if (Array.isArray(got) && got.length < ACT_LOAD_COUNT) complete = true; // chegou ao começo
          if (noEarlierOf(c.chat) === true) complete = true;
          before = msgs.some((m) => msgT(m) && msgT(m) < since);
        } catch { /* não entregou: fica sem saber */ }
      }
      msgs = msgs.filter((m) => msgT(m) > 0).sort((a, b) => msgT(a) - msgT(b));
      const last = msgs[msgs.length - 1] || null;
      const lastCust = msgs.filter((m) => safe(() => m.id.fromMe, true) === false).pop() || null;
      const days = new Map();
      msgs.filter((m) => msgT(m) >= since).forEach((m) => {
        const d = spDayOfSec(msgT(m));
        const cur = days.get(d) || { day: d, customer: false, store: false };
        if (safe(() => m.id.fromMe, null) === true) cur.store = true; else if (safe(() => m.id.fromMe, null) === false) cur.customer = true;
        days.set(d, cur);
      });
      let isNewLead = null;
      let firstAt = null;
      if (complete && msgs.length) {
        const first = msgs[0];
        firstAt = msgT(first);
        isNewLead = safe(() => first.id.fromMe, true) === false;
        if (isNewLead && firstAt >= since) leads.push({ chatId: c.id, fromMe: false, t: firstAt, first: true, ad: leadAd(first), ig: igCodeOf(first), igh: igCodeOf(first) ? null : igPhraseOf(first), scan: true });
      }
      const lastAt = Math.max(c.t, last ? msgT(last) : 0);
      items.push({
        chatId: c.id, name: realName(chatCard(c.chat, false).name), lastAt,
        lastFrom: last && msgT(last) >= lastAt ? (safe(() => last.id.fromMe, true) ? 'loja' : 'cliente') : null,
        lastCustomerAt: lastCust ? msgT(lastCust) : null, firstMessageAt: firstAt, isNewLead, days: [...days.values()],
      });
    }
    for (const it of items) it.phone = await cachedPn(it.chatId);
    for (const l of leads) l.phone = await cachedPn(l.chatId);
    return { scanned: true, items, leads, loadedOld: loads };
  }

  // 2.23.0: Finanças pessoais — mensagem SUA na conversa com você mesmo que começa com "gasto"/"gastei"/"g 45"/"💸".
  // Sai só o id e o texto dessa mensagem (nunca de outra conversa); o painel lança no ERP e responde ali mesmo.
  const SELF_MAX = 50;
  const selfQueue = [];
  const SELF_GASTO_RE = /^\s*(?:💸|gast(?:o|ei|ou)\b|g\s+r?\$?\s*\d)/i;
  function onSelfMessage(m) {
    const chatId = convChatId(m);
    if (!chatId || !myIds().has(chatId)) return;
    if (safe(() => m.type, '') !== 'chat') return;
    const body = safe(() => m.body, '');
    if (typeof body !== 'string' || !SELF_GASTO_RE.test(body)) return;
    const id = String(safe(() => m.id._serialized, '') || '');
    if (!id || selfQueue.some((x) => x.id === id)) return;
    selfQueue.push({ id, chatId, text: body.slice(0, 300), t: Number(safe(() => m.t, 0)) || Math.floor(Date.now() / 1000) });
    if (selfQueue.length > SELF_MAX) selfQueue.splice(0, selfQueue.length - SELF_MAX);
  }

  // 2.24.0: e do SEU número pessoal mandando para o número da loja (só os números que você cadastrou no ERP:
  // Finanças pessoais › Categorias e ajustes; o painel passa a lista com pfSetNumeros). Mensagem de cliente nunca sai.
  let pfNumeros = [];
  const digitsOf = (x) => String(x || '').replace(/\D/g, '');
  async function onPersonalMessage(m) {
    if (!pfNumeros.length) return;
    const chatId = convChatId(m);
    if (!/^[0-9]+@(c\.us|lid)$/.test(chatId)) return;
    if (safe(() => m.type, '') !== 'chat') return;
    const body = safe(() => m.body, '');
    if (typeof body !== 'string' || !SELF_GASTO_RE.test(body)) return;
    const phone = digitsOf(chatId.endsWith('@c.us') ? chatId.split('@')[0] : await cachedPn(chatId));
    if (!phone || !pfNumeros.some((n) => n === phone || n.endsWith(phone.slice(-10)) || phone.endsWith(n.slice(-10)))) return;
    const id = String(safe(() => m.id._serialized, '') || '');
    if (!id || selfQueue.some((x) => x.id === id)) return;
    selfQueue.push({ id, chatId, text: body.slice(0, 300), t: Number(safe(() => m.t, 0)) || Math.floor(Date.now() / 1000) });
    if (selfQueue.length > SELF_MAX) selfQueue.splice(0, selfQueue.length - SELF_MAX);
  }

  function onNewMessage(m) {
    try { onConvMessage(m); } catch { /* mensagem estranha: ignora */ }
    try { if (safe(() => m.id.fromMe, false) === true) onSelfMessage(m); else Promise.resolve(onPersonalMessage(m)).catch(() => {}); } catch { /* ignora */ }
    try {
      if (safe(() => m.id.fromMe, false) === true) { onMyMessage(m); return; }
      if (safe(() => m.id.fromMe, true)) return;
      const ctx = safe(() => m.ctwaContext, null);
      if (!ctx || typeof ctx !== 'object') return;
      const chatId = safe(() => m.id.remote._serialized, '') || String(safe(() => m.id.remote, '') || '');
      if (!/^[0-9]+@(c\.us|lid)$/.test(chatId)) return;
      const t = Number(safe(() => m.t, 0)) || Math.floor(Date.now() / 1000);
      const chat = safe(() => wpp.chat.get(chatId), null);
      queueAttribution(chatId, t, ctx, chat); // 2.6.2: guarda o anúncio de onde o lead veio (sempre)
      const msgs = (chat && safe(() => chat.msgs.getModelsArray(), null)) || [];
      if (msgs.some((x) => x !== m && !safe(() => x.id.fromMe, true) && (Number(safe(() => x.t, 0)) || 0) < t)) return;
      if (leadQueue.some((l) => l.chatId === chatId)) return;
      const s2 = (k, max) => { const v = safe(() => ctx[k], null); return typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : (typeof v === 'number' ? String(v) : null); };
      const app = (s2('sourceApp', 40) || '').toLowerCase();
      leadQueue.push({
        chatId, t, name: chat ? realName(chatCard(chat, false).name) : null,
        ad: { title: s2('title', 200), sourceId: s2('sourceId', 100), sourceApp: s2('sourceApp', 40), conversionSource: s2('conversionSource', 40),
          platform: /insta/.test(app) ? 'Instagram' : /face|fb/.test(app) ? 'Facebook' : null, ctwaClid: clidFields(ctx).ctwaClid },
      });
      if (leadQueue.length > LEADS_MAX) leadQueue.splice(0, leadQueue.length - LEADS_MAX);
    } catch { /* mensagem estranha: ignora */ }
  }
  try { if (wpp && typeof wpp.on === 'function') wpp.on('chat.new_message', onNewMessage); } catch { /* sem eventos: sem Contato automático */ }

  // ── 2.15.0: mensagens apagadas e editadas (cópia SÓ LOCAL: deleted-store.js, IndexedDB deste computador) ──
  // Ao receber/enviar (chat.new_message): guarda a cópia da mensagem (conversa individual; 2.18.4: do cliente E as
  // suas; nunca grupo) e, se a mídia tem até 5 MB, o arquivo (chat.downloadMedia). chat.msg_revoke / chat.msg_edited só marcam a
  // cópia que já existe. Sem os eventos, sem a biblioteca ou com erro: não faz nada (sem erro).
  const Del = window.TspDeleted || null;
  const del = { on: true, store: null, changes: [] };
  try { if (Del) del.store = Del.createStore(Del.idbBackend()); } catch { del.store = null; }
  const DEL_CHANGES_MAX = 200;
  const pushDelChange = (m, change) => {
    if (!m) return;
    del.changes.push({ id: m.id, chatId: m.chatId, change });
    if (del.changes.length > DEL_CHANGES_MAX) del.changes.splice(0, del.changes.length - DEL_CHANGES_MAX);
  };
  async function delFetchMedia(id) {
    if (!del.on || !del.store || !wpp || !wpp.chat || typeof wpp.chat.downloadMedia !== 'function') return;
    try {
      const blob = await withTimeout(Promise.resolve().then(() => wpp.chat.downloadMedia(id)), 60000);
      if (blob && typeof blob.size === 'number') await del.store.attachMedia(id, blob);
    } catch { /* sem o arquivo: fica a miniatura e o texto */ }
  }
  function onDelNew(m) {
    try {
      if (!del.on || !del.store) return;
      const rec = Del.recordOf(m);
      if (!rec) return;
      del.store.save(rec).then(() => { if (Del.wantsMedia(rec)) setTimeout(() => { delFetchMedia(rec.id); }, 1500); }).catch(() => {});
    } catch { /* mensagem estranha: ignora */ }
  }
  const keyStr = (k) => String(safe(() => k._serialized, '') || (k && typeof k.toString === 'function' && k.toString !== Object.prototype.toString ? k.toString() : '') || (typeof k === 'string' ? k : ''));
  function onDelRevoke(e) {
    try {
      if (!del.on || !del.store || !e) return;
      if (e.type !== 'revoke' && e.type !== 'sender_revoke') return; // admin_revoke = grupo
      const chat = keyStr(e.from);
      if (!/^[0-9]+@(c\.us|lid)$/.test(chat)) return;
      const ref = keyStr(e.refId);
      const raw = String(safe(() => e.refId.id, '') || '');
      // 2.18.4: a do cliente (false_) ou a sua (true_); na sua, o "from" pode ser você e a conversa vem no "to"
      const chats = [chat, keyStr(e.to)].filter((c) => /^[0-9]+@(c\.us|lid)$/.test(c));
      const ids = [...new Set([ref, ...(raw ? chats.flatMap((c) => [`false_${c}_${raw}`, `true_${c}_${raw}`]) : [])].filter((x) => /^(true|false)_[0-9]+@(c\.us|lid)_/.test(x)))];
      (async () => {
        for (const id of ids) { const m = await del.store.markRevoked(id); if (m) { pushDelChange(m, 'apagada'); return; } }
      })().catch(() => {});
    } catch { /* evento estranho: ignora */ }
  }
  function onDelEdited(e) {
    try {
      if (!del.on || !del.store || !e) return;
      const id = typeof e.id === 'string' ? e.id : keyStr(e.id);
      if (!/^(true|false)_[0-9]+@(c\.us|lid)_/.test(id)) return; // 2.18.4: também as suas
      const text = safe(() => e.msg.body, '') || safe(() => e.msg.caption, '') || '';
      del.store.markEdited(id, typeof text === 'string' ? text : '').then((m) => { if (m && m.editedAt) pushDelChange(m, 'editada'); }).catch(() => {});
    } catch { /* evento estranho: ignora */ }
  }
  try {
    if (wpp && typeof wpp.on === 'function' && del.store) {
      wpp.on('chat.new_message', onDelNew);
      wpp.on('chat.msg_revoke', onDelRevoke);
      wpp.on('chat.msg_edited', onDelEdited);
    }
  } catch { /* sem eventos: não guarda nada */ }
  const delCheckId = (id) => { if (typeof id !== 'string' || !/^(true|false)_[0-9]+@(c\.us|lid)_[A-Za-z0-9]{1,80}$/.test(id)) throw new BridgeError('invalid_request', 'Mensagem inválida', 'before-send'); return id; };
  async function deletedConfig(p) { del.on = !(p && p.on === false); return { on: del.on, available: !!del.store }; }
  async function deletedList(p) {
    const chatId = p && p.chatId;
    if (typeof chatId !== 'string' || !/^[0-9]+@(c\.us|lid)$/.test(chatId)) throw new BridgeError('invalid_chat', 'Conversa inválida', 'before-send');
    if (!del.store) return { available: false, items: [] };
    try { return { available: true, items: (await del.store.changedInChat(chatId)).slice(0, 200) }; } catch { return { available: false, items: [] }; }
  }
  async function deletedGet(p) {
    const id = delCheckId(p && p.id);
    const r = del.store ? await del.store.get(id).catch(() => null) : null;
    if (!r) throw new BridgeError('not_found', 'Cópia não encontrada (mais de 7 dias ou apagada)', 'before-send');
    let media = null;
    try { media = r.media && typeof r.media.arrayBuffer === 'function' ? await r.media.arrayBuffer() : null; } catch { media = null; }
    return { ...Del.meta(r), body: r.body, caption: r.caption, mimetype: r.mimetype, filename: r.filename, duration: r.duration, thumb: r.thumb,
      edits: (r.edits || []).map((x) => ({ body: x.body, at: x.at })), media, mime: (r.media && r.media.type) || r.mimetype || '' };
  }
  async function deletedClear() {
    del.changes.splice(0, del.changes.length);
    if (del.store) await del.store.clear();
    return { cleared: true };
  }

  // ── 2.6.2: atribuição do anúncio (wa_ad_attribution) ──
  // Fila só na memória desta aba; o painel (aba com a trava) grava no banco. scan: na abertura do WhatsApp,
  // varre as conversas já carregadas (a mensagem mais antiga com ctwaContext de cada uma).
  const ATTR_MAX = 1000;
  const attrQueue = new Map(); // chatId → item
  function attributionItem(chatId, t, ctx, chat) {
    const a = adSummary(ctx);
    return {
      chatId, t, name: chat ? realName(chatCard(chat, false).name) : null,
      ad: { title: a.title, sourceId: a.sourceId, sourceApp: a.platform || a.sourceApp, sourceUrl: a.sourceUrl, thumbnailUrl: a.thumbnailUrl, mediaType: a.mediaType, conversionSource: a.conversionSource, ctwaClid: a.ctwaClid },
    };
  }
  function queueAttribution(chatId, t, ctx, chat) {
    const prev = attrQueue.get(chatId);
    if (prev && prev.t <= t) return; // vale a mais antiga
    if (!prev && attrQueue.size >= ATTR_MAX) return;
    attrQueue.set(chatId, attributionItem(chatId, t, ctx, chat));
  }

  async function adAttributions(payload) {
    let scanned = false;
    if (payload && payload.scan === true && isReady()) {
      let loaded = null;
      try { loaded = await withTimeout(wpp.chat.list({ ignoreGroupMetadata: true }), LIST_TIMEOUT_MS); } catch { loaded = null; }
      if (Array.isArray(loaded)) {
        scanned = true;
        for (const chat of loaded.slice(0, 3000)) {
          const id = chatIdOf(chat);
          if (!/^[0-9]+@(c\.us|lid)$/.test(id)) continue;
          const msgs = safe(() => chat.msgs.getModelsArray(), null) || [];
          let first = null;
          for (const m of msgs) if (!safe(() => m.id.fromMe, true) && ctxOf(m) && (!first || msgT(m) < msgT(first))) first = m;
          if (first) queueAttribution(id, msgT(first) || Math.floor(Date.now() / 1000), ctxOf(first), chat);
        }
      }
    }
    const items = [...attrQueue.values()];
    attrQueue.clear();
    if (isReady()) for (const it of items) it.phone = await pnOfChat(it.chatId);
    return { items, scanned };
  }

  async function adLeads() {
    const leads = leadQueue.splice(0, leadQueue.length);
    for (const l of leads) l.phone = await pnOfChat(l.chatId);
    return { leads };
  }

  // Conversas individuais carregadas, mais recentes primeiro (para "Enviar para…")
  async function recentChats(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const limit = Math.min(50, Math.max(1, Math.floor(Number(payload && payload.limit) || 30)));
    let loaded;
    try {
      loaded = await withTimeout(wpp.chat.list({ ignoreGroupMetadata: true }), LIST_TIMEOUT_MS);
    } catch (err) {
      if (err instanceof BridgeError) throw err;
      throw new BridgeError('chats_failed', 'Não consegui ler as conversas', 'before-send');
    }
    return (Array.isArray(loaded) ? loaded : [])
      .map((c) => chatCard(c, false))
      .filter((c) => c.kind === 'individual')
      .sort((a, b) => b.t - a.t)
      .slice(0, limit)
      .map((c) => ({ id: c.id, name: c.name }));
  }

  // ── Disparo para conversa nova (2.0.0-D2) ────────────────────────────────
  // ÚNICO pedido que cria conversa. Só para disparo com "permitir conversas novas"
  // (payload.campaign === true), só números @c.us e só depois de contact.queryExists
  // confirmar que o número tem WhatsApp. Manda só a 1ª parte (sem "digitando…": a conversa
  // ainda não existe); as outras partes seguem pelo envio normal (conversa já carregada).

  const QUERY_TIMEOUT_MS = 8000;

  async function campaignSend(requestId, payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const p = payload || {};
    if (p.campaign !== true) throw new BridgeError('invalid_request', 'Pedido inválido', 'before-send');
    if (typeof p.chatId !== 'string' || !/^\d{8,15}@c\.us$/.test(p.chatId)) throw new BridgeError('invalid_chat', 'Conversa inválida (só números @c.us)', 'before-send');
    let send;
    const newChat = { createChat: true, markIsRead: false };
    let onFail = null;
    if (Rich && Rich.isRich(p.kind)) {
      send = null; // 2.9.2: montado depois de confirmar o número
      onFail = richFail(p.kind);
    } else if (p.kind === 'texto') {
      if (typeof p.text !== 'string' || !p.text.trim() || p.text.length > TEXT_MAX) throw new BridgeError('invalid_text', 'Texto inválido (1 a 4096 caracteres)', 'before-send');
      send = () => wpp.chat.sendTextMessage(p.chatId, p.text, newChat);
    } else if (p.kind === 'voz') {
      if (!(p.data instanceof ArrayBuffer) || p.data.byteLength === 0 || p.data.byteLength > SEND_MAX_BYTES) throw new BridgeError('invalid_audio', 'Áudio inválido', 'before-send');
      const blob = new Blob([p.data], { type: 'audio/ogg; codecs=opus' });
      send = () => wpp.chat.sendFileMessage(p.chatId, blob, { ...newChat, type: 'audio', isPtt: true, waveform: true });
    } else {
      const type = Object.prototype.hasOwnProperty.call(MEDIA_TYPE, p.kind) ? MEDIA_TYPE[p.kind] : null;
      if (!type) throw new BridgeError('invalid_kind', 'Tipo de arquivo inválido', 'before-send');
      if (!(p.data instanceof ArrayBuffer) || p.data.byteLength === 0) throw new BridgeError('invalid_file', 'Arquivo inválido', 'before-send');
      if (p.data.byteLength > SEND_MAX_BYTES) throw new BridgeError('file_too_big', 'Arquivo acima de 40 MB', 'before-send');
      if (typeof p.mime !== 'string' || !/^[\w.+-]+\/[\w.+-]+$/.test(p.mime) || p.mime.length > 100) throw new BridgeError('invalid_file', 'Tipo do arquivo inválido', 'before-send');
      if (p.fileName != null && (typeof p.fileName !== 'string' || p.fileName.length > 200)) throw new BridgeError('invalid_file', 'Nome do arquivo inválido', 'before-send');
      if (p.caption != null && (typeof p.caption !== 'string' || p.caption.length > TEXT_MAX)) throw new BridgeError('invalid_text', 'Legenda inválida', 'before-send');
      const blob = new Blob([p.data], { type: p.mime });
      const options = { ...newChat, type };
      if (p.fileName) options.filename = p.fileName;
      if (type !== 'audio' && p.caption && p.caption.trim()) options.caption = p.caption;
      if (type === 'audio') options.isPtt = false;
      send = () => wpp.chat.sendFileMessage(p.chatId, blob, options);
    }
    if (jobs.has(requestId)) throw new BridgeError('duplicate', 'Pedido repetido', 'before-send');
    const job = { cancelled: false, stage: 'before-send', wake: null };
    jobs.set(requestId, job);
    try {
      let exists;
      try {
        exists = await withTimeout(Promise.resolve().then(() => wpp.contact.queryExists(p.chatId)), QUERY_TIMEOUT_MS);
      } catch {
        throw new BridgeError('query_failed', 'Não consegui confirmar se o número tem WhatsApp', 'before-send');
      }
      if (!exists) throw new BridgeError('no_whatsapp', 'Número sem WhatsApp', 'before-send');
      if (!send) send = await richSendFn(p.chatId, p, newChat);
      if (job.cancelled) throw new BridgeError('cancelled', 'Envio cancelado', 'before-send');
      job.stage = 'sending';
      let r;
      try {
        r = await send();
      } catch {
        throw onFail ? onFail() : new BridgeError('send_failed', 'O WhatsApp não confirmou o envio', 'sending');
      }
      // 2.20.2: o WhatsApp marcou erro no envio (ack -1): não saiu
      if (r && Number.isFinite(Number(r.ack)) && Number(r.ack) < 0) throw new BridgeError('send_failed', 'O WhatsApp não aceitou o envio', 'sending');
      // 2.16.13: por qual caminho o produto saiu (nativo / link-grande / link)
      // 2.16.14: + o registro do envio do produto (trace) para o log da extensão
      // 2.18.9: + o id da parte especial enviada (o painel acompanha os tracinhos por 2 minutos)
      const msgId = r && typeof r.tspMsgId === 'string' ? { msgId: r.tspMsgId } : {};
      return r && typeof r.tspVia === 'string' ? { sent: true, via: r.tspVia, ...(r.tspTrace ? { trace: r.tspTrace } : {}), ...msgId } : { sent: true, ...msgId };
    } finally {
      jobs.delete(requestId);
    }
  }

  function cancel(payload) {
    const job = payload && typeof payload.id === 'string' ? jobs.get(payload.id) : null;
    if (!job || job.stage !== 'before-send') return { cancelled: false };
    job.cancelled = true;
    if (job.wake) job.wake();
    return { cancelled: true };
  }

  // ── 2.21.0: Etiquetar em massa (só leitura aqui; a etiqueta vai por setChatLabels, uma conversa por vez) ──
  // bulkChats: conversas individuais com atividade desde `since` (a 1ª mensagem desde `since` exige isso).
  // bulkChat: de uma conversa, só QUEM mandou e QUANDO (nunca o texto). Sem mensagem antes de `since` na memória e sem
  // chegar ao começo: carrega as antigas devagar (páginas de BULK_PAGE, pausa entre elas, no máx. maxPages).
  // Começo = uma carga não traz nada novo (o tamanho da página não serve: o WhatsApp devolve 53, 56… para 50). E o
  // WhatsApp precisa ter trazido do celular o histórico inteiro: chat.endOfHistoryTransferType 0 ou 2 = ainda há
  // mensagens só no celular (18/11: 56 de 486 conversas) → moreOnPhone, "não deu para confirmar".
  // auto: mensagem automática do WhatsApp Business (saudação/ausência): a regra não conta como sua resposta.
  const BULK_PAGE = 50;
  const BULK_MAX_PAGES = 40;
  const BULK_PAUSE_MS = 400;
  function myIds() {
    const ids = new Set();
    const me = safe(() => wpp.conn.getMyUserId(), null);
    const s = String(safe(() => me._serialized, '') || '');
    if (s) ids.add(s);
    const user = String(safe(() => me.user, '') || '');
    if (user) ids.add(`${user}@c.us`);
    const lid = safe(() => wpp.conn.getMyUserLid(), null);
    const l = String(safe(() => lid._serialized || lid.toString(), '') || '');
    if (/@lid$/.test(l)) ids.add(l.replace(/:\d+@/, '@'));
    return ids;
  }
  async function bulkChats(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const since = Number(payload && payload.since) || 0;
    let loaded = null;
    try { loaded = await withTimeout(wpp.chat.list({ ignoreGroupMetadata: true }), LIST_TIMEOUT_MS * 2); } catch { loaded = null; }
    if (!Array.isArray(loaded)) throw new BridgeError('list_failed', 'Não consegui ler a lista de conversas', 'before-send');
    const mine = myIds();
    const out = [];
    for (const chat of loaded) {
      const id = chatIdOf(chat);
      if (!/^[0-9]+@(c\.us|lid)$/.test(id) || safe(() => chat.isGroup, false)) continue;
      const t = Number(safe(() => chat.t, 0)) || 0;
      if (t && t < since) continue;
      out.push({ chatId: id, name: realName(chatCard(chat, false).name) || '', t, isMe: mine.has(id) });
    }
    return { chats: out.sort((a, b) => b.t - a.t), total: loaded.length };
  }
  async function bulkChat(payload) {
    if (!isReady()) throw new BridgeError('not_ready', 'A biblioteca ainda não está pronta', 'before-send');
    const p = payload || {};
    const chatId = p.chatId;
    if (typeof chatId !== 'string' || !/^[0-9]+@(c\.us|lid)$/.test(chatId)) throw new BridgeError('invalid_chat', 'Conversa inválida', 'before-send');
    const since = Number(p.since) || 0;
    const maxPages = Number.isInteger(p.maxPages) ? Math.max(0, Math.min(p.maxPages, BULK_MAX_PAGES)) : BULK_MAX_PAGES;
    const pauseMs = Number.isInteger(p.pauseMs) ? Math.max(0, Math.min(p.pauseMs, 5000)) : BULK_PAUSE_MS;
    const chat = safe(() => wpp.chat.get(chatId), null);
    if (!chat) throw new BridgeError('invalid_chat', 'Conversa não encontrada', 'before-send');
    const all = [];
    const seen = new Set();
    const addMsgs = (list) => (list || []).forEach((m) => {
      if (!realMsg(m)) return;
      const k = safe(() => m.id._serialized, '');
      if (k && seen.has(k)) return;
      if (k) seen.add(k);
      all.push(m);
    });
    addMsgs(safe(() => chat.msgs.getModelsArray(), null));
    let complete = noEarlierOf(chat) === true;
    const before = () => all.some((m) => msgT(m) && msgT(m) < since);
    let pages = 0;
    const canLoad = !!(wpp.chat && typeof wpp.chat.getMessages === 'function');
    while (!complete && !before() && canLoad && pages < maxPages) {
      pages++;
      const oldest = all.filter((m) => msgT(m)).sort((a, b) => msgT(a) - msgT(b))[0];
      const anchor = oldest ? safe(() => oldest.id._serialized, '') : '';
      let got = null;
      try { got = await withTimeout(wpp.chat.getMessages(chatId, anchor ? { count: BULK_PAGE, direction: 'before', id: anchor } : { count: BULK_PAGE }), ACT_LOAD_TIMEOUT_MS); } catch { got = null; }
      if (!Array.isArray(got)) break; // não entregou: fica sem saber
      const n = all.length;
      addMsgs(got);
      if (all.length === n || noEarlierOf(chat) === true) complete = true; // nada novo: chegou ao começo
      else if (pauseMs) await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
    const eoh = safe(() => chat.endOfHistoryTransferType, undefined);
    const moreOnPhone = eoh === 0 || eoh === 2;
    const msgs = all.map((m) => {
      const x = { fromMe: safe(() => m.id.fromMe, null), t: msgT(m) };
      if (/automated/i.test(String(safe(() => m.type, '') || ''))) x.auto = true;
      return x;
    }).filter((m) => typeof m.fromMe === 'boolean' && m.t > 0);
    return {
      chatId, complete: complete && !moreOnPhone, moreOnPhone, pages, msgs, labelIds: labelIdsOf(chat), name: realName(chatCard(chat, false).name) || '',
      isMe: myIds().has(chatId), phone: await cachedPn(chatId),
    };
  }

  const HANDLERS = {
    bulkChats: (payload) => bulkChats(payload), // 2.21.0
    bulkChat: (payload) => bulkChat(payload), // 2.21.0
    status: () => status(),
    activeChat: () => activeChat(),
    sendVoice: (payload, requestId) => sendVoice(requestId, payload),
    sendText: (payload, requestId) => sendText(requestId, payload),
    sendMedia: (payload, requestId) => sendMedia(requestId, payload),
    cancel: (payload) => cancel(payload),
    labels: () => labels(),
    labelColors: () => labelColors(),
    labelCreate: (payload) => labelCreate(payload),
    labelChats: (payload) => labelChats(payload),
    openChat: (payload) => openChat(payload),
    chatLabels: (payload) => chatLabels(payload),
    setChatLabels: (payload) => setChatLabels(payload),
    chatsInfo: (payload) => chatsInfo(payload),
    campaignSend: (payload, requestId) => campaignSend(requestId, payload),
    chatSaleInfo: (payload) => chatSaleInfo(payload),
    recentChats: (payload) => recentChats(payload),
    adContext: (payload) => adContext(payload),
    labelEvents: () => labelEvents(),
    chatPhone: (payload) => chatPhone(payload),
    contactNames: (payload) => contactNames(payload), // 2.16.11
    agendaNames: (payload) => agendaNames(payload), // 2.18.1
    verifyChatPhone: (payload) => verifyChatPhone(payload),
    adLeads: () => adLeads(),
    myMessages: () => mineQueue.splice(0, mineQueue.length),
    selfGastos: () => selfQueue.splice(0, selfQueue.length), // 2.23.0
    pfSetNumeros: (payload) => { pfNumeros = (Array.isArray(payload && payload.numeros) ? payload.numeros : []).map(digitsOf).filter((x) => /^\d{10,15}$/.test(x)).slice(0, 10); return { ok: true, n: pfNumeros.length }; }, // 2.24.0
    adAttributions: (payload) => adAttributions(payload),
    labelChatIds: (payload) => labelChatIds(payload),
    labelAllChats: (payload) => labelAllChats(payload), // 2.12.5
    sendRich: (payload, requestId) => sendRich(requestId, payload),
    richInfo: () => richInfo(),
    richAck: (payload) => richAck(payload), // 2.18.9
    catalogProducts: () => catalogProducts(),
    productDiag: (payload) => productDiag(payload), // 2.16.14
    radarChats: (payload) => radarChats(payload), // 2.17.0
    catalogExport: () => catalogExport(), // 2.15.3
    catalogImage: (payload) => catalogImage(payload),
    contactSearch: (payload) => contactSearch(payload),
    convEvents: (payload) => convEvents(payload), // 2.10.0
    activityScan: (payload) => activityScan(payload), // 2.12.8
    deletedConfig: (payload) => deletedConfig(payload), // 2.15.0
    igPhrases: (payload) => igPhrases(payload), // 2.18.3: frases dos links/automações do Instagram
    deletedChanges: () => del.changes.splice(0, del.changes.length),
    deletedList: (payload) => deletedList(payload),
    deletedGet: (payload) => deletedGet(payload),
    deletedClear: () => deletedClear(),
  };

  function reply(request, ok, data, error) {
    const msg = { source: TO_PANEL, id: request.id, type: request.type, ok };
    if (ok) msg.data = data;
    else {
      const known = error instanceof BridgeError;
      msg.error = {
        code: known ? error.code : 'unexpected',
        message: known ? error.message : 'Erro inesperado na biblioteca',
        stage: known ? error.stage : 'before-send',
      };
    }
    window.postMessage(msg, window.location.origin);
  }

  window.addEventListener('message', (event) => {
    if (event.source !== window) return;
    const d = event.data;
    if (!d || typeof d !== 'object' || d.source !== FROM_PANEL) return;
    if (typeof d.id !== 'string' || !d.id || d.id.length > 100 || typeof d.type !== 'string') return;
    const handler = Object.prototype.hasOwnProperty.call(HANDLERS, d.type) ? HANDLERS[d.type] : null;
    if (!handler) {
      reply(d, false, null, new BridgeError('unknown_type', 'Pedido desconhecido', 'before-send'));
      return;
    }
    Promise.resolve()
      .then(() => handler(d.payload, d.id))
      .then((data) => reply(d, true, data), (err) => reply(d, false, null, err));
  });
})();

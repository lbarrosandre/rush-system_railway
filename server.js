// ═══════════════════════════════════════════════════════════════
//  Rush Backend — WhatsApp Bot + API REST
//  Stack: Node.js · Express · Firebase Firestore · Z-API
//  Deploy: Railway.app (ou Render.com)
// ═══════════════════════════════════════════════════════════════

require('dotenv').config();
const express = require('express');
const cors    = require('cors');
const admin   = require('firebase-admin');
const cron    = require('node-cron');

const app = express();
app.use(express.json());
app.use(cors({ origin: '*' })); // restrinja ao domínio do Rush em produção

// ──────────────────────────────────────────────────────────────
//  Firebase Admin SDK
// ──────────────────────────────────────────────────────────────
admin.initializeApp({
  credential: admin.credential.cert(
    JSON.parse(process.env.FIREBASE_CREDENTIALS)
  ),
});
const db = admin.firestore();

// ──────────────────────────────────────────────────────────────
//  Z-API config
// ──────────────────────────────────────────────────────────────
const ZAPI_BASE = `https://api.z-api.io/instances/${process.env.ZAPI_INSTANCE_ID}/token/${process.env.ZAPI_TOKEN}`;
const ZAPI_HEADERS = {
  'Content-Type': 'application/json',
  'Client-Token': process.env.ZAPI_CLIENT_TOKEN || '',
};

// ──────────────────────────────────────────────────────────────
//  Estado das conversas (em memória — suficiente para MVP)
//  Chave: número do telefone  Valor: objeto de sessão
// ──────────────────────────────────────────────────────────────
const sessoes = {};

// ══════════════════════════════════════════════════════════════
//  HELPERS Z-API
// ══════════════════════════════════════════════════════════════

async function enviarMensagem(phone, message) {
  try {
    const res = await fetch(`${ZAPI_BASE}/send-text`, {
      method:  'POST',
      headers: ZAPI_HEADERS,
      body:    JSON.stringify({ phone, message }),
    });
    const data = await res.json();
    console.log(`✅ Msg enviada para ${phone}`);
    return data;
  } catch (err) {
    console.error('❌ Erro ao enviar mensagem:', err.message);
  }
}

async function statusConexao() {
  const res = await fetch(`${ZAPI_BASE}/status`, { headers: ZAPI_HEADERS });
  return res.json();
}

// ══════════════════════════════════════════════════════════════
//  HELPERS FIRESTORE
// ══════════════════════════════════════════════════════════════

async function getConfig() {
  const doc = await db.collection('config').doc('setup').get();
  return doc.exists ? doc.data() : { nome: 'Estabelecimento' };
}

async function getServicos() {
  const snap = await db.collection('servicos').orderBy('nome').get();
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

// Retorna horários livres para uma data (string 'YYYY-MM-DD')
async function getHorariosLivres(data) {
  // Slots ocupados nessa data
  const agSnap = await db.collection('agendamentos')
    .where('data', '==', data)
    .where('status', 'in', ['confirmado', 'pendente'])
    .get();
  const ocupados = agSnap.docs.map(d => d.data().hora);

  // Horários de funcionamento configurados (ou padrão)
  const confSnap = await db.collection('config').doc('horarios').get();
  const confData = confSnap.exists ? confSnap.data() : {};

  const diasMap = {
    0: 'domingo', 1: 'segunda', 2: 'terca', 3: 'quarta',
    4: 'quinta',  5: 'sexta',  6: 'sabado',
  };
  const diaSemana = diasMap[new Date(data + 'T12:00:00').getDay()];
  const slots = confData[diaSemana]?.slots || [
    '09:00','09:30','10:00','10:30','11:00','11:30',
    '13:00','13:30','14:00','14:30','15:00','15:30','16:00','16:30',
  ];

  return slots.filter(h => !ocupados.includes(h));
}

// Lista os próximos N dias úteis
function proximosDias(n = 3) {
  const dias = [];
  const hoje = new Date();
  let offset = 1;
  while (dias.length < n) {
    const d = new Date(hoje);
    d.setDate(hoje.getDate() + offset);
    if (d.getDay() !== 0) { // pula domingo
      dias.push({
        data:  d.toISOString().split('T')[0],
        label: d.toLocaleDateString('pt-BR', {
          weekday: 'long', day: '2-digit', month: '2-digit',
        }),
      });
    }
    offset++;
  }
  return dias;
}

async function criarAgendamento(payload) {
  const ref = await db.collection('agendamentos').add({
    ...payload,
    status:    'confirmado',
    origem:    'whatsapp',
    criadoEm:  admin.firestore.FieldValue.serverTimestamp(),
  });
  return ref.id;
}

async function upsertCliente(phone, nome) {
  const snap = await db.collection('clientes').where('whatsapp', '==', phone).limit(1).get();
  if (snap.empty) {
    await db.collection('clientes').add({
      nome,
      whatsapp:         phone,
      totalVisitas:     1,
      ultimoAtendimento: new Date().toISOString().split('T')[0],
      criadoEm:         admin.firestore.FieldValue.serverTimestamp(),
    });
  } else {
    await snap.docs[0].ref.update({
      totalVisitas:     admin.firestore.FieldValue.increment(1),
      ultimoAtendimento: new Date().toISOString().split('T')[0],
    });
  }
}

// ══════════════════════════════════════════════════════════════
//  MENSAGENS DO BOT
// ══════════════════════════════════════════════════════════════

function msgBemVindo(nomeNegocio) {
  return (
    `Olá! 😊 Bem-vindo(a) ao *${nomeNegocio}*!\n\n` +
    `Como posso ajudar?\n\n` +
    `📅 *1* — Agendar horário\n` +
    `📋 *2* — Ver nossos serviços\n` +
    `❓ *3* — Falar com atendente\n\n` +
    `_Digite o número da opção desejada._`
  );
}

function msgServicos(servicos) {
  let msg = '✂️ *Nossos serviços:*\n\n';
  servicos.forEach((s, i) => {
    msg += `*${i + 1}.* ${s.nome}\n`;
    msg += `   ⏱ ${s.duracao} min  |  💰 R$${Number(s.preco).toFixed(2)}\n\n`;
  });
  msg += 'Digite o *número* do serviço que deseja:';
  return msg;
}

function msgHorarios(slotsAgrupados, diasInfo) {
  let msg = '📅 *Horários disponíveis:*\n\n';
  let idx = 1;
  diasInfo.forEach(({ data, label }) => {
    const slots = slotsAgrupados[data] || [];
    if (slots.length) {
      msg += `*${label}*\n`;
      slots.forEach(h => { msg += `  *${idx}.* ${h}\n`; idx++; });
      msg += '\n';
    }
  });
  if (idx === 1) return null; // sem horários
  msg += 'Digite o *número* do horário desejado:';
  return msg;
}

function msgConfirmacao(ag) {
  const dataFmt = new Date(ag.data + 'T12:00:00').toLocaleDateString('pt-BR', {
    weekday: 'long', day: '2-digit', month: '2-digit',
  });
  return (
    `✅ *Agendamento confirmado!*\n\n` +
    `👤 ${ag.cliente}\n` +
    `✂️ ${ag.servico}\n` +
    `📅 ${dataFmt} às ${ag.hora}\n` +
    `💰 R$${Number(ag.preco).toFixed(2)}\n\n` +
    `Você receberá um lembrete 24h antes. Até lá! 😊\n\n` +
    `_Para cancelar ou alterar, entre em contato conosco._`
  );
}

function msgLembrete(ag) {
  const dataFmt = new Date(ag.data + 'T12:00:00').toLocaleDateString('pt-BR', {
    weekday: 'long', day: '2-digit', month: '2-digit',
  });
  return (
    `🔔 *Lembrete de agendamento!*\n\n` +
    `Olá, *${ag.cliente}*!\n\n` +
    `Seu horário é amanhã:\n` +
    `✂️ ${ag.servico}\n` +
    `📅 ${dataFmt} às ${ag.hora}\n\n` +
    `Até lá! 😊`
  );
}

// ══════════════════════════════════════════════════════════════
//  LÓGICA DO BOT (máquina de estados)
// ══════════════════════════════════════════════════════════════

const RESET_WORDS = ['oi','olá','ola','menu','0','inicio','início','voltar','cancelar'];

async function processarMensagem(phone, texto, nomeContato) {
  texto = (texto || '').trim();
  if (!texto) return;

  const config      = await getConfig();
  const nomeNegocio = config.nome || 'Estabelecimento';

  // Reinicia sessão com palavras-chave globais
  if (RESET_WORDS.includes(texto.toLowerCase())) {
    delete sessoes[phone];
  }

  let sessao = sessoes[phone] || { etapa: 0 };
  console.log(`📨 [${phone}] etapa=${sessao.etapa} | texto="${texto}"`);

  // ── ETAPA 0: boas-vindas ──────────────────────────────────
  if (sessao.etapa === 0) {
    await enviarMensagem(phone, msgBemVindo(nomeNegocio));
    sessoes[phone] = { etapa: 1 };
    return;
  }

  // ── ETAPA 1: menu principal ───────────────────────────────
  if (sessao.etapa === 1) {
    if (texto === '1') {
      const servicos = await getServicos();
      if (!servicos.length) {
        await enviarMensagem(phone, 'Ainda não temos serviços cadastrados. Entre em contato. 😊');
        delete sessoes[phone];
        return;
      }
      await enviarMensagem(phone, msgServicos(servicos));
      sessoes[phone] = { etapa: 2, servicos };

    } else if (texto === '2') {
      const servicos = await getServicos();
      let msg = '📋 *Nossos serviços:*\n\n';
      servicos.forEach(s => {
        msg += `• *${s.nome}* — ${s.duracao}min — R$${Number(s.preco).toFixed(2)}\n`;
      });
      await enviarMensagem(phone, msg + '\nDigite *1* para agendar.');
      sessoes[phone] = { etapa: 1 };

    } else if (texto === '3') {
      const tel = config.whatsapp ? `📞 ${config.whatsapp}` : 'nos chame aqui mesmo';
      await enviarMensagem(phone, `Para falar com um atendente, ${tel}. 😊`);
      delete sessoes[phone];

    } else {
      await enviarMensagem(phone,
        'Por favor, escolha uma opção válida:\n*1* — Agendar\n*2* — Serviços\n*3* — Atendente'
      );
    }
    return;
  }

  // ── ETAPA 2: escolha de serviço ──────────────────────────
  if (sessao.etapa === 2) {
    const idx = parseInt(texto, 10) - 1;
    if (isNaN(idx) || idx < 0 || idx >= sessao.servicos.length) {
      await enviarMensagem(phone, `Opção inválida. Digite um número de 1 a ${sessao.servicos.length}.`);
      return;
    }
    const servico = sessao.servicos[idx];
    const dias    = proximosDias(3);

    // Busca slots para cada dia
    const slotsAgrupados = {};
    for (const dia of dias) {
      slotsAgrupados[dia.data] = await getHorariosLivres(dia.data);
    }

    // Lista plana para referenciar por índice
    const slotsFlat = [];
    dias.forEach(dia => {
      (slotsAgrupados[dia.data] || []).forEach(hora => {
        slotsFlat.push({ data: dia.data, hora, label: dia.label });
      });
    });

    if (!slotsFlat.length) {
      await enviarMensagem(phone,
        'Não há horários disponíveis nos próximos dias. Entre em contato conosco para verificar. 😊'
      );
      delete sessoes[phone];
      return;
    }

    const msgH = msgHorarios(slotsAgrupados, dias);
    await enviarMensagem(phone, msgH);
    sessoes[phone] = { etapa: 3, servico, slotsFlat };
    return;
  }

  // ── ETAPA 3: escolha de horário ──────────────────────────
  if (sessao.etapa === 3) {
    const idx = parseInt(texto, 10) - 1;
    if (isNaN(idx) || idx < 0 || idx >= sessao.slotsFlat.length) {
      await enviarMensagem(phone, `Opção inválida. Digite um número de 1 a ${sessao.slotsFlat.length}.`);
      return;
    }
    await enviarMensagem(phone, 'Qual é o seu *nome completo*?');
    sessoes[phone] = { ...sessao, etapa: 4, slot: sessao.slotsFlat[idx] };
    return;
  }

  // ── ETAPA 4: captura o nome e finaliza ───────────────────
  if (sessao.etapa === 4) {
    const nome = nomeContato ? nomeContato : texto;
    const { servico, slot } = sessao;

    const agData = {
      cliente:   nome,
      whatsapp:  phone,
      servico:   servico.nome,
      servicoId: servico.id,
      data:      slot.data,
      hora:      slot.hora,
      preco:     servico.preco,
      duracao:   servico.duracao,
    };

    await criarAgendamento(agData);
    await upsertCliente(phone, nome);
    await enviarMensagem(phone, msgConfirmacao(agData));

    delete sessoes[phone];
    return;
  }

  // Fallback
  await enviarMensagem(phone, msgBemVindo(nomeNegocio));
  sessoes[phone] = { etapa: 1 };
}

// ══════════════════════════════════════════════════════════════
//  WEBHOOK — recebe mensagens do Z-API
// ══════════════════════════════════════════════════════════════

app.post('/webhook', async (req, res) => {
  // Responde 200 imediatamente para evitar retentativas do Z-API
  res.sendStatus(200);

  try {
    const body = req.body;

    // Ignora mensagens enviadas pelo próprio número
    if (body.fromMe) return;

    // Formato padrão Z-API ReceivedCallback
    const phone = body.phone || body.from || '';
    const texto = body.text?.message || body.body || '';
    const nome  = body.senderName || body.pushname || '';

    if (phone && texto) {
      await processarMensagem(phone, texto, nome);
    }
  } catch (err) {
    console.error('❌ Erro no webhook:', err.message);
  }
});

// ══════════════════════════════════════════════════════════════
//  API REST — consumida pelo Rush (index.html)
// ══════════════════════════════════════════════════════════════

// ── Agendamentos ─────────────────────────────────────────────

app.get('/api/agendamentos', async (req, res) => {
  try {
    const { data, status } = req.query;
    let ref = db.collection('agendamentos').orderBy('data').orderBy('hora');
    if (data)   ref = ref.where('data', '==', data);
    if (status) ref = ref.where('status', '==', status);
    const snap = await ref.get();
    res.json(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/agendamentos', async (req, res) => {
  try {
    const ref = await db.collection('agendamentos').add({
      ...req.body,
      origem:   'manual',
      status:   req.body.status || 'confirmado',
      criadoEm: admin.firestore.FieldValue.serverTimestamp(),
    });
    res.json({ id: ref.id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/agendamentos/:id', async (req, res) => {
  try {
    await db.collection('agendamentos').doc(req.params.id).update(req.body);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/agendamentos/:id', async (req, res) => {
  try {
    await db.collection('agendamentos').doc(req.params.id).update({ status: 'cancelado' });
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Clientes ─────────────────────────────────────────────────

app.get('/api/clientes', async (req, res) => {
  try {
    const snap = await db.collection('clientes').orderBy('nome').get();
    res.json(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/clientes', async (req, res) => {
  try {
    const ref = await db.collection('clientes').add({
      ...req.body,
      criadoEm: admin.firestore.FieldValue.serverTimestamp(),
    });
    res.json({ id: ref.id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Serviços ─────────────────────────────────────────────────

app.get('/api/servicos', async (req, res) => {
  try {
    const snap = await db.collection('servicos').orderBy('nome').get();
    res.json(snap.docs.map(d => ({ id: d.id, ...d.data() })));
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/servicos', async (req, res) => {
  try {
    const ref = await db.collection('servicos').add(req.body);
    res.json({ id: ref.id });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.put('/api/servicos/:id', async (req, res) => {
  try {
    await db.collection('servicos').doc(req.params.id).update(req.body);
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.delete('/api/servicos/:id', async (req, res) => {
  try {
    await db.collection('servicos').doc(req.params.id).delete();
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Configurações ─────────────────────────────────────────────

app.get('/api/config', async (req, res) => {
  try {
    const doc = await db.collection('config').doc('setup').get();
    res.json(doc.exists ? doc.data() : {});
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/config', async (req, res) => {
  try {
    await db.collection('config').doc('setup').set(req.body, { merge: true });
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

app.post('/api/config/horarios', async (req, res) => {
  try {
    await db.collection('config').doc('horarios').set(req.body, { merge: true });
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── WhatsApp ─────────────────────────────────────────────────

// Testa conexão Z-API e retorna status + QR code se desconectado
app.get('/api/whatsapp/status', async (req, res) => {
  try {
    const data = await statusConexao();
    res.json(data);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Envia mensagem avulsa (útil para notificações manuais)
app.post('/api/whatsapp/enviar', async (req, res) => {
  try {
    const { phone, message } = req.body;
    const result = await enviarMensagem(phone, message);
    res.json(result);
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// Envia lembrete para um agendamento específico
app.post('/api/whatsapp/lembrete/:id', async (req, res) => {
  try {
    const doc = await db.collection('agendamentos').doc(req.params.id).get();
    if (!doc.exists) return res.status(404).json({ error: 'Agendamento não encontrado' });
    const ag = doc.data();
    await enviarMensagem(ag.whatsapp, msgLembrete(ag));
    await doc.ref.update({ lembreteEnviadoManual: true });
    res.json({ ok: true });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ── Dashboard ────────────────────────────────────────────────

app.get('/api/dashboard', async (req, res) => {
  try {
    const hoje = new Date().toISOString().split('T')[0];
    const agSnap   = await db.collection('agendamentos').where('data', '==', hoje).get();
    const agendamentos = agSnap.docs.map(d => ({ id: d.id, ...d.data() }));

    const total     = agendamentos.length;
    const confirmados = agendamentos.filter(a => a.status === 'confirmado').length;
    const pendentes   = agendamentos.filter(a => a.status === 'pendente').length;
    const faturamento = agendamentos
      .filter(a => a.status === 'confirmado')
      .reduce((s, a) => s + Number(a.preco || 0), 0);

    res.json({ total, confirmados, pendentes, faturamento, agendamentos });
  } catch (err) { res.status(500).json({ error: err.message }); }
});

// ══════════════════════════════════════════════════════════════
//  CRON — Lembretes automáticos às 9h todo dia
// ══════════════════════════════════════════════════════════════

cron.schedule('0 9 * * *', async () => {
  console.log('⏰ Enviando lembretes automáticos...');
  const amanha = new Date();
  amanha.setDate(amanha.getDate() + 1);
  const dataAmanha = amanha.toISOString().split('T')[0];

  try {
    const snap = await db.collection('agendamentos')
      .where('data',           '==', dataAmanha)
      .where('status',         '==', 'confirmado')
      .where('lembreteEnviado','==', false)
      .get();

    for (const doc of snap.docs) {
      const ag = doc.data();
      if (ag.whatsapp) {
        await enviarMensagem(ag.whatsapp, msgLembrete(ag));
        await doc.ref.update({ lembreteEnviado: true });
        console.log(`🔔 Lembrete enviado para ${ag.cliente}`);
      }
    }
  } catch (err) {
    console.error('❌ Erro nos lembretes:', err.message);
  }
}, { timezone: 'America/Sao_Paulo' });

// ══════════════════════════════════════════════════════════════
//  START
// ══════════════════════════════════════════════════════════════

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`\n🚀 Rush Backend iniciado`);
  console.log(`   Porta    : ${PORT}`);
  console.log(`   Webhook  : POST /webhook`);
  console.log(`   API REST : /api/*\n`);
});

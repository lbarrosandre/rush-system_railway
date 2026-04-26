# Rush Backend — Guia de Deploy

Backend do app **Rush** com integração WhatsApp (Z-API) e banco de dados Firebase Firestore.

---

## 📋 Pré-requisitos

- Conta gratuita em [z-api.io](https://z-api.io)
- Conta gratuita em [firebase.google.com](https://firebase.google.com)
- Conta gratuita em [railway.app](https://railway.app) (para deploy)

---

## 1. Configurar o Firebase

1. Acesse [console.firebase.google.com](https://console.firebase.google.com)
2. Crie um projeto (ex: `rush-app`)
3. Vá em **Build → Firestore Database → Criar banco de dados**
4. Escolha **Modo de produção** e região `southamerica-east1` (São Paulo)
5. Vá em **Configurações do Projeto (⚙️) → Contas de serviço**
6. Clique em **Gerar nova chave privada** → salve o JSON

### Coleções necessárias no Firestore

O backend cria os documentos automaticamente. As coleções são:

| Coleção | Descrição |
|---|---|
| `agendamentos` | Todos os agendamentos (WhatsApp + manual) |
| `clientes` | Clientes cadastrados |
| `servicos` | Serviços oferecidos |
| `config/setup` | Nome, WhatsApp, endereço do negócio |
| `config/horarios` | Horários de funcionamento por dia |

### Populando os serviços iniciais

No console do Firestore, adicione documentos em `servicos`:
```
nome: "Corte"
duracao: 45
preco: 60
```

---

## 2. Configurar a Z-API

1. Acesse [z-api.io](https://z-api.io) e crie uma conta
2. Crie uma nova instância
3. Escaneie o QR Code com o WhatsApp do negócio
4. Anote o **Instance ID**, **Token** e **Client Token**

### Configurar o Webhook na Z-API

1. Na Z-API, vá em sua instância → **Webhooks**
2. Em **On Message Received**, coloque:  
   `https://SEU-DOMINIO.railway.app/webhook`
3. Salve

---

## 3. Deploy no Railway

### Opção A — Via GitHub (recomendado)

1. Suba esta pasta para um repositório GitHub
2. Acesse [railway.app](https://railway.app) → **New Project → Deploy from GitHub**
3. Selecione o repositório
4. Railway detecta o `package.json` automaticamente

### Opção B — Via CLI

```bash
npm install -g @railway/cli
railway login
railway init
railway up
```

### Variáveis de ambiente no Railway

Vá em **Variables** e adicione:

```
ZAPI_INSTANCE_ID    → sua instância Z-API
ZAPI_TOKEN          → seu token Z-API
ZAPI_CLIENT_TOKEN   → seu client token Z-API
FIREBASE_CREDENTIALS → JSON completo da chave de serviço (em uma linha)
```

> **Dica:** Para colocar o JSON do Firebase em uma linha, use:  
> `cat sua-chave.json | tr -d '\n'`

---

## 4. Conectar o Rush (index.html) ao Backend

Adicione no início do JavaScript do `index.html`:

```javascript
const API = 'https://SEU-DOMINIO.railway.app/api';

// Carrega agendamentos do backend ao abrir a agenda
async function loadAgendamentosBackend() {
  const res  = await fetch(`${API}/agendamentos`);
  const data = await res.json();
  // popula o calendário com os dados
  return data;
}

// Salva agendamento novo no backend
async function saveAgendamento(ag) {
  await fetch(`${API}/agendamentos`, {
    method:  'POST',
    headers: { 'Content-Type': 'application/json' },
    body:    JSON.stringify(ag),
  });
}

// Carrega dados do dashboard
async function loadDashboard() {
  const res  = await fetch(`${API}/dashboard`);
  return res.json();
}
```

---

## 5. Testar a integração

### Verificar se o servidor está rodando

```
GET https://SEU-DOMINIO.railway.app/api/whatsapp/status
```

Deve retornar `{ "connected": true, "status": "Connected" }`.

### Simular uma mensagem

```bash
curl -X POST https://SEU-DOMINIO.railway.app/webhook \
  -H "Content-Type: application/json" \
  -d '{"phone":"5511999999999","text":{"message":"oi"},"fromMe":false}'
```

O bot deve responder com o menu de boas-vindas no WhatsApp.

---

## 📁 Estrutura dos arquivos

```
rush-backend/
├── server.js        ← backend completo
├── package.json     ← dependências
├── .env.example     ← variáveis necessárias
└── README.md        ← este arquivo
```

---

## 🔁 Fluxo do bot (resumo)

```
Cliente manda mensagem
    → Webhook recebe no /webhook
    → processarMensagem() identifica etapa da sessão
    → Bot responde via Z-API send-text
    → Ao confirmar: salva no Firestore
    → Rush (index.html) lê o Firestore via API REST
    → Cron às 9h envia lembretes automáticos
```

---

## 🆘 Problemas comuns

| Sintoma | Solução |
|---|---|
| Bot não responde | Verificar se webhook está configurado na Z-API com a URL correta |
| Erro de Firebase | Verificar se o JSON de credenciais está em uma única linha |
| `PORT already in use` | Alterar `PORT` no `.env` para outra porta |
| QR Code expirado | Acessar Z-API e re-escanear com o WhatsApp |

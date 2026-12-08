// Cloud Function "consultar": valida o usuário, chama o fornecedor de API e registra a operação.
// Deploy: firebase deploy --only functions
// Chave do fornecedor: cadastrada no painel admin (aba API) e lida aqui no servidor de "config_secret/api" (nunca vai ao navegador).
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const admin = require("firebase-admin");

admin.initializeApp();
const db = admin.firestore();
const ADMIN_EMAIL = "excellentservices.excel@gmail.com";
const TIPOS = ["cpf", "cnpj", "cep", "placa", "telefone", "email", "nome", "obras"];

const digits = (s) => String(s).replace(/\D/g, "");

function cpfOk(c) {
  c = digits(c);
  if (c.length !== 11 || /^(\d)\1+$/.test(c)) return false;
  for (const n of [9, 10]) {
    let s = 0;
    for (let i = 0; i < n; i++) s += +c[i] * (n + 1 - i);
    if (((s * 10) % 11) % 10 !== +c[n]) return false;
  }
  return true;
}
function cnpjOk(c) {
  c = digits(c);
  if (c.length !== 14 || /^(\d)\1+$/.test(c)) return false;
  for (const n of [12, 13]) {
    let s = 0, p = n - 7;
    for (let i = 0; i < n; i++) { s += +c[i] * p--; if (p < 2) p = 9; }
    if (((s % 11) < 2 ? 0 : 11 - (s % 11)) !== +c[n]) return false;
  }
  return true;
}
function validar(tipo, v) {
  const d = digits(v);
  if (tipo === "cpf") return cpfOk(v) ? d : null;
  if (tipo === "cnpj" || tipo === "obras") return cnpjOk(v) ? d : null;
  if (tipo === "cep") return d.length === 8 ? d : null;
  if (tipo === "telefone") return d.length === 10 || d.length === 11 ? d : null;
  if (tipo === "placa") return /^[A-Z]{3}\d[A-Z0-9]\d{2}$/.test(String(v).toUpperCase().replace("-", "")) ? String(v).toUpperCase().replace("-", "") : null;
  if (tipo === "email") return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? String(v).toLowerCase() : null;
  if (tipo === "nome") return String(v).trim().length >= 3 ? String(v).trim() : null;
  return null;
}
function mascarar(tipo, v) {
  const d = digits(v);
  if (tipo === "cpf") return d.slice(0, 3) + ".***.***-" + d.slice(9);
  if (tipo === "cnpj" || tipo === "obras") return d.slice(0, 2) + ".***.***/****-" + d.slice(12);
  if (tipo === "cep") return d.slice(0, 5) + "-•••";
  if (tipo === "placa") return String(v).slice(0, 3) + "•••";
  if (tipo === "telefone") return "(" + d.slice(0, 2) + ") 9****-" + d.slice(-4);
  if (tipo === "email") { const [u, dm] = String(v).split("@"); return u.slice(0, 2) + "***@" + dm; }
  return String(v).slice(0, 14) + (String(v).length > 14 ? "…" : "");
}

// >>> ADAPTADOR DO FORNECEDOR <<<
// Converte a resposta da API para o formato padrão que o site exibe:
// { status, fontes:[string], campos:[{label,value}], listas:[{titulo, itens:[{titulo, sub, valor, tag}]}] }
// É genérico: campos simples viram "campos", objetos aninhados viram "Pai › filho" e listas de objetos viram "listas".
// Depois de ver a resposta real do fornecedor, dá para refinar rótulos e ordem aqui.
const FONTES = { cnpj: "DadosAPI · Cadastro CNPJ", obras: "DadosAPI · Obras públicas" };
const bonito = (k) => { const t = String(k).replace(/([a-z])([A-Z])/g, "$1 $2").replace(/[_\-]+/g, " ").trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
const simples = (v) => v === null || v === undefined || typeof v !== "object";
const txt = (v) => (v === null || v === undefined || v === "" ? "—" : typeof v === "boolean" ? (v ? "Sim" : "Não") : String(v));
const pick = (o, re) => { const k = Object.keys(o).find((x) => re.test(x) && simples(o[x]) && o[x] !== null && o[x] !== ""); return k ? { k, v: o[k] } : null; };

function itemDe(o) {
  if (simples(o)) return { titulo: txt(o), sub: "", valor: "", tag: "" };
  const tit = pick(o, /^(nome|descri|objeto|titulo|razao|obra|contrato|numero|id)/i) || pick(o, /./);
  const val = pick(o, /valor|montante|total/i);
  const tag = pick(o, /situa|status|fase|andamento/i);
  const usados = new Set([tit && tit.k, val && val.k, tag && tag.k]);
  const sub = Object.keys(o).filter((k) => !usados.has(k) && simples(o[k]) && o[k] !== null && o[k] !== "").slice(0, 4).map((k) => bonito(k) + ": " + txt(o[k])).join(" · ");
  return { titulo: tit ? txt(tit.v) : "Registro", sub, valor: val ? txt(val.v) : "", tag: tag ? txt(tag.v) : "" };
}

function achatar(o, prefixo, campos, listas, nivel) {
  for (const [k, v] of Object.entries(o)) {
    const rot = prefixo ? prefixo + " › " + bonito(k) : bonito(k);
    if (simples(v)) campos.push({ label: rot, value: txt(v) });
    else if (Array.isArray(v)) {
      if (v.every(simples)) { if (v.length) campos.push({ label: rot, value: v.map(txt).join(", ") }); }
      else listas.push({ titulo: rot, itens: v.slice(0, 200).map(itemDe) });
    } else if (nivel < 2) achatar(v, rot, campos, listas, nivel + 1);
    else campos.push({ label: rot, value: JSON.stringify(v).slice(0, 300) });
  }
}

function normalizar(tipo, bruto) {
  let raiz = bruto;
  // desembrulha envelopes comuns: { data: {...} }, { dados: {...} }, { resultado: {...} }
  for (let i = 0; i < 2 && raiz && typeof raiz === "object" && !Array.isArray(raiz); i++) {
    const ks = Object.keys(raiz);
    const env = ks.find((k) => /^(data|dados|resultado|result|retorno)$/i.test(k) && raiz[k] && typeof raiz[k] === "object");
    if (env && ks.every((k) => k === env || simples(raiz[k]))) raiz = raiz[env]; else break;
  }
  const campos = [], listas = [];
  if (Array.isArray(raiz)) listas.push({ titulo: tipo === "obras" ? "Obras públicas" : "Resultados", itens: raiz.slice(0, 200).map(itemDe) });
  else if (raiz && typeof raiz === "object") achatar(raiz, "", campos, listas, 0);
  else campos.push({ label: "Resultado", value: txt(raiz) });
  if (tipo === "obras" && !listas.length && !campos.length) listas.push({ titulo: "Obras públicas", itens: [] });
  return { status: "Concluída", fontes: [FONTES[tipo] || "Fornecedor de dados"], campos, listas };
}

exports.consultar = onCall({ region: "southamerica-east1", timeoutSeconds: 30 }, async (req) => {
  if (!req.auth) throw new HttpsError("unauthenticated", "Faça login para consultar.");
  const { tipo, valor } = req.data || {};
  if (!TIPOS.includes(tipo)) throw new HttpsError("invalid-argument", "Tipo de consulta inválido.");
  const limpo = validar(tipo, valor || "");
  if (!limpo) throw new HttpsError("invalid-argument", "Valor inválido para " + tipo.toUpperCase() + ".");

  const email = (req.auth.token.email || "").toLowerCase();
  const isAdmin = email === ADMIN_EMAIL && req.auth.token.email_verified === true;
  let perfil = { codigo: "ADMIN", municipio: "—" };
  if (!isAdmin) {
    const s = await db.doc("users/" + req.auth.uid).get();
    if (!s.exists || s.data().status !== "ativo") throw new HttpsError("permission-denied", "Seu acesso ainda não foi liberado pelo administrador.");
    perfil = s.data();
  }

  const cfgSnap = await db.doc("config/api").get();
  const cfg = cfgSnap.exists ? cfgSnap.data() : null;
  const path = cfg && cfg.endpoints && cfg.endpoints[tipo];
  if (!cfg || !cfg.ativo || !cfg.baseUrl || !path) throw new HttpsError("failed-precondition", "A integração de API ainda não foi configurada para este tipo de consulta.");
  const keySnap = await db.doc("config_secret/api").get();
  const chave = keySnap.exists ? String(keySnap.data().chave || "").trim() : "";
  if (!chave) throw new HttpsError("failed-precondition", "A chave da API ainda não foi cadastrada no painel admin (aba API).");

  const url = cfg.baseUrl.replace(/\/$/, "") + "/" + path.replace(/^\//, "").replace("{valor}", encodeURIComponent(limpo));
  const post = cfg.metodo === "POST";
  // No POST, o documento segue o formato do exemplo do fornecedor (CNPJ/CPF com máscara).
  const doc = tipo === "cnpj" || tipo === "obras" ? limpo.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : tipo === "cpf" ? limpo.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4") : limpo;
  const registro = { uid: req.auth.uid, email, codigo: perfil.codigo || "", municipio: perfil.municipio || "", tipo, valorMascarado: mascarar(tipo, limpo), createdAt: admin.firestore.FieldValue.serverTimestamp() };
  const protocolo = "AT-" + Date.now().toString(36).toUpperCase();

  let resposta;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    const headers = { [cfg.headerAuth || "Authorization"]: (cfg.prefixoAuth ?? "Bearer ") + chave, Accept: "application/json" };
    const init = { method: post ? "POST" : "GET", headers, signal: ctl.signal };
    if (post) { headers["Content-Type"] = "application/json"; init.body = JSON.stringify({ [cfg.campoCorpo || "documento"]: doc }); }
    const r = await fetch(url, init);
    clearTimeout(t);
    if (!r.ok) throw new Error("HTTP " + r.status);
    resposta = await r.json();
  } catch (e) {
    await db.collection("consultas").add({ ...registro, protocolo, status: "Fonte indisponível" });
    throw new HttpsError("unavailable", "A fonte de dados está indisponível no momento. Tente novamente.");
  }

  await db.collection("consultas").add({ ...registro, protocolo, status: "Concluída" });
  return { protocolo, tipo, consultadoPor: perfil.codigo, municipio: perfil.municipio, ...normalizar(tipo, resposta) };
});

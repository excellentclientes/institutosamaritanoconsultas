// API/worker.js — servidor de consultas (Cloudflare Workers). Substitui a Cloud Function do Firebase.
// Fluxo: valida o login do Firebase → confere a permissão do usuário → lê a configuração e a chave
// que o administrador salvou no painel (aba API) → chama o fornecedor → registra a consulta → devolve o resultado.
// Segredo necessário no Cloudflare (Settings → Variables and Secrets): FIREBASE_SERVICE_ACCOUNT (veja API/README.md).
// Opcional: ALLOWED_ORIGIN (ex.: https://seusite.github.io) para aceitar chamadas só do seu site.

const PROJECT_ID = "institutosamaritanoconsultas";
const ADMIN_EMAIL = "excellentservices.excel@gmail.com";
const TIPOS = ["cpf", "cnpj", "cep", "placa", "telefone", "email", "nome", "obras"];

// ---------- validação, máscara e normalização (iguais às da antiga Cloud Function) ----------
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
  const extra = tipo === "cnpj" && raiz && typeof raiz === "object" && !Array.isArray(raiz) ? { empresa: raiz } : {};
  return { status: "Concluída", fontes: [FONTES[tipo] || "Fornecedor de dados"], campos, listas, ...extra };
}

// ---------- erros e utilidades de JWT / base64url ----------
class Erro extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const b64uToBytes = (s) => {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  while (s.length % 4) s += "=";
  const bin = atob(s), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
};
const bytesToB64u = (buf) => {
  const u = new Uint8Array(buf); let s = "";
  for (let i = 0; i < u.length; i++) s += String.fromCharCode(u[i]);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
const jsonB64u = (o) => bytesToB64u(new TextEncoder().encode(JSON.stringify(o)));
const parseB64uJson = (s) => JSON.parse(new TextDecoder().decode(b64uToBytes(s)));
const RSA = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };

// ---------- verificação do login (ID token do Firebase, assinado pelo Google) ----------
const JWKS_URL = "https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
let jwksCache = { keys: null, ate: 0 };
async function chavesGoogle(forcar) {
  if (!forcar && jwksCache.keys && Date.now() < jwksCache.ate) return jwksCache.keys;
  const r = await fetch(JWKS_URL);
  if (!r.ok) throw new Erro(503, "unavailable", "Não foi possível validar o login agora. Tente novamente.");
  jwksCache = { keys: (await r.json()).keys || [], ate: Date.now() + 3600 * 1000 };
  return jwksCache.keys;
}
async function verificarLogin(request) {
  const naoLogado = () => new Erro(401, "unauthenticated", "Faça login para consultar.");
  const h = request.headers.get("Authorization") || "";
  const partes = (h.startsWith("Bearer ") ? h.slice(7).trim() : "").split(".");
  if (partes.length !== 3) throw naoLogado();
  let cab, dados;
  try { cab = parseB64uJson(partes[0]); dados = parseB64uJson(partes[1]); } catch (_) { throw naoLogado(); }
  if (cab.alg !== "RS256" || !cab.kid) throw naoLogado();
  let jwk = (await chavesGoogle(false)).find((k) => k.kid === cab.kid);
  if (!jwk) jwk = (await chavesGoogle(true)).find((k) => k.kid === cab.kid);
  if (!jwk) throw naoLogado();
  const chave = await crypto.subtle.importKey("jwk", jwk, RSA, false, ["verify"]);
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", chave, b64uToBytes(partes[2]), new TextEncoder().encode(partes[0] + "." + partes[1]));
  const agora = Math.floor(Date.now() / 1000);
  if (!ok || dados.aud !== PROJECT_ID || dados.iss !== "https://securetoken.google.com/" + PROJECT_ID
      || !dados.sub || !(dados.exp > agora) || dados.iat > agora + 60) throw naoLogado();
  return { uid: dados.sub, email: String(dados.email || "").toLowerCase(), emailVerified: dados.email_verified === true };
}

// ---------- acesso ao Firestore (conta de serviço → token OAuth → API REST) ----------
let tokenCache = { valor: null, ate: 0 };
async function tokenFirestore(env) {
  if (tokenCache.valor && Date.now() < tokenCache.ate) return tokenCache.valor;
  let sa = null;
  try { sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT || ""); } catch (_) {}
  if (!sa || !sa.client_email || !sa.private_key) {
    throw new Erro(500, "failed-precondition", "O servidor de consultas ainda não tem a conta de serviço do Firebase configurada (veja API/README.md).");
  }
  const pem = sa.private_key.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, "");
  const chave = await crypto.subtle.importKey("pkcs8", Uint8Array.from(atob(pem), (c) => c.charCodeAt(0)), RSA, false, ["sign"]);
  const iat = Math.floor(Date.now() / 1000);
  const corpo = jsonB64u({ alg: "RS256", typ: "JWT" }) + "." + jsonB64u({
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/datastore",
    aud: "https://oauth2.googleapis.com/token", iat, exp: iat + 3600
  });
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", chave, new TextEncoder().encode(corpo));
  const r = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: corpo + "." + bytesToB64u(sig) })
  });
  if (!r.ok) throw new Erro(500, "internal", "Falha ao autenticar o servidor no Firebase. Confira a conta de serviço.");
  const j = await r.json();
  tokenCache = { valor: j.access_token, ate: Date.now() + (Number(j.expires_in || 3600) - 120) * 1000 };
  return tokenCache.valor;
}

const FS = "https://firestore.googleapis.com/v1/projects/" + PROJECT_ID + "/databases/(default)/documents";
function doValor(v) {
  if ("stringValue" in v) return v.stringValue;
  if ("integerValue" in v) return Number(v.integerValue);
  if ("doubleValue" in v) return v.doubleValue;
  if ("booleanValue" in v) return v.booleanValue;
  if ("timestampValue" in v) return v.timestampValue;
  if ("mapValue" in v) return doCampos(v.mapValue.fields || {});
  if ("arrayValue" in v) return (v.arrayValue.values || []).map(doValor);
  return null;
}
const doCampos = (f) => Object.fromEntries(Object.entries(f).map(([k, v]) => [k, doValor(v)]));

async function lerDoc(env, caminho) {
  const t = await tokenFirestore(env);
  const r = await fetch(FS + "/" + caminho, { headers: { Authorization: "Bearer " + t } });
  if (r.status === 404) return null;
  if (!r.ok) throw new Erro(500, "internal", "Falha ao ler dados no Firebase (" + r.status + ").");
  return doCampos((await r.json()).fields || {});
}
async function gravarConsulta(env, dados) {
  try {
    const t = await tokenFirestore(env);
    const fields = {};
    for (const [k, v] of Object.entries(dados)) fields[k] = { stringValue: String(v === null || v === undefined ? "" : v) };
    fields.createdAt = { timestampValue: new Date().toISOString() };
    const r = await fetch(FS + "/consultas", { method: "POST", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify({ fields }) });
    if (!r.ok) console.error("Falha ao registrar consulta:", r.status);
  } catch (e) { console.error("Falha ao registrar consulta:", e && e.message); }
}

// ---------- a consulta em si ----------
async function consultar(request, env) {
  const login = await verificarLogin(request);
  let body = {};
  try { body = await request.json(); } catch (_) {}
  const { tipo, valor } = body || {};
  if (!TIPOS.includes(tipo)) throw new Erro(400, "invalid-argument", "Tipo de consulta inválido.");
  const limpo = validar(tipo, valor || "");
  if (!limpo) throw new Erro(400, "invalid-argument", "Valor inválido para " + tipo.toUpperCase() + ".");

  const isAdmin = login.email === ADMIN_EMAIL && login.emailVerified;
  let perfil = { codigo: "ADMIN", municipio: "—" };
  if (!isAdmin) {
    const u = await lerDoc(env, "users/" + login.uid);
    if (!u || u.status !== "ativo") throw new Erro(403, "permission-denied", "Seu acesso ainda não foi liberado pelo administrador.");
    perfil = u;
  }
  // Sem município cadastrado (ex.: administrador): usa a cidade de onde veio a consulta, pela localização do IP (Vercel).
  if (!perfil.municipio || perfil.municipio === "—") {
    const h = (n) => { try { return decodeURIComponent(request.headers.get(n) || ""); } catch (_) { return request.headers.get(n) || ""; } };
    const cidade = h("x-vercel-ip-city"), uf = h("x-vercel-ip-country-region");
    perfil = { ...perfil, municipio: cidade ? cidade + (uf ? "/" + uf : "") : "—" };
  }

  const cfg = await lerDoc(env, "config/api");
  const path = cfg && cfg.endpoints && cfg.endpoints[tipo];
  if (!cfg || !cfg.ativo || !cfg.baseUrl || !path) throw new Erro(412, "failed-precondition", "A integração de API ainda não foi configurada para este tipo de consulta.");
  const seg = await lerDoc(env, "config_secret/api");
  const chave = seg ? String(seg.chave || "").trim() : "";
  if (!chave) throw new Erro(412, "failed-precondition", "A chave da API ainda não foi cadastrada no painel admin (aba API).");

  const url = cfg.baseUrl.replace(/\/$/, "") + "/" + path.replace(/^\//, "").replace("{valor}", encodeURIComponent(limpo));
  const post = cfg.metodo === "POST";
  // No POST, o documento segue o formato do exemplo do fornecedor (CNPJ/CPF com máscara).
  const doc = tipo === "cnpj" || tipo === "obras" ? limpo.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, "$1.$2.$3/$4-$5") : tipo === "cpf" ? limpo.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, "$1.$2.$3-$4") : limpo;
  const registro = { uid: login.uid, email: login.email, codigo: perfil.codigo || "", municipio: perfil.municipio || "", tipo, valorMascarado: mascarar(tipo, limpo) };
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
    await gravarConsulta(env, { ...registro, protocolo, status: "Fonte indisponível" });
    throw new Erro(503, "unavailable", "A fonte de dados está indisponível no momento. Tente novamente.");
  }

  await gravarConsulta(env, { ...registro, protocolo, status: "Concluída" });
  return { protocolo, tipo, consultadoPor: perfil.codigo, municipio: perfil.municipio, ...normalizar(tipo, resposta) };
}

// ---------- entrada HTTP ----------
const cors = (env) => ({
  "Access-Control-Allow-Origin": (env && env.ALLOWED_ORIGIN) || "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type",
  "Access-Control-Max-Age": "86400",
  Vary: "Origin"
});
const responder = (env, status, corpo) => new Response(JSON.stringify(corpo), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...cors(env) } });

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(env) });
    const rota = new URL(request.url).pathname.replace(/\/$/, "");
    if (request.method !== "POST" || !rota.endsWith("/consultar")) return responder(env, 404, { error: { code: "not-found", message: "Rota não encontrada." } });
    try {
      return responder(env, 200, await consultar(request, env));
    } catch (e) {
      if (e instanceof Erro) return responder(env, e.status, { error: { code: e.code, message: e.message } });
      console.error(e);
      return responder(env, 500, { error: { code: "internal", message: "Erro interno no servidor de consultas." } });
    }
  }
};

// api/consultar.js — servidor de consultas rodando na própria Vercel.
// Reaproveita toda a lógica de consultas-api/worker.js (login, permissão, chave, chamada à DadosAPI, registro).
// Variável necessária na Vercel (Settings → Environment Variables): FIREBASE_SERVICE_ACCOUNT
import servidor from "../consultas-api/worker.js";

const rodar = (request) => servidor.fetch(request, process.env);
export const POST = rodar;
export const OPTIONS = rodar;
export const GET = rodar;

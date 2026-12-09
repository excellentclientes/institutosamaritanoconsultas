# Pasta API — servidor de consultas (Cloudflare Workers)

Tudo que roda a integração com a API de dados fica aqui. É gratuito e não pede cartão.

| Arquivo | Para que serve |
|---|---|
| `worker.js` | O servidor: confere o login, a permissão do usuário, chama a API do fornecedor e registra a consulta |
| `config.js` | Endereço do Worker (você cola aqui depois de publicar) |
| `wrangler.toml` | Configuração opcional, só se publicar pelo terminal |

A chave (token) do fornecedor **não fica em nenhum arquivo**: você cola no painel (aba API → "Chave da API").

## 1. Conta de serviço do Firebase (1 vez)
Firebase Console → ⚙ Configurações do projeto → **Contas de serviço** → **Gerar nova chave privada**. Baixa um arquivo `.json`. Não suba esse arquivo no GitHub.

## 2. Publicar o Worker (1 vez)
1. Entre em dash.cloudflare.com → **Workers & Pages** → **Create** → **Create Worker** → nome `atlas-consultas` → **Deploy**.
2. Clique em **Edit code**, apague o conteúdo, cole o `worker.js` desta pasta e clique em **Deploy**.
3. Em **Settings → Variables and Secrets** → **Add** → tipo **Secret**:
   - Nome: `FIREBASE_SERVICE_ACCOUNT`
   - Valor: o conteúdo inteiro do `.json` do passo 1.
4. (Opcional) Adicione uma variável `ALLOWED_ORIGIN` com o endereço do seu site (ex.: `https://seuusuario.github.io`).
5. Copie o endereço do Worker (algo como `https://atlas-consultas.seunome.workers.dev`).

## 3. Ligar o site ao Worker
Abra `API/config.js` e troque `COLE_AQUI_O_ENDERECO_DO_WORKER` pelo endereço copiado. Suba para o GitHub.

## 4. Regras do Firestore
Publique o `firestore.rules` (Firebase Console → Firestore → **Regras** → colar → Publicar).

## 5. Configurar no painel
Painel → aba **API**: clique em "Preencher com DadosAPI", marque **Integração ativa**, **Salvar configuração**; depois cole o token em **Chave da API** e **Salvar chave**.

## Se algo der errado
- "O endereço do servidor de consultas ainda não foi configurado": falta o passo 3.
- "conta de serviço ... não configurada": falta o passo 2.3.
- "A chave da API ainda não foi cadastrada": falta o passo 5.
- "Faça login": o login expirou, saia e entre de novo.

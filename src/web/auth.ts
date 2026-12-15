import { createHmac, timingSafeEqual, createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";

const COOKIE_NAME = "rem_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

function authConfig(): { user: string; password: string; secret: string } | null {
  const password = process.env.REM_AUTH_PASSWORD;
  if (!password) return null;
  const user = process.env.REM_AUTH_USER || "admin";
  const secret = process.env.REM_AUTH_SECRET || createHash("sha256").update(`rem-auth:${user}:${password}`).digest("hex");
  return { user, password, secret };
}

export function isAuthEnabled(): boolean {
  return Boolean(process.env.REM_AUTH_PASSWORD);
}

export function verifyCredentials(user: string, password: string): boolean {
  const cfg = authConfig();
  if (!cfg) return true;
  // Always evaluate both comparisons to avoid timing leaks on username vs password.
  const userOk = safeEqual(user, cfg.user);
  const passOk = safeEqual(password, cfg.password);
  return userOk && passOk;
}

function sign(payload: string, secret: string): string {
  return createHmac("sha256", secret).update(payload).digest("base64url");
}

function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    out[k] = v;
  }
  return out;
}

export function createSessionCookie(isHttps: boolean): string {
  const cfg = authConfig();
  if (!cfg) return "";
  const exp = String(Date.now() + SESSION_TTL_MS);
  const sig = sign(exp, cfg.secret);
  const secure = isHttps ? "; Secure" : "";
  return `${COOKIE_NAME}=${exp}.${sig}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`;
}

export function clearSessionCookie(isHttps: boolean): string {
  const secure = isHttps ? "; Secure" : "";
  return `${COOKIE_NAME}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure}`;
}

export function isAuthenticated(req: IncomingMessage): boolean {
  const cfg = authConfig();
  if (!cfg) return true;
  const token = parseCookies(req.headers.cookie)[COOKIE_NAME];
  if (!token) return false;
  const dot = token.indexOf(".");
  if (dot <= 0) return false;
  const exp = token.slice(0, dot);
  const sig = token.slice(dot + 1);
  const expNum = Number(exp);
  if (!Number.isFinite(expNum) || expNum < Date.now()) return false;
  const expected = sign(exp, cfg.secret);
  return safeEqual(sig, expected);
}

export const LOGIN_PAGE = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>REM · Acesso Restrito</title>
  <style>
    :root { color-scheme: dark; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      font-family: ui-sans-serif, system-ui, -apple-system, Segoe UI, Roboto, sans-serif;
      background: #0b0d12;
      color: #e6eaf2;
      padding: 20px;
    }
    .card {
      width: 100%;
      max-width: 380px;
      background: #131722;
      border: 1px solid #242b3d;
      border-radius: 14px;
      padding: 28px;
      box-shadow: 0 20px 50px rgba(0, 0, 0, .45);
    }
    h1 { margin: 0 0 6px; font-size: 20px; font-weight: 650; }
    p { margin: 0 0 22px; font-size: 13px; color: #94a0b8; }
    label { display: block; font-size: 12px; color: #b5bfd4; margin-bottom: 6px; }
    input {
      width: 100%;
      padding: 10px 12px;
      margin-bottom: 14px;
      border-radius: 8px;
      border: 1px solid #2b3348;
      background: #0d1018;
      color: #e6eaf2;
      font-size: 14px;
      outline: none;
    }
    input:focus { border-color: #5b8cff; }
    button {
      width: 100%;
      padding: 11px;
      border: 0;
      border-radius: 8px;
      background: #4f7cff;
      color: #fff;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
    }
    button:hover { background: #3f6cf0; }
    button:disabled { opacity: .6; cursor: wait; }
    .err {
      display: none;
      margin-bottom: 14px;
      padding: 9px 11px;
      border-radius: 8px;
      background: rgba(239, 68, 68, .12);
      border: 1px solid rgba(239, 68, 68, .35);
      color: #fca5a5;
      font-size: 13px;
    }
    .err.show { display: block; }
  </style>
</head>
<body>
  <form class="card" id="loginForm">
    <h1>REM</h1>
    <p>Entre com suas credenciais para acessar o painel.</p>
    <div class="err" id="errMsg">Usuário ou senha inválidos.</div>
    <label for="user">Usuário</label>
    <input id="user" name="username" autocomplete="username" required autofocus />
    <label for="pass">Senha</label>
    <input id="pass" name="password" type="password" autocomplete="current-password" required />
    <button type="submit" id="submitBtn">Entrar</button>
  </form>
  <script>
    const form = document.getElementById("loginForm");
    const errMsg = document.getElementById("errMsg");
    const btn = document.getElementById("submitBtn");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      errMsg.classList.remove("show");
      btn.disabled = true;
      try {
        const res = await fetch("/api/login", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            username: document.getElementById("user").value,
            password: document.getElementById("pass").value
          })
        });
        if (res.ok) {
          location.href = "/";
          return;
        }
        errMsg.classList.add("show");
      } catch {
        errMsg.textContent = "Erro ao conectar com o servidor.";
        errMsg.classList.add("show");
      } finally {
        btn.disabled = false;
      }
    });
  </script>
</body>
</html>`;

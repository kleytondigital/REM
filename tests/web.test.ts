import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";

// RUNS_DIR is read when src/runs.ts loads, so point it at a scratch folder first.
const cache = mkdtempSync(join(tmpdir(), "rem-web-test-"));
process.env.REM_CACHE_DIR = cache;
process.env.REM_ALLOWED_HOSTS = "raiox.gargalozero.com.br";
const port = 40000 + Math.floor(Math.random() * 20000);
const NEW = "flowstack.example-202611200930";
const OLD = "flowstack.example-202610200800";

function get(path: string, host = `localhost:${port}`, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, any>; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, headers: { host, ...headers } }, res => {
      let body = "";
      res.on("data", d => (body += d));
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<{ status: number; headers: Record<string, any>; body: string }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify(body);
    const req = request(
      {
        host: "127.0.0.1",
        port,
        path,
        method: "POST",
        headers: { host: `localhost:${port}`, "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)), ...headers },
      },
      res => {
        let out = "";
        res.on("data", d => (out += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: out }));
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

beforeAll(async () => {
  const runs = join(cache, "runs");
  mkdirSync(runs, { recursive: true });
  const rich = JSON.parse(readFileSync("tests/fixtures/seo-rich.evidence.json", "utf8"));
  writeFileSync(join(runs, `${NEW}.json`), JSON.stringify(rich));
  writeFileSync(join(runs, `${NEW}.md`), "# How Flowstack gets customers\n\n**One-line verdict:** Integration pages at scale [E4].\n");
  writeFileSync(join(runs, `${NEW}.meta.json`), JSON.stringify({ engine: "claude-code" }));
  const old = { ...rich, generatedAt: "2026-10-20T08:00:00.000Z", evidence: rich.evidence.map((e: any) => (e.title.startsWith("Sitemap") ? { ...e, data: { ...e.data, totalUrls: 40100 } } : e)) };
  writeFileSync(join(runs, `${OLD}.json`), JSON.stringify(old));
  const cal = JSON.parse(readFileSync("examples/calai.app.evidence.json", "utf8"));
  writeFileSync(join(runs, "demo-calai.app.json"), JSON.stringify(cal));
  const { startWeb } = await import("../src/web/server.js");
  await startWeb(port);
});

describe("web server", () => {
  it("lists runs for one domain, newest first", async () => {
    const res = await get("/api/runs?domain=flowstack.example");
    expect(JSON.parse(res.body).map((r: any) => r.id)).toEqual([NEW, OLD]);
  });

  it("compares two runs of the same company", async () => {
    const res = await get(`/api/compare?a=${NEW}&b=${OLD}`);
    const data = JSON.parse(res.body);
    expect(data.older).toBe(OLD);
    expect(data.newer).toBe(NEW);
    expect(data.diff.metrics.find((m: any) => m.name === "Indexed URLs (sitemap)")).toMatchObject({ before: 40100, after: 48210, delta: 8110 });
  });

  it("refuses to compare different companies or unknown runs", async () => {
    expect((await get(`/api/compare?a=${NEW}&b=demo-calai.app`)).status).toBe(400);
    expect((await get(`/api/compare?a=${NEW}&b=nope`)).status).toBe(404);
  });

  it("downloads the single-file HTML report with the written narrative", async () => {
    const res = await get(`/api/runs/${NEW}/html`);
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toContain("text/html");
    expect(res.headers["content-disposition"]).toBe('attachment; filename="flowstack.example-2026-11-20.html"');
    expect(res.headers["content-security-policy"]).toContain("script-src 'sha256-");
    expect(res.body).toContain("<title>How Flowstack does marketing</title>");
    expect(res.body).toContain("Integration pages at scale");
    expect(res.body).toContain('href="#ev-E4"');
    // the fixture's XSS-ish sampled page title stays text
    expect(res.body).toContain("&lt;img src=x onerror=alert(&#39;seo&#39;)&gt;");
    expect(res.body).not.toContain("<img src=x");
  });

  it("404s an unknown run and rejects foreign hosts", async () => {
    expect((await get("/api/runs/nope/html")).status).toBe(404);
    expect((await get(`/api/runs/${NEW}/html`, "evil.example")).status).toBe(403);
    expect((await get("/api/status", "raiox.gargalozero.com.br")).status).toBe(200);
  });

  it("serves the app with the SEO and Compare views", async () => {
    const res = await get("/");
    expect(res.body).toContain('id="seoView"');
    expect(res.body).toContain('id="compareView"');
    expect(res.body).toContain('id="htmlBtn"');
  });

  it("enforces session auth when REM_AUTH_PASSWORD is set", async () => {
    process.env.REM_AUTH_USER = "kleyton";
    process.env.REM_AUTH_PASSWORD = "super-secret-password";
    try {
      expect((await get("/api/health")).status).toBe(200);
      expect((await get("/api/status")).status).toBe(401);
      expect((await get("/")).body).toContain("id=\"loginForm\"");

      const badLogin = await post("/api/login", { username: "kleyton", password: "wrong" });
      expect(badLogin.status).toBe(401);

      const goodLogin = await post("/api/login", { username: "kleyton", password: "super-secret-password" });
      expect(goodLogin.status).toBe(200);
      const setCookie = goodLogin.headers["set-cookie"]?.[0] as string;
      expect(setCookie).toContain("rem_session=");
      const cookie = setCookie.split(";")[0]!;

      expect((await get("/api/status", `localhost:${port}`, { cookie })).status).toBe(200);
      expect((await get("/", `localhost:${port}`, { cookie })).body).toContain('id="seoView"');
    } finally {
      delete process.env.REM_AUTH_USER;
      delete process.env.REM_AUTH_PASSWORD;
    }
  });
});

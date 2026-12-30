import crypto from "node:crypto";
import http from "node:http";

function base64Url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/**
 * Starts a strict 127.0.0.1 loopback PKCE OAuth flow against mod.daisy-logs.zip.
 */
export function startDesktopGoogleLogin({
  baseUrl = "https://mod.daisy-logs.zip",
  openExternal,
  fetchImpl = globalThis.fetch,
  timeoutMs = 180_000,
} = {}) {
  const origin = String(baseUrl || "https://mod.daisy-logs.zip").replace(/\/+$/, "");
  const codeVerifier = base64Url(crypto.randomBytes(32));
  const codeChallenge = base64Url(crypto.createHash("sha256").update(codeVerifier).digest());
  const state = base64Url(crypto.randomBytes(16));

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      server.close(() => fn(value));
    };

    const server = http.createServer(async (req, res) => {
      try {
        const reqUrl = new URL(req.url || "/", "http://127.0.0.1");
        if (reqUrl.pathname !== "/callback") {
          res.writeHead(404);
          res.end("Not found");
          return;
        }

        const returnedState = reqUrl.searchParams.get("state") || "";
        const code = reqUrl.searchParams.get("code") || "";

        if (!code || returnedState !== state) {
          res.writeHead(400, { "Content-Type": "text/html; charset=utf-8" });
          res.end("<h1>Sign-in failed</h1><p>Invalid state or missing code.</p>");
          finish(reject, new Error("Desktop login callback validation failed."));
          return;
        }

        const exRes = await fetchImpl(`${origin}/api/auth/desktop/exchange`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Daisy-Client": "mod-manager",
          },
          body: JSON.stringify({ code, codeVerifier }),
        });

        const data = await exRes.json().catch(() => ({}));
        if (!exRes.ok || !data?.token) {
          res.writeHead(401, { "Content-Type": "text/html; charset=utf-8" });
          res.end(`<h1>Sign-in failed</h1><p>${data?.error || "Exchange failed."}</p>`);
          finish(reject, new Error(data?.error || "Desktop auth token exchange failed."));
          return;
        }

        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(
          "<!doctype html><body style='font-family:monospace;background:#0f1117;color:#f3f4f6;text-align:center;padding:60px'><h1>Signed in to Daisy Mod Manager!</h1><p>You can close this tab and return to the app.</p></body>"
        );
        finish(resolve, {
          token: data.token,
          expiresAt: data.expiresAt,
          user: data.user,
        });
      } catch (err) {
        res.writeHead(500);
        res.end("Internal error");
        finish(reject, err instanceof Error ? err : new Error(String(err)));
      }
    });

    server.on("error", (err) => finish(reject, err));

    server.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      const redirectUri = `http://127.0.0.1:${port}/callback`;
      const startUrl = new URL("/auth/desktop/start", origin);
      startUrl.searchParams.set("redirect_uri", redirectUri);
      startUrl.searchParams.set("code_challenge", codeChallenge);
      startUrl.searchParams.set("state", state);

      timer = setTimeout(() => {
        finish(reject, new Error("Timed out waiting for Google sign-in."));
      }, timeoutMs);

      Promise.resolve(openExternal(startUrl.toString())).catch((err) => {
        finish(reject, err instanceof Error ? err : new Error(String(err)));
      });
    });
  });
}

/**
 * One-time Gmail OAuth consent.
 *
 *   npm run auth
 *
 * Opens (prints) the Google consent URL, runs a tiny loopback server to catch
 * the redirect, exchanges the code for tokens, and stores them (including the
 * refresh_token) in tokens/gmail-token.json. Run once per Gmail account.
 *
 * Prerequisite: in Google Cloud Console the OAuth client must list
 *   http://localhost:53682/oauth2callback
 * as an authorized redirect URI (set OAUTH_REDIRECT_PORT to change the port).
 */
import http from "node:http";
import { exec } from "node:child_process";
import {
  makeOAuthClient,
  saveTokens,
  GMAIL_SCOPES,
  REDIRECT_PORT,
} from "./google-auth.js";

function openInBrowser(url) {
  const cmd =
    process.platform === "darwin"
      ? `open "${url}"`
      : process.platform === "win32"
      ? `start "" "${url}"`
      : `xdg-open "${url}"`;
  exec(cmd, () => {});
}

async function main() {
  const client = makeOAuthClient();
  const authUrl = client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent", // force refresh_token issuance
    scope: GMAIL_SCOPES,
  });

  console.log("\nAuthorize this app by visiting:\n\n" + authUrl + "\n");
  openInBrowser(authUrl);

  const code = await new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const url = new URL(req.url, `http://localhost:${REDIRECT_PORT}`);
      if (url.pathname !== "/oauth2callback") {
        res.writeHead(404).end();
        return;
      }
      const err = url.searchParams.get("error");
      const code = url.searchParams.get("code");
      res.writeHead(200, { "Content-Type": "text/html" });
      res.end(
        `<h2>${err ? "Authorization failed" : "Authorized!"}</h2>` +
          `<p>You can close this tab and return to the terminal.</p>`
      );
      server.close();
      err ? reject(new Error(err)) : resolve(code);
    });
    server.listen(REDIRECT_PORT, () =>
      console.log(`Waiting for Google redirect on port ${REDIRECT_PORT}...`)
    );
  });

  const { tokens } = await client.getToken(code);
  saveTokens(tokens);
  console.log("\n✅ Tokens saved. Gmail OTP fetching is ready.\n");
  process.exit(0);
}

main().catch((e) => {
  console.error("Auth failed:", e.message);
  process.exit(1);
});

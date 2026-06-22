import fs from "node:fs";
import { google } from "googleapis";
import { config } from "./config.js";

export const GMAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"];

// Loopback redirect used by the one-time consent flow (src/gmail-auth.js).
export const REDIRECT_PORT = Number(process.env.OAUTH_REDIRECT_PORT || 53682);
export const REDIRECT_URI = `http://localhost:${REDIRECT_PORT}/oauth2callback`;

/**
 * Create an OAuth2 client. If a stored token exists it is loaded so the client
 * can mint access tokens from the refresh token automatically.
 */
export function makeOAuthClient() {
  const client = new google.auth.OAuth2(
    config.oauthClientId,
    config.oauthClientSecret,
    REDIRECT_URI
  );

  if (fs.existsSync(config.gmailTokenPath)) {
    const tokens = JSON.parse(fs.readFileSync(config.gmailTokenPath, "utf8"));
    client.setCredentials(tokens);
  }

  // Persist refreshed tokens so the refresh_token survives.
  client.on("tokens", (tokens) => {
    const existing = fs.existsSync(config.gmailTokenPath)
      ? JSON.parse(fs.readFileSync(config.gmailTokenPath, "utf8"))
      : {};
    saveTokens({ ...existing, ...tokens });
  });

  return client;
}

export function saveTokens(tokens) {
  fs.mkdirSync(config.tokensDir, { recursive: true });
  fs.writeFileSync(config.gmailTokenPath, JSON.stringify(tokens, null, 2));
}

export function hasStoredToken() {
  return fs.existsSync(config.gmailTokenPath);
}

import fs from "node:fs";
import path from "node:path";
import { config } from "./config.js";

/**
 * Persistent per-account browser sessions.
 *
 * Each account keeps its own reconnect endpoint so we can resume a warm,
 * already-authenticated Browserless browser instead of re-running the login
 * gauntlet (which is where booking.com's bot detection bites). Keyed by
 * username, since group logins span many Booking IDs.
 *
 * Stored as tokens/sessions/<username>.json:
 *   { username, browserWSEndpoint, savedAtSec }
 */
const sessionsDir = path.join(config.tokensDir, "sessions");

function sessionFile(username) {
  const safe = username.replace(/[^a-zA-Z0-9_.-]/g, "_");
  return path.join(sessionsDir, `${safe}.json`);
}

export function saveSession(username, browserWSEndpoint) {
  fs.mkdirSync(sessionsDir, { recursive: true });
  fs.writeFileSync(
    sessionFile(username),
    JSON.stringify(
      { username, browserWSEndpoint, savedAtSec: Math.floor(Date.now() / 1000) },
      null,
      2
    )
  );
}

/** @returns {{username:string,browserWSEndpoint:string,savedAtSec:number}|null} */
export function loadSession(username) {
  const file = sessionFile(username);
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

export function clearSession(username) {
  const file = sessionFile(username);
  if (fs.existsSync(file)) fs.rmSync(file);
}

import xlsx from "xlsx";
import { config } from "./config.js";

/**
 * An account row from the sheet.
 * @typedef {Object} Account
 * @property {string} bookingId  Property identifier ("Booking ID")
 * @property {string} username   "Booking User Name"
 * @property {string} password   "Password"
 * @property {boolean} isGroup    true when the same login covers >1 booking id
 */

/**
 * Load all rows from the spreadsheet. Columns: Booking ID, Booking User Name,
 * Password. Group logins reuse the same username across multiple Booking IDs;
 * single logins appear exactly once.
 *
 * @returns {Account[]}
 */
export function loadAccounts() {
  const wb = xlsx.readFile(config.spreadsheet);
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = xlsx.utils.sheet_to_json(ws, { defval: "" });

  const normalized = rows
    .map((r) => ({
      bookingId: String(r["Booking ID"] ?? "").trim().replace(/\.0$/, ""),
      username: String(r["Booking User Name"] ?? "").trim(),
      password: String(r["Password"] ?? "").trim(),
    }))
    .filter((r) => r.bookingId && r.username && r.password);

  // Count username occurrences to flag group logins.
  const usernameCounts = normalized.reduce((acc, r) => {
    acc[r.username] = (acc[r.username] || 0) + 1;
    return acc;
  }, {});

  return normalized.map((r) => ({
    ...r,
    isGroup: usernameCounts[r.username] > 1,
  }));
}

/**
 * Pick a random account row. For now selection is random per the spec; later
 * this becomes a queue/scheduler.
 *
 * @param {Account[]} [accounts]
 * @returns {Account}
 */
export function pickRandomAccount(accounts = loadAccounts()) {
  if (!accounts.length) throw new Error("No accounts found in spreadsheet");
  // Math.random is fine here — selection ordering is not security-sensitive.
  const idx = Math.floor(Math.random() * accounts.length);
  return accounts[idx];
}

import fs from "node:fs";
import xlsx from "xlsx";
import { config } from "./config.js";

// Column order for the vcc_output sheet.
const COLUMNS = [
  "hotelId",
  "reservationId",
  "success",
  "cardType",
  "cardNumber",
  "cvc",
  "expiration",
  "holder",
  "availableBalance",
  "amount",
  "chargeBefore",
  "cardholderName",
  "message",
  "fetchedAt",
];

function readExisting(file) {
  if (!fs.existsSync(file)) return [];
  try {
    const wb = xlsx.readFile(file);
    const ws = wb.Sheets[wb.SheetNames[0]];
    return xlsx.utils.sheet_to_json(ws, { defval: "" });
  } catch {
    return [];
  }
}

/**
 * Append/merge VCC rows into vcc_output.xlsx, de-duped by (hotelId,
 * reservationId) keeping the latest. Returns the output path.
 *
 * @param {Array<Object>} rows
 */
export function writeVccRows(rows) {
  const file = config.vccOutputPath;
  const existing = readExisting(file);

  const key = (r) => `${r.hotelId}::${r.reservationId}`;
  const merged = new Map();
  for (const r of existing) merged.set(key(r), r);
  for (const r of rows) merged.set(key(r), r);

  // Normalize every row to the fixed column set.
  const data = [...merged.values()].map((r) =>
    Object.fromEntries(COLUMNS.map((c) => [c, r[c] ?? ""]))
  );

  const ws = xlsx.utils.json_to_sheet(data, { header: COLUMNS });
  const wb = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(wb, ws, "vcc_output");
  xlsx.writeFile(wb, file);
  return file;
}

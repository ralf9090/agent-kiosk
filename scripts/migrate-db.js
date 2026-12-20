#!/usr/bin/env node
/**
 * Apply sql/001_hybrid_credits.sql to Neon PostgreSQL (DATABASE_URL).
 * Usage: DATABASE_URL="postgres://..." node scripts/migrate-db.js
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "@neondatabase/serverless";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const sqlPath = path.resolve(__dirname, "../sql/001_hybrid_credits.sql");

const databaseUrl = (process.env.DATABASE_URL || "").trim();
if (!databaseUrl) {
  console.error("ERROR: Set DATABASE_URL environment variable before running migration.");
  process.exit(1);
}

const sqlText = fs.readFileSync(sqlPath, "utf8");
const pool = new Pool({ connectionString: databaseUrl });

try {
  const client = await pool.connect();
  try {
    await client.query(sqlText);
    console.log("Migration applied successfully: sql/001_hybrid_credits.sql");
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}

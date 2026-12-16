import { readFile } from "node:fs/promises";

export async function ensureShopDeliverTables(pool) {
  const schemaUrl = new URL("../sql/shop-deliver.sql", import.meta.url);
  const sql = await readFile(schemaUrl, "utf8");
  await pool.query(sql);
}

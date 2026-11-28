import pg from "pg";
import fs from "fs";
import path from "path";

const { Client } = pg;
const client = new Client({ connectionString: process.env.DATABASE_URL });
await client.connect();

console.log("=== V1 QUERY 1: active_chunks ===");
const q1 = await client.query("SELECT COUNT(*) AS active_chunks FROM knowledge_chunks WHERE status = 'active'");
console.log(JSON.stringify(q1.rows));

console.log("=== V1 QUERY 2: active_docs ===");
const q2 = await client.query("SELECT COUNT(*) AS active_docs FROM knowledge_doc_versions WHERE status = 'active'");
console.log(JSON.stringify(q2.rows));

console.log("=== V1 QUERY 3: null_chunk_keys ===");
const q3 = await client.query("SELECT COUNT(*) AS null_chunk_keys FROM knowledge_chunks WHERE chunk_key IS NULL");
console.log(JSON.stringify(q3.rows));

console.log("=== V1 QUERY 4: by domain ===");
const q4 = await client.query("SELECT domain, COUNT(*) FROM knowledge_chunks WHERE status = 'active' GROUP BY domain ORDER BY domain");
console.log(JSON.stringify(q4.rows));

console.log("=== V1 QUERY 5: payments docs with ingested_at ===");
const q5 = await client.query("SELECT doc_id, domain, version, ingested_at FROM knowledge_doc_versions WHERE status='active' AND domain='payments' ORDER BY ingested_at, doc_id");
console.log(JSON.stringify(q5.rows));

console.log("=== V1 QUERY 6: ALL docs ingested_at ===");
const q6 = await client.query("SELECT doc_id, domain, version, ingested_at FROM knowledge_doc_versions WHERE status='active' ORDER BY ingested_at, domain, doc_id");
console.log(JSON.stringify(q6.rows));

await client.end();

#!/usr/bin/env node
// The provisioning ledger contract that supabase/module.json publishes
// (provisioningLedger), checked before anything executes its SQL.
//
//   ledger-contract.mjs check [module dir]   Checks it; prints it as JSON with
//                                            the file's sha256.
//   ledger-contract.mjs sql [module dir]     Checks it; prints the SQL, exactly
//                                            the text that was checked.
//
// The module dir (default: this repository's supabase/) is the directory that
// holds module.json; the contract's file is relative to it. Any problem exits
// 2 with a message and prints nothing else. Never connects to a database.
import { createHash } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = 1;
const TABLE = 'private.platform_migrations';
// Slash-separated names that each start with a letter, digit or underscore:
// no absolute path, no "." or ".." segment, no backslash, no URL.
const SAFE_PATH = /^[A-Za-z0-9_][A-Za-z0-9_.-]*(\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*\.sql$/;

function fail(message) {
  process.stderr.write(`ledger-contract: ${message}\n`);
  process.exit(2);
}

function readContract(moduleDir) {
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(join(moduleDir, 'module.json'), 'utf8'));
  } catch (e) {
    fail(`cannot read ${join(moduleDir, 'module.json')}: ${e.message}`);
  }
  const contract = manifest?.provisioningLedger;
  if (contract === null || typeof contract !== 'object') fail('module.json has no provisioningLedger contract');
  const { version, file, table } = contract;
  if (version !== VERSION) {
    fail(`unsupported provisioningLedger version ${JSON.stringify(version)}: this provisioner supports version ${VERSION}`);
  }
  if (table !== TABLE) fail(`provisioningLedger table is ${JSON.stringify(table)}, expected ${TABLE}`);
  if (typeof file !== 'string' || !SAFE_PATH.test(file)) {
    fail(`unsafe provisioningLedger file ${JSON.stringify(file)}: it must be a .sql path inside the module directory`);
  }
  return { version, file, table };
}

function readSql(moduleDir, file) {
  const path = join(realpathSync(moduleDir), file);
  let real;
  try {
    real = realpathSync(path);
  } catch {
    fail(`missing ledger file ${file} (provisioningLedger in module.json)`);
  }
  if (real !== path) fail(`ledger file ${file} is reached through a link: it must be a regular file inside the module directory`);
  if (!statSync(path).isFile()) fail(`ledger file ${file} is not a regular file`);
  return readFileSync(path);
}

// The statements without comments, strings and dollar-quoted bodies.
const bare = (sql) => sql.replace(
  /--[^\n]*|\/\*[\s\S]*?\*\/|\$([A-Za-z_][A-Za-z_0-9]*|)\$[\s\S]*?\$\1\$|'(?:''|[^'])*'|"(?:""|[^"])*"/g, ' ');

function checkSql(sql, file) {
  const text = bare(sql);
  if (!text.trim()) fail(`ledger file ${file} is empty`);
  if (text.includes('\\')) fail(`ledger file ${file} contains a psql meta-command`);
  if (/(?:^|;)\s*(?:begin|start\s+transaction|commit|end|rollback|abort|prepare\s+transaction|savepoint|release)\b/i.test(text)) {
    fail(`ledger file ${file} contains transaction control: its caller owns the transaction`);
  }
  const created = [...text.matchAll(/\bcreate\s+(?:\w+\s+)*?table\s+(if\s+not\s+exists\s+)?([\w.]+)/gi)];
  if (created.length !== 1 || !created[0][1] || created[0][2].toLowerCase() !== TABLE) {
    fail(`ledger file ${file} must create exactly ${TABLE}, with IF NOT EXISTS`);
  }
}

const [command, moduleDir = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'supabase'), ...rest] = process.argv.slice(2);
if (!['check', 'sql'].includes(command) || rest.length) fail('usage: ledger-contract.mjs check|sql [module dir]');
const contract = readContract(moduleDir);
const bytes = readSql(moduleDir, contract.file);
const sql = bytes.toString('utf8');
checkSql(sql, contract.file);
if (command === 'sql') process.stdout.write(sql);
else {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  process.stdout.write(JSON.stringify({ ...contract, sha256 }, null, 2) + '\n');
}

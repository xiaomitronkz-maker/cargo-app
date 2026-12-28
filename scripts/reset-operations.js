'use strict';

/**
 * Разовая очистка операций перед чистым стартом учёта.
 *
 * Удаляет: приходы и их строки, закупки, реализации, их строки и документы реализаций,
 * платежи и их распределение, все движения касс, старые изъятия,
 * записи импорта из Google Sheets, маркировки (с ключевыми словами)
 * и начальные остатки.
 *
 * Оставляет: клиентов, поставщиков, товары и правила продажи, тарифы и классы,
 * названия касс, ручные активы и обязательства, журнал операций.
 *
 * Без флагов скрипт только показывает, что будет удалено, и ничего не меняет:
 *   node scripts/reset-operations.js
 *
 * Удаление (одной транзакцией) требует имени базы и файла резервной копии:
 *   pg_dump "$DATABASE_URL" -Fc -f backup-before-reset.dump
 *   node scripts/reset-operations.js --execute --confirm-db=<имя базы> --backup=backup-before-reset.dump
 */

require('dotenv').config();

const fs = require('fs');
const { spawnSync } = require('child_process');
const { Pool } = require('pg');

const TABLES_TO_CLEAR = [
  'payment_allocations',
  'debt_payment_idempotency',
  'payments',
  'transactions',
  'withdrawals',
  'import_records',
  'sales',
  'sales_items',
  'sales_documents',
  'purchases',
  'receipt_items',
  'receipts',
  'markings',
  'opening_balances',
];

const TABLES_TO_KEEP = [
  'clients',
  'suppliers',
  'products',
  'product_rules',
  'tariffs',
  'accounts',
  'money_assets',
  'liabilities',
  'operation_logs',
  'operation_log_failures',
];

function parseArgs(argv) {
  const args = { execute: false, confirmDb: null, backup: null };
  for (const arg of argv) {
    if (arg === '--execute') args.execute = true;
    else if (arg.startsWith('--confirm-db=')) args.confirmDb = arg.slice('--confirm-db='.length);
    else if (arg.startsWith('--backup=')) args.backup = arg.slice('--backup='.length);
    else throw new Error(`Неизвестный параметр: ${arg}`);
  }
  return args;
}

async function tableExists(client, table) {
  const row = await client.query('SELECT to_regclass($1) AS name', [`public.${table}`]);
  return Boolean(row.rows[0]?.name);
}

async function countRows(client, tables) {
  const result = {};
  for (const table of tables) {
    if (!(await tableExists(client, table))) {
      result[table] = 'нет таблицы';
      continue;
    }
    const row = await client.query(`SELECT COUNT(*)::int AS count FROM ${table}`);
    result[table] = row.rows[0].count;
  }
  return result;
}

async function cashBalances(client) {
  const rows = await client.query(`
    SELECT a.id, a.name,
      COALESCE(SUM(CASE
        WHEN t.type IN ('income','owner_contribution','cash_adjustment_in') AND t.account_to_id=a.id THEN t.amount::numeric
        WHEN t.type IN ('expense','withdraw','owner_withdrawal','cash_adjustment_out') AND t.account_from_id=a.id THEN -t.amount::numeric
        WHEN t.type='transfer' AND t.account_to_id=a.id THEN t.amount::numeric
        WHEN t.type='transfer' AND t.account_from_id=a.id THEN -t.amount::numeric
        ELSE 0
      END),0)::numeric AS balance
    FROM accounts a
    LEFT JOIN transactions t ON t.account_to_id=a.id OR t.account_from_id=a.id
    GROUP BY a.id, a.name
    ORDER BY a.name
  `);
  return rows.rows.map((row) => `${row.name}: ${(+row.balance).toFixed(2)}`);
}

async function report(client, title) {
  console.log(`\n=== ${title} ===`);
  console.log('Будет очищено / очищено:');
  console.table(await countRows(client, TABLES_TO_CLEAR));
  console.log('Остаётся без изменений:');
  console.table(await countRows(client, TABLES_TO_KEEP));
  console.log('Остатки касс:', (await cashBalances(client)).join('; ') || 'касс нет');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL не задан');

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  });
  const client = await pool.connect();

  try {
    const dbName = (await client.query('SELECT current_database() AS name')).rows[0].name;
    console.log(`База: ${dbName}`);
    await report(client, 'Сейчас');

    if (!args.execute) {
      console.log('\nЭто проверка без изменений. Для удаления добавьте --execute --confirm-db=<имя базы> --backup=<файл копии>.');
      return;
    }
    if (args.confirmDb !== dbName) {
      throw new Error(`--confirm-db должен совпадать с именем базы (${dbName}). Ничего не удалено.`);
    }
    if (!args.backup || !fs.existsSync(args.backup) || fs.statSync(args.backup).size === 0) {
      throw new Error('Нужен непустой файл резервной копии в --backup. Ничего не удалено.');
    }
    // The backup must be a pg_dump archive (-Fc) that pg_restore can read, not just any file.
    const check = spawnSync('pg_restore', ['--list', args.backup], { encoding: 'utf8' });
    if (check.error || check.status !== 0) {
      throw new Error('Файл в --backup не читается как копия pg_dump (-Fc). Ничего не удалено.');
    }
    if (!/TABLE DATA public (clients|opening_balances|transactions)\b/.test(check.stdout || '')) {
      throw new Error('В файле копии нет данных таблиц Cargo App. Ничего не удалено.');
    }

    const existing = [];
    for (const table of TABLES_TO_CLEAR) {
      if (await tableExists(client, table)) existing.push(table);
    }

    await client.query('BEGIN');
    // Без CASCADE: если на эти таблицы ссылается что-то ещё, TRUNCATE остановится с ошибкой и ничего не удалит.
    await client.query(`TRUNCATE ${existing.join(', ')} RESTART IDENTITY`);
    await client.query(`
      INSERT INTO operation_logs(actor,action,entity_type,description,meta)
      VALUES('system','operations_reset','database','Очистка операций перед чистым стартом',$1::jsonb)
    `, [JSON.stringify({ tables: existing, backup: args.backup })]);
    await client.query('COMMIT');

    await report(client, 'После очистки');
    console.log('\nГотово.');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((error) => {
  console.error(`Ошибка: ${error.message}`);
  process.exitCode = 1;
});

const mysql = require('mysql2/promise');
const { WRAP_ID_RE, unusedWrapId } = require('./wrap-id');

const pool = mysql.createPool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  // The platform's managed MySQL uses caching_sha2_password, which mysql2 refuses
  // to complete over a plaintext connection. rejectUnauthorized: false still
  // encrypts the connection; it just skips CA-chain validation, since we don't
  // have the platform's CA bundle to validate against.
  ssl: { rejectUnauthorized: false },
});

async function initSchema() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      id INT AUTO_INCREMENT PRIMARY KEY,
      github_id VARCHAR(32) NOT NULL UNIQUE,
      login VARCHAR(255) NOT NULL,
      avatar_url VARCHAR(512),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
    )
  `);

  await pool.query(`
    CREATE TABLE IF NOT EXISTS wrapped_pages (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      gist_id VARCHAR(64) NOT NULL,
      slug CHAR(8) NOT NULL UNIQUE,
      kind VARCHAR(32) NOT NULL DEFAULT 'github',
      data JSON NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY user_gist (user_id, gist_id)
    )
  `);

  // Cross-kind metadata for wraps published by the skill (POST /api/wraps), served at
  // /w/<slug>. Kept separate from `wrapped_pages` (the dashboard-paste flow) so each kind
  // can own its own payload table without this one ever needing to change. Keyed on the
  // publisher's numeric GitHub account id, which survives renames; `slug` is the wrap's
  // random public ID (src/wrap-id.js), kept across republishes; `login` is the account's
  // current login (GitHub casing), shown in the homepage ticker and refreshed on publish.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wrap_profiles (
      id INT AUTO_INCREMENT PRIMARY KEY,
      kind VARCHAR(32) NOT NULL,
      github_id BIGINT UNSIGNED NOT NULL,
      login VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL,
      year INT NOT NULL,
      slug CHAR(8) NOT NULL UNIQUE,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY kind_github_year (kind, github_id, year),
      KEY login_account (login, github_id, updated_at),
      KEY updated_at (updated_at)
    )
  `);

  // 1:1 payload for wrap_profiles rows where kind = 'github'. A future kind gets its own
  // sibling table (e.g. spotify_wrap_data) rather than a column added here.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS github_wrap_data (
      wrap_profile_id INT PRIMARY KEY,
      data JSON NOT NULL,
      FOREIGN KEY (wrap_profile_id) REFERENCES wrap_profiles(id) ON DELETE CASCADE
    )
  `);

  // Gist-challenge proofs for the skill's publish and unpublish calls (see README
  // "Publishing and unpublishing from the skill"). Each challenge is issued for one action,
  // and the code it yields works only on that action's endpoint.
  // pending -> verified (code issued, owner recorded) -> used (published or unpublished).
  // Expiry columns are DATETIME, always written and compared with UTC_TIMESTAMP() in SQL,
  // so neither the app's clock, the session time zone nor TIMESTAMP auto-update rules can
  // move them. Expired rows are deleted opportunistically when new challenges are issued.
  // `attempts` counts verifies that reached the GitHub fetch; verify stops at a fixed cap.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wrap_challenges (
      challenge CHAR(64) PRIMARY KEY,
      action ENUM('publish', 'unpublish') NOT NULL,
      secret_hash CHAR(64) NOT NULL,
      status ENUM('pending', 'verified', 'used') NOT NULL DEFAULT 'pending',
      github_id BIGINT UNSIGNED NULL,
      login VARCHAR(255) NULL,
      code_hash CHAR(64) NULL UNIQUE,
      expires_at DATETIME NOT NULL,
      code_expires_at DATETIME NULL,
      attempts INT UNSIGNED NOT NULL DEFAULT 0,
      created_at DATETIME NOT NULL,
      KEY expires_at (expires_at)
    )
  `);

  await migrateSchema();
}

// CREATE TABLE IF NOT EXISTS doesn't touch tables that already exist, so bring older ones
// to the current shape here: tables from before wraps moved to random /w/<id> URLs have
// login-based wrapped_pages slugs and no wrap_profiles.slug, and tables from before themes
// were picked per view have a theme column. Every step checks first, so this is a no-op on
// a database that's already current.
async function migrateSchema() {
  // Every step is check-then-alter, so serialize migrations across processes starting at
  // once. GET_LOCK is per connection, so all of it runs on one connection.
  const conn = await pool.getConnection();
  try {
    const [[{ locked }]] = await conn.query("SELECT GET_LOCK('wr4pped_migrate', 60) AS locked");
    if (locked !== 1) throw new Error('Timed out waiting for the schema migration lock');
    try {
      await migrateWithConnection(conn);
    } finally {
      // Don't let a failed release (e.g. a dropped connection) hide the migration's own error;
      // the lock goes away with the connection anyway.
      await conn.query("SELECT RELEASE_LOCK('wr4pped_migrate')").catch(() => {});
    }
  } finally {
    conn.release();
  }
}

async function migrateWithConnection(conn) {
  const columnInfo = async (table, column) => {
    const [[row]] = await conn.query(
      `SELECT COLUMN_TYPE AS type, IS_NULLABLE AS nullable FROM information_schema.COLUMNS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?`,
      [table, column]
    );
    return row;
  };

  // Gives every row whose slug isn't a current-format ID a fresh one, keeping updated_at.
  const backfill = async (table) => {
    const [rows] = await conn.query(`SELECT id, slug FROM ${table}`);
    for (const row of rows) {
      if (typeof row.slug === 'string' && WRAP_ID_RE.test(row.slug)) continue;
      for (let attempt = 1; ; attempt++) {
        try {
          await conn.query(`UPDATE ${table} SET slug = ?, updated_at = updated_at WHERE id = ?`, [
            await unusedWrapId(conn),
            row.id,
          ]);
          break;
        } catch (err) {
          if (err && err.code === 'ER_DUP_ENTRY' && attempt < 5) continue;
          throw err;
        }
      }
    }
  };

  if (!(await columnInfo('wrap_profiles', 'slug'))) {
    await conn.query('ALTER TABLE wrap_profiles ADD COLUMN slug CHAR(8) NULL UNIQUE AFTER year');
  }
  // kind_login_year served the old /<login>/gh/<year> route. The recent-wraps feed looks
  // rows up by login and account instead (see /api/wraps/recent), so swap in that index.
  const hasIndex = async (name) => {
    const [[row]] = await conn.query(
      `SELECT 1 AS present FROM information_schema.STATISTICS
       WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'wrap_profiles' AND INDEX_NAME = ?
       LIMIT 1`,
      [name]
    );
    return Boolean(row);
  };
  if (await hasIndex('kind_login_year')) await conn.query('ALTER TABLE wrap_profiles DROP INDEX kind_login_year');
  if (!(await hasIndex('login_account'))) {
    await conn.query('ALTER TABLE wrap_profiles ADD KEY login_account (login, github_id, updated_at)');
  }

  for (const table of ['wrap_profiles', 'wrapped_pages']) {
    const info = await columnInfo(table, 'slug');
    if (info.type.toLowerCase() === 'char(8)' && info.nullable === 'NO') continue;
    await backfill(table);
    await conn.query(`ALTER TABLE ${table} MODIFY slug CHAR(8) NOT NULL`);
  }

  // Challenges were publish-only in publish_challenges; they now live in wrap_challenges
  // with an action. Its rows are short-lived (10 minutes), so dropping it only fails a
  // publish that is mid-flight during the deploy, which the skill retries from scratch.
  await conn.query('DROP TABLE IF EXISTS publish_challenges');

  // Wraps used to store a theme picked at publish time; pages now pick one on every view
  // (src/routes/public.js), so the column is gone.
  for (const table of ['wrap_profiles', 'wrapped_pages']) {
    if (await columnInfo(table, 'theme')) await conn.query(`ALTER TABLE ${table} DROP COLUMN theme`);
  }
}

module.exports = { pool, initSchema };

const mysql = require('mysql2/promise');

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
      slug VARCHAR(128) NOT NULL UNIQUE,
      kind VARCHAR(32) NOT NULL DEFAULT 'github',
      theme VARCHAR(32) NOT NULL,
      data JSON NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY user_gist (user_id, gist_id)
    )
  `);

  // Cross-kind routing/ticker metadata for the /<login>/<kindCode>/<year> publish flow
  // (skill-driven, via POST /api/wraps). Kept separate from `wrapped_pages` (the
  // slug-based, dashboard-paste flow) so each kind can own its own payload table without
  // this one ever needing to change. Keyed on the publisher's numeric GitHub account id,
  // which survives renames; `login` is the account's current login (GitHub casing), kept
  // for routing and refreshed on every publish. Its collation is explicitly case-insensitive
  // (GitHub logins are), so lookups by login use the index whatever the server default is.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wrap_profiles (
      id INT AUTO_INCREMENT PRIMARY KEY,
      kind VARCHAR(32) NOT NULL,
      github_id BIGINT UNSIGNED NOT NULL,
      login VARCHAR(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NOT NULL,
      year INT NOT NULL,
      theme VARCHAR(32) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY kind_github_year (kind, github_id, year),
      KEY kind_login_year (kind, login, year),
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

  // Gist-challenge proofs for POST /api/wraps (see README "Publishing from the skill").
  // pending -> verified (publish code issued, owner recorded) -> used (published).
  // Expiry columns are DATETIME, always written and compared with UTC_TIMESTAMP() in SQL,
  // so neither the app's clock, the session time zone nor TIMESTAMP auto-update rules can
  // move them. Expired rows are deleted opportunistically when new challenges are issued.
  // `attempts` counts verifies that reached the GitHub fetch; verify stops at a fixed cap.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS publish_challenges (
      challenge CHAR(64) PRIMARY KEY,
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
}

module.exports = { pool, initSchema };

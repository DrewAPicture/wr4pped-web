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
  // (skill-driven, via POST /api/wraps). Kept separate from `wrapped_pages` (the older
  // slug-based, dashboard-paste flow) so each kind can own its own payload table without
  // this one ever needing to change.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wrap_profiles (
      id INT AUTO_INCREMENT PRIMARY KEY,
      user_id INT NOT NULL,
      kind VARCHAR(32) NOT NULL,
      login VARCHAR(255) NOT NULL,
      year INT NOT NULL,
      gist_id VARCHAR(64) NOT NULL,
      theme VARCHAR(32) NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY kind_login_year (kind, login, year)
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

  // Short-lived device codes for the CLI-facing device-code auth flow (POST /api/auth/device/*),
  // parallel to the browser-redirect /auth/github flow used by the dashboard.
  await pool.query(`
    CREATE TABLE IF NOT EXISTS device_codes (
      device_code VARCHAR(64) PRIMARY KEY,
      user_code VARCHAR(16) NOT NULL UNIQUE,
      status ENUM('pending', 'approved', 'denied', 'expired') NOT NULL DEFAULT 'pending',
      user_id INT NULL,
      expires_at TIMESTAMP NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )
  `);
}

module.exports = { pool, initSchema };

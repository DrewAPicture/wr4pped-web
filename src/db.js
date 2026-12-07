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
}

module.exports = { pool, initSchema };

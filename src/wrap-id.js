const crypto = require('crypto');

// Every published wrap is served at /w/<id>, an 8-character random ID, so the URL never
// carries the publisher's GitHub login. The alphabet is lowercase digits and consonants
// only: no 0/o, 1/l/i look-alikes, and no vowels, so IDs can't spell words. 28^8 is about
// 3.8e11 IDs, so collisions are rare; when one happens the insert hits a unique key and
// the caller retries with a fresh ID.
const ALPHABET = '23456789bcdfghjkmnpqrstvwxyz';
const LENGTH = 8;
const WRAP_ID_RE = new RegExp(`^[${ALPHABET}]{${LENGTH}}$`);

function newWrapId() {
  let id = '';
  for (let i = 0; i < LENGTH; i++) id += ALPHABET[crypto.randomInt(ALPHABET.length)];
  return id;
}

// Both wrap tables share the /w/<id> namespace, but each only has a unique key on its own
// column. Returns an ID that neither table holds yet. The insert's unique key catches a race
// within one table (the caller retries on ER_DUP_ENTRY); two concurrent inserts into
// different tables drawing the same ID is left to the odds (about 1 in 3.8e11).
async function unusedWrapId(db) {
  for (let attempt = 0; attempt < 5; attempt++) {
    const id = newWrapId();
    const [rows] = await db.query(
      `SELECT 1 FROM wrap_profiles WHERE slug = ?
       UNION ALL
       SELECT 1 FROM wrapped_pages WHERE slug = ?
       LIMIT 1`,
      [id, id]
    );
    if (rows.length === 0) return id;
  }
  throw new Error('Could not find an unused wrap ID');
}

module.exports = { WRAP_ID_RE, newWrapId, unusedWrapId };

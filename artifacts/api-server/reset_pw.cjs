const bcrypt = require("bcryptjs");
const { Client } = require("/home/runner/workspace/lib/db/node_modules/pg");

const creds = [
  ["admin", "admin123"], ["dr.sharma", "doctor123"],
  ["reception.raj", "reception123"], ["lab.anita", "lab123"],
  ["store.mohan", "store123"], ["pharma.vikram", "pharma123"],
  ["nurse.priya", "nurse123"], ["acc.deepa", "acc123"],
];

(async () => {
  for (const [label, url] of [["DEV", process.env.DATABASE_URL], ["PROD", process.env.PROD_DATABASE_URL]]) {
    const c = new Client({ connectionString: url });
    await c.connect();
    console.log(`\n=== ${label} ===`);
    for (const [u, p] of creds) {
      const h = await bcrypt.hash(p, 10);
      const r = await c.query(
        "UPDATE auth_users SET password_hash=$1, updated_at=NOW(), is_active=true, failed_login_attempts=0, locked_until=NULL WHERE username=$2 RETURNING username",
        [h, u]
      );
      console.log(r.rows[0] ? `  ok ${u} -> ${p}` : `  MISS ${u}`);
    }
    await c.end();
  }
})().catch(e => { console.error(e); process.exit(1); });

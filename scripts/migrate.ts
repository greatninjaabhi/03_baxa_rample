import { getDb, migrate } from "../src/lib/server/db";

const db = await getDb();
const ran = await migrate(db);
console.log(ran.length ? `Applied: ${ran.join(", ")}` : "Database is up to date.");
await db.close();

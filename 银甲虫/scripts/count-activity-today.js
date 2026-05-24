const db = require('../src/db');

const now = new Date();
const dayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
console.log(db.countActivitySince(dayStart));

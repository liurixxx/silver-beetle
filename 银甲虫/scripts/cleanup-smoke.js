const db = require('../src/db');

db.openDb();
db.deleteSamplesByApp('SmokeTest');
db.deleteFileEventsByName('smoke.txt');
db.deleteFileEventsByName('daily-agent-v03-test.txt');
db.deleteCorruptWindowTitleSamples();
console.log('Removed smoke-test and corrupt-title rows.');

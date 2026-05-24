const { app } = require('electron');

app.whenReady().then(() => {
  try {
    const sqlite = require('node:sqlite');
    console.log(`sqlite ok: ${Object.keys(sqlite).join(',')}`);
    app.exit(0);
  } catch (error) {
    console.error(error.message);
    app.exit(2);
  }
});

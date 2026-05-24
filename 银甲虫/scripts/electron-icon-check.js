const { app, nativeImage } = require('electron');
const path = require('node:path');

app.whenReady().then(() => {
  const icon = nativeImage.createFromPath(path.join(__dirname, '..', 'assets', 'daily-agent.png'));
  if (icon.isEmpty()) {
    console.error('icon empty');
    app.exit(1);
    return;
  }
  const size = icon.getSize();
  console.log(`icon ok: ${size.width}x${size.height}`);
  app.exit(0);
});

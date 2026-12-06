// Clean build artifacts safely across platforms
const fs = require('fs');
const path = require('path');

const targets = process.argv.slice(2);
const dirs = targets.length > 0 ? targets : ['out'];

for (const dir of dirs) {
  const fullPath = path.resolve(__dirname, '..', dir);
  if (fs.existsSync(fullPath)) {
    fs.rmSync(fullPath, { recursive: true, force: true });
  }
}

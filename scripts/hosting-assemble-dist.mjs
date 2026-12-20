/**
 * Hosting worker expects a root dist/ after npm run build.
 * The SDK workspace emits a dist folder in each package, so assemble a publish tree here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'dist');
const coreDist = path.join(root, 'packages', 'core', 'dist');

if (!fs.existsSync(coreDist)) {
  console.error('hosting-assemble-dist: packages/core/dist is missing');
  process.exit(1);
}

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist, { recursive: true });
fs.cpSync(coreDist, path.join(dist, 'core'), { recursive: true });

const versionFile = path.join(root, 'packages', 'core', 'src', 'generated', 'agentstack-core-version.ts');
let version = 'unknown';
if (fs.existsSync(versionFile)) {
  const raw = fs.readFileSync(versionFile, 'utf8');
  const match = raw.match(/AGENTSTACK_CORE_VERSION = '([^']+)'/);
  if (match) version = match[1];
}

fs.writeFileSync(
  path.join(dist, 'index.html'),
  `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>AgentStack SDK</title>
  </head>
  <body>
    <h1>AgentStack SDK</h1>
    <p>Library build ${version}. Runtime packages live under <code>/core/</code>.</p>
  </body>
</html>
`,
);
console.log('hosting-assemble-dist: wrote', dist);

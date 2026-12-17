// Bundles each Lambda function into one file: dist/<name>/index.mjs
// Small uploads, fast cold starts, and no node_modules shipped to AWS.
import { build } from 'esbuild';
import { rm } from 'node:fs/promises';

const functions = {
  bot: 'src/bot.mjs',
  'frost-check': 'src/frost-check.mjs',
  agent: 'src/agent.mjs',
};

await rm('dist', { recursive: true, force: true });
for (const [name, entry] of Object.entries(functions)) {
  const result = await build({
    entryPoints: [entry],
    outfile: `dist/${name}/index.mjs`,
    bundle: true,
    platform: 'node',
    target: 'node22',
    format: 'esm',
    minify: true,
    legalComments: 'none',
    metafile: true,
    logLevel: 'warning',
    // Some dependencies still use require(); this makes it available inside an ES module.
    banner: { js: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);" },
  });
  const bytes = Object.values(result.metafile.outputs).reduce((n, o) => n + o.bytes, 0);
  console.log(`built dist/${name}/index.mjs  ${(bytes / 1024 / 1024).toFixed(2)} MB`);
}

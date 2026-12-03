const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const esbuild = require('esbuild');

const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');
const bundlePath = path.join(distDir, 'bundle.cjs');
const seaConfigPath = path.join(distDir, 'sea-config.json');
const blobPath = path.join(distDir, 'sea-prep.blob');
const binPath = path.join(distDir, process.platform === 'win32' ? 'syncplay.exe' : 'syncplay');

async function build() {
  fs.mkdirSync(distDir, { recursive: true });

  console.log('1/4 Bundling server and dependencies with esbuild...');
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'server.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node24',
    outfile: bundlePath,
    external: ['node:sea'],
    logLevel: 'info',
  });

  console.log('2/4 Generating Node.js SEA blob...');
  const seaConfig = {
    main: bundlePath,
    output: blobPath,
    disableExperimentalSEAWarning: true,
    assets: {
      'public/index.html': path.join(rootDir, 'public/index.html'),
      'public/css/style.css': path.join(rootDir, 'public/css/style.css'),
      'public/js/app.js': path.join(rootDir, 'public/js/app.js'),
      'public/js/hasher.js': path.join(rootDir, 'public/js/hasher.js'),
      'public/js/sync-client.js': path.join(rootDir, 'public/js/sync-client.js'),
    },
  };
  fs.writeFileSync(seaConfigPath, JSON.stringify(seaConfig, null, 2), 'utf8');

  const nodeBin = process.env.SEA_NODE_BIN || process.execPath;
  execFileSync(nodeBin, ['--experimental-sea-config', seaConfigPath], {
    cwd: rootDir,
    stdio: 'inherit',
  });

  console.log('3/4 Creating portable binary...');
  fs.copyFileSync(nodeBin, binPath);
  fs.chmodSync(binPath, 0o755);

  const postjectCli = require.resolve('postject/dist/cli.js');
  const postjectArgs = [
    postjectCli,
    binPath,
    'NODE_SEA_BLOB',
    blobPath,
    '--sentinel-fuse',
    'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  ];
  if (process.platform === 'darwin') {
    postjectArgs.push('--macho-segment-name', 'NODE_SEA');
  }
  execFileSync(nodeBin, postjectArgs, {
    cwd: rootDir,
    stdio: 'inherit',
  });

  console.log('4/4 Copying config.toml and cleaning temporary build files...');
  fs.copyFileSync(path.join(rootDir, 'config.toml'), path.join(distDir, 'config.toml'));
  fs.unlinkSync(bundlePath);
  fs.unlinkSync(seaConfigPath);
  fs.unlinkSync(blobPath);

  console.log(`\nBuild complete!`);
  console.log(`  Executable: ${binPath}`);
  console.log(`  Config:     ${path.join(distDir, 'config.toml')}`);
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});

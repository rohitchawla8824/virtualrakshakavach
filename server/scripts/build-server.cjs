const { execFileSync } = require('node:child_process');
function run(script) {
  execFileSync(process.execPath, [process.env.npm_execpath, 'run', script], { stdio: 'inherit' });
}
if (process.env.RENDER === 'true' && process.env.SERVE_CLIENT !== 'false') {
  run('build:client');
}
run('compile:server');

const { spawnSync } = require('child_process');
const path = require('path');

describe('ai semantic views', () => {
  test('match the CRM dashboard definitions on the local database', () => {
    const env = { ...process.env };
    delete env.DATABASE_URL;
    const result = spawnSync(process.execPath, ['scripts/check-ai-views.js'], {
      cwd: path.join(__dirname, '..'),
      env,
      encoding: 'utf8',
      timeout: 60000,
    });
    if (result.status !== 0) {
      throw new Error(result.stdout + '\n' + result.stderr);
    }
    expect(result.stdout).toMatch(/phase 2 parity passed/);
  }, 60000);
});

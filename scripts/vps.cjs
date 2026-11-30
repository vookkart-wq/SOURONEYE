// SOURONEYE V2 VPS Management CLI — strictly targets /var/www/souroneye (never touches V1 /var/www/hireradar)
const { Client } = require('ssh2');
const fs = require('fs');
const path = require('path');

const envPath = path.join(__dirname, '..', '.env');
const envText = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf-8') : '';
const env = Object.fromEntries(
  envText
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#') && l.includes('='))
    .map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()])
);

const { VPS_HOST, VPS_SSH_USER, VPS_SSH_PASSWORD } = env;
if (!VPS_HOST || !VPS_SSH_USER) {
  console.error('Missing VPS_HOST or VPS_SSH_USER in .env');
  process.exit(1);
}

const defaultKeyPath = path.join(process.env.USERPROFILE || process.env.HOME || '', '.ssh', 'hireradar_deploy');
const keyPath = env.VPS_SSH_KEY_PATH || (fs.existsSync(defaultKeyPath) ? defaultKeyPath : null);

const connectConfig = {
  host: VPS_HOST,
  port: parseInt(env.VPS_SSH_PORT || '22', 10),
  username: VPS_SSH_USER
};

if (keyPath && fs.existsSync(keyPath)) {
  connectConfig.privateKey = fs.readFileSync(keyPath);
} else if (VPS_SSH_PASSWORD) {
  connectConfig.password = VPS_SSH_PASSWORD;
} else {
  console.error('No SSH key or password available.');
  process.exit(1);
}

const [, , action, ...rest] = process.argv;
const conn = new Client();

conn.on('ready', () => {
  if (action === 'push-env') {
    const localLines = fs.readFileSync(envPath, 'utf-8').replace(/\r\n/g, '\n').split('\n');
    const sanitizedEnv = localLines.filter((line) => !line.trim().startsWith('VPS_')).join('\n');

    conn.sftp((err, sftp) => {
      if (err) throw err;
      const ws = sftp.createWriteStream('/var/www/souroneye/.env');
      ws.on('error', (e) => {
        console.error('SFTP error:', e.message);
        conn.end();
        process.exit(1);
      });
      ws.end(sanitizedEnv, () => {
        sftp.chmod('/var/www/souroneye/.env', 0o600, () => {
          console.log('Uploaded sanitized .env to /var/www/souroneye/.env (mode 0600)');
          setTimeout(() => conn.end(), 300);
        });
      });
    });
    return;
  }

  if (action === 'exec') {
    const cmd = rest.join(' ');
    conn.exec(cmd, (err, stream) => {
      if (err) throw err;
      stream.on('close', (code) => {
        console.log(`\n[exit code: ${code}]`);
        conn.end();
      });
      stream.on('data', (d) => process.stdout.write(d));
      stream.stderr.on('data', (d) => process.stderr.write(d));
    });
    return;
  }

  console.error('Usage: node scripts/vps.cjs <push-env|exec>');
  conn.end();
  process.exit(1);
});

conn.on('error', (err) => {
  console.error('SSH error:', err.message);
  process.exit(1);
});

conn.connect(connectConfig);

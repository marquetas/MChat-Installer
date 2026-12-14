import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

function readFileIfExists(filePath) {
  if (!filePath) return null;
  try {
    return fs.readFileSync(filePath);
  } catch {
    return null;
  }
}

function isPrivateIPv4(address) {
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(address)) return false;
  const [a, b] = address.split('.').map(Number);
  if (a === 10) return true;
  if (a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

function detectHostnames() {
  const names = new Set(['localhost', '127.0.0.1']);
  try {
    const nets = os.networkInterfaces();
    for (const iface of Object.values(nets)) {
      for (const entry of iface || []) {
        if (entry.family === 'IPv4' && !entry.internal && isPrivateIPv4(entry.address)) {
          names.add(entry.address);
        }
      }
    }
  } catch {
    // ignore
  }
  const host = os.hostname();
  if (host) names.add(host);
  return [...names];
}

function buildOpenSslConfig(hostnames) {
  const lines = [
    '[req]',
    'default_bits = 2048',
    'prompt = no',
    'default_md = sha256',
    'distinguished_name = dn',
    'x509_extensions = v3_req',
    '',
    '[dn]',
    'CN = localhost',
    '',
    '[v3_req]',
    'subjectAltName = @alt_names',
    '',
    '[alt_names]'
  ];

  let dnsIndex = 1;
  let ipIndex = 1;
  for (const name of hostnames) {
    if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) {
      lines.push(`IP.${ipIndex} = ${name}`);
      ipIndex += 1;
    } else {
      lines.push(`DNS.${dnsIndex} = ${name}`);
      dnsIndex += 1;
    }
  }
  return lines.join('\n');
}

function generateSelfSignedTls(certPath, keyPath) {
  const openssl = spawnSync('openssl', ['version'], { encoding: 'utf8' });
  if (openssl.status !== 0) return false;

  const certDir = path.dirname(certPath);
  fs.mkdirSync(certDir, { recursive: true });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'marblockchat-tls-'));
  const configPath = path.join(tempDir, 'openssl.cnf');
  const config = buildOpenSslConfig(detectHostnames());
  fs.writeFileSync(configPath, config);

  const result = spawnSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '825',
      '-config',
      configPath,
      '-extensions',
      'v3_req'
    ],
    { stdio: 'pipe', encoding: 'utf8' }
  );

  try {
    fs.rmSync(tempDir, { recursive: true, force: true });
  } catch {
    // ignore
  }

  return result.status === 0;
}

export function ensureTlsOptions() {
  const explicitKey = process.env.HTTPS_KEY_PATH || '';
  const explicitCert = process.env.HTTPS_CERT_PATH || '';
  const explicitCa = process.env.HTTPS_CA_PATH || '';

  const key = readFileIfExists(explicitKey);
  const cert = readFileIfExists(explicitCert);
  const ca = readFileIfExists(explicitCa);
  if (key && cert) return { key, cert, ca: ca || undefined };

  const defaultDir = path.resolve(process.env.HTTPS_DIR || './certs');
  const defaultKeyPath = explicitKey || path.join(defaultDir, 'marblockchat.key');
  const defaultCertPath = explicitCert || path.join(defaultDir, 'marblockchat.crt');

  const defaultKey = readFileIfExists(defaultKeyPath);
  const defaultCert = readFileIfExists(defaultCertPath);
  if (defaultKey && defaultCert) {
    return { key: defaultKey, cert: defaultCert, ca: explicitCa ? readFileIfExists(explicitCa) || undefined : undefined };
  }

  const generated = generateSelfSignedTls(defaultCertPath, defaultKeyPath);
  if (!generated) return null;

  return {
    key: readFileIfExists(defaultKeyPath),
    cert: readFileIfExists(defaultCertPath),
    ca: explicitCa ? readFileIfExists(explicitCa) || undefined : undefined
  };
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const opts = ensureTlsOptions();
  if (opts?.key && opts?.cert) {
    console.log('TLS material ready.');
    process.exit(0);
  }
  console.error('Unable to prepare TLS material. Install openssl or provide HTTPS_KEY_PATH / HTTPS_CERT_PATH.');
  process.exit(1);
}

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import { format as formatConsole } from 'node:util';
import { app } from './app.js';
import { attachSocket } from './socket/index.js';
import { LOG_DIR, PORT, UPLOAD_DIR, RESEND_API_KEY, EMAIL_FROM } from './config.js';
import { ensureTlsOptions } from './utils/tls.js';
import { serverLogger } from './utils/logger.js';
import './db.js';

const originalConsole = {
  log: console.log.bind(console),
  info: console.info.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
  debug: typeof console.debug === 'function' ? console.debug.bind(console) : console.log.bind(console)
};

function patchConsoleToFileLogger() {
  const methods = {
    log: 'info',
    info: 'info',
    warn: 'warn',
    error: 'error',
    debug: 'info'
  };

  for (const [consoleMethod, loggerMethod] of Object.entries(methods)) {
    console[consoleMethod] = (...args) => {
      const message = formatConsole(...args);
      try {
        serverLogger[loggerMethod](message, { kind: `console-${consoleMethod}` });
      } catch {
        // best effort only
      }
      originalConsole[consoleMethod](...args);
    };
  }
}

patchConsoleToFileLogger();

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(LOG_DIR, { recursive: true });

const tlsOptions = ensureTlsOptions();
const useHttps = Boolean(tlsOptions);
const server = useHttps ? https.createServer(tlsOptions, app) : http.createServer(app);
attachSocket(server);

process.on('uncaughtException', err => {
  serverLogger.error(err, { kind: 'uncaught-exception' });
  console.error(err);
});

process.on('unhandledRejection', reason => {
  serverLogger.error(reason instanceof Error ? reason : new Error(String(reason)), { kind: 'unhandled-rejection' });
  console.error(reason);
});

server.listen(PORT, '0.0.0.0', () => {
  const scheme = useHttps ? 'https' : 'http';
  console.log(`MarblockChat running on ${scheme}://0.0.0.0:${PORT}`);
  serverLogger.info('server started', {
    scheme,
    port: PORT,
    https: useHttps,
    envFile: fs.existsSync(path.resolve('.env')),
    resendConfigured: Boolean(RESEND_API_KEY),
    emailFrom: EMAIL_FROM,
  });
  if (!fs.existsSync(path.resolve('.env'))) {
    serverLogger.warn('dotenv file missing', { path: path.resolve('.env') });
  }
  if (!RESEND_API_KEY) {
    serverLogger.warn('resend api key missing from environment', { expectedVar: 'RESEND_API_KEY' });
  }
  if (!useHttps) {
    console.log('HTTPS is disabled. Set HTTPS_KEY_PATH and HTTPS_CERT_PATH or let the built-in generator create local certs.');
  }
});

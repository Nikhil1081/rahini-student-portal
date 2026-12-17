// Isolated test mail server for load tests: accepts and discards every message,
// counting them, so no real email is ever sent during a test.
import { createRequire } from 'node:module';
const require = createRequire(new URL('../backend/package.json', import.meta.url));
const { SMTPServer } = require('smtp-server');
let n = 0;
const s = new SMTPServer({ authOptional: true, disabledCommands: ['STARTTLS'], logger: false,
  onData(stream, session, cb) { stream.on('data', () => {}); stream.on('end', () => { n += 1; cb(); }); } });
s.listen(Number(process.env.SINK_PORT || 2525), '127.0.0.1', () => console.log('SMTP sink listening'));
setInterval(() => console.log(`messages received: ${n}`), 10000);

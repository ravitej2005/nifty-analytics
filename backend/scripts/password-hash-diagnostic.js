'use strict';

const { passwordHashDiagnostic } = require('../src/auth');
const diagnostic = passwordHashDiagnostic(process.env.NIFTY_APP_PASSWORD_HASH);
const result = { configured: diagnostic.configured, valid: diagnostic.valid, reason: diagnostic.reason };
console.log(JSON.stringify(result));
process.exitCode = diagnostic.valid ? 0 : 1;

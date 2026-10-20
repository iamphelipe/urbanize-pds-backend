const fs = require('node:fs');
const crypto = require('node:crypto');
if (fs.existsSync('.env')) throw new Error('O arquivo .env já existe; revise-o manualmente.');
let text = fs.readFileSync('.env.example', 'utf8');
text = text.replaceAll('CHANGE_ME_GENERATE_WITH_PDS_SETUP_SCRIPT', () => crypto.randomBytes(32).toString('hex'));
text = text.replace(/^SEED_ADMIN_PASSWORD=.*$/m, 'SEED_ADMIN_PASSWORD=Pds!' + crypto.randomBytes(18).toString('hex'));
fs.writeFileSync('.env', text, { mode: 0o600, flag: 'wx' });
console.log('.env local criado. A senha do administrador está em SEED_ADMIN_PASSWORD.');

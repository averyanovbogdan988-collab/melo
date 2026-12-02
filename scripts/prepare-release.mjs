// Готовит сборку к выпуску (запускается в GitHub Actions):
// версия, открытый ключ проверки обновлений и адрес обновлений вашего репозитория.
import fs from 'node:fs';

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

const version = (process.env.VERSION || '').trim().replace(/^v/, '');
if (!/^\d+\.\d+\.\d+$/.test(version)) fail('Версия должна быть вида 1.2.3');

const repo = (process.env.REPO || '').trim();
if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) fail('Не удалось узнать имя репозитория');

const confPath = 'src-tauri/tauri.conf.json';
const conf = JSON.parse(fs.readFileSync(confPath, 'utf8'));

// Открытый ключ уже лежит в tauri.conf.json. Переменная UPDATER_PUBKEY нужна,
// только если сделан свой новый ключ и не хочется править файл.
const pubkey = (process.env.PUBKEY || '').trim() || String(conf.plugins.updater.pubkey || '').trim();
const decoded = Buffer.from(pubkey, 'base64').toString('utf8');
if (!decoded.startsWith('untrusted comment:')) {
  fail('Нет открытого ключа обновлений: plugins.updater.pubkey в tauri.conf.json (содержимое файла .key.pub)');
}

conf.version = version;
conf.plugins.updater.pubkey = pubkey;
conf.plugins.updater.endpoints = [`https://github.com/${repo}/releases/latest/download/latest.json`];
fs.writeFileSync(confPath, JSON.stringify(conf, null, 2) + '\n');

const cargoPath = 'src-tauri/Cargo.toml';
const cargo = fs.readFileSync(cargoPath, 'utf8').replace(/^version = ".*"$/m, `version = "${version}"`);
fs.writeFileSync(cargoPath, cargo);

console.log(`Melo ${version}: обновления из ${repo}`);

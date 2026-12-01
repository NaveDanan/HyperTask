import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';

function address(role, fallback = '') {
  const value = process.env[`HYPERCLOUD_${role}_ADDRESS`] ?? fallback;
  if (value && !/^[a-zA-Z0-9][a-zA-Z0-9.-]*:[1-9][0-9]{0,4}$/.test(value)) {
    throw new Error(`Invalid HYPERCLOUD_${role}_ADDRESS`);
  }
  return value;
}

const admin = address('ADMIN');
const web = address('WEB');
const server = address('SERVER', 'server:8081');
const maxBody = process.env.HYPERCLOUD_PROXY_MAX_BODY_SIZE ?? '2g';
if (!/^[0-9]+[kKmMgG]?$/.test(maxBody)) throw new Error('Invalid HYPERCLOUD_PROXY_MAX_BODY_SIZE');

const settings = {
  SYNC: address('SYNC', 'cloud:8000'),
  AUTH: address('AUTH', 'gotrue:9999'),
  STORAGE: address('STORAGE', 'storage:9000'),
  SERVER_UPSTREAM: server ? `upstream hypercloud_server { server ${server}; }` : '',
  ADMIN_UPSTREAM: admin ? `upstream hyper_admin { server ${admin}; }` : '',
  WEB_UPSTREAM: web ? `upstream hyper_web { server ${web}; }` : '',
  SERVER_ROUTE: server ? readFileSync(new URL('./server.conf', import.meta.url), 'utf8') : '',
  ADMIN_ROUTE: admin ? 'location /console { proxy_pass http://hyper_admin; }' : '',
  WEB_ROUTE: web ? 'location /app { rewrite ^/app/?(.*)$ /$1 break; proxy_pass http://hyper_web; }' : '',
  MAX_BODY_SIZE: maxBody,
};

const directory = '/tmp/hypercloud-nginx';
mkdirSync(directory, { recursive: true, mode: 0o700 });
const template = readFileSync(new URL('./nginx.conf', import.meta.url), 'utf8');
writeFileSync(directory + '/nginx.conf', template.replace(/@@([A-Z_]+)@@/g, (_, key) => {
  if (!Object.hasOwn(settings, key)) throw new Error('Unknown nginx setting ' + key);
  return settings[key];
}), { mode: 0o600 });

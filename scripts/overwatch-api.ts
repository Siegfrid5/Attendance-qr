// Generate the wire contract from the same Zod schemas used by validation and response fixtures.
import { publicApiDescription, publicApiRequestDescription } from '../core/lib/validate.ts';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Route = readonly [method: string, path: string, response: string, input?: string, status?: number];
const routes: readonly Route[] = [
  ['get', '/api/auth/csrf', 'csrf'], ['get', '/api/auth/session', 'session'], ['post', '/api/auth/login', 'session', 'login'],
  ['post', '/{itLoginPath}/session', 'session', 'login'], ['post', '/api/auth/logout', 'logout'], ['post', '/api/auth/logout-all', 'logout'],
  ['get', '/api/modules', 'modules'], ['get', '/api/ui/page', 'page'],
  ['get', '/api/accounts', 'accounts'], ['post', '/api/accounts', 'account', 'accountCreate', 201],
  ['get', '/api/accounts/{uid}', 'account'], ['patch', '/api/accounts/{uid}', 'account', 'accountUpdate'], ['delete', '/api/accounts/{uid}', 'account'],
  ['get', '/api/modules/{module}/posts', 'posts'], ['post', '/api/modules/{module}/posts', 'post', 'post', 201],
  ['get', '/api/posts/{uid}', 'post'], ['patch', '/api/posts/{uid}', 'post', 'post-update'], ['delete', '/api/posts/{uid}', 'post', 'revision'],
  ['post', '/api/posts/{uid}/restore', 'post', 'revision'], ['get', '/api/posts/{uid}/versions', 'versions'],
  ['post', '/api/posts/{uid}/versions/{version}/restore', 'post', 'revision'],
  ['get', '/api/posts/{uid}/download', 'download'], ['get', '/api/posts/{uid}/versions/{version}/download', 'download'],
  ['post', '/api/uploads/prepare', 'upload', 'upload', 201], ['post', '/api/uploads/{id}/complete', 'post', 'upload-complete'],
  ['get', '/api/overwatch/modules', 'overwatchModules'], ['get', '/api/overwatch/logs', 'logs'], ['get', '/api/overwatch/storage', 'storage'],
  ['get', '/api/overwatch/cleanup', 'cleanup'], ['post', '/api/overwatch/cleanup/preview', 'cleanupPreview', 'cleanup-preview'],
  ['post', '/api/overwatch/cleanup/confirm', 'cleanupConfirm', 'cleanup-confirm'],
];
function jsonContent(name: string, request = false): object {
  return { 'application/json': { schema: { $ref: '#/components/schemas/' + (request ? 'Request_' : '') + name } } };
}
function parameter(name: string, location: 'path' | 'query' | 'header', required = false): object {
  return { name, in: location, required, schema: { type: 'string' } };
}
export function overwatchApiDescription(): object {
  const paths: Record<string, Record<string, object>> = {};
  for (const [method, path, response, input, status = 200] of routes) {
    const parameters = Array.from(path.matchAll(/\{(\w+)\}/g), function pathParameter(match): object { return parameter(match[1], 'path', true); });
    if (path === '/api/ui/page') parameters.push(parameter('path', 'query', true));
    if (method === 'get' && path === '/api/overwatch/logs') for (const name of ['limit', 'before', 'module']) parameters.push(parameter(name, 'query'));
    if (method === 'get' && response === 'posts') for (const name of ['offset', 'limit', 'includeDeleted']) parameters.push(parameter(name, 'query'));
    if (method === 'get' && ['account', 'accounts', 'post'].includes(response)) parameters.push(parameter('includeDeleted', 'query'));
    if (method !== 'get') parameters.push(parameter('Origin', 'header'), parameter('x-csrf-token', 'header'));
    paths[path] ??= {};
    paths[path][method] = { operationId: method + path.replace(/[^a-zA-Z0-9]/g, '_'), parameters,
      description: path.includes('itLoginPath') ? 'Replace this template with the privately configured login path (without leading slash). This is not a registered alias.' :
        'Availability and authentication depend on deployment duty and current domain authority; see OVERWATCH-API-SECURITY.md.',
      ...(input ? { requestBody: { required: true, content: jsonContent(input, true) } } : {}),
      responses: { [status]: { description: 'Success', content: jsonContent(response) }, default: { description: 'Sanitized error; status categories and Retry-After are documented in the guide', content: jsonContent('error') } },
    };
  }
  paths['/api/overwatch/files'] = {
    get: { parameters: [parameter('cap', 'query', true)], responses: { '200': { description: 'Authenticated IT stream; private/no-store; rechecked while streaming', content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary' } } } }, default: { description: 'Denied or failed', content: jsonContent('error') } } },
    put: { parameters: [parameter('cap', 'query', true), parameter('Origin', 'header'), parameter('x-csrf-token', 'header')], requestBody: { required: true, content: { 'application/octet-stream': { schema: { type: 'string', format: 'binary', maxLength: 4194304 } } } }, responses: { '201': { description: 'Upload accepted; empty body' }, default: { description: 'Denied or failed', content: jsonContent('error') } } },
  };
  return { openapi: '3.1.0', info: { title: 'Dovetail shared and Overwatch API', version: '1.0.0',
    description: 'Same-origin reference contract. Cookie mode requires pre-auth/session CSRF and Origin on unsafe calls; explicit header mode uses Bearer instead. Remote heads require an explicit owner-selected direct or Cloudflare gateway profile and canonical origin. Cloudflare also requires gateway identity and origin proof; both profiles require IT MFA and a scoped session for application data. Direct audits identify the IT seat and session, not individual humans. Consult OVERWATCH-API-SECURITY.md for conditional anonymous routes, limits and authorization; securitySchemes alone do not express these rules.' },
    servers: [{ url: '/' }], security: [{ sessionCookie: [] }, { bearerSession: [] }, {}], paths,
    components: { securitySchemes: { sessionCookie: { type: 'apiKey', in: 'cookie', name: '__Host-dovetail_overwatch', description: 'Private head cookie; local/site uses its configured cookie name. Never share parent-domain cookies.' }, bearerSession: { type: 'http', scheme: 'bearer', description: 'Only when header transport is explicitly configured.' } },
      schemas: { ...publicApiDescription(), ...Object.fromEntries(Object.entries(publicApiRequestDescription()).map(function request([name, schema]): [string, unknown] { return ['Request_' + name, schema]; })) } },
  };
}
export function renderOverwatchApi(): string { return JSON.stringify(overwatchApiDescription(), null, 2) + '\n'; }
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const path = new URL('../docs/overwatch.openapi.json', import.meta.url), rendered = renderOverwatchApi();
    if (process.argv.includes('--check')) { if (await readFile(path, 'utf8') !== rendered) throw new Error('Overwatch API schema drift; run bun run api:generate'); }
    else await writeFile(path, rendered);
    console.log('[Overwatch API] Contract ' + (process.argv.includes('--check') ? 'checked' : 'generated'));
  } catch (error) { console.error(error instanceof Error ? error.message : '[Overwatch API] Contract operation failed'); process.exitCode = 1; }
}

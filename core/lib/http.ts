// Hono is confined here; server code consumes this Web-standard boundary.
export { Hono as createHttpApp } from 'hono';
export type {Context,MiddlewareHandler} from 'hono';
export {secureHeaders} from 'hono/secure-headers';

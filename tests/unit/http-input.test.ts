import { expect, expectTypeOf, test } from 'bun:test';
import { createHttpApp } from '../../core/lib/http.ts';
import { validateConfig, validateHttpInput } from '../../core/lib/validate.ts';
import { HttpInputError, InputValidationError } from '../../core/errors/index.ts';
import type { PostInput } from '../../core/posts/content.ts';
import type { UploadIntent } from '../../core/storage/uploads.ts';
import { body, send } from '../../server/runtime.ts';
import type { ServerEnv } from '../../server/runtime.ts';
import { phase5Config } from '../helpers/phase5.ts';

test('HTTP schema selection preserves precise service input and nested field types', function inputTypes(): void {
    const input = { dataType: 'string', data: 'Hello', visibility: 'owner' };
    const post = validateHttpInput('post', input);
    const update = validateHttpInput('post-update', { expectedRevision: '9007199254740993', input });
    const upload = validateHttpInput('upload', { module: 'news', input: { dataType: 'image', visibility: 'owner' } });
    const cleanup = validateHttpInput('cleanup-preview', { selection: { posts: ['one'] } });
    expectTypeOf(post).toEqualTypeOf<PostInput>();
    expectTypeOf(update.expectedRevision).toEqualTypeOf<string>();
    expectTypeOf(update.input).toEqualTypeOf<PostInput>();
    expectTypeOf(upload).toEqualTypeOf<UploadIntent>();
    expectTypeOf(cleanup.batch).toEqualTypeOf<number | undefined>();
    expect(update.expectedRevision).toBe('9007199254740993');
    expect(cleanup).toEqual({ selection: { posts: ['one'] } });
});

test('typed HTTP validation retains closed envelopes and sanitized validation errors', function invalidInputs(): void {
    for (const input of [
        { expectedRevision: 1 }, { expectedRevision: '0' }, { expectedRevision: '01' },
        { expectedRevision: '1', actorUid: 'caller' },
    ]) expect(() => validateHttpInput('revision', input)).toThrow('Invalid revision input');
    expect(() => validateHttpInput('post-update', {
        expectedRevision: '1', input: { dataType: 'string', visibility: 'owner', role: 'IT' },
    })).toThrow(InputValidationError);
    expect(() => validateHttpInput('cleanup-confirm', { confirmation: 12 })).toThrow('Invalid cleanup-confirm input');
});

test('body extraction requires only config, preserves typed inputs and leaves unvalidated inputs unknown', async function extraction(): Promise<void> {
    const runtime = { config: phase5Config() }, app = new createHttpApp<ServerEnv>();
    app.post('/validated', async function validated(c): Promise<Response> {
        const input = await body(c, runtime, false, 'post-update');
        expectTypeOf(input.input).toEqualTypeOf<PostInput>();
        expectTypeOf(input.expectedRevision).toEqualTypeOf<string>();
        return send(c, input);
    });
    app.post('/raw', async function raw(c): Promise<Response> {
        const input = await body(c, runtime);
        expectTypeOf(input).toBeUnknown();
        return send(c, input);
    });
    app.onError((error, c) => error instanceof HttpInputError
        ? Response.json({ error: error.message }, { status: error.status })
        : c.json({ error: error.message }, 400));
    const input = { expectedRevision: '1', input: { dataType: 'string', data: 'Hello', visibility: 'owner' } };
    const response = await app.request('/validated', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: input });
    const raw = await app.request('/raw', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '[1,2]' });
    expect(await raw.json()).toEqual({ data: [1, 2] });
    const invalid = await app.request('/validated', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"expectedRevision":"private-input"}' });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: 'Invalid post-update input' });

    runtime.config.http.jsonBodyBytes = 4;
    const oversized = await app.request('/validated', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input) });
    expect(oversized.status).toBe(413);
    expect((await app.request('/validated', { method: 'POST', body: '{}' })).status).toBe(415);
});

test('request concurrency configuration is opt-in and accepts only positive integers', function concurrencyConfig(): void {
    const config = phase5Config();
    expect(validateConfig(config).http.maximumConcurrentRequests).toBeNull();
    const { maximumConcurrentRequests: _omitted, ...legacyHttp } = config.http;
    expect(validateConfig({ ...config, http: legacyHttp }).http.maximumConcurrentRequests).toBeNull();
    expect(validateConfig({ ...config, http: { ...config.http, maximumConcurrentRequests: 8 } }).http.maximumConcurrentRequests).toBe(8);
    for (const maximumConcurrentRequests of [0, -1, 1.5, Infinity, '8']) {
        expect(() => validateConfig({ ...config, http: { ...config.http, maximumConcurrentRequests } })).toThrow();
    }
});

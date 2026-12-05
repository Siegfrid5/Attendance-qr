// Byte limits apply to actual UTF-8/binary content, never filename claims.
import { detectFileType } from '../lib/filetype.ts';
import { InputValidationError } from '../errors/index.ts';
import type { DataType, ModuleDefinition } from '../modules/registry.ts';
export interface PostInput {
    dataType: DataType;
    data?: number | string;
    visibility: 'owner' | 'members' | 'module';
    uploadId?: string;
}
const binaryTypes = ['image', 'pdf', 'office-file'];
export async function validateContent(module: ModuleDefinition, input: PostInput): Promise<PostInput> {
    if (!module.dataTypes?.length || !module.maximumBytes)
        throw new InputValidationError('Module does not support posts');
    if (!input || typeof input !== 'object' || Object.keys(input).some(k => !['dataType', 'data', 'visibility', 'uploadId'].includes(k)) || !module.dataTypes.includes(input.dataType) || !['owner', 'members', 'module'].includes(input.visibility))
        throw new InputValidationError('Invalid post input');
    if (binaryTypes.includes(input.dataType)) {
        if (typeof input.uploadId !== 'string' || !input.uploadId || input.data !== undefined)
            throw new InputValidationError('Binary posts require a verified upload');
        return { ...input };
    }
    if (input.uploadId !== undefined)
        throw new InputValidationError('Inline posts cannot reference uploads');
    const data = module.ingestion ? await module.ingestion(input.data) : input.data;
    if (input.dataType === 'integer' && !Number.isSafeInteger(data))
        throw new InputValidationError('Post integer must be a safe integer');
    if (input.dataType === 'string' && typeof data !== 'string')
        throw new InputValidationError('Post string must be a string');
    if (new TextEncoder().encode(String(data)).byteLength > module.maximumBytes)
        throw new InputValidationError('Post exceeds module byte limit');
    return { ...input, data: data as number | string };
}
const allowed: Record<string, DataType> = {
    'image/jpeg': 'image', 'image/png': 'image', 'image/gif': 'image', 'image/webp': 'image', 'application/pdf': 'pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'office-file',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'office-file',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'office-file',
};
export async function inspectContent(bytes: Uint8Array, type: DataType, maximumBytes: number, claimedMime?: string) {
    if (!bytes.length || bytes.byteLength > maximumBytes)
        throw new InputValidationError('Invalid file size');
    let detected;
    try {
        detected = await detectFileType(bytes);
    }
    catch {
        throw new InputValidationError('Unrecognized file content');
    }
    if (!detected || allowed[detected.mime] !== type || (claimedMime && claimedMime !== detected.mime))
        throw new InputValidationError('Unknown or mismatched file type');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(bytes)));
    return { bytes: bytes.byteLength, mime: detected.mime, sha256: Array.from(digest, b => b.toString(16).padStart(2, '0')).join('') };
}

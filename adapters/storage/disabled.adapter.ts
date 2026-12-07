import { StorageError } from '../../core/errors/index.ts';
import type { StorageAdapter } from './storage.interface.ts';

async function unavailable(): Promise<never> {
    throw new StorageError('Object storage is disabled for this site');
}

export const disabledStorage: StorageAdapter = {
    name: 'none',
    maximumUploadBytes: unavailable,
    signUpload: unavailable,
    inspect: unavailable,
    read: unavailable,
    copy: unavailable,
    signDownload: unavailable,
    delete: unavailable,
};

// Storage is private. Generated keys are opaque; URLs are short-lived bearer capabilities.
export interface UploadCapability {
    url: string;
    expiresAt: string;
    headers: Record<string, string>;
    method: 'PUT';
}
export interface StorageMetadata {
    bytes: number;
    mime: string | null;
    cacheControl?: string | null;
}
export interface StorageAdapter {
    readonly name: string;
    maximumUploadBytes(): Promise<number>;
    signUpload(key: string, expiresAt: Date): Promise<UploadCapability>;
    inspect(key: string): Promise<StorageMetadata | null>;
    read(key: string, maximumBytes: number): Promise<Uint8Array>;
    copy(source: string, target: string, mime?: string): Promise<void>;
    signDownload(key: string, expiresAt: Date): Promise<string>;
    delete(key: string): Promise<void>;
}

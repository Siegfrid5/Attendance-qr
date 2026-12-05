// Capability possession authorizes the local handler; normal session cookies add no authority.
export function timedUpload(request: Request, timeoutMs: number) {
    const reader = request.body?.getReader();
    let timer: ReturnType<typeof setTimeout> | undefined, finished = false;
    const close = () => {
        clearTimeout(timer);
        if (!finished)
            void reader?.cancel().catch(() => { });
    };
    if (!reader)
        return { request, close };
    const body = new ReadableStream<Uint8Array>({ start(controller) { timer = setTimeout(() => { finished = true; void reader.cancel().catch(() => { }); controller.error(new Error('Upload deadline exceeded')); }, timeoutMs); }, async pull(controller) {
            try {
                const item = await reader.read();
                if (item.done) {
                    finished = true;
                    clearTimeout(timer);
                    controller.close();
                }
                else
                    controller.enqueue(item.value);
            }
            catch (error) {
                finished = true;
                clearTimeout(timer);
                controller.error(error);
            }
        }, async cancel() { finished = true; clearTimeout(timer); await reader.cancel(); } });
    return { request: new Request(request, { body, duplex: 'half' } as RequestInit), close };
}

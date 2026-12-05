// Minimal stored ZIP fixtures exercise modern Office signatures without another dependency.
export function officeZip(mime: string): Uint8Array {
    const name = new TextEncoder().encode('[Content_Types].xml'), data = new TextEncoder().encode('<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/document.xml" ContentType="' + mime + '.main+xml"/></Types>');
    let crc = 0xffffffff;
    for (const byte of data) {
        crc ^= byte;
        for (let i = 0; i < 8; i++)
            crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    crc = (crc ^ 0xffffffff) >>> 0;
    const bytes = new Uint8Array(30 + name.length + data.length + 46 + name.length + 22), view = new DataView(bytes.buffer);
    const word = (offset: number, value: number) => view.setUint16(offset, value, true), long = (offset: number, value: number) => view.setUint32(offset, value, true);
    long(0, 0x04034b50);
    word(4, 20);
    long(14, crc);
    long(18, data.length);
    long(22, data.length);
    word(26, name.length);
    bytes.set(name, 30);
    bytes.set(data, 30 + name.length);
    const c = 30 + name.length + data.length;
    long(c, 0x02014b50);
    word(c + 4, 20);
    word(c + 6, 20);
    long(c + 16, crc);
    long(c + 20, data.length);
    long(c + 24, data.length);
    word(c + 28, name.length);
    bytes.set(name, c + 46);
    const e = c + 46 + name.length;
    long(e, 0x06054b50);
    word(e + 8, 1);
    word(e + 10, 1);
    long(e + 12, 46 + name.length);
    long(e + 16, c);
    return bytes;
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) {
        c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }

    return c >>> 0;
});

export function crc32(bytes) {
    let crc = 0xffffffff;
    for (const byte of bytes) {
        crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    }

    return (crc ^ 0xffffffff) >>> 0;
}

const UTF8_NAMES = 0x0800;
const MADE_ON_UNIX = (3 << 8) | 20;
const FILE_MODE = (0o100644 << 16) >>> 0;

function header(size) {
    const buf = new DataView(new ArrayBuffer(size));
    let pos = 0;
    const write = (bytes, value) => {
        if (bytes === 2) {
            buf.setUint16(pos, value, true);
        }
        if (bytes === 4) {
            buf.setUint32(pos, value, true);
        }
        pos += bytes;
    };

    return { buf, write };
}

function dosStamp(date) {
    return {
        time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
        day: ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    };
}

export function zip(files, date = new Date()) {
    const stamp = dosStamp(date);
    const encoder = new TextEncoder();
    const parts = [];
    const central = [];
    let offset = 0;
    for (const file of files) {
        const name = encoder.encode(file.name);
        const crc = crc32(file.data);
        const local = header(30);
        [[4, 0x04034b50], [2, 20], [2, UTF8_NAMES], [2, 0], [2, stamp.time], [2, stamp.day], [4, crc], [4, file.data.length], [4, file.data.length], [2, name.length], [2, 0]]
            .forEach(([bytes, value]) => local.write(bytes, value));
        parts.push(local.buf, name, file.data);
        const entry = header(46);
        [[4, 0x02014b50], [2, MADE_ON_UNIX], [2, 20], [2, UTF8_NAMES], [2, 0], [2, stamp.time], [2, stamp.day], [4, crc], [4, file.data.length], [4, file.data.length],
            [2, name.length], [2, 0], [2, 0], [2, 0], [2, 0], [4, FILE_MODE], [4, offset]].forEach(([bytes, value]) => entry.write(bytes, value));
        central.push(entry.buf, name);
        offset += 30 + name.length + file.data.length;
    }
    const centralSize = central.reduce((sum, part) => sum + (part.byteLength ?? part.length), 0);
    const end = header(22);
    [[4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, centralSize], [4, offset], [2, 0]].forEach(([bytes, value]) => end.write(bytes, value));

    return new Blob([...parts, ...central, end.buf], { type: 'application/zip' });
}

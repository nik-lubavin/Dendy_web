import { RomFormatError } from '../core/rom.ts';

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_OF_DIRECTORY = 0x06054b50;
const END_OF_DIRECTORY_SIZE = 22;
const MAX_ROM_SIZE = 16 * 1024 * 1024;

/** Accepts a .nes image as is, or takes the first .nes file out of a .zip. */
export async function extractRom(file: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const isZip = file[0] === 0x50 && file[1] === 0x4b;
  return isZip ? unzipRom(file) : file;
}

async function unzipRom(zip: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  try {
    let entry = view.getUint32(findEndOfDirectory(view) + 16, true);
    while (view.getUint32(entry, true) === CENTRAL_HEADER) {
      const nameLength = view.getUint16(entry + 28, true);
      const name = new TextDecoder().decode(zip.subarray(entry + 46, entry + 46 + nameLength));
      if (name.toLowerCase().endsWith('.nes')) return await readEntry(zip, view, entry);
      entry += 46 + nameLength + view.getUint16(entry + 30, true) + view.getUint16(entry + 32, true);
    }
  } catch (error) {
    if (error instanceof RomFormatError) throw error;
    throw new RomFormatError('The .zip archive is damaged', { cause: error });
  }
  throw new RomFormatError('There is no .nes file in the archive');
}

function findEndOfDirectory(view: DataView): number {
  for (let at = view.byteLength - END_OF_DIRECTORY_SIZE; at >= 0; at--) {
    if (view.getUint32(at, true) === END_OF_DIRECTORY) return at;
  }
  throw new RomFormatError('The .zip archive is damaged');
}

async function readEntry(
  zip: Uint8Array<ArrayBuffer>,
  view: DataView,
  entry: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const method = view.getUint16(entry + 10, true);
  const compressedSize = view.getUint32(entry + 20, true);
  const size = view.getUint32(entry + 24, true);
  const header = view.getUint32(entry + 42, true);
  if (size > MAX_ROM_SIZE) throw new RomFormatError('The file in the archive is too large for a NES ROM');
  if (view.getUint32(header, true) !== LOCAL_HEADER) throw new RomFormatError('The .zip archive is damaged');

  const start = header + 30 + view.getUint16(header + 26, true) + view.getUint16(header + 28, true);
  const data = zip.subarray(start, start + compressedSize);
  if (method === 0) return data.slice();
  if (method !== 8) throw new RomFormatError('The archive uses an unsupported compression method');
  return inflate(data, size);
}

async function inflate(data: Uint8Array<ArrayBuffer>, size: number): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const result = new Uint8Array(size);
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    // The declared size is only a claim, so stop as soon as the data exceeds it.
    if (length + value.length > size) {
      await reader.cancel();
      throw new RomFormatError('The .zip archive is damaged');
    }
    result.set(value, length);
    length += value.length;
  }
  if (length !== size) throw new RomFormatError('The .zip archive is damaged');
  return result;
}

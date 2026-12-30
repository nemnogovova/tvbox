import fs from 'node:fs';

/**
 * Length of every track of a finished MP4 in seconds, read from its index only (no decoding).
 * The length of the file is that of its longest track, so it says nothing about the picture.
 */
export function mp4Tracks(file: string): { type: string; seconds: number }[] {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const head = Buffer.alloc(16);
    let moov: Buffer | undefined;
    for (let at = 0; at + 8 <= size && !moov; ) {
      head.fill(0);
      fs.readSync(fd, head, 0, 16, at);
      let len = head.readUInt32BE(0);
      if (len === 1) len = Number(head.readBigUInt64BE(8));
      else if (len === 0) len = size - at;
      if (len < 8 || at + len > size) break;
      if (head.toString('latin1', 4, 8) === 'moov') {
        moov = Buffer.alloc(len);
        fs.readSync(fd, moov, 0, len, at);
      }
      at += len;
    }
    const tracks: { type: string; seconds: number }[] = [];
    if (!moov) return tracks;
    const m = moov;
    const walk = (from: number, to: number) => {
      for (let at = from; at + 8 <= to; ) {
        const len = m.readUInt32BE(at);
        if (len < 8 || at + len > to) return;
        const name = m.toString('latin1', at + 4, at + 8);
        const track = tracks[tracks.length - 1];
        if (name === 'trak') tracks.push({ type: '', seconds: 0 });
        if (name === 'trak' || name === 'mdia') walk(at + 8, at + len);
        else if (name === 'hdlr' && track) track.type = m.toString('latin1', at + 16, at + 20);
        else if (name === 'mdhd' && track) {
          track.seconds = m[at + 8] === 1
            ? Number(m.readBigUInt64BE(at + 32)) / m.readUInt32BE(at + 28)
            : m.readUInt32BE(at + 24) / m.readUInt32BE(at + 20);
        }
        at += len;
      }
    };
    walk(8, m.length);
    return tracks;
  } finally {
    fs.closeSync(fd);
  }
}

/** Does the picture last as long as the sound? A copy that lost its picture halfway shows a still frame. */
export function pictureComplete(file: string): boolean {
  try {
    const tracks = mp4Tracks(file);
    const picture = tracks.find((t) => t.type === 'vide')?.seconds || 0;
    const sound = Math.max(0, ...tracks.filter((t) => t.type === 'soun').map((t) => t.seconds));
    return picture > 0 && picture >= sound - Math.max(3, sound * 0.01);
  } catch {
    return false;
  }
}

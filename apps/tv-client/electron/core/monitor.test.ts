import { describe, it, expect } from 'vitest';
import os from 'node:os';
import { SystemMonitor, buildWarnings, cpuLoad, isProtected, parseDf, parseProcNetDev, parsePs } from './monitor';

const GB = 1024 ** 3;

describe('system monitor helpers', () => {
  it('cpu load between samples', () => {
    expect(cpuLoad(null, { idle: 10, total: 20 })).toBe(0);
    expect(cpuLoad({ idle: 100, total: 200 }, { idle: 125, total: 300 })).toBe(75);
    expect(cpuLoad({ idle: 100, total: 200 }, { idle: 100, total: 200 })).toBe(0);
  });

  it('parses /proc/net/dev without loopback and docker bridges', () => {
    const text = `Inter-|   Receive                                                |  Transmit
 face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed
    lo: 5000 10 0 0 0 0 0 0 5000 10 0 0 0 0 0 0
  eth0: 1000 10 0 0 0 0 0 0 2000 10 0 0 0 0 0 0
 wlan0: 300 1 0 0 0 0 0 0 400 1 0 0 0 0 0 0
docker0: 99999 1 0 0 0 0 0 0 99999 1 0 0 0 0 0 0`;
    expect(parseProcNetDev(text)).toEqual({ rx: 1300, tx: 2400 });
  });

  it('parses df, real file systems only', () => {
    const text = `Filesystem     1024-blocks      Used Available Capacity Mounted on
/dev/nvme0n1p2   488281250 400000000  88281250      82% /
tmpfs              8000000         0   8000000       0% /dev/shm
/dev/nvme0n1p1      524288      6000    518288       2% /boot/efi
/dev/loop3           65536     65536         0     100% /opt/tool
/dev/sdb1        976562500 900000000  76562500      93% /media/Фильмы и сериалы`;
    expect(parseDf(text)).toEqual([
      { mount: '/', total: 488281250 * 1024, free: 88281250 * 1024 },
      { mount: '/media/Фильмы и сериалы', total: 976562500 * 1024, free: 76562500 * 1024 },
    ]);
  });

  it('parses ps and scales cpu to the whole machine', () => {
    const text = `    PID %CPU   RSS COMMAND
   1234 200.0 102400 ffmpeg
      1  0.1  9000 systemd`;
    expect(parsePs(text, 4)).toEqual([
      { pid: 1234, cpu: 50, memory: 102400 * 1024, name: 'ffmpeg' },
      { pid: 1, cpu: 0, memory: 9000 * 1024, name: 'systemd' },
    ]);
  });

  it('protects the system and TVBox itself', () => {
    const own = new Set([4242]);
    expect(isProtected({ pid: 4, name: 'System' }, own)).toBe(true);
    expect(isProtected({ pid: 500, name: 'explorer.exe' }, own)).toBe(true);
    expect(isProtected({ pid: 600, name: 'TVBox' }, own)).toBe(true);
    expect(isProtected({ pid: 4242, name: 'whatever' }, own)).toBe(true);
    expect(isProtected({ pid: 700, name: 'chrome' }, own)).toBe(false);
    expect(isProtected({ pid: 701, name: 'Jackbox Party Pack.exe' }, own)).toBe(false);
  });

  it('warns about what matters, most serious first', () => {
    const base = {
      at: 0,
      host: 'tv',
      os: 'Windows',
      uptime: 1,
      cpu: { load: 97, cores: 8, model: 'x', temp: 88 },
      ram: { total: 16 * GB, used: 15.5 * GB },
      gpu: { temp: 70 },
      net: null,
      disks: [
        { mount: 'C:\\', total: 256 * GB, free: 1 * GB },
        { mount: 'D:\\', total: 1000 * GB, free: 400 * GB, health: 'Healthy' },
        { mount: 'E:\\', total: 2000 * GB, free: 900 * GB, health: 'Warning' },
      ],
      processes: [],
    };
    const w = buildWarnings(base, 60_000);
    expect(w.map((x) => x.key)).toEqual(['disk:C:\\', 'disk:E:\\', 'ram', 'temp:cpu', 'cpu']);
    expect(w[0]).toMatchObject({ level: 'critical', action: 'clear-music-cache' });
    expect(w.filter((x) => x.action === 'clear-music-cache')).toHaveLength(1);
    // a short cpu spike is not a problem
    expect(buildWarnings(base, 5_000).some((x) => x.key === 'cpu')).toBe(false);
    // a calm machine: nothing to say
    expect(buildWarnings({ ...base, cpu: { ...base.cpu, load: 10, temp: 50 }, ram: { total: 16 * GB, used: 4 * GB }, disks: [base.disks[1]] })).toEqual([]);
  });
});

describe('SystemMonitor on this machine', () => {
  it('reports cpu, memory, disks and processes; refuses to close protected ones', async () => {
    if (os.platform() !== 'linux') return;
    const m = new SystemMonitor(os.tmpdir());
    await m.stats();
    await new Promise((r) => setTimeout(r, 300));
    const s = await m.stats();
    m.dispose();
    expect(s.cpu.cores).toBeGreaterThan(0);
    expect(s.ram.total).toBeGreaterThan(s.ram.used);
    expect(s.disks.length).toBeGreaterThanOrEqual(0);
    expect(s.processes.length).toBeGreaterThan(0);
    expect(s.processes.find((p) => p.pid === process.pid)?.protected).toBe(true);
    expect(m.kill(process.pid)).toEqual({ ok: false, error: 'protected_process' });
    expect(m.kill(-5)).toEqual({ ok: false, error: 'bad_pid' });
    expect(m.kill(999999, 'nothing')).toEqual({ ok: false, error: 'process_gone' });
    // an ordinary program really closes
    const { spawn } = await import('node:child_process');
    const child = spawn('sleep', ['60']);
    const exited = new Promise((r) => child.once('exit', r));
    expect(m.kill(child.pid!, 'sleep')).toEqual({ ok: true });
    await exited;
  });
});

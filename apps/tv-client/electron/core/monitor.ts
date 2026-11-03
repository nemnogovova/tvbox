import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Ack, SystemDisk, SystemProcess, SystemStats, SystemWarning } from '@tvbox/shared';

/**
 * The TV PC's health for the owner's phone (Ещё → Система): load, memory, temperatures,
 * disks, network, the heaviest processes — and warnings with a fix where there is one.
 *
 * Cheap by design: nothing runs until the page asks; on Windows one PowerShell helper samples
 * the counters every 2 s while someone is looking and quits 30 s after the last look.
 */

// ------------------------------------------------------------------ pure helpers (tested)

export interface CpuTimes {
  idle: number;
  total: number;
}

export function cpuTimes(cpus: os.CpuInfo[] = os.cpus()): CpuTimes {
  let idle = 0;
  let total = 0;
  for (const c of cpus) {
    const t = c.times;
    idle += t.idle;
    total += t.user + t.nice + t.sys + t.idle + t.irq;
  }
  return { idle, total };
}

/** Busy share 0..100 between two samples. */
export function cpuLoad(prev: CpuTimes | null, cur: CpuTimes): number {
  if (!prev) return 0;
  const total = cur.total - prev.total;
  const idle = cur.idle - prev.idle;
  if (total <= 0) return 0;
  return Math.round(Math.min(100, Math.max(0, (1 - idle / total) * 100)));
}

/** Linux /proc/net/dev: received / sent bytes of real interfaces. */
export function parseProcNetDev(text: string): { rx: number; tx: number } {
  let rx = 0;
  let tx = 0;
  for (const line of text.split('\n')) {
    const m = /^\s*([^:\s]+):\s*(.*)$/.exec(line);
    if (!m || m[1] === 'lo' || /^(docker|veth|br-|virbr)/.test(m[1])) continue;
    const f = m[2].trim().split(/\s+/).map(Number);
    if (f.length < 9) continue;
    rx += f[0] || 0;
    tx += f[8] || 0;
  }
  return { rx, tx };
}

/** `df -kP` output: real file systems only. */
export function parseDf(text: string): SystemDisk[] {
  const out: SystemDisk[] = [];
  const seen = new Set<string>();
  for (const line of text.split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 6) continue;
    const [dev, blocks, , avail] = f;
    const mount = f.slice(5).join(' ');
    if (!/^\/dev\//.test(dev) || /^\/(snap|boot\/efi)/.test(mount) || seen.has(dev)) continue;
    // tiny service partitions and images are not "disks" for the owner
    if (Number(blocks) * 1024 < 1024 ** 3) continue;
    seen.add(dev);
    out.push({ mount, total: Number(blocks) * 1024, free: Number(avail) * 1024 });
  }
  return out;
}

/** `ps -eo pid,pcpu,rss,comm` (Linux). */
export function parsePs(text: string, cores: number): SystemProcess[] {
  const out: SystemProcess[] = [];
  for (const line of text.split('\n').slice(1)) {
    const m = /^\s*(\d+)\s+([\d.]+)\s+(\d+)\s+(.+)$/.exec(line);
    if (!m) continue;
    out.push({ pid: Number(m[1]), cpu: Math.round((Number(m[2]) / Math.max(1, cores)) * 10) / 10, memory: Number(m[3]) * 1024, name: m[4].trim() });
  }
  return out;
}

/** Parts of the system and TVBox itself: closing them would break the PC or the remote. */
const PROTECTED = new Set(
  [
    'system', 'idle', 'registry', 'smss', 'csrss', 'wininit', 'winlogon', 'services', 'lsass', 'lsaiso', 'svchost', 'dwm', 'explorer',
    'fontdrvhost', 'sihost', 'ctfmon', 'audiodg', 'msmpeng', 'securityhealthservice', 'spoolsv', 'conhost', 'runtimebroker',
    'searchhost', 'startmenuexperiencehost', 'textinputhost', 'shellexperiencehost', 'memory compression', 'wudfhost',
    'tvbox', 'electron', 'init', 'systemd', 'kthreadd', 'xorg', 'xvfb', 'sshd', 'dbus-daemon',
  ].map((x) => x.toLowerCase()),
);

export function isProtected(p: { pid: number; name: string }, own: Set<number>): boolean {
  if (p.pid <= 4 || own.has(p.pid)) return true;
  const n = p.name.toLowerCase().replace(/\.exe$/, '');
  return PROTECTED.has(n) || n.startsWith('kworker') || n.startsWith('ksoftirqd');
}

const GB = 1024 ** 3;
const fmtGb = (b: number) => `${(b / GB).toFixed(b < 10 * GB ? 1 : 0)} ГБ`;

/** What deserves attention, most serious first. */
export function buildWarnings(s: Omit<SystemStats, 'warnings'>, highCpuFor = 0): SystemWarning[] {
  const w: SystemWarning[] = [];
  for (const d of s.disks) {
    if (!d.total) continue;
    const share = d.free / d.total;
    if (d.health && !/healthy|ok/i.test(d.health))
      w.push({ level: 'critical', key: `disk:${d.mount}`, text: `Диск ${d.mount} сообщает о неисправности (${d.health}) — скопируйте важное` });
    if (d.free < 2 * GB || share < 0.03)
      w.push({ level: 'critical', key: `disk:${d.mount}`, text: `На диске ${d.mount} почти нет места: ${fmtGb(d.free)}`, action: 'clear-music-cache' });
    else if (d.free < 10 * GB && share < 0.1) w.push({ level: 'warning', key: `disk:${d.mount}`, text: `На диске ${d.mount} осталось ${fmtGb(d.free)}`, action: 'clear-music-cache' });
  }
  const ram = s.ram.total ? s.ram.used / s.ram.total : 0;
  if (ram > 0.95) w.push({ level: 'critical', key: 'ram', text: `Память заполнена на ${Math.round(ram * 100)}% — всё будет тормозить`, action: 'kill-top' });
  else if (ram > 0.88) w.push({ level: 'warning', key: 'ram', text: `Память заполнена на ${Math.round(ram * 100)}%`, action: 'kill-top' });
  const ct = s.cpu.temp;
  if (typeof ct === 'number') {
    if (ct >= 95) w.push({ level: 'critical', key: 'temp:cpu', text: `Процессор перегрет: ${Math.round(ct)} °C` });
    else if (ct >= 85) w.push({ level: 'warning', key: 'temp:cpu', text: `Процессор горячий: ${Math.round(ct)} °C — проверьте вентиляцию` });
  }
  const gt = s.gpu?.temp;
  if (typeof gt === 'number') {
    if (gt >= 92) w.push({ level: 'critical', key: 'temp:gpu', text: `Видеокарта перегрета: ${Math.round(gt)} °C` });
    else if (gt >= 83) w.push({ level: 'warning', key: 'temp:gpu', text: `Видеокарта горячая: ${Math.round(gt)} °C` });
  }
  // a short spike is normal (a video starting); a long one is a stuck program
  if (s.cpu.load >= 90 && highCpuFor >= 30_000) w.push({ level: 'warning', key: 'cpu', text: `Процессор загружен на ${s.cpu.load}% уже давно`, action: 'kill-top' });
  w.sort((a, b) => (a.level === b.level ? 0 : a.level === 'critical' ? -1 : 1));
  // one "clear the music cache" button is enough, on the most serious disk warning
  let offered = false;
  for (const x of w) {
    if (x.action !== 'clear-music-cache') continue;
    if (offered) delete x.action;
    offered = true;
  }
  return w;
}

// ------------------------------------------------------------------ Windows helper

/** One PowerShell loop: GPU, temperatures, processes, network, disk health. One JSON line per sample. */
const WIN_SCRIPT = String.raw`
$ErrorActionPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$cores = [Environment]::ProcessorCount
$prev = @{}
$prevAt = Get-Date
$health = @(Get-PhysicalDisk | ForEach-Object { @{ name = $_.FriendlyName; health = [string]$_.HealthStatus } })
$gpuName = (Get-CimInstance Win32_VideoController | Select-Object -First 1).Name
$vramTotal = $null
try {
  $reg = Get-ItemProperty 'HKLM:\SYSTEM\ControlSet001\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}\0*' -ErrorAction SilentlyContinue | Where-Object { $_.'HardwareInformation.qwMemorySize' } | Select-Object -First 1
  if ($reg) { $vramTotal = [double]$reg.'HardwareInformation.qwMemorySize' }
} catch {}
$smi = (Get-Command nvidia-smi.exe -ErrorAction SilentlyContinue).Source
while ($true) {
  $now = Get-Date
  $dt = [math]::Max(0.5, ($now - $prevAt).TotalSeconds)
  $procs = @()
  $seen = @{}
  foreach ($p in Get-Process) {
    $cpu = 0
    if ($p.CPU -ne $null) {
      if ($prev.ContainsKey($p.Id)) { $cpu = [math]::Max(0, ($p.CPU - $prev[$p.Id]) / $dt / $cores * 100) }
      $seen[$p.Id] = $p.CPU
    }
    $procs += [pscustomobject]@{ pid = $p.Id; name = $p.ProcessName; cpu = [math]::Round($cpu, 1); memory = [double]$p.WorkingSet64 }
  }
  $prev = $seen
  $prevAt = $now
  $top = @($procs | Sort-Object cpu -Descending | Select-Object -First 8) + @($procs | Sort-Object memory -Descending | Select-Object -First 8)
  $net = Get-NetAdapterStatistics | Measure-Object -Property ReceivedBytes, SentBytes -Sum
  $rx = ($net | Where-Object Property -eq 'ReceivedBytes').Sum
  $tx = ($net | Where-Object Property -eq 'SentBytes').Sum
  $gpu = @{ name = $gpuName; vramTotal = $vramTotal }
  if ($smi) {
    $q = & $smi --query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu --format=csv,noheader,nounits 2>$null | Select-Object -First 1
    if ($q) { $f = $q -split ',\s*'; $gpu = @{ name = $f[0]; load = [double]$f[1]; vramUsed = [double]$f[2] * 1MB; vramTotal = [double]$f[3] * 1MB; temp = [double]$f[4] } }
  } else {
    $eng = (Get-Counter '\GPU Engine(*engtype_3D)\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples | Measure-Object -Property CookedValue -Sum
    if ($eng) { $gpu.load = [math]::Min(100, [math]::Round($eng.Sum, 1)) }
    $mem = (Get-Counter '\GPU Adapter Memory(*)\Dedicated Usage' -ErrorAction SilentlyContinue).CounterSamples | Measure-Object -Property CookedValue -Sum
    if ($mem) { $gpu.vramUsed = $mem.Sum }
  }
  $temp = $null
  $tz = Get-CimInstance -Namespace root/wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($tz) { $temp = [math]::Round($tz.CurrentTemperature / 10 - 273.15, 1) }
  $out = @{ procs = $top; rx = $rx; tx = $tx; gpu = $gpu; cpuTemp = $temp; health = $health; model = (Get-CimInstance Win32_Processor | Select-Object -First 1).Name }
  [Console]::Out.WriteLine(($out | ConvertTo-Json -Compress -Depth 4))
  [Console]::Out.Flush()
  Start-Sleep -Milliseconds 2000
}
`;

interface WinSample {
  procs?: { pid: number; name: string; cpu: number; memory: number }[];
  rx?: number;
  tx?: number;
  gpu?: { name?: string; load?: number; vramUsed?: number; vramTotal?: number; temp?: number };
  cpuTemp?: number | null;
  health?: { name: string; health: string }[] | { name: string; health: string };
  model?: string;
}

// ------------------------------------------------------------------ monitor

type Run = (cmd: string, args: string[]) => Promise<string>;

const runCmd: Run = (cmd, args) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: 8000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => resolve(err ? '' : String(stdout)));
  });

export class SystemMonitor {
  private prevCpu: CpuTimes | null = null;
  private prevNet: { rx: number; tx: number; at: number } | null = null;
  private highCpuSince = 0;
  private win: ChildProcessWithoutNullStreams | null = null;
  private winLast: WinSample | null = null;
  private winBuf = '';
  private idleTimer: NodeJS.Timeout | null = null;
  private readonly own = new Set<number>([process.pid, process.ppid]);

  constructor(
    private readonly dataDir: string,
    private readonly platform: NodeJS.Platform = process.platform,
    private readonly run: Run = runCmd,
  ) {}

  /** Our own processes (renderer, GPU, YouTube view…) — never offered for closing. */
  addOwnPids(pids: number[]): void {
    for (const p of pids) if (p > 0) this.own.add(p);
  }

  async stats(): Promise<SystemStats> {
    this.keepAlive();
    const cur = cpuTimes();
    const load = cpuLoad(this.prevCpu, cur);
    this.prevCpu = cur;
    const now = Date.now();
    if (load >= 90) this.highCpuSince ||= now;
    else this.highCpuSince = 0;

    const cores = os.cpus().length || 1;
    const base = {
      at: now,
      host: os.hostname(),
      os: `${os.type()} ${os.release()}`,
      uptime: Math.round(os.uptime()),
      cpu: { load, cores, model: (os.cpus()[0]?.model || '').trim(), temp: null as number | null },
      ram: { total: os.totalmem(), used: os.totalmem() - os.freemem() },
      gpu: null as SystemStats['gpu'],
      net: null as SystemStats['net'],
      disks: await this.disks(),
      processes: [] as SystemProcess[],
    };

    let netNow: { rx: number; tx: number } | null = null;
    if (this.platform === 'win32') {
      const w = this.winLast;
      if (w) {
        if (w.model) base.cpu.model = w.model.trim();
        base.cpu.temp = typeof w.cpuTemp === 'number' && w.cpuTemp > 5 && w.cpuTemp < 130 ? w.cpuTemp : null;
        if (w.gpu) base.gpu = { name: w.gpu.name, load: w.gpu.load ?? null, vramTotal: w.gpu.vramTotal ?? null, vramUsed: w.gpu.vramUsed ?? null, temp: w.gpu.temp ?? null };
        base.processes = (w.procs || []).map((p) => ({ pid: Number(p.pid), name: String(p.name), cpu: Number(p.cpu) || 0, memory: Number(p.memory) || 0 }));
        if (typeof w.rx === 'number' && typeof w.tx === 'number') netNow = { rx: w.rx, tx: w.tx };
        const health = Array.isArray(w.health) ? w.health : w.health ? [w.health] : [];
        // one physical disk: its health is the health of every volume on it
        if (health.length === 1) for (const d of base.disks) d.health = health[0].health;
        else if (health.some((h) => !/healthy/i.test(h.health))) for (const d of base.disks) d.health = health.find((h) => !/healthy/i.test(h.health))!.health;
      }
    } else if (this.platform === 'linux') {
      const [ps, dev, temp] = await Promise.all([
        this.run('ps', ['-eo', 'pid,pcpu,rss,comm', '--sort=-pcpu']),
        fs.promises.readFile('/proc/net/dev', 'utf-8').catch(() => ''),
        fs.promises.readFile('/sys/class/thermal/thermal_zone0/temp', 'utf-8').catch(() => ''),
      ]);
      const all = parsePs(ps, cores);
      base.processes = [...all.slice(0, 8), ...[...all].sort((a, b) => b.memory - a.memory).slice(0, 8)];
      if (dev) netNow = parseProcNetDev(dev);
      const t = Number(temp) / 1000;
      if (t > 5 && t < 130) base.cpu.temp = Math.round(t * 10) / 10;
    }

    if (netNow) {
      const p = this.prevNet;
      if (p && now > p.at && netNow.rx >= p.rx && netNow.tx >= p.tx) {
        const dt = (now - p.at) / 1000;
        base.net = { down: Math.round((netNow.rx - p.rx) / dt), up: Math.round((netNow.tx - p.tx) / dt) };
      }
      this.prevNet = { ...netNow, at: now };
    }

    // one entry per process, the heaviest first, our own and the system's marked
    const uniq = new Map<number, SystemProcess>();
    for (const p of base.processes) if (!uniq.has(p.pid)) uniq.set(p.pid, { ...p, protected: isProtected(p, this.own) || undefined });
    base.processes = [...uniq.values()].sort((a, b) => b.cpu - a.cpu || b.memory - a.memory).slice(0, 12);

    return { ...base, warnings: buildWarnings(base, this.highCpuSince ? now - this.highCpuSince : 0) };
  }

  /**
   * Cheap background check (disks and memory only, no helper process): problems the owner should
   * hear about even with the page closed. Each one is reported at most once in `quietMs`.
   */
  private told = new Map<string, number>();
  async quickCheck(quietMs = 12 * 60 * 60 * 1000): Promise<SystemWarning[]> {
    const disks = await this.disks();
    const ram = { total: os.totalmem(), used: os.totalmem() - os.freemem() };
    const w = buildWarnings({ at: Date.now(), host: '', os: '', uptime: 0, cpu: { load: 0, cores: 1, model: '' }, ram, gpu: null, net: null, disks, processes: [] }).filter(
      (x) => x.level === 'critical',
    );
    const now = Date.now();
    return w.filter((x) => {
      const last = this.told.get(x.key) || 0;
      if (now - last < quietMs) return false;
      this.told.set(x.key, now);
      return true;
    });
  }

  /** Close a program on the TV PC (never TVBox or a part of the system). */
  kill(pid: number, name?: string): Ack {
    if (!Number.isInteger(pid) || pid <= 0) return { ok: false, error: 'bad_pid' };
    if (isProtected({ pid, name: name || '' }, this.own)) return { ok: false, error: 'protected_process' };
    const known = this.winLast?.procs?.find((p) => Number(p.pid) === pid);
    if (known && isProtected({ pid, name: String(known.name) }, this.own)) return { ok: false, error: 'protected_process' };
    try {
      process.kill(pid);
      return { ok: true };
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return { ok: false, error: code === 'ESRCH' ? 'process_gone' : code === 'EPERM' ? 'process_denied' : 'kill_failed' };
    }
  }

  dispose(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    this.win?.kill();
    this.win = null;
  }

  private keepAlive(): void {
    if (this.platform === 'win32' && !this.win) this.startWin();
    if (this.idleTimer) clearTimeout(this.idleTimer);
    // nobody looks at the page any more: stop sampling
    this.idleTimer = setTimeout(() => {
      this.win?.kill();
      this.win = null;
      this.winLast = null;
      this.prevNet = null;
    }, 30_000);
  }

  private startWin(): void {
    try {
      const file = path.join(this.dataDir, 'monitor.ps1');
      fs.writeFileSync(file, '﻿' + WIN_SCRIPT, 'utf-8');
      const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', file], { windowsHide: true });
      this.win = ps;
      ps.stdout.setEncoding('utf-8');
      ps.stdout.on('data', (chunk: string) => {
        this.winBuf += chunk;
        let i: number;
        while ((i = this.winBuf.indexOf('\n')) >= 0) {
          const line = this.winBuf.slice(0, i).trim();
          this.winBuf = this.winBuf.slice(i + 1);
          if (!line.startsWith('{')) continue;
          try {
            this.winLast = JSON.parse(line) as WinSample;
          } catch {
            // a broken line: wait for the next one
          }
        }
        if (this.winBuf.length > 1_000_000) this.winBuf = '';
      });
      ps.on('exit', () => {
        if (this.win === ps) this.win = null;
      });
      ps.on('error', (e) => console.error('[monitor] powershell', e.message));
    } catch (e) {
      console.error('[monitor] start failed', e);
    }
  }

  private async disks(): Promise<SystemDisk[]> {
    if (this.platform === 'win32') {
      const out: SystemDisk[] = [];
      for (const letter of 'CDEFGHIJKLMNOPQRSTUVWXYZ') {
        const mount = `${letter}:\\`;
        try {
          const st = await fs.promises.statfs(mount);
          const total = st.blocks * st.bsize;
          if (total > 1 * GB) out.push({ mount, total, free: st.bavail * st.bsize });
        } catch {
          // no such drive / not ready (empty card reader)
        }
      }
      return out;
    }
    return parseDf(await this.run('df', ['-kP']));
  }
}

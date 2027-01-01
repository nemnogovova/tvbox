import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { PowerAction } from '@tvbox/shared';

function run(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { windowsHide: true, timeout: 15000 }, (err, stdout) => (err ? reject(err) : resolve(String(stdout))));
  });
}

// Windows Core Audio via a persistent PowerShell process (compiling the C# shim
// once takes ~1s; afterwards every volume change is instant).
const PS_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
[Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioEndpointVolume {
  int f(); int g(); int h(); int i();
  int SetMasterVolumeLevelScalar(float fLevel, Guid pguidEventContext);
  int j();
  int GetMasterVolumeLevelScalar(out float pfLevel);
  int k(); int l(); int m(); int n();
  int SetMute([MarshalAs(UnmanagedType.Bool)] bool bMute, Guid pguidEventContext);
  int GetMute(out bool pbMute);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  int Activate(ref Guid id, int clsCtx, int activationParams, out IAudioEndpointVolume aev);
  int OpenPropertyStore(int access, out IPropertyStore store);
  int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}
[StructLayout(LayoutKind.Sequential, Pack = 4)] struct PropKey { public Guid fmtid; public int pid; }
[StructLayout(LayoutKind.Explicit, Size = 24)] struct PropVar { [FieldOffset(0)] public short vt; [FieldOffset(8)] public IntPtr p; }
[Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IPropertyStore { int f(); int g(); int GetValue(ref PropKey key, out PropVar v); }
[Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceCollection { int GetCount(out int n); int Item(int i, out IMMDevice dev); }
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator { int EnumAudioEndpoints(int dataFlow, int stateMask, out IMMDeviceCollection all); int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint); }
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceAny { int Activate(ref Guid id, int clsCtx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); }
[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionManager2 { int f(); int g(); int GetSessionEnumerator(out IAudioSessionEnumerator e); }
[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionEnumerator { int GetCount(out int n); int GetSession(int i, [MarshalAs(UnmanagedType.IUnknown)] out object s); }
[Guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioSessionControl2 { int GetState(out int s); int b(); int c(); int d(); int e(); int f(); int g(); int h(); int i(); int j(); int k(); int GetProcessId(out uint pid); }
// What the volume mixer in Windows Settings uses to give one program its own output.
[Guid("ab3d4648-e242-459f-b02f-541c70306324"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)]
interface IAudioPolicyConfig {
  int a(); int b(); int c(); int d(); int e(); int f(); int g(); int h(); int i(); int j(); int k(); int l(); int m(); int n(); int o(); int p(); int q(); int r(); int s();
  [PreserveSig] int SetPersistedDefaultAudioEndpoint(uint pid, int flow, int role, IntPtr deviceId);
}
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumeratorComObject { }
public static class TvboxAudio {
  [DllImport("ole32.dll")] static extern int PropVariantClear(ref PropVar v);
  // "" = the Windows default output, otherwise the active output with exactly this name
  public static string Target = "";
  static string Name(IMMDevice dev) {
    IPropertyStore store;
    if (dev.OpenPropertyStore(0, out store) != 0) return "";
    var key = new PropKey { fmtid = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"), pid = 14 };
    PropVar v;
    if (store.GetValue(ref key, out v) != 0) return "";
    string s = v.vt == 31 ? Marshal.PtrToStringUni(v.p) : "";
    PropVariantClear(ref v);
    return s;
  }
  static IMMDevice Find(IMMDeviceEnumerator enumerator) {
    IMMDeviceCollection all; int n; IMMDevice found = null;
    Marshal.ThrowExceptionForHR(enumerator.EnumAudioEndpoints(0, 1, out all));
    Marshal.ThrowExceptionForHR(all.GetCount(out n));
    for (int i = 0; i < n; i++) {
      IMMDevice dev;
      if (all.Item(i, out dev) != 0 || Name(dev) != Target) continue;
      if (found != null) return null; // two outputs with one name: never guess
      found = dev;
    }
    return found;
  }
  public static bool Exists() { return Target == "" || Find(new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator) != null; }
  // Where the process is really playing right now: Windows knows, the player only believes.
  public static string Route(uint pid) {
    IMMDeviceCollection all; int n; bool here = false, elsewhere = false;
    Marshal.ThrowExceptionForHR((new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator).EnumAudioEndpoints(0, 1, out all));
    Marshal.ThrowExceptionForHR(all.GetCount(out n));
    for (int i = 0; i < n; i++) {
      IMMDevice dev; object o; IAudioSessionEnumerator list; int count;
      if (all.Item(i, out dev) != 0) continue;
      var id = typeof(IAudioSessionManager2).GUID;
      if (((IMMDeviceAny)(object)dev).Activate(ref id, 23, IntPtr.Zero, out o) != 0) continue;
      if (((IAudioSessionManager2)o).GetSessionEnumerator(out list) != 0 || list.GetCount(out count) != 0) continue;
      for (int j = 0; j < count; j++) {
        object s; int state; uint owner;
        if (list.GetSession(j, out s) != 0) continue;
        var c = (IAudioSessionControl2)s;
        if (c.GetState(out state) != 0 || state != 1) continue;
        c.GetProcessId(out owner);
        if (owner != pid) continue;
        if (Name(dev) == Target) here = true; else elsewhere = true;
      }
    }
    return elsewhere ? "other" : here ? "target" : "idle";
  }
  [DllImport("combase.dll")] static extern int RoGetActivationFactory(IntPtr name, ref Guid iid, [MarshalAs(UnmanagedType.IInspectable)] out object o);
  [DllImport("combase.dll", CharSet = CharSet.Unicode)] static extern int WindowsCreateString(string s, int n, out IntPtr h);
  [DllImport("combase.dll")] static extern int WindowsDeleteString(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h, int flags, System.Text.StringBuilder s, ref int size);
  static string Exe(uint pid) {
    IntPtr p = OpenProcess(0x1000, false, pid);
    if (p == IntPtr.Zero) return "";
    try {
      var sb = new System.Text.StringBuilder(1024); int size = sb.Capacity;
      return QueryFullProcessImageName(p, 0, sb, ref size) ? sb.ToString() : "";
    } finally { CloseHandle(p); }
  }
  // Windows refuses (E_INVALIDARG) until the process has opened sound for the first time.
  static bool Persist(uint pid, string device) {
    string n = "Windows.Media.Internal.AudioPolicyConfig"; IntPtr name, id = IntPtr.Zero; object o;
    Marshal.ThrowExceptionForHR(WindowsCreateString(n, n.Length, out name));
    try {
      var iid = typeof(IAudioPolicyConfig).GUID;
      Marshal.ThrowExceptionForHR(RoGetActivationFactory(name, ref iid, out o));
      if (device != "") Marshal.ThrowExceptionForHR(WindowsCreateString(device, device.Length, out id));
      var policy = (IAudioPolicyConfig)o;
      return policy.SetPersistedDefaultAudioEndpoint(pid, 0, 0, id) == 0 & policy.SetPersistedDefaultAudioEndpoint(pid, 0, 1, id) == 0;
    } finally { WindowsDeleteString(name); if (id != IntPtr.Zero) WindowsDeleteString(id); }
  }
  // Another program's sound: give it the target output (or take that choice back). Answers where it
  // was heard at this moment: a program that keeps its old stream follows only after a restart.
  public static string App(string exe, bool release) {
    var enumerator = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
    IMMDeviceCollection all; int n; bool here = false, other = false, playingHere = false, playingOther = false;
    var pids = new System.Collections.Generic.HashSet<uint>();
    Marshal.ThrowExceptionForHR(enumerator.EnumAudioEndpoints(0, 1, out all));
    Marshal.ThrowExceptionForHR(all.GetCount(out n));
    for (int i = 0; i < n; i++) {
      IMMDevice dev; object o; IAudioSessionEnumerator list; int count;
      if (all.Item(i, out dev) != 0) continue;
      var id = typeof(IAudioSessionManager2).GUID;
      if (((IMMDeviceAny)(object)dev).Activate(ref id, 23, IntPtr.Zero, out o) != 0) continue;
      if (((IAudioSessionManager2)o).GetSessionEnumerator(out list) != 0 || list.GetCount(out count) != 0) continue;
      bool target = Name(dev) == Target;
      for (int j = 0; j < count; j++) {
        object s; int state; uint owner;
        if (list.GetSession(j, out s) != 0) continue;
        var c = (IAudioSessionControl2)s;
        if (c.GetState(out state) != 0 || state == 2) continue;
        c.GetProcessId(out owner);
        if (owner == 0 || !string.Equals(Exe(owner), exe, StringComparison.OrdinalIgnoreCase)) continue;
        pids.Add(owner);
        if (target) { here = true; playingHere |= state == 1; } else { other = true; playingOther |= state == 1; }
      }
    }
    if (pids.Count == 0) return "idle";
    string device = "";
    if (!release) {
      Find(enumerator).GetId(out device);
      device = @"\\?\SWD#MMDEVAPI#" + device + "#{e6327cad-dcec-4949-ae8a-991e976a79d2}";
    }
    if (release || other) foreach (uint pid in pids) if (!Persist(pid, device)) return "refused";
    return playingOther ? "other" : playingHere ? "target" : here ? "target" : "other";
  }
  static IAudioEndpointVolume Vol() {
    var enumerator = new MMDeviceEnumeratorComObject() as IMMDeviceEnumerator;
    IMMDevice dev = null;
    if (Target != "") dev = Find(enumerator);
    else Marshal.ThrowExceptionForHR(enumerator.GetDefaultAudioEndpoint(0, 1, out dev));
    IAudioEndpointVolume epv = null;
    var epvid = typeof(IAudioEndpointVolume).GUID;
    Marshal.ThrowExceptionForHR(dev.Activate(ref epvid, 23, 0, out epv));
    return epv;
  }
  public static float GetVolume() { float v = -1; Marshal.ThrowExceptionForHR(Vol().GetMasterVolumeLevelScalar(out v)); return v; }
  public static void SetVolume(float v) { Marshal.ThrowExceptionForHR(Vol().SetMasterVolumeLevelScalar(v, Guid.Empty)); }
  public static bool GetMute() { bool m; Marshal.ThrowExceptionForHR(Vol().GetMute(out m)); return m; }
  public static void SetMute(bool m) { Marshal.ThrowExceptionForHR(Vol().SetMute(m, Guid.Empty)); }
}
'@
$inv = [Globalization.CultureInfo]::InvariantCulture
[Console]::Out.WriteLine('ready')
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($line -eq $null) { break }
  try {
    $p = $line.Split(' ')
    # last word: base64 of the output name, "-" = the default output
    $b = $p[$p.Length - 1]
    [TvboxAudio]::Target = if ($b -eq '-') { '' } else { [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($b)) }
    if (-not [TvboxAudio]::Exists()) { [Console]::Out.WriteLine('none'); continue }
    if ($p[0] -eq 'route') { [Console]::Out.WriteLine('route ' + [TvboxAudio]::Route([uint32]$p[1])); continue }
    if ($p[0] -eq 'app' -or $p[0] -eq 'free') {
      $exe = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($p[1]))
      [Console]::Out.WriteLine('app ' + [TvboxAudio]::App($exe, $p[0] -eq 'free')); continue
    }
    if ($p[0] -eq 'set') { [TvboxAudio]::SetVolume([float]::Parse($p[1], $inv)) }
    elseif ($p[0] -eq 'mute') { [TvboxAudio]::SetMute($p[1] -eq '1') }
    $v = [TvboxAudio]::GetVolume().ToString($inv)
    $m = if ([TvboxAudio]::GetMute()) { '1' } else { '0' }
    [Console]::Out.WriteLine("ok $v $m")
  } catch {
    [Console]::Out.WriteLine('err')
  }
}
`;

export type AudioRoute = 'target' | 'other' | 'idle';

export interface VolumeState {
  volume: number;
  muted: boolean;
}

/** Chromium adds the USB id to the Windows name of an output: "Music (UR22C) (0499:172e)". */
export const windowsOutputName = (label: string) => label.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/i, '');

/** OS master volume (of the default output, or on Windows of a chosen one). Falls back to an in-memory value when the OS API is unavailable. */
export class SystemVolume {
  private ps: ChildProcessWithoutNullStreams | null = null;
  private queue: ((line: string) => void)[] = [];
  private buf = '';
  state: VolumeState = { volume: 0.5, muted: false };
  available = true;
  /** Windows: the output has answered, so `state` is its real volume. */
  found = false;
  private target = '';

  /** Windows only: steer this output instead of the default one. */
  setTarget(label: string): void {
    const name = windowsOutputName(label);
    if (name === this.target) return;
    this.target = name;
    this.found = false;
    this.want = null;
  }

  private startPs(): ChildProcessWithoutNullStreams | null {
    if (process.platform !== 'win32') return null;
    if (this.ps && !this.ps.killed) return this.ps;
    const scriptFile = path.join(os.tmpdir(), this.target ? 'tvbox-volume-output.ps1' : 'tvbox-volume.ps1');
    try {
      fs.writeFileSync(scriptFile, PS_SCRIPT.replace(/\r?\n/g, '\r\n'), 'utf-8');
    } catch {
      this.available = false;
      return null;
    }
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptFile], {
      windowsHide: true,
    });
    ps.stdout.setEncoding('utf-8');
    ps.stdout.on('data', (d: string) => {
      this.buf += d;
      let i: number;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        if (line === 'ready' || !line) continue;
        const cb = this.queue.shift();
        cb?.(line);
      }
    });
    ps.on('exit', () => {
      this.ps = null;
      for (const cb of this.queue.splice(0)) cb('err');
    });
    ps.on('error', () => {
      this.available = false;
    });
    this.ps = ps;
    return ps;
  }

  private async psCommand(cmd: string): Promise<VolumeState | null> {
    const line = await this.ask(cmd);
    if (line === null) return null;
    const m = /^ok ([\d.]+) ([01])/.exec(line);
    if (m) this.found = true;
    else if (line === 'none') this.found = false;
    return m ? { volume: Number(m[1]), muted: m[2] === '1' } : null;
  }

  private ask(cmd: string): Promise<string | null> {
    const ps = this.startPs();
    if (!ps) return Promise.resolve(null);
    const target = this.target;
    return new Promise((resolve) => {
      const t = setTimeout(() => resolve(null), 8000);
      this.queue.push((line) => {
        clearTimeout(t);
        // the output was changed meanwhile: this answer is about the previous one
        resolve(target === this.target ? line : null);
      });
      ps.stdin.write(`${cmd} ${target ? Buffer.from(target, 'utf-8').toString('base64') : '-'}\r\n`);
    });
  }

  async refresh(): Promise<VolumeState> {
    if (this.applying) return this.state;
    const s = await this.read();
    // a change from the remote started meanwhile: that one wins over the older reading
    if (s && !this.applying) this.state = s;
    return this.state;
  }

  private async read(): Promise<VolumeState | null> {
    try {
      if (process.platform === 'win32') return await this.psCommand('get');
      if (process.platform === 'darwin') {
        const out = await run('osascript', ['-e', 'get volume settings']);
        const v = /output volume:(\d+)/.exec(out);
        const m = /output muted:(true|false)/.exec(out);
        return v ? { volume: Number(v[1]) / 100, muted: m?.[1] === 'true' } : null;
      }
      const out = await run('pactl', ['get-sink-volume', '@DEFAULT_SINK@']);
      const mute = await run('pactl', ['get-sink-mute', '@DEFAULT_SINK@']);
      const v = /(\d+)%/.exec(out);
      return v ? { volume: Number(v[1]) / 100, muted: /yes/.test(mute) } : null;
    } catch {
      return null;
    }
  }

  /** Volume asked for but not yet handed to the OS (presses in a row collapse into the last one). */
  private want: number | null = null;
  private applying: Promise<void> | null = null;

  /**
   * Answers at once with the new volume; the OS is updated in the background. Several quick
   * changes (phone volume keys held down) end in one OS call with the latest value instead of a
   * queue — and late OS answers no longer drag the reported volume back to an older value.
   */
  async setVolume(volume: number): Promise<VolumeState> {
    const v = Math.max(0, Math.min(1, volume));
    this.state = { volume: v, muted: false };
    this.want = v;
    if (!this.applying) this.applying = this.apply().finally(() => (this.applying = null));
    return this.state;
  }

  /** Windows: where this process is really playing now; null when it cannot be told. */
  async route(pid: number): Promise<AudioRoute | null> {
    const line = this.target ? await this.ask(`route ${pid}`) : null;
    const m = /^route (target|other|idle)$/.exec(line || '');
    return m ? (m[1] as AudioRoute) : null;
  }

  /**
   * Windows: another program (by its exe) plays into the chosen output from now on, as if picked in
   * the volume mixer. Answers where it is heard now; 'idle' — it has not opened sound yet.
   */
  async appRoute(exe: string, release = false): Promise<AudioRoute | null> {
    if (process.platform !== 'win32' || !this.target) return null;
    const line = await this.ask(`${release ? 'free' : 'app'} ${Buffer.from(exe, 'utf-8').toString('base64')}`);
    const m = /^app (target|other|idle)$/.exec(line || '');
    return m ? (m[1] as AudioRoute) : null;
  }

  /** Wait until the OS has the last requested volume (tests, shutdown). */
  async settled(): Promise<VolumeState> {
    while (this.applying) await this.applying;
    return this.state;
  }

  private async apply(): Promise<void> {
    while (this.want !== null) {
      const v = this.want;
      this.want = null;
      try {
        if (process.platform === 'win32') {
          const s = (await this.psCommand(`set ${v.toFixed(3)}`)) && (await this.psCommand('mute 0'));
          if (s && this.want === null) this.state = s;
        } else if (process.platform === 'darwin') {
          await run('osascript', ['-e', `set volume output volume ${Math.round(v * 100)} without output muted`]);
        } else {
          await run('pactl', ['set-sink-volume', '@DEFAULT_SINK@', `${Math.round(v * 100)}%`]);
          await run('pactl', ['set-sink-mute', '@DEFAULT_SINK@', '0']);
        }
      } catch {
        // keep the in-memory value
      }
    }
  }

  async setMuted(muted: boolean): Promise<VolumeState> {
    this.state = { ...this.state, muted };
    try {
      if (process.platform === 'win32') {
        const s = await this.psCommand(`mute ${muted ? 1 : 0}`);
        if (s) this.state = s;
      } else if (process.platform === 'darwin') {
        await run('osascript', ['-e', `set volume output muted ${muted}`]);
      } else {
        await run('pactl', ['set-sink-mute', '@DEFAULT_SINK@', muted ? '1' : '0']);
      }
    } catch {
      // ignore
    }
    return this.state;
  }

  dispose(): void {
    try {
      this.ps?.stdin.end();
      this.ps?.kill();
    } catch {
      // ignore
    }
  }
}

export async function powerAction(action: Exclude<PowerAction, 'restart-app'>): Promise<void> {
  if (process.platform === 'win32') {
    if (action === 'sleep') {
      await run('powershell.exe', [
        '-NoProfile',
        '-Command',
        "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Application]::SetSuspendState('Suspend', $false, $false)",
      ]);
    } else {
      await run('shutdown.exe', [action === 'shutdown' ? '/s' : '/r', '/t', '0', '/f']);
    }
  } else if (process.platform === 'darwin') {
    const map = { sleep: 'sleep', shutdown: 'shut down', reboot: 'restart' } as const;
    await run('osascript', ['-e', `tell app "System Events" to ${map[action]}`]);
  } else {
    const map = { sleep: 'suspend', shutdown: 'poweroff', reboot: 'reboot' } as const;
    await run('systemctl', [map[action]]);
  }
}

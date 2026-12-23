const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");

function psLiteral(value) {
  return `'${String(value).replaceAll("'", "''")}'`;
}

function encodedScript(script) {
  return Buffer.from(script, "utf16le").toString("base64");
}

function execResult(command, args, options) {
  return new Promise((resolve, reject) => {
    execFile(command, args, options, (error, stdout) => {
      // Native errors may contain configuration paths. Return only actionable copy.
      if (error) reject(new Error("Windows could not complete the VPN action. Approve the administrator prompt and check that WireGuard is installed."));
      else resolve(String(stdout || "").trim());
    });
  });
}

class WindowsVpnAdapter {
  constructor({ platform = process.platform, environment = process.env, execute = execResult, fetchImpl = fetch } = {}) {
    this.platform = platform;
    this.execute = execute;
    this.fetchImpl = fetchImpl;
    this.environment = environment;
    this.restartRequired = false;
    const root = environment.SystemRoot || "C:\\Windows";
    this.powershell = path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    this.msiexec = path.win32.join(root, "System32", "msiexec.exe");
    this.binaryPath = path.win32.join(environment.ProgramW6432 || environment.ProgramFiles || "C:\\Program Files", "WireGuard", "wireguard.exe");
    this.probe = null;
    this.probeAt = 0;
  }

  availability() {
    const installed = this.platform === "win32" && fs.existsSync(this.binaryPath);
    return {
      supported: this.platform === "win32",
      automaticInstall: this.platform === "win32",
      installed,
      available: installed && !this.restartRequired,
      restartRequired: this.restartRequired,
      message: this.platform !== "win32"
        ? "Whole-device VPN is available on macOS and Windows. App only remains available here."
        : this.restartRequired ? "WireGuard is installed. Restart Windows before using whole-device VPN."
        : "Whole-device VPN needs WireGuard. Install it here automatically, then approve the Windows administrator prompt."
    };
  }

  nativeArchitecture() {
    const architecture = String(this.environment.PROCESSOR_ARCHITEW6432 || this.environment.PROCESSOR_ARCHITECTURE || process.arch).toLowerCase();
    if (["amd64", "x64"].includes(architecture)) return "amd64";
    if (architecture === "arm64") return "arm64";
    if (["x86", "ia32"].includes(architecture)) return "x86";
    throw new Error("This Windows processor is not supported by the WireGuard installer.");
  }

  async verifySignedFile(filePath, label) {
    try {
      await this.run(`
        $ErrorActionPreference = 'Stop'
        $signature = Get-AuthenticodeSignature -LiteralPath ${psLiteral(filePath)}
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|,\\s*)O=WireGuard LLC(,|$)') { exit 1 }
      `, 60_000);
    } catch {
      throw new Error(`The WireGuard ${label} signature could not be verified. It was not run.`);
    }
  }

  verifyInstaller(filePath) { return this.verifySignedFile(filePath, "installer"); }
  verifyClient() { return this.verifySignedFile(this.binaryPath, "application"); }

  async installClient(filePath) {
    // Verify again immediately before elevation, and once more inside the elevated process.
    await this.verifyInstaller(filePath);
    const elevated = `
      $ErrorActionPreference = 'Stop'
      try {
        $installer = ${psLiteral(filePath)}
        $signature = Get-AuthenticodeSignature -LiteralPath $installer
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|,\\s*)O=WireGuard LLC(,|$)') { exit 2 }
        $process = Start-Process -FilePath ${psLiteral(this.msiexec)} -ArgumentList @('/i', ('"' + $installer + '"'), '/qn', '/norestart', 'DO_NOT_LAUNCH=1') -Wait -PassThru
        exit $process.ExitCode
      } catch { exit 3 }
    `;
    let output;
    try {
      output = await this.run(`
        $ErrorActionPreference = 'Stop'
        $process = Start-Process -FilePath ${psLiteral(this.powershell)} -ArgumentList @('-NoProfile', '-NonInteractive', '-EncodedCommand', ${psLiteral(encodedScript(elevated))}) -Verb RunAs -Wait -PassThru
        if ($process.ExitCode -notin @(0, 3010)) { exit $process.ExitCode }
        @{ restartRequired = ($process.ExitCode -eq 3010) } | ConvertTo-Json -Compress
      `, 10 * 60 * 1000);
    } catch {
      throw new Error("WireGuard installation was cancelled or failed. Approve the Windows administrator prompt, finish any other installation, then try Install WireGuard again.");
    }
    const result = JSON.parse(output.replace(/^\uFEFF/, ""));
    this.restartRequired = Boolean(result.restartRequired);
    return { restartRequired: this.restartRequired };
  }

  async run(script, timeout = 15_000) {
    if (this.platform !== "win32") throw new Error("Whole-device VPN is currently available on Windows.");
    return this.execute(this.powershell, ["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedScript(script)], {
      encoding: "utf8", timeout, windowsHide: true, maxBuffer: 256 * 1024
    });
  }

  async status(name) {
    if (this.platform !== "win32") return { exists: false, running: false, healthy: false };
    const output = await this.run(`
      $ErrorActionPreference = 'Stop'
      $service = Get-Service -Name ${psLiteral(`WireGuardTunnel$${name}`)} -ErrorAction SilentlyContinue
      $running = $null -ne $service -and $service.Status -eq 'Running'
      $routes = @()
      if ($running) { $routes = @(Get-NetRoute -InterfaceAlias ${psLiteral(name)} -ErrorAction SilentlyContinue) }
      $routed = $running -and ($routes.DestinationPrefix -contains '0.0.0.0/0') -and ($routes.DestinationPrefix -contains '::/0')
      @{ exists = ($null -ne $service); running = $running; routed = $routed } | ConvertTo-Json -Compress
    `);
    const status = JSON.parse(output.replace(/^\uFEFF/, ""));
    let healthy = false;
    if (status.routed) {
      if (!this.probe || Date.now() - this.probeAt > 10_000) {
        this.probeAt = Date.now();
        this.probe = this.fetchImpl("https://api.ipify.org?format=json", { signal: AbortSignal.timeout(3500) })
          .then(async (response) => response.ok && Boolean((await response.json()).ip))
          .catch(() => false);
      }
      healthy = await this.probe;
    } else {
      this.probe = null;
    }
    return { exists: Boolean(status.exists), running: Boolean(status.running), healthy };
  }

  async change(action, name, configPath) {
    if (!this.availability().available) throw new Error(this.availability().message);
    if (!["install", "remove"].includes(action) || !/^TunnelDeck-[a-f0-9]{12}$/.test(name)) {
      throw new Error("The whole-device VPN action is invalid.");
    }
    const operation = action === "install" ? `
      $config = ${psLiteral(configPath)}
      if ((Get-Content -LiteralPath $config -Raw) -match '(?im)^\\s*(PreUp|PostUp|PreDown|PostDown)\\s*=') { exit 2 }
      $acl = New-Object System.Security.AccessControl.FileSecurity
      foreach ($sid in @('__OWNER_SID__', 'S-1-5-18', 'S-1-5-32-544')) {
        $identity = New-Object System.Security.Principal.SecurityIdentifier($sid)
        $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($identity, 'FullControl', 'Allow')
        $acl.AddAccessRule($rule)
      }
      $acl.SetAccessRuleProtection($true, $false)
      Set-Acl -LiteralPath $config -AclObject $acl
      & $wireguard '/installtunnelservice' $config
    ` : `& $wireguard '/uninstalltunnelservice' ${psLiteral(name)}`;
    const elevated = `
      $ErrorActionPreference = 'Stop'
      try {
        $wireguard = ${psLiteral(this.binaryPath)}
        $signature = Get-AuthenticodeSignature -LiteralPath $wireguard
        if ($signature.Status -ne 'Valid' -or $signature.SignerCertificate.Subject -notmatch '(^|,\\s*)O=WireGuard LLC(,|$)') { exit 3 }
        ${operation}
        if ($LASTEXITCODE -ne 0) { exit 4 }
        exit 0
      } catch { exit 5 }
    `;
    await this.run(`
      $ErrorActionPreference = 'Stop'
      $script = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String(${psLiteral(encodedScript(elevated))}))
      $script = $script.Replace('__OWNER_SID__', [Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
      $encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))
      $process = Start-Process -FilePath ${psLiteral(this.powershell)} -ArgumentList @('-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded) -Verb RunAs -Wait -PassThru
      exit $process.ExitCode
    `, 180_000);
    this.probe = null;
  }

  install(name, configPath) { return this.change("install", name, configPath); }
  remove(name) { return this.change("remove", name); }
}

module.exports = { WindowsVpnAdapter, psLiteral, encodedScript };

import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);

const script = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$request = $env:WORKBENCH_UI_REQUEST | ConvertFrom-Json
$root = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr][long]$request.handle)
if ($null -eq $root -or $root.Current.Name -cne $request.title) { throw 'The selected window changed or closed.' }
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$queue = New-Object 'System.Collections.Generic.Queue[object]'
$queue.Enqueue($root)
$items = New-Object 'System.Collections.Generic.List[object]'
$selected = $null
for ($visited = 0; $queue.Count -gt 0 -and $visited -lt 100; $visited++) {
    $item = $queue.Dequeue()
    $current = $item.Current
    $reference = $item.GetRuntimeId() -join ','
    if ($request.action -eq 'read' -and -not $current.IsOffscreen) {
        $supported = @($item.GetSupportedPatterns() | ForEach-Object { $_.ProgrammaticName })
        $entry = @{
            ref = $reference
            name = if ($current.IsPassword) { '' } else { $current.Name.Substring(0, [Math]::Min(160, $current.Name.Length)) }
            control = $current.ControlType.ProgrammaticName
            enabled = $current.IsEnabled
            actions = $supported
        }
        $items.Add($entry)
    } elseif ($reference -ceq $request.ref) {
        $selected = $item
        break
    }
    if ($queue.Count -lt 100) {
        $child = $walker.GetFirstChild($item)
        while ($null -ne $child -and $queue.Count -lt 100) {
            $queue.Enqueue($child)
            $child = $walker.GetNextSibling($child)
        }
    }
}
if ($request.action -eq 'read') {
    ConvertTo-Json -Compress -Depth 4 -InputObject @{ controls = @($items.ToArray()) }
    exit
}
if ($null -eq $selected -or -not $selected.Current.IsEnabled -or $selected.Current.IsOffscreen -or $selected.Current.IsPassword) { throw 'The control is unavailable or protected.' }
if ($request.action -eq 'describe') {
    ConvertTo-Json -Compress -InputObject @{ name = $selected.Current.Name; control = $selected.Current.ControlType.ProgrammaticName }
    exit
}
if ($selected.Current.Name -cne $request.controlName) { throw 'The selected control changed before execution.' }
switch ($request.action) {
    'invoke' {
        $pattern = $selected.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern)
        $pattern.Invoke()
    }
    'set-value' {
        $pattern = $selected.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
        if ($pattern.Current.IsReadOnly) { throw 'The selected control is read-only.' }
        $pattern.SetValue([string]$request.text)
    }
    'scroll' {
        $pattern = $selected.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern)
        $amount = if ($request.direction -eq 'up') { [System.Windows.Automation.ScrollAmount]::SmallDecrement } else { [System.Windows.Automation.ScrollAmount]::SmallIncrement }
        $pattern.Scroll([System.Windows.Automation.ScrollAmount]::NoAmount, $amount)
    }
    default { throw 'Unsupported accessibility action.' }
}
ConvertTo-Json -Compress -InputObject @{ completed = $request.action }
`;

export async function windowsAccessibility(source, args, signal) {
    const handle = /^window:(\d+):\d+$/.exec(source.id)?.[1];
    if (!handle) throw new Error('The selected window does not expose a Windows accessibility handle.');
    const executable = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const { stdout } = await execute(executable, ['-NoProfile', '-NonInteractive', '-Command', script], {
        windowsHide: true, timeout: 10000, maxBuffer: 256 * 1024, signal,
        env: {
            SystemRoot: process.env.SystemRoot,
            WINDIR: process.env.WINDIR,
            TEMP: process.env.TEMP,
            WORKBENCH_UI_REQUEST: JSON.stringify({ ...args, handle, title: source.name })
        }
    }).catch(error => {
        throw new Error(error.stderr?.trim().slice(0, 300) || 'Windows accessibility did not complete the action.');
    });
    return JSON.parse(stdout.trim());
}

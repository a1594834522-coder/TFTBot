$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Drawing
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class TftForeground {
    [StructLayout(LayoutKind.Sequential)] public struct Rect { public int left, top, right, bottom; }
    [StructLayout(LayoutKind.Sequential)] public struct Point { public int x, y; }
    [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll")] public static extern bool ClientToScreen(IntPtr window, ref Point origin);
    [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr handle, StringBuilder text, int size);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetClassName(IntPtr handle, StringBuilder text, int size);
}
'@

$ocrType = [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime]
$decoderType = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime]
$bitmapType = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Foundation, ContentType=WindowsRuntime]
$resultType = [Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime]
$streamType = [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime]
$writerType = [Windows.Storage.Streams.DataWriter, Windows.Storage.Streams, ContentType=WindowsRuntime]
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethodDefinition -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
$ocr = $ocrType::TryCreateFromUserProfileLanguages()

function Wait-WinRT($operation, [Type]$result) {
    $task = $asTask.MakeGenericMethod($result).Invoke($null, @($operation))
    return $task.GetAwaiter().GetResult()
}

function Get-GameWindow {
    $handle = [TftForeground]::GetForegroundWindow()
    $title = [Text.StringBuilder]::new(256)
    $class = [Text.StringBuilder]::new(256)
    [void][TftForeground]::GetWindowText($handle, $title, $title.Capacity)
    [void][TftForeground]::GetClassName($handle, $class, $class.Capacity)
    if ($title.ToString().Trim() -eq 'TFT' -and $class.ToString() -eq 'UnrealWindow') {
        return $handle.ToInt64().ToString()
    }
    return $null
}

function Get-GameBounds([string]$game) {
    if (!$game) { return $null }
    $dpi = [TftForeground]::SetThreadDpiAwarenessContext([IntPtr](-4))
    try {
        $handle = [IntPtr]([long]$game)
        $bounds = [TftForeground+Rect]::new()
        $origin = [TftForeground+Point]::new()
        if ([TftForeground]::GetClientRect($handle,[ref]$bounds) -and [TftForeground]::ClientToScreen($handle,[ref]$origin)) {
            return @{x=$origin.x;y=$origin.y;width=$bounds.right;height=$bounds.bottom}
        }
    } finally { [void][TftForeground]::SetThreadDpiAwarenessContext($dpi) }
}

function Read-Names([string]$png) {
    if ($null -eq $ocr) { throw 'Windows OCR is unavailable' }
    $stream = [Activator]::CreateInstance($streamType)
    $writer = [Activator]::CreateInstance($writerType, @($stream))
    $bitmap = $null
    try {
        $writer.WriteBytes([Convert]::FromBase64String($png))
        [void](Wait-WinRT ($writer.StoreAsync()) ([uint32]))
        [void]$writer.DetachStream()
        $stream.Seek(0)
        $decoder = Wait-WinRT ($decoderType::CreateAsync($stream)) $decoderType
        $bitmap = Wait-WinRT ($decoder.GetSoftwareBitmapAsync()) $bitmapType
        $result = Wait-WinRT ($ocr.RecognizeAsync($bitmap)) $resultType
        foreach ($line in $result.Lines) {
            foreach ($word in $line.Words) {
                $box = $word.BoundingRect
                @{ text = $word.Text; x = $box.X; y = $box.Y; width = $box.Width; height = $box.Height }
            }
        }
    } finally {
        if ($null -ne $bitmap) { $bitmap.Dispose() }
        $writer.Dispose()
        $stream.Dispose()
    }
}

function Get-GameStrip {
    $previousDpi = [TftForeground]::SetThreadDpiAwarenessContext([IntPtr](-4))
    $bitmap = $null
    $graphics = $null
    $stream = $null
    try {
        $game = Get-GameWindow
        if (!$game) { return $null }
        $handle = [IntPtr]([long]$game)
        $bounds = [TftForeground+Rect]::new()
        $origin = [TftForeground+Point]::new()
        if (![TftForeground]::GetClientRect($handle,[ref]$bounds) -or ![TftForeground]::ClientToScreen($handle,[ref]$origin)) { return $null }
        $w = $bounds.right
        $h = $bounds.bottom
        if ($h -lt 480 -or $h -gt 4320 -or $w -lt 640 -or $w -gt 8192) { return $null }
        $sw = [int][Math]::Round($h*.36)
        $sh = [int][Math]::Round($h*.645)
        $x = $w-$sw
        $y = [int][Math]::Round($h*.135)
        $bitmap = [Drawing.Bitmap]::new($sw,$sh)
        $graphics = [Drawing.Graphics]::FromImage($bitmap)
        $graphics.CopyFromScreen($origin.x+$x,$origin.y+$y,0,0,$bitmap.Size)
        $at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        if ((Get-GameWindow) -ne $game) { return $null }
        $stream = [IO.MemoryStream]::new()
        $bitmap.Save($stream,[Drawing.Imaging.ImageFormat]::Png)
        return @{ window=$game; width=$w; height=$h; x=$x; y=$y; at=$at; png=[Convert]::ToBase64String($stream.ToArray()) }
    } finally {
        if ($stream) { $stream.Dispose() }
        if ($graphics) { $graphics.Dispose() }
        if ($bitmap) { $bitmap.Dispose() }
        [void][TftForeground]::SetThreadDpiAwarenessContext($previousDpi)
    }
}

while ($null -ne ($line = [Console]::ReadLine())) {
    $id = $null
    try {
        $request = ConvertFrom-Json -InputObject $line
        $id = $request.id
        if ($request.action -eq 'foreground') {
            $game = Get-GameWindow
            $result = @{ id = $id; window = $game; bounds = Get-GameBounds $game }
        } elseif ($request.action -eq 'strip') {
            $result = @{ id = $id; strip = Get-GameStrip }
        } elseif ($request.action -eq 'recognize' -and $request.png) {
            $result = @{ id = $id; words = @(Read-Names $request.png) }
        } else {
            throw 'Unknown leaderboard request'
        }
    } catch {
        $result = @{ id = $id; error = $_.Exception.Message }
    }
    [Console]::WriteLine((ConvertTo-Json -InputObject $result -Compress -Depth 5))
}

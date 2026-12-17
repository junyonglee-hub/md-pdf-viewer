# Draws the app icon (red tile, white page with folded corner and text lines) and writes a multi-size .ico.
param([string]$Out = (Join-Path $PSScriptRoot 'app.ico'))
Add-Type -AssemblyName System.Drawing

function P([double]$x, [double]$y) { [System.Drawing.PointF]::new($x, $y) }

function New-IconPng([int]$size) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = 'AntiAlias'
    $s = $size; $w = $s - 1
    $r = [math]::Max(2, $s * 0.22)
    $tile = New-Object System.Drawing.Drawing2D.GraphicsPath
    $tile.AddArc(0, 0, $r * 2, $r * 2, 180, 90)
    $tile.AddArc($w - $r * 2, 0, $r * 2, $r * 2, 270, 90)
    $tile.AddArc($w - $r * 2, $w - $r * 2, $r * 2, $r * 2, 0, 90)
    $tile.AddArc(0, $w - $r * 2, $r * 2, $r * 2, 90, 90)
    $tile.CloseFigure()
    $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush (P 0 0), (P $s $s), ([System.Drawing.Color]::FromArgb(255, 229, 72, 77)), ([System.Drawing.Color]::FromArgb(255, 165, 29, 54))
    $g.FillPath($brush, $tile)

    # page with folded corner
    $l = $s * 0.27; $t = $s * 0.17; $rt = $s * 0.73; $b = $s * 0.83; $f = $s * 0.16
    $page = New-Object System.Drawing.Drawing2D.GraphicsPath
    $page.AddPolygon([System.Drawing.PointF[]]@((P $l $t), (P ($rt - $f) $t), (P $rt ($t + $f)), (P $rt $b), (P $l $b)))
    $g.FillPath([System.Drawing.Brushes]::White, $page)
    $fold = [System.Drawing.Color]::FromArgb(255, 245, 190, 195)
    $g.FillPolygon((New-Object System.Drawing.SolidBrush $fold), [System.Drawing.PointF[]]@((P ($rt - $f) $t), (P ($rt - $f) ($t + $f)), (P $rt ($t + $f))))

    # text lines
    if ($s -ge 20) {
        $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 196, 49, 75)), ([math]::Max(1.2, $s * 0.045))
        $pen.StartCap = 'Round'; $pen.EndCap = 'Round'
        $x1 = $l + $s * 0.08; $x2 = $rt - $s * 0.08
        foreach ($k in 0..3) {
            $y = $t + $f + $s * 0.07 + $k * $s * 0.105
            $xe = if ($k -eq 3) { $x1 + ($x2 - $x1) * 0.6 } else { $x2 }
            $g.DrawLine($pen, $x1, $y, $xe, $y)
        }
    }
    $g.Dispose()
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    return ,$ms.ToArray()
}

$sizes = 16, 20, 24, 32, 40, 48, 64, 128, 256
$pngs = foreach ($sz in $sizes) { ,(New-IconPng $sz) }
$fs = [System.IO.File]::Create($Out)
$bw = New-Object System.IO.BinaryWriter $fs
$bw.Write([uint16]0); $bw.Write([uint16]1); $bw.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
    $sz = $sizes[$i]; $len = $pngs[$i].Length
    $bb = if ($sz -ge 256) { 0 } else { $sz }
    $bw.Write([byte]$bb); $bw.Write([byte]$bb); $bw.Write([byte]0); $bw.Write([byte]0)
    $bw.Write([uint16]1); $bw.Write([uint16]32); $bw.Write([uint32]$len); $bw.Write([uint32]$offset)
    $offset += $len
}
foreach ($p in $pngs) { $bw.Write($p) }
$bw.Close()
Write-Output "Wrote $Out"

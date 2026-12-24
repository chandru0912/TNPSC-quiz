$content = Get-Content 'd:\moonzoro\TNPSC quiz\backend\src\services\tamilLanguageQualityService.ts' -Raw -Encoding UTF8
$lines = $content -split "`n"
$startIdx = -1
$endIdx = -1

for ($i = 0; $i -lt $lines.Count; $i++) {
    if ($lines[$i] -like '*let stage3Result: TamilValidationResult | null = null*' -and $i -gt 270) {
        $startIdx = $i
    }
    if ($lines[$i] -like '*private async runStage3TextbookValidation*' -and $i -gt 280) {
        $endIdx = $i
        break
    }
}

if ($startIdx -ne -1 -and $endIdx -ne -1) {
    $newLines = $lines[0..($startIdx-1)] + $lines[$endIdx..($lines.Count-1)]
    Set-Content -Path 'd:\moonzoro\TNPSC quiz\backend\src\services\tamilLanguageQualityService.ts' -Value ($newLines -join "`n") -Encoding UTF8
    Write-Host "Fixed! Removed lines $($startIdx+1) to $($endIdx)"
} else {
    Write-Host "Could not find: startIdx=$startIdx endIdx=$endIdx"
}
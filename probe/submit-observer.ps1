$ErrorActionPreference = 'Stop'
Write-Host 'SUBMIT-OBSERVER-READY'
while ($true) {
    $observedKey = [Console]::ReadKey($true)
    Write-Host ("SUBMIT-OBSERVED key={0} modifiers={1}" -f $observedKey.Key, [int]$observedKey.Modifiers)
    if ($observedKey.Key -eq [ConsoleKey]::Escape) { break }
}

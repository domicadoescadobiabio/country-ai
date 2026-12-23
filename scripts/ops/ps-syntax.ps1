# Checks PowerShell files for syntax errors without running them.
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts\ops\ps-syntax.ps1 <file.ps1> [<file.ps1> ...]
# Exit code 1 when any file has an error.
$bad = 0
foreach ($f in $args) {
  $errors = $null
  [void][System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path $f).Path, [ref]$null, [ref]$errors)
  if ($errors -and $errors.Count) {
    $bad++
    foreach ($e in $errors) { Write-Host ("{0}:{1}: {2}" -f $f, $e.Extent.StartLineNumber, $e.Message) }
  } else {
    Write-Host "$f : ok"
  }
}
exit ([int]($bad -gt 0))

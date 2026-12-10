param(
    [Parameter(Mandatory = $true)] [string]$Sql,
    [string]$Database = '',
    [string[]]$Param = @(),
    [int]$Limit = 200,
    [string]$CredentialPath = 'D:\wms\shangtong-wms-tool\data\secrets\p1-db.credential.xml'
)

$ErrorActionPreference = 'Stop'
$credential = Import-Clixml -LiteralPath $CredentialPath
$python = 'C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
$script = Join-Path $PSScriptRoot 'query-p1-db.py'

try {
    $env:P1_DB_HOST = '172.16.8.151'
    $env:P1_DB_PORT = '3306'
    $env:P1_DB_USER = $credential.UserName
    $env:P1_DB_PASSWORD = $credential.GetNetworkCredential().Password
    $arguments = @($script, '--sql', $Sql, '--limit', [string]$Limit)
    if ($Database) { $arguments += @('--database', $Database) }
    foreach ($value in $Param) { $arguments += @('--param', $value) }
    & $python @arguments
    if ($LASTEXITCODE -ne 0) { throw 'P1 database query failed.' }
} finally {
    $env:P1_DB_HOST = $null
    $env:P1_DB_PORT = $null
    $env:P1_DB_USER = $null
    $env:P1_DB_PASSWORD = $null
    $credential = $null
}

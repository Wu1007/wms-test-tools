param(
    [Parameter(Mandatory = $true)] [string]$ExcelPath,
    [Parameter(Mandatory = $true)] [int]$StoreId,
    [Parameter(Mandatory = $true)] [string]$CookiePath,
    [Parameter(Mandatory = $true)] [string]$CredentialPath,
    [int]$Template = 1,
    [int]$SpaceId = 0,
    [switch]$AuthOnly,
    [ValidateSet('import','prematch','push','options')] [string]$Operation = 'import',
    [string]$Tid = '',
    [string]$LogisticsName = '平台小包直邮中转',
    [string]$DeliveryLocation = 'Quanzhou',
    [switch]$ConfirmRunGlobalJob,
    [Parameter(Mandatory = $true)] [string]$BaseUrl,
    [Parameter(Mandatory = $true)] [string]$SsoBaseUrl,
    [Parameter(Mandatory = $true)] [string]$ClientId,
    [ValidateSet('legacy','direct-entry')] [string]$AuthMode = 'legacy'
)
$ErrorActionPreference = 'Stop'
$credential = $null
$runtimeRoot = 'C:\Users\Administrator\.cache\codex-runtimes\codex-primary-runtime\dependencies'
$node = Join-Path $runtimeRoot 'node\bin\node.exe'
$nodeModules = Join-Path $runtimeRoot 'node\node_modules'
$pnpmModules = Join-Path $nodeModules '.pnpm\node_modules'
$browser = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
if (-not (Test-Path -LiteralPath $browser)) { $browser = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' }
$env:NODE_PATH = "$nodeModules;$pnpmModules"
if ($env:SHANGTONG_RUNTIME_USERNAME -and $env:SHANGTONG_RUNTIME_PASSWORD) {
    $env:SHANGTONG_USERNAME = $env:SHANGTONG_RUNTIME_USERNAME
    $env:SHANGTONG_PASSWORD = $env:SHANGTONG_RUNTIME_PASSWORD
} elseif (Test-Path -LiteralPath $CredentialPath) {
    try {
        $credential = Import-Clixml -LiteralPath $CredentialPath
        $env:SHANGTONG_USERNAME = $credential.UserName
        $env:SHANGTONG_PASSWORD = $credential.GetNetworkCredential().Password
    } catch {
        # A DPAPI credential can be unreadable after the tool starts under a
        # different Windows identity. The Node runner will use a valid cookie
        # session first and only require a password if that session has expired.
        $credential = $null
    }
}
try {
    $authOnlyValue = if ($AuthOnly) { 'true' } else { 'false' }
    $confirmGlobalValue = if ($ConfirmRunGlobalJob) { 'true' } else { 'false' }
    & $node (Join-Path $PSScriptRoot 'import-shangtong-order.js') --base-url $BaseUrl --sso-base-url $SsoBaseUrl --client-id $ClientId --auth-mode $AuthMode --cookie-path $CookiePath --browser-path $browser --excel-path $ExcelPath --store-id $StoreId --template $Template --space-id $SpaceId --auth-only $authOnlyValue --operation $Operation --tid $Tid --logistics-name $LogisticsName --delivery-location $DeliveryLocation --confirm-run-global-job $confirmGlobalValue
    if ($LASTEXITCODE -ne 0) { throw 'Shangtong order import failed.' }
} finally {
    $env:SHANGTONG_USERNAME = $null
    $env:SHANGTONG_PASSWORD = $null
    $credential = $null
}

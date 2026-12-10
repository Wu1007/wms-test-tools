param(
    [Parameter(Mandatory = $true)] [string]$CredentialPath
)

$ErrorActionPreference = 'Stop'
if (-not $env:SHANGTONG_RUNTIME_USERNAME -or -not $env:SHANGTONG_RUNTIME_PASSWORD) {
    throw '缺少商通登录凭据，无法保存。'
}

$directory = Split-Path -Parent $CredentialPath
if (-not (Test-Path -LiteralPath $directory)) {
    New-Item -ItemType Directory -Path $directory -Force | Out-Null
}

# Export-Clixml encrypts the password with Windows DPAPI for the current user.
$securePassword = ConvertTo-SecureString -String $env:SHANGTONG_RUNTIME_PASSWORD -AsPlainText -Force
$credential = [System.Management.Automation.PSCredential]::new($env:SHANGTONG_RUNTIME_USERNAME, $securePassword)
$credential | Export-Clixml -LiteralPath $CredentialPath -Force

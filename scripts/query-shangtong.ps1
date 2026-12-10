param(
    [Parameter(Mandatory = $true)]
    [string]$ScriptPath,
    [Parameter(Mandatory = $true)]
    [string]$ConfigPath,
    [Parameter(Mandatory = $true)]
    [string]$Sql,
    [string]$ParamsJson = '[]'
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
& $ScriptPath -Sql $Sql -ParamsJson $ParamsJson -ConfigPath $ConfigPath

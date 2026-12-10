param(
    [Parameter(Mandatory = $true)] [string]$Sql,
    [string]$ParamsJson = '[]',
    [Parameter(Mandatory = $true)] [string]$ConfigPath
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()

$stripped = $Sql.Trim().TrimEnd(';').Trim()
if ($stripped -notmatch '(?s)^\s*(SELECT|WITH)\b' -or $stripped -match '(?i)\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE|TRUNCATE|EXEC|EXECUTE|MERGE|GRANT|REVOKE)\b' -or $stripped.Contains(';')) {
    throw 'Only one read-only SELECT statement is allowed.'
}

$config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
$builder = New-Object System.Data.SqlClient.SqlConnectionStringBuilder
$builder['Data Source'] = [string]$config.server
$builder['Initial Catalog'] = [string]$config.database
$builder['User ID'] = [string]$config.user
$builder['Password'] = [string]$config.password
$builder['Encrypt'] = $false
$builder['TrustServerCertificate'] = $true
$builder['Connect Timeout'] = 8

$params = @()
if ($ParamsJson) { $params = $ParamsJson | ConvertFrom-Json }
if ($null -eq $params) { $params = @() }
elseif ($params -isnot [System.Array]) { $params = @($params) }

$connection = New-Object System.Data.SqlClient.SqlConnection $builder.ConnectionString
try {
    $connection.Open()
    $command = $connection.CreateCommand()
    $command.CommandText = $stripped
    $command.CommandTimeout = 30
    for ($index = 0; $index -lt @($params).Count; $index++) {
        [void]$command.Parameters.AddWithValue("@p$index", @($params)[$index])
    }
    $adapter = New-Object System.Data.SqlClient.SqlDataAdapter $command
    $table = New-Object System.Data.DataTable
    [void]$adapter.Fill($table)
    $rows = [System.Collections.Generic.List[object]]::new()
    foreach ($row in $table.Rows) {
        $item = [ordered]@{}
        foreach ($column in $table.Columns) {
            $value = $row[$column]
            if ([System.DBNull]::Equals($value, [System.DBNull]::Value)) { $item[$column.ColumnName] = $null }
            elseif ($value -is [datetime]) { $item[$column.ColumnName] = $value.ToString('o') }
            else { $item[$column.ColumnName] = $value }
        }
        $rows.Add([pscustomobject]$item)
    }
    [pscustomobject]@{ rows = $rows } | ConvertTo-Json -Compress -Depth 6
} finally {
    $connection.Dispose()
}

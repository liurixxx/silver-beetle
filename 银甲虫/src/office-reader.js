const { execFile } = require('node:child_process');

const officeScript = `
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$OutputEncoding = [System.Text.Encoding]::UTF8

function Read-WordLikeApp($progId) {
  try {
    $app = [Runtime.InteropServices.Marshal]::GetActiveObject($progId)
    if (-not $app) { return $null }
    $doc = $app.ActiveDocument
    if (-not $doc) { return $null }
    $text = ""
    try { $text = $doc.Content.Text } catch { $text = "" }
    [PSCustomObject]@{
      app = $progId
      fileName = $doc.Name
      filePath = $doc.FullName
      text = $text
    }
  } catch {
    $null
  }
}

$items = @()
foreach ($progId in @("Word.Application", "Kwps.Application", "Wps.Application")) {
  $item = Read-WordLikeApp $progId
  if ($item) { $items += $item }
}

$items | ConvertTo-Json -Compress
`;

function readActiveOfficeDocuments() {
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', officeScript],
      { windowsHide: true, timeout: 12_000 },
      (error, stdout) => {
        if (error || !stdout.trim()) {
          resolve([]);
          return;
        }

        try {
          const parsed = JSON.parse(stdout.trim());
          const items = Array.isArray(parsed) ? parsed : [parsed];
          resolve(items.map(normalizeOfficeDocument).filter(Boolean).slice(0, 3));
        } catch {
          resolve([]);
        }
      }
    );
  });
}

function normalizeOfficeDocument(item) {
  const text = String(item.text || '').replace(/\s+/g, ' ').trim();
  if (!text) return null;
  return {
    filePath: String(item.filePath || ''),
    fileName: String(item.fileName || '当前文档'),
    text: text.slice(0, 2500),
    source: String(item.app || 'Office')
  };
}

module.exports = { readActiveOfficeDocuments };

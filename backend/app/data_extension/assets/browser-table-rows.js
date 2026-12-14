function tableRows(expectedURL, tableNumber) {
  if (location.href !== expectedURL) return { error: '标签页地址已变化' };
  const visible = (element) => element.getClientRects().length && getComputedStyle(element).visibility === 'visible';
  const table = Array.from(document.querySelectorAll('table')).filter(visible)[tableNumber - 1];
  if (!table) return { error: '目标页没有该序号的可见表格' };
  const readRow = (row) => Array.from(row.cells).slice(0, 12).map((cell) =>
    visible(cell) && !cell.querySelector('input, textarea, select, [contenteditable]') ? cell.innerText.trim().slice(0, 90) : '');
  const rows = Array.from(table.rows).slice(0, 500).filter(visible);
  const header = rows.find((row) => row.parentElement.tagName === 'THEAD') ??
    rows.find((row) => Array.from(row.cells).every((cell) => cell.tagName === 'TH'));
  const body = rows.filter((row) => row !== header && row.parentElement.tagName !== 'THEAD');
  const columns = header ? readRow(header) : [];
  const sensitive = /密码|令牌|口令|验证码|凭据|密钥|password|secret|token|authorization|cookie|api.?key/i;
  const publicColumns = columns.map((column) => sensitive.test(column) ? '' : column);
  const output = [];
  let remaining = 5200 - JSON.stringify(publicColumns).length;
  for (const row of body.slice(0, 15)) {
    const cells = readRow(row).map((cell, index) => sensitive.test(columns[index] ?? '') ? '' : cell);
    remaining -= JSON.stringify(cells).length + 1;
    if (remaining < 0) break;
    output.push(cells);
  }
  return { data: {
    columns: publicColumns, rows: output,
    truncated: body.length > output.length || table.rows.length > 500 || rows.some((row) => row.cells.length > 12),
  } };
}

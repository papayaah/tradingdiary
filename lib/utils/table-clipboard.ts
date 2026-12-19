/** Copy the displayed cells as both a document table and spreadsheet-friendly text. */
function serializeTable(table: HTMLTableElement) {
  const rows = Array.from(table.rows, (row) =>
    Array.from(row.cells, (cell) => ({
      isHeader: cell.tagName === 'TH',
      text: (cell.textContent ?? '').replace(/\s+/g, ' ').trim(),
    })),
  );
  const text = rows.map((row) => row.map((cell) => cell.text).join('\t')).join('\n');

  return { rows, text };
}

export function tableText(table: HTMLTableElement) {
  return serializeTable(table).text;
}

export async function copyTableToClipboard(table: HTMLTableElement) {
  const { rows, text } = serializeTable(table);
  if (!text.trim()) throw new Error('Empty table');
  if (typeof ClipboardItem !== 'undefined' && navigator.clipboard?.write) {
    // Rebuild from text so app styling, chart highlights, and event handlers
    // never become part of the pasted table.
    const cleanTable = document.createElement('table');
    cleanTable.style.borderCollapse = 'collapse';
    cleanTable.setAttribute('border', '1');
    cleanTable.setAttribute('cellpadding', '6');
    const head = cleanTable.createTHead();
    const body = cleanTable.createTBody();

    for (const row of rows) {
      const cleanRow = (row.every((cell) => cell.isHeader) ? head : body).insertRow();
      for (const cell of row) {
        const cleanCell = document.createElement(cell.isHeader ? 'th' : 'td');
        if (cell.isHeader) cleanCell.setAttribute('scope', 'col');
        cleanCell.textContent = cell.text;
        cleanRow.appendChild(cleanCell);
      }
    }

    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([text], { type: 'text/plain' }),
          'text/html': new Blob([cleanTable.outerHTML], { type: 'text/html' }),
        }),
      ]);
      return 'html + text';
    } catch (error) {
      console.warn('[executions] Rich copy failed', (error as Error).name);
      // Some browsers permit text copying but reject rich clipboard formats.
    }
  }

  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard API unavailable.');
    await navigator.clipboard.writeText(text);
    return 'text';
  } catch (error) {
    console.warn('[executions] Text copy failed', (error as Error).name);
    // Keep text copying available when the browser blocks the async API.
    const field = document.createElement('textarea');
    const focused = document.activeElement;
    field.value = text;
    field.readOnly = true;
    field.style.position = 'fixed';
    field.style.opacity = '0';
    document.body.append(field);
    try {
      field.focus({ preventScroll: true });
      field.select();
      if (!document.execCommand('copy')) throw new Error('Clipboard access is unavailable.');
      return 'selection';
    } finally {
      field.remove();
      if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
    }
  }
}

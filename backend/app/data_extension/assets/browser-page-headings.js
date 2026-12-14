/* Each entry is a reviewed function shipped with the extension. */
function pageHeadings(expectedURL) {
  if (location.href !== expectedURL) return { error: '标签页地址已变化' };
  const headings = [];
  let remaining = 5200;
  for (const heading of document.querySelectorAll('h1, h2, h3')) {
    if (!heading.getClientRects().length || getComputedStyle(heading).visibility !== 'visible') continue;
    const text = heading.innerText.trim().slice(0, 180);
    if (!text) continue;
    const item = { level: Number(heading.tagName.slice(1)), text };
    remaining -= JSON.stringify(item).length + 1;
    if (remaining < 0) break;
    headings.push(item);
    if (headings.length === 20) break;
  }
  return { data: { title: document.title.slice(0, 180), headings } };
}

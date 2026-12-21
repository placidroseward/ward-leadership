// An in-memory stand-in for the Google Sheet. Made-up data only.
export function fakeSheet(grids) {
  const calls = [];
  const title = (r) => r.match(/^'(.+?)'/)[1];
  const put = (range, rows) => {
    const g = (grids[title(range)] ||= []);
    const [, L, n] = (range.split("!")[1] || "A1").match(/^([A-Z]+)(\d+)/);
    const c0 = [...L].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
    rows.forEach((row, i) => row.forEach((v, j) => {
      const r = (g[+n - 1 + i] ||= []);
      while (r.length <= c0 + j) r.push("");
      r[c0 + j] = v;
    }));
  };
  const copy = (t) => ({ values: (grids[t] || []).map(r => [...r]) });
  return {
    grids, calls,
    spreadsheets: {
      get: async () => ({ data: { sheets: Object.keys(grids).map((t, i) => ({ properties: { title: t, sheetId: i, gridProperties: { columnCount: 26 } } })) } }),
      batchUpdate: async ({ requestBody }) => {
        const add = requestBody.requests[0].addSheet;
        if (add) grids[add.properties.title] = [];
        return { data: { replies: [{ addSheet: { properties: { title: add?.properties.title, sheetId: 99 } } }] } };
      },
      values: {
        get: async ({ range }) => ({ data: copy(title(range)) }),
        batchGet: async ({ ranges }) => ({ data: { valueRanges: ranges.map(r => copy(title(r))) } }),
        clear: async ({ range }) => { grids[title(range)] = []; },
        update: async ({ range, requestBody }) => put(range, requestBody.values),
        batchUpdate: async ({ requestBody }) => { calls.push(requestBody.data); requestBody.data.forEach(d => put(d.range, d.values)); },
      },
    },
  };
}

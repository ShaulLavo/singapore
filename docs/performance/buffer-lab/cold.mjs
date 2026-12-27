// A bulk builder can seal completed leaves. A new editing epoch thaws
// only leaves it touches. Keep full double precision for order.
const fast = true
const reuse = true
const stride = 1
const bytes = 28
const allocate = () => []
const put = (d, i, p) => {
  d[i] = p
}
function seal(values, from, to, epoch) {
  const data = new DataView(new ArrayBuffer((to - from) * bytes))
  for (let i = from; i < to; i++) {
    const p = values[i]
    const n = (i - from) * bytes
    if (
      p.length > 0x7fffffff ||
      Math.max(p.buffer, p.start, p.firstLineBreak, p.lineBreaks) > 0xffffffff
    )
      return makeLeaf(values, from, to, epoch)
    data.setFloat64(n, p.order, true)
    data.setUint32(n + 8, p.buffer, true)
    data.setUint32(n + 12, p.start, true)
    data.setInt32(n + 16, p.visible ? p.length : -p.length, true)
    data.setUint32(n + 20, p.lineBreaks, true)
    data.setUint32(n + 24, p.firstLineBreak, true)
  }
  return leaf(page(data, null, epoch), to - from)
}
function get(d, i) {
  if (Array.isArray(d)) return d[i]
  const at = i * bytes
  const length = d.getInt32(at + 16, true)
  return {
    buffer: d.getUint32(at + 8, true),
    start: d.getUint32(at + 12, true),
    length: Math.abs(length),
    order: d.getFloat64(at, true),
    lineBreaks: d.getUint32(at + 20, true),
    firstLineBreak: d.getUint32(at + 24, true),
    visible: length > 0,
  }
}
const keyAt = (d, i) => (Array.isArray(d) ? d[i].order : d.getFloat64(i * bytes, true))
const idAt = (d, i) => (Array.isArray(d) ? d[i].buffer : d.getUint32(i * bytes + 8, true))
const extent = (d, i) =>
  Array.isArray(d) ? d[i].length : Math.abs(d.getInt32(i * bytes + 16, true))
export function sizeAt(d, i) {
  if (!Array.isArray(d)) return Math.max(0, d.getInt32(i * bytes + 16, true))
  return d[i].visible ? d[i].length : 0
}
export const linesAt = (d, i) =>
  Array.isArray(d) ? d[i].lineBreaks : d.getUint32(i * bytes + 20, true)
function copyLeaf(node) {
  if (Array.isArray(node.data)) return node.data.slice()
  return Array.from({ length: node.subtreePieces }, (_, i) => get(node.data, i))
}
function changeOrder(d, i, p, order) {
  if (Array.isArray(d)) d[i] = { ...p, order }
  else d.setFloat64(i * bytes, order, true)
}

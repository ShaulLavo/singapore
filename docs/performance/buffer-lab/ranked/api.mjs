import { engine } from '../.gen/engine.mjs'
process.env.WIDTH = '32'
process.env.FAN = '16'
process.env.PACK = 'obj'
process.env.KIND = 'b'
process.env.FAST = '1'
delete process.env.COPY
export async function load(name) {
  const api = await engine(name)
  const internal = (file) => import('../.gen/' + name + '/' + file + '.js')
  return { ...api, internal }
}

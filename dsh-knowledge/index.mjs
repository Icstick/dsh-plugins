// dsh-knowledge —— 部署组壳，包根不承载任何 entry。
// 两条 entry 由 cordis.patch.yml 直接 insert 成员包，见该文件头部说明。
export const name = 'dsh-knowledge'

export function apply () {
  throw new Error('dsh-knowledge 是部署组壳：不要用包根做 entry，见 cordis.patch.yml')
}

export default { name, apply }

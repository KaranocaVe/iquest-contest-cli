import { ApiError } from './api.js'

const cudaTypes = {
  float16: '__half', float8: 'uint8_t', float4: 'uint8_t',
}
const cudaHeaders = {
  float16: 'cuda_fp16.h', __nv_bfloat16: 'cuda_bf16.h', float4: 'cuda_fp4.h', float8: 'cuda_fp8.h',
  uint8_t: 'cstdint', uint32_t: 'cstdint', uint64_t: 'cstdint',
}
const cuteTypes = {
  float: 'Float32', double: 'Float64', float16: 'Float16', __nv_bfloat16: 'BFloat16',
  float8: 'Float8E4M3', float4: 'UInt8', int: 'Int32', uint8_t: 'UInt8',
  size_t: 'Int64', uint32_t: 'UInt32', uint64_t: 'UInt64',
}

export const languageChoices = ['cuda', 'triton', 'python', 'cute', 'cute-dsl']

export function languageId(value) {
  const id = { triton: 'python', 'cute-dsl': 'cute' }[value] ?? value
  if (!['cuda', 'python', 'cute'].includes(id)) {
    throw new ApiError('Expected --language cuda, triton, or cute.', { code: 'USAGE' })
  }
  return id
}

export function template(parameters, language) {
  const pointer = param => param.pointer === true || param.pointer === 'true'
  const constant = param => param.const === true || param.const === 'true'
  const args = parameters.map(({ name, type, ...flags }) => {
    if (language === 'cuda') {
      return (constant(flags) ? 'const ' : '') + (cudaTypes[type] ?? type) +
        (pointer(flags) ? '*' : '') + ' ' + name
    }
    if (language === 'cute') {
      return name + ': ' + (pointer(flags) ? 'cute.Tensor' :
        cuteTypes[type] ? 'cutlass.' + cuteTypes[type] : type)
    }
    return pointer(flags) ? name : name + ': ' +
      (/^(float|double|__nv_bfloat)/.test(type) ? 'float' : 'int')
  }).join(', ')

  if (language === 'cuda') {
    const headers = new Set(['cuda_runtime.h'])
    for (const { type } of parameters) {
      if (cudaHeaders[type]) headers.add(cudaHeaders[type])
      if (type === 'float8' || type === 'float4') headers.add('cstdint')
    }
    return [...headers].map(header => '#include <' + header + '>').join('\n') +
      '\n\nextern "C" void solution(' + args + ') {\n}\n'
  }
  if (language === 'cute') {
    return 'import cutlass\nimport cutlass.cute as cute\n\n@cute.jit\ndef solution(' + args + '):\n    pass\n'
  }
  return 'import triton\nimport triton.language as tl\n\n\ndef solution(' + args + '):\n    pass\n'
}

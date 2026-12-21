import { VM, VMScript } from 'vm2'

// Compiled scripts are keyed by source: message streams run the same user
// script for every payload, and re-parsing/re-compiling dominated the cost.
// The cache only stores the compiled VMScript; each execution still gets a
// fresh VM context, preserving isolation and top-level re-declaration rules.
const compiledCache = new Map<string, VMScript>()
const COMPILED_CACHE_MAX = 32

const getCompiled = (script: string): VMScript => {
  const cached = compiledCache.get(script)
  if (cached) return cached
  const compiled = new VMScript(script)
  if (compiledCache.size >= COMPILED_CACHE_MAX) {
    // Drop the oldest entry (insertion order); scripts are few in practice.
    compiledCache.delete(compiledCache.keys().next().value!)
  }
  compiledCache.set(script, compiled)
  return compiled
}

const executeScript = (
  script: string,
  payloadType: PayloadType,
  input: string,
  msgType: MessageType,
  index?: number,
): string => {
  const vm = new VM({
    timeout: 10000,
    allowAsync: false,
    eval: false,
    wasm: false,
  })

  // The helper and the inputs run inside the VM; no host callbacks or objects are exposed.
  vm.run(`
    const __mqttxString = String;
    globalThis.execute = (callback) => {
      const input = ${JSON.stringify(input)};
      const value = ${payloadType === 'JSON' ? 'JSON.parse(input)' : 'input'};
      return __mqttxString(callback(value, ${JSON.stringify(msgType)}, ${JSON.stringify(index)}));
    };
  `)

  let output: unknown
  try {
    // Compiled-once script, executed against this fresh context.
    output = vm.run(getCompiled(script))
  } catch (error) {
    // Convert the thrown value inside the VM so its toString stays under the timeout.
    let message = 'Script execution failed or exceeded the time limit.'
    vm.setGlobal('__mqttxError', error)
    try {
      message = vm.run('__mqttxString(__mqttxError)')
    } catch (conversionError) {
      // Keep the generic message when the VM cannot convert the thrown value.
    }
    throw new Error(message)
  }
  if ((typeof output === 'object' && output !== null) || typeof output === 'function') {
    throw new Error('Scripts must return a primitive value. Use execute(callback) to transform a payload.')
  }
  return String(output)
}

export default { executeScript }

/**
 * Local `defineTool` — same contract as the harness helper, zero harness imports.
 *
 * Why this exists: a `link:`-installed bundle has no installed dependencies, and
 * the harness loader does not map bare `@deepseek-ai/dsh-tools` for it. Importing
 * the helper therefore produces `Cannot find package` at activation time — the
 * exact failure we measured across the ecosystem. A plugin that imports nothing
 * from the harness (like dsh-primer) activates everywhere.
 *
 * The output is a plain `ToolDefinition`: JSON-Schema `parameters`, JSON-Schema
 * `output.schema`, and an `execute` that validates its own arguments.
 */

export class ToolArgsError extends Error {
  constructor(violations) {
    super(`invalid tool arguments: ${violations.join('; ')}`)
    this.name = 'ToolArgsError'
    this.violations = violations
  }
}

const TYPE_MAP = {
  string: 'string',
  number: 'number',
  boolean: 'boolean',
  object: 'object',
  array: 'array'
}

/** Spec params (`{name,type,required,...}`) → JSON Schema object. */
export function parametersToJsonSchema(parameters) {
  const properties = {}
  const required = []
  for (const [name, spec] of Object.entries(parameters ?? {})) {
    const json = { type: TYPE_MAP[spec.type] ?? 'string' }
    if (spec.description) json.description = spec.description
    if (spec.enum) json.enum = spec.enum
    if (spec.pattern) json.pattern = spec.pattern
    if (spec.minLength !== undefined) json.minLength = spec.minLength
    if (spec.maxLength !== undefined) json.maxLength = spec.maxLength
    if (spec.min !== undefined) json.minimum = spec.min
    if (spec.max !== undefined) json.maximum = spec.max
    if (spec.items) json.items = { type: TYPE_MAP[spec.items.type] ?? 'string' }
    properties[name] = json
    if (spec.required === true) required.push(name)
  }
  return {
    type: 'object',
    properties,
    ...(required.length ? { required } : {}),
    additionalProperties: false
  }
}

/** Value spec → JSON Schema (a bare `{type:'string'}` passes through). */
export function valueToJsonSchema(value) {
  if (!value || typeof value !== 'object') return { type: 'string' }
  if (value.type === 'array' && value.items) {
    return { type: 'array', items: valueToJsonSchema(value.items) }
  }
  if (value.type === 'object' && value.properties) {
    return {
      type: 'object',
      properties: Object.fromEntries(Object.entries(value.properties).map(([k, v]) => [k, valueToJsonSchema(v)]))
    }
  }
  return { ...value }
}

function checkValue(value, schema, path, violations) {
  if (value === undefined || value === null) return
  const t = schema.type
  const actual = Array.isArray(value) ? 'array' : typeof value
  if (t === 'number' && actual === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) violations.push(`${path} must be >= ${schema.minimum}`)
    if (schema.maximum !== undefined && value > schema.maximum) violations.push(`${path} must be <= ${schema.maximum}`)
    return
  }
  if (t === 'integer' && actual === 'number' && Number.isInteger(value)) return
  if (t !== actual) {
    violations.push(`${path} must be ${t}, got ${actual}`)
    return
  }
  if (t === 'string') {
    if (schema.enum && !schema.enum.includes(value)) violations.push(`${path} must be one of ${schema.enum.join('|')}`)
    if (schema.pattern && !new RegExp(schema.pattern).test(value))
      violations.push(`${path} does not match ${schema.pattern}`)
  }
  if (t === 'array' && schema.items) {
    value.forEach((item, i) => checkValue(item, schema.items, `${path}[${i}]`, violations))
  }
  if (t === 'object' && schema.properties) {
    for (const [k, sub] of Object.entries(schema.properties)) checkValue(value[k], sub, `${path}.${k}`, violations)
  }
}

/** Validate parsed arguments against the generated schema; throws on violation. */
export function validateArgs(schema, args) {
  const violations = []
  if (schema.type === 'object') {
    for (const name of schema.required ?? []) {
      if (args?.[name] === undefined) violations.push(`${name} is required`)
    }
    for (const [name, sub] of Object.entries(schema.properties ?? {})) {
      checkValue(args?.[name], sub, name, violations)
    }
  }
  if (violations.length) throw new ToolArgsError(violations)
}

/**
 * Build a registry-ready definition.
 *
 * @param {{name: string, description: string, parameters: object,
 *          output: {schema: object, render: Function}, execute: Function,
 *          timeoutMs?: number}} options
 */
export function defineTool(options) {
  const parameters = parametersToJsonSchema(options.parameters)
  const outputSchema = valueToJsonSchema(options.output.schema)
  if (options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) {
    throw new Error(`defineTool(${options.name}): timeoutMs must be a positive finite number`)
  }
  return {
    name: options.name,
    description: options.description,
    parameters,
    output: {
      schema: outputSchema,
      render: options.output.render
    },
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    async execute(args, exec) {
      validateArgs(parameters, args)
      return options.execute(args, exec)
    }
  }
}

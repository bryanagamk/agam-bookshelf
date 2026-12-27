// The OpenAPI contract, to compare answers of the server with it.
import { readFileSync } from 'node:fs'
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'
import addFormats from 'ajv-formats'
import { parse } from 'yaml'

type Json = Record<string, unknown>
type Schema = Json
type Ref = { $ref: string }

interface Response {
  headers?: Record<string, { schema: Schema }>
  content?: Record<string, { schema: Schema }>
}

interface Parameter {
  name: string
  in: 'path' | 'query' | 'header'
}

interface PathItem {
  parameters?: (Parameter | Ref)[]
}

interface OperationObject extends PathItem {
  operationId: string
  security?: unknown[]
  requestBody?: { content: Record<string, unknown> }
  responses: Record<string, Response | Ref>
  'x-required-role'?: string
}

interface Document {
  security: unknown[]
  paths: Record<string, PathItem & Record<string, OperationObject>>
  components: { schemas: Record<string, Schema> }
}

export interface Operation {
  id: string
  method: string
  /** With `{names}` for the parameters. */
  path: string
  parameters: Parameter[]
  /** Media types of the request body. */
  accepts: string[]
  /** Without a session it answers 401. */
  needsSession: boolean
  /** Readers get 403. The tests use an admin, who may do all of it. */
  needsRole: boolean
  /** By status, also ranges like `5XX`. */
  responses: Record<string, Response>
}

export interface Answer {
  status: number
  /** Names in lower case. */
  headers: Record<string, string>
  body: string
}

const METHODS = ['get', 'put', 'post', 'patch', 'delete', 'head', 'options', 'trace']
const document = parse(
  readFileSync(new URL('../../api/dist/openapi.bundled.yaml', import.meta.url), 'utf8'),
) as Document

function resolve<T extends object>(value: T | Ref): T {
  if (!('$ref' in value)) return value
  const path = value.$ref.replace('#/', '').split('/')
  return path.reduce((part, key) => (part as Json)[key], document as unknown) as T
}

export const operations: Operation[] = Object.entries(document.paths).flatMap(([path, item]) =>
  METHODS.filter((method) => method in item).map((method) => {
    const operation = item[method]
    return {
      id: operation.operationId,
      method: method.toUpperCase(),
      path,
      parameters: [...(item.parameters ?? []), ...(operation.parameters ?? [])].map((p) => resolve(p)),
      accepts: Object.keys(operation.requestBody?.content ?? {}),
      needsSession: (operation.security ?? document.security).length > 0,
      needsRole: operation['x-required-role'] !== undefined,
      responses: Object.fromEntries(
        Object.entries(operation.responses).map(([status, response]) => [status, resolve(response)]),
      ),
    }
  }),
)

const ajv = new Ajv2020({ allErrors: true, strictTypes: false })
addFormats.default(ajv)
ajv.addVocabulary(['example', 'discriminator']) // of OpenAPI, and they check nothing
ajv.addSchema({
  $id: 'contract',
  $defs: Object.fromEntries(
    Object.entries(document.components.schemas).flatMap(([name, schema]) => [
      [name, exact(schema, true)],
      [`${name}.part`, exact(schema, false)],
    ]),
  ),
})

/**
 * The same schema, which also refuses properties that it does not name. The contract lets them pass,
 * so that clients ignore new ones, but the server may only send what is documented. The parts of an
 * `allOf` do not know the properties of each other: there only the whole can be `closed`.
 */
function exact(schema: Schema, closed: boolean): Schema {
  const result: Schema = {}
  for (const [key, value] of Object.entries(schema)) {
    if (key === '$ref') {
      const name = (value as string).replace('#/components/schemas/', '')
      result.$ref = `contract#/$defs/${name}${closed ? '' : '.part'}`
    } else if (key === 'properties') {
      result.properties = Object.fromEntries(
        Object.entries(value as Record<string, Schema>).map(([name, of]) => [name, exact(of, true)]),
      )
    } else if (key === 'items' || (key === 'additionalProperties' && typeof value === 'object')) {
      result[key] = exact(value as Schema, true)
    } else if (key === 'allOf' || key === 'anyOf' || key === 'oneOf') {
      const isWhole = key !== 'allOf' && closed && !('properties' in schema)
      result[key] = (value as Schema[]).map((part) => exact(part, isWhole))
    } else result[key] = value
  }
  const hasProperties = 'properties' in schema || 'allOf' in schema
  if (closed && hasProperties && !('additionalProperties' in schema)) result.unevaluatedProperties = false
  return result
}

const compiled = new Map<Schema, ValidateFunction>()

function problemsOf(schema: Schema, value: unknown): string[] {
  let validate = compiled.get(schema)
  if (!validate) compiled.set(schema, (validate = ajv.compile(exact(schema, true))))
  if (validate(value)) return []
  return validate.errors!.map(
    ({ instancePath, message, params }) => `${instancePath || '/'} ${message} ${JSON.stringify(params)}`,
  )
}

export function documented(operation: Operation, status: number): Response | undefined {
  return operation.responses[status] ?? operation.responses[`${Math.floor(status / 100)}XX`]
}

/** What is different from the contract. */
export function mismatches(operation: Operation, { status, headers, body }: Answer): string[] {
  const response = documented(operation, status)
  if (!response) return [`the status ${status} is not documented: ${body}`]
  const problems: string[] = []

  for (const [name, { schema }] of Object.entries(response.headers ?? {})) {
    const value = headers[name.toLowerCase()]
    if (value === undefined) problems.push(`the header ${name} is missing`)
    else {
      const typed = schema.type === 'integer' ? Number(value) : value
      problems.push(...problemsOf(schema, typed).map((problem) => `header ${name}: ${problem}`))
    }
  }

  if (!response.content) return body ? [...problems, `there is a body: ${body}`] : problems
  const type = headers['content-type']?.split(';')[0].trim() ?? ''
  const content = response.content[type]
  if (!content) return [...problems, `the content type "${type}" is not documented: ${body}`]
  let value: unknown = body
  if (type === 'application/json') {
    try {
      value = JSON.parse(body)
    } catch {
      return [...problems, `the body is not JSON: ${body}`]
    }
  }
  return [...problems, ...problemsOf(content.schema, value).map((problem) => `body: ${problem}`)]
}

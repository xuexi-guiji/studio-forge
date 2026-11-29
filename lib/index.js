/**
 * Entry point of `studio-forge` (v1.4 §6): four tools + one service + panel routes.
 *
 * Tools stay thin on purpose — every decision lives in `StudioService`, so the
 * panel, the CLI and the tools all exercise the same code path.
 */

import { defineTool } from './tool.js'
import { StudioService } from './service.js'

export const name = 'studio-forge'
export const inject = ['tools', 'approval']

const text = (value) => [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value, null, 2) }]

function service(ctx) {
  const found = ctx.get('dsh-studio')
  if (!found) throw new Error('dsh-studio service is not registered')
  return found
}

export function apply(ctx, config) {
  // Zero harness imports: the service is a plain object provided through
  // ctx.provide, so a link:-installed bundle never needs @deepseek-ai/cordis.
  const studio = new StudioService(ctx, config ?? {})
  ctx.provide('dsh-studio', studio)

  // Say it once at boot when the host is outside engines.dsh: pnpm rejects the
  // install with a raw error, so the hint has to come from inside the plugin.
  const guard = studio.hostCompatibility
  if (guard.status === 'out-of-range' || guard.status === 'invalid') {
    const line = `[studio-forge] ${guard.warning ?? '宿主版本未知'} ${guard.installHint ?? ''}`.trim()
    try {
      // Always to stderr as well: a harness logger channel can be invisible in
      // the terminal, and this line exists precisely for the person at the CLI.
      process.stderr.write(`${line}\n`)
      const logger = typeof ctx.logger === 'function' ? ctx.logger('studio-forge') : null
      if (logger?.warn) logger.warn(line)
    } catch {
      /* logging must never block load */
    }
  }

  ctx.inject(['tools'], (ctx) => {
    ctx.tools.register(
      defineTool({
        name: 'studio_begin',
        description:
          'Meta-plugin entry. action=draft creates a spec draft; action=reuse returns the four-way reuse scan ' +
          '(use_as_is / diy / reference_only / from_scratch); action=update merges draft fields; action=freeze ' +
          'runs the freeze gates and asks the user for approval, then writes spec.json.',
        parameters: {
          action: {
            type: 'string',
            required: true,
            description: 'draft | reuse | update | freeze',
            enum: ['draft', 'reuse', 'update', 'freeze']
          },
          draftId: { type: 'string', required: false, description: 'draft id returned by action=draft' },
          intent: {
            type: 'string',
            required: false,
            description: 'one sentence describing the plugin (action=draft/reuse)'
          },
          slug: { type: 'string', required: false, description: 'package slug, lowercase-with-dashes' },
          kind: {
            type: 'string',
            required: false,
            description: 'tool | service | ui',
            enum: ['tool', 'service', 'ui']
          },
          recipe: { type: 'string', required: false, description: 'one of the six recipe ids' },
          patch: { type: 'object', required: false, description: 'spec fields to merge (action=update)' },
          reuse: {
            type: 'object',
            required: false,
            description: 'reuse decision for action=update: {decision, reason, candidates[]}'
          }
        },
        output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
        async execute(args, exec) {
          const svc = service(ctx)
          switch (args.action) {
            case 'draft':
              return svc.beginDraft({ intent: args.intent, slug: args.slug, kind: args.kind, recipe: args.recipe })
            case 'reuse':
              return svc.reuseScan(args.intent ?? args.slug ?? '')
            case 'update': {
              if (!args.draftId) throw new Error('action=update requires draftId')
              const patch = args.reuse ? { ...(args.patch ?? {}), reuse: args.reuse } : (args.patch ?? {})
              return svc.updateDraft(args.draftId, patch)
            }
            case 'freeze': {
              if (!args.draftId) throw new Error('action=freeze requires draftId')
              return svc.freeze(args.draftId, {
                agent: exec.agent,
                toolName: 'studio_begin',
                callId: exec.callId,
                signal: exec.signal
              })
            }
            default:
              throw new Error(`unknown action: ${args.action}`)
          }
        }
      })
    )

    ctx.tools.register(
      defineTool({
        name: 'studio_build',
        description:
          'Render a frozen spec into a bundle directory and run L0+L1 check. Accepts specHash only (never a spec object). ' +
          'Returns dir, files, checkReport and install commands; it never installs anything.',
        parameters: {
          specHash: { type: 'string', required: true, description: 'hash returned by studio_begin(freeze)' },
          dryRun: { type: 'boolean', required: false, description: 'check the hash without writing files' }
        },
        output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
        async execute(args) {
          return service(ctx).build(args.specHash, { dryRun: args.dryRun === true })
        }
      })
    )

    ctx.tools.register(
      defineTool({
        name: 'studio_check',
        description:
          "Static check (L0 structure + L1' static + optional L2 python auditor) on any bundle directory. " +
          'Never imports or runs the package. level=degraded means L2 did not run and lists what is uncovered.',
        parameters: {
          dir: { type: 'string', required: true, description: 'absolute path of the bundle directory' }
        },
        output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
        async execute(args) {
          return service(ctx).check(args.dir)
        }
      })
    )

    ctx.tools.register(
      defineTool({
        name: 'studio_list',
        description:
          'List generated bundles, or discard one with confirm:true. Discarding keeps a .discarded backup containing spec.json.',
        parameters: {
          discard: { type: 'string', required: false, description: 'slug to discard' },
          confirm: { type: 'boolean', required: false, description: 'must be true to discard' }
        },
        output: { schema: { type: 'object' }, render: (_args, value) => text(value) },
        async execute(args) {
          const svc = service(ctx)
          if (args.discard) return svc.discard(args.discard, args.confirm === true)
          return svc.list()
        }
      })
    )
  })

  // Panel data channel: host-backed exact routes. S-0 proved ctx.remote is not
  // available for plain-JS bundles; auth keeps the default `required`.
  ctx.inject(['webServer'], (ctx) => {
    const json = (res, value, status = 200) => {
      res.statusCode = status
      res.setHeader('content-type', 'application/json')
      res.setHeader('cache-control', 'no-store')
      res.end(JSON.stringify(value))
    }
    const onPost = (path, run) =>
      ctx.webServer.register({
        kind: 'exact',
        path,
        handler: (req, res) => {
          if (req.method !== 'POST') return json(res, { ok: false, code: 'METHOD_NOT_ALLOWED' }, 405)
          let payload = ''
          req.on('data', (chunk) => {
            payload += chunk
          })
          req.on('end', async () => {
            let parsed = {}
            try {
              parsed = JSON.parse(payload || '{}')
            } catch {
              return json(res, { ok: false, code: 'BAD_JSON' }, 400)
            }
            try {
              json(res, await run(parsed))
            } catch (error) {
              json(res, { ok: false, code: 'ROUTE_ERROR', message: String(error?.message ?? error) }, 500)
            }
          })
        }
      })

    ctx.effect(() => {
      const disposers = [
        ctx.webServer.register({
          kind: 'exact',
          path: '/studio/list',
          handler: (_req, res) => json(res, service(ctx).list())
        }),
        onPost('/studio/priority', (body) => service(ctx).setPriority(body.slugs)),
        onPost('/studio/batch-minutes', (body) => service(ctx).setBatchMinutes(body.minutes)),
        ctx.webServer.register({
          kind: 'exact',
          path: '/studio/doctor',
          handler: (_req, res) => json(res, service(ctx).doctor())
        }),
        onPost('/studio/draft', (body) =>
          service(ctx).beginDraft({
            intent: body.intent,
            slug: body.slug,
            kind: body.kind,
            recipe: body.recipe
          })
        ),
        onPost('/studio/update', (body) => {
          if (!body.draftId) return { ok: false, code: 'DRAFT_ID_REQUIRED' }
          return service(ctx).updateDraft(String(body.draftId), body.patch ?? {})
        }),
        onPost('/studio/build', (body) => {
          const hash = service(ctx).findHashBySlug(String(body.slug ?? ''))
          if (!hash) return { ok: false, code: 'NOT_FROZEN', message: '先回对话调用 studio_begin(freeze) 冻结' }
          return service(ctx).build(hash, { dryRun: body.dryRun === true })
        }),
        // Freeze deliberately has no route: approval.request needs an open turn
        // and a real agent, which an HTTP handler never has.
        onPost('/studio/freeze', () => ({
          ok: false,
          code: 'FREEZE_REQUIRES_TURN',
          message: '冻结需要审批，必须在对话轮次内调用 studio_begin(freeze)；面板只负责 draft / build'
        })),
        onPost('/studio/discard', (body) =>
          body.draftId
            ? service(ctx).discardDraft(String(body.draftId), body.confirm === true)
            : service(ctx).discard(String(body.slug ?? ''), body.confirm === true)
        ),
        // One-click L3: exactly the CLI a human would run. GET reads job state,
        // POST starts it — one path, dispatch by method (the router keeps one handler).
        ctx.webServer.register({
          kind: 'exact',
          path: '/studio/l3',
          handler: (req, res) => {
            const url = new URL(req.url ?? '/studio/l3', 'http://x')
            if (req.method === 'GET') {
              return json(res, service(ctx).l3Job(url.searchParams.get('slug') ?? ''))
            }
            if (req.method !== 'POST') return json(res, { ok: false, code: 'METHOD_NOT_ALLOWED' }, 405)
            let payload = ''
            req.on('data', (chunk) => {
              payload += chunk
            })
            req.on('end', async () => {
              let body = {}
              try {
                body = JSON.parse(payload || '{}')
              } catch {
                return json(res, { ok: false, code: 'BAD_JSON' }, 400)
              }
              try {
                json(res, await service(ctx).runL3(String(body.slug ?? '')))
              } catch (error) {
                json(res, { ok: false, code: 'ROUTE_ERROR', message: String(error?.message ?? error) }, 500)
              }
            })
          }
        }),
        // Batch L3: sequential over "not yet verified" bundles unless slugs are given.
        ctx.webServer.register({
          kind: 'exact',
          path: '/studio/l3/batch',
          handler: (req, res) => {
            if (req.method === 'GET') return json(res, service(ctx).l3BatchState())
            if (req.method !== 'POST') return json(res, { ok: false, code: 'METHOD_NOT_ALLOWED' }, 405)
            let payload = ''
            req.on('data', (chunk) => {
              payload += chunk
            })
            req.on('end', async () => {
              let body = {}
              try {
                body = JSON.parse(payload || '{}')
              } catch {
                return json(res, { ok: false, code: 'BAD_JSON' }, 400)
              }
              try {
                json(res, await service(ctx).runL3Batch(body.slugs, { timeoutSec: body.timeoutSec }))
              } catch (error) {
                json(res, { ok: false, code: 'ROUTE_ERROR', message: String(error?.message ?? error) }, 500)
              }
            })
          }
        })
      ]
      return () => {
        for (const dispose of disposers) dispose()
      }
    }, 'studio: panel routes')
  })
}

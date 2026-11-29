/**
 * Studio panel (v1.4 §5/R5). One screen for the loop the panel may own:
 * draft → (freeze happens in the conversation: approval needs an open turn) → build.
 *
 * Zero harness imports: React comes from the client loader, data comes from the
 * host routes registered in `lib/index.js`.
 */
window.__ModuleLoader__.load({
  id: 'studio-forge',
  factory: (require) => {
    const module = { exports: {} }
    const exports = module.exports
    const react = require('react')

    const SLOT = 'settings.section'
    const RECIPES = ['http-tool', 'shell-tool', 'file-tool', 'regex-tool', 'timer-service', 'slot-widget']
    const KINDS = ['tool', 'service', 'ui']

    async function call(path, body) {
      const res = await fetch(path, {
        method: body === undefined ? 'GET' : 'POST',
        credentials: 'include',
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      })
      return res.json()
    }

    const buttonStyle = {
      border: '1px solid #e5e7eb',
      background: '#fff',
      borderRadius: 6,
      padding: '4px 10px',
      cursor: 'pointer',
      fontSize: 12,
      whiteSpace: 'nowrap'
    }
    const inputStyle = {
      border: '1px solid #e5e7eb',
      borderRadius: 6,
      padding: '5px 8px',
      fontSize: 12
    }

    function Badge({ status }) {
      const tone =
        status === 'pass'
          ? { background: '#e7f7ec', color: '#11663a' }
          : status === 'fail'
            ? { background: '#fdecec', color: '#8f1d1d' }
            : { background: '#f1f2f4', color: '#5b6068' }
      const label = status === 'pass' ? 'L3 通过' : status === 'fail' ? 'L3 失败' : 'L3 未验证'
      return react.createElement(
        'span',
        {
          style: { ...tone, borderRadius: 999, padding: '1px 8px', fontSize: 12, whiteSpace: 'nowrap' }
        },
        label
      )
    }

    function Panel() {
      const [data, setData] = react.useState(null)
      const [error, setError] = react.useState(null)
      const [busy, setBusy] = react.useState(false)
      const [form, setForm] = react.useState({ slug: '', kind: 'tool', recipe: 'regex-tool', intent: '' })
      const [lastDraft, setLastDraft] = react.useState(null)
      const [l3, setL3] = react.useState(null)
      const [batch, setBatch] = react.useState(null)
      const [priority, setPriority] = react.useState([])
      const [batchMinutes, setBatchMinutes] = react.useState(10)
      const [doctor, setDoctor] = react.useState(null)
      const [doctorOpen, setDoctorOpen] = react.useState(false)

      const reload = react.useCallback(async () => {
        setBusy(true)
        try {
          const listed = await call('/studio/list')
          setData(listed)
          if (Array.isArray(listed?.priority)) setPriority(listed.priority)
          if (Number.isFinite(listed?.batchMinutes)) setBatchMinutes(listed.batchMinutes)
          try {
            setDoctor(await call('/studio/doctor'))
          } catch {
            setDoctor(null)
          }
          setError(null)
        } catch (e) {
          setError(String(e.message ?? e))
        } finally {
          setBusy(false)
        }
      }, [])

      react.useEffect(() => {
        reload()
      }, [reload])

      async function createDraft() {
        const out = await call('/studio/draft', form)
        if (out?.draftId) {
          setLastDraft(out)
          setForm({ ...form, slug: '' })
          reload()
        } else {
          setError(out?.message ?? '创建草稿失败')
        }
      }

      async function build(slug) {
        const out = await call('/studio/build', { slug })
        if (!out?.ok) setError(out?.message ?? out?.code ?? '构建失败')
        reload()
      }

      async function discard(slug) {
        if (!window.confirm(`删除草稿 ${slug}？会保留 .discarded 备份。`)) return
        await call('/studio/discard', { slug, confirm: true })
        reload()
      }

      async function discardDraft(draftId, slug) {
        if (!window.confirm(`删除草稿 ${slug || draftId}？该草稿还没冻结，删除不可恢复。`)) return
        const out = await call('/studio/discard', { draftId, confirm: true })
        if (!out?.ok) setError(out?.code ?? '删除草稿失败')
        reload()
      }

      function copyL3(command) {
        if (navigator.clipboard?.writeText) navigator.clipboard.writeText(command).catch(() => {})
      }

      async function runBatch(slugsOverride) {
        setError(null)
        const packed = (data?.items ?? []).filter((item) => item.state === 'Packed')
        let order
        if (Array.isArray(slugsOverride) && slugsOverride.length) {
          order = slugsOverride.filter((slug) => packed.some((item) => item.slug === slug))
        } else {
          const picked = priority.filter((slug) => packed.some((item) => item.slug === slug))
          const rest = packed
            .filter((item) => item.l3?.status !== 'pass' && !picked.includes(item.slug))
            .map((item) => item.slug)
          order = [...picked, ...rest]
        }
        if (!order.length) {
          setError('没有可跑的包：所有已构建项都已 L3 通过，先「置顶」想重跑的项')
          return
        }
        const started = await call('/studio/l3/batch', { slugs: order, timeoutSec: batchMinutes * 60 })
        if (!started?.ok) {
          setError(started?.message ?? started?.code ?? '批量 L3 启动失败')
          return
        }
        setBatch(started.batch)
        const poll = async () => {
          const state = await call('/studio/l3/batch')
          if (state?.ok && state.batch) setBatch(state.batch)
          if (state?.ok && state.batch?.state === 'running') {
            setTimeout(poll, 2500)
          } else {
            reload()
          }
        }
        setTimeout(poll, 2000)
      }

      async function togglePriority(slug) {
        const next = priority.includes(slug) ? priority.filter((s) => s !== slug) : [...priority, slug]
        setPriority(next)
        const saved = await call('/studio/priority', { slugs: next })
        if (!saved?.ok) setError(saved?.message ?? saved?.code ?? '优先队列保存失败')
      }

      async function runL3(slug) {
        setError(null)
        const started = await call('/studio/l3', { slug })
        if (!started?.ok) {
          setError(started?.message ?? started?.code ?? 'L3 启动失败')
          return
        }
        setL3({ slug, job: started.job })
        const poll = async () => {
          const state = await call(`/studio/l3?slug=${encodeURIComponent(slug)}`)
          if (state?.ok && state.job) setL3({ slug, job: state.job })
          if (state?.ok && state.job?.state === 'running') {
            setTimeout(poll, 2000)
          } else {
            reload()
          }
        }
        setTimeout(poll, 1500)
      }

      const draftForm = react.createElement(
        'div',
        {
          style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '8px 0' }
        },
        react.createElement('input', {
          placeholder: 'slug（小写-连字符）',
          value: form.slug,
          onChange: (e) => setForm({ ...form, slug: e.target.value }),
          style: { ...inputStyle, minWidth: 170 }
        }),
        react.createElement(
          'select',
          {
            value: form.kind,
            onChange: (e) => setForm({ ...form, kind: e.target.value }),
            style: inputStyle
          },
          KINDS.map((k) => react.createElement('option', { key: k, value: k }, k))
        ),
        react.createElement(
          'select',
          {
            value: form.recipe,
            onChange: (e) => setForm({ ...form, recipe: e.target.value }),
            style: inputStyle
          },
          RECIPES.map((r) => react.createElement('option', { key: r, value: r }, r))
        ),
        react.createElement('input', {
          placeholder: '一句话说明用途',
          value: form.intent,
          onChange: (e) => setForm({ ...form, intent: e.target.value }),
          style: { ...inputStyle, flex: 1, minWidth: 220 }
        }),
        react.createElement('button', { onClick: createDraft, style: buttonStyle }, '创建草稿')
      )

      const drafts = data?.drafts ?? []
      const draftRows = drafts.map((draft) =>
        react.createElement(
          'div',
          {
            key: draft.draftId,
            style: {
              display: 'flex',
              gap: 12,
              alignItems: 'flex-start',
              padding: '10px 0',
              borderTop: '1px solid #eceef1'
            }
          },
          react.createElement(
            'div',
            { style: { minWidth: 180 } },
            react.createElement('div', { style: { fontWeight: 600 } }, draft.slug || '（未命名草稿）'),
            react.createElement('div', { style: { color: '#6b7280', fontSize: 12 } }, `${draft.kind} · ${draft.recipe}`)
          ),
          react.createElement(
            'div',
            { style: { flex: 1, fontSize: 12, color: draft.openQuestions.length ? '#8f1d1d' : '#11663a' } },
            draft.openQuestions.length
              ? `还差 ${draft.openQuestions.length} 项：${draft.openQuestions
                  .slice(0, 3)
                  .map((q) => q.message || q.field)
                  .join('；')}`
              : '规格已齐，可回对话冻结',
            react.createElement(
              'div',
              { style: { color: '#6b7280', fontFamily: 'monospace', marginTop: 2 } },
              `studio_begin {"action":"freeze","draftId":"${draft.draftId}"}`
            ),
            react.createElement(
              'div',
              { style: { display: 'flex', gap: 8, marginLeft: 'auto' } },
              react.createElement(
                'button',
                {
                  onClick: () => discardDraft(draft.draftId, draft.slug),
                  style: buttonStyle
                },
                '丢弃'
              )
            )
          )
        )
      )

      const items = data?.items ?? []
      const frozenRows = items.map((item) =>
        react.createElement(
          'div',
          {
            key: item.slug,
            style: { display: 'flex', gap: 12, alignItems: 'center', padding: '10px 0', borderTop: '1px solid #eceef1' }
          },
          react.createElement(
            'div',
            { style: { minWidth: 180 } },
            react.createElement('div', { style: { fontWeight: 600 } }, item.slug),
            react.createElement('div', { style: { color: '#6b7280', fontSize: 12 } }, `${item.kind} · ${item.recipe}`)
          ),
          react.createElement('div', { style: { color: '#4b5563', fontSize: 12, minWidth: 90 } }, item.state),
          react.createElement(Badge, { status: item.l3?.status ?? 'unverified' }),
          react.createElement(
            'div',
            { style: { marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' } },
            react.createElement(
              'button',
              {
                onClick: () => togglePriority(item.slug),
                title: priority.includes(item.slug) ? '从优先队列移除' : '批量时先跑这个',
                style: {
                  ...buttonStyle,
                  ...(priority.includes(item.slug) ? { borderColor: '#11663a', color: '#11663a' } : {})
                }
              },
              priority.includes(item.slug) ? '已置顶' : '置顶'
            ),
            react.createElement('button', { onClick: () => build(item.slug), style: buttonStyle }, '构建'),
            react.createElement(
              'button',
              {
                onClick: () => runL3(item.slug),
                disabled: l3?.slug === item.slug && l3?.job?.state === 'running',
                style: buttonStyle
              },
              l3?.slug === item.slug && l3?.job?.state === 'running' ? 'L3 跑着…' : '一键跑 L3'
            ),
            react.createElement(
              'button',
              {
                title: item.l3Command,
                onClick: () => {
                  copyL3(item.l3Command)
                  setError(`已复制：${item.l3Command}`)
                },
                style: buttonStyle
              },
              'L3 命令'
            ),
            react.createElement('button', { onClick: () => discard(item.slug), style: buttonStyle }, '丢弃')
          )
        )
      )

      const sectionTitle = (text, extra) =>
        react.createElement(
          'div',
          {
            style: { display: 'flex', alignItems: 'center', gap: 10, padding: '12px 0 4px' }
          },
          react.createElement('div', { style: { fontWeight: 600 } }, text),
          extra || null
        )

      return react.createElement(
        'div',
        { style: { padding: '4px 0' } },
        react.createElement(
          'div',
          { style: { display: 'flex', alignItems: 'center', gap: 10, paddingBottom: 8 } },
          react.createElement('div', { style: { fontWeight: 600 } }, 'Studio · 元插件'),
          react.createElement(
            'label',
            {
              style: {
                marginLeft: 'auto',
                fontSize: 12,
                color: '#6b7280',
                display: 'flex',
                alignItems: 'center',
                gap: 4
              }
            },
            '封顶',
            react.createElement('input', {
              type: 'number',
              min: 1,
              max: 60,
              value: batchMinutes,
              onChange: async (e) => {
                const next = Math.max(1, Math.min(60, Number(e.target.value) || 1))
                setBatchMinutes(next)
                const saved = await call('/studio/batch-minutes', { minutes: next })
                if (!saved?.ok) setError(saved?.message ?? saved?.code ?? '封顶时间保存失败')
              },
              style: { ...inputStyle, width: 56, padding: '3px 6px' }
            }),
            '分钟'
          ),
          react.createElement(
            'button',
            {
              onClick: () => runBatch(),
              disabled: batch?.state === 'running',
              title: '按顺序跑：先跑「置顶」的，再跑未验证/失败的；超过封顶时间剩余项标记 skipped',
              style: buttonStyle
            },
            batch?.state === 'running' ? `批量 ${batch.done}/${batch.total}…` : '批量跑'
          ),
          batch?.skippedSlugs?.length
            ? react.createElement(
                'button',
                {
                  onClick: () => runBatch(batch.skippedSlugs),
                  disabled: batch?.state === 'running',
                  title: `只重跑上一轮被跳过的：${batch.skippedSlugs.join(', ')}`,
                  style: { ...buttonStyle, borderColor: '#8f1d1d', color: '#8f1d1d' }
                },
                `只跑被跳过的 (${batch.skippedSlugs.length})`
              )
            : null,
          react.createElement(
            'button',
            {
              onClick: reload,
              disabled: busy,
              style: buttonStyle
            },
            busy ? '刷新中…' : '刷新'
          )
        ),
        doctor
          ? react.createElement(
              'div',
              { style: { paddingBottom: 6 } },
              react.createElement(
                'div',
                { style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 } },
                react.createElement(
                  'span',
                  {
                    style: {
                      borderRadius: 999,
                      padding: '1px 8px',
                      fontSize: 12,
                      background: doctor.ok ? '#e7f7ec' : '#fdecec',
                      color: doctor.ok ? '#11663a' : '#8f1d1d'
                    }
                  },
                  doctor.ok ? '自检通过' : `自检 ${doctor.checks.filter((c) => !c.ok).length} 项异常`
                ),
                react.createElement(
                  'span',
                  { style: { color: '#4b5563' } },
                  `宿主 ${doctor.hostVersion || '未知'} · ${doctor.guard?.status ?? 'n/a'} · ${doctor.checks.filter((c) => c.ok).length}/${doctor.checks.length} 项`
                ),
                doctor.checks.some((c) => !c.ok)
                  ? react.createElement(
                      'span',
                      { style: { color: '#8f1d1d' } },
                      doctor.checks
                        .filter((c) => !c.ok)
                        .map((c) => c.id)
                        .join(' / ')
                    )
                  : null,
                react.createElement(
                  'button',
                  {
                    onClick: () => setDoctorOpen((v) => !v),
                    style: { ...buttonStyle, padding: '1px 8px', fontSize: 11 }
                  },
                  doctorOpen ? '收起明细' : '看明细'
                )
              ),
              doctorOpen
                ? react.createElement(
                    'div',
                    {
                      style: {
                        border: '1px solid #eceef1',
                        borderRadius: 8,
                        padding: '6px 10px',
                        marginTop: 6,
                        background: '#fafafa'
                      }
                    },
                    doctor.checks.map((c) =>
                      react.createElement(
                        'div',
                        {
                          key: c.id,
                          style: {
                            display: 'flex',
                            gap: 8,
                            fontSize: 11,
                            lineHeight: 1.7,
                            color: c.ok ? '#4b5563' : '#8f1d1d'
                          }
                        },
                        react.createElement(
                          'span',
                          { style: { fontFamily: 'monospace', minWidth: 54 } },
                          c.ok ? 'PASS' : 'FAIL'
                        ),
                        react.createElement('span', { style: { fontFamily: 'monospace', minWidth: 132 } }, c.id),
                        react.createElement('span', null, c.detail)
                      )
                    )
                  )
                : null
            )
          : null,
        error
          ? react.createElement('div', { style: { color: '#8f1d1d', fontSize: 12, paddingBottom: 6 } }, error)
          : null,
        priority.length
          ? react.createElement(
              'div',
              { style: { fontSize: 12, color: '#4b5563', paddingBottom: 4 } },
              `优先队列：${priority.join(' → ')} `,
              react.createElement(
                'button',
                {
                  onClick: async () => {
                    setPriority([])
                    await call('/studio/priority', { slugs: [] })
                  },
                  style: { ...buttonStyle, padding: '1px 6px', fontSize: 11 }
                },
                '清空'
              )
            )
          : null,
        batch
          ? react.createElement(
              'div',
              {
                style: {
                  fontSize: 12,
                  color: batch.state === 'running' ? '#4b5563' : batch.timedOut ? '#8f1d1d' : '#11663a',
                  paddingBottom: 4
                }
              },
              batch.state === 'running'
                ? `批量进行中：${batch.done}/${batch.total}${batch.current ? `，正在跑 ${batch.current}` : ''}（封顶 ${batch.timeoutSec / 60} 分钟）`
                : `批量完成：${batch.items.filter((i) => i.verdict === 'pass').length} 通过 / ${batch.items.filter((i) => i.verdict === 'fail').length} 失败 / ${batch.items.filter((i) => i.verdict === 'skipped').length} 跳过${batch.timedOut ? `（已到 ${batch.timeoutSec / 60} 分钟封顶）` : ''}`
            )
          : null,

        sectionTitle('新建草稿'),
        draftForm,
        lastDraft
          ? react.createElement(
              'div',
              { style: { fontSize: 12, color: '#4b5563', paddingBottom: 4 } },
              `已创建 ${lastDraft.draftId}，还差 ${(lastDraft.openQuestions ?? []).length} 项`
            )
          : null,

        sectionTitle(
          '草稿',
          react.createElement('span', { style: { color: '#6b7280', fontSize: 12 } }, `${drafts.length} 个`)
        ),
        drafts.length
          ? draftRows
          : react.createElement(
              'div',
              { style: { color: '#6b7280', fontSize: 12, padding: '8px 0' } },
              '没有未冻结的草稿。'
            ),

        sectionTitle(
          '已冻结',
          react.createElement('span', { style: { color: '#6b7280', fontSize: 12 } }, `${items.length} 个`)
        ),
        frozenRows.length
          ? frozenRows
          : react.createElement(
              'div',
              { style: { color: '#6b7280', fontSize: 12, padding: '8px 0' } },
              '还没有冻结的规格。'
            ),

        l3
          ? react.createElement(
              'div',
              {
                style: {
                  marginTop: 8,
                  border: '1px solid #eceef1',
                  borderRadius: 8,
                  padding: '8px 10px',
                  background: '#fafafa'
                }
              },
              react.createElement(
                'div',
                { style: { fontSize: 12, color: '#4b5563', paddingBottom: 4 } },
                `L3 · ${l3.slug} · ${l3.job.state === 'running' ? '运行中…' : l3.job.verdict === 'pass' ? '通过' : '失败'}`
              ),
              react.createElement(
                'pre',
                {
                  style: {
                    margin: 0,
                    maxHeight: 160,
                    overflow: 'auto',
                    fontSize: 11,
                    lineHeight: 1.5,
                    color: '#374151'
                  }
                },
                (l3.job.lines ?? []).join('\n') || '（等待输出…）'
              )
            )
          : null,

        react.createElement(
          'div',
          { style: { color: '#9aa1aa', fontSize: 12, paddingTop: 8 } },
          '冻结必须回对话：审批要在打开的轮次里发生，面板没有 agent。「L3 未验证」不等于可用，以 tools/l3.mjs 为准。'
        )
      )
    }

    exports.inject = ['slots']
    exports.apply = function apply(ctx) {
      ctx.slots.inject(SLOT, () =>
        ctx.slots.register(
          {
            name: SLOT,
            id: 'studio',
            order: 30,
            label: () => 'Studio'
          },
          Panel
        )
      )
    }
    return module.exports
  }
})
